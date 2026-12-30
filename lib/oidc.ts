import { createHash, randomBytes } from "node:crypto";
import { getIronSession } from "iron-session";
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";

/**
 * Authentik OpenID Connect client (authorization code flow + PKCE).
 *
 * Required env:
 *   AUTHENTIK_ISSUER        e.g. https://auth.example.com/application/o/robrag/
 *   AUTHENTIK_CLIENT_ID
 *   AUTHENTIK_CLIENT_SECRET
 *   APP_URL                 public base URL of this app, e.g. https://rag.example.com
 *                           (redirect URI = APP_URL/api/auth/callback)
 * Optional env:
 *   AUTHENTIK_ADMIN_GROUP   Authentik group whose members get the admin role
 *                           (role is re-synced on every login when set)
 *   AUTHENTIK_AUTO_PROVISION  "false" to only allow users that already exist here
 */

interface DiscoveryDocument {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
  end_session_endpoint?: string;
}

export interface OidcIdentity {
  sub: string;
  email: string;
  name: string;
  groups: string[];
}

interface OidcFlowState {
  state?: string;
  nonce?: string;
  codeVerifier?: string;
  returnTo?: string;
  /** prompt=none re-check of an existing session */
  silent?: boolean;
}

/**
 * A silent (prompt=none) re-check that didn't produce an identity. `code` is
 * the OIDC error, e.g. login_required when nobody is signed in to Authentik.
 */
export class SilentLoginError extends Error {
  constructor(
    public code: string,
    public returnTo: string,
  ) {
    super(`Silent sign-in failed: ${code}`);
  }
}

/**
 * OIDC errors meaning nobody is signed in to Authentik. Others (such as
 * consent_required) still have a signed-in user, so they keep the session.
 */
export const SIGNED_OUT_ERRORS = new Set(["login_required"]);

const FLOW_COOKIE = "rob_rag_oidc";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set; Authentik login is not configured`);
  }
  return value;
}

function issuer(): string {
  return requireEnv("AUTHENTIK_ISSUER").replace(/\/?$/, "/");
}

let discoveryCache: { doc: DiscoveryDocument; fetchedAt: number } | null = null;
const DISCOVERY_TTL_MS = 60 * 60 * 1000;

async function discover(): Promise<DiscoveryDocument> {
  if (
    discoveryCache &&
    Date.now() - discoveryCache.fetchedAt < DISCOVERY_TTL_MS
  ) {
    return discoveryCache.doc;
  }
  const url = `${issuer()}.well-known/openid-configuration`;
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`OIDC discovery failed (${res.status}) at ${url}`);
  }
  const doc = (await res.json()) as DiscoveryDocument;
  discoveryCache = { doc, fetchedAt: Date.now() };
  return doc;
}

/** Public base URL of the app, without trailing slash. */
export function getAppUrl(req: NextRequest): string {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, "");
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const proto =
    req.headers.get("x-forwarded-proto")?.split(",")[0].trim() ||
    req.nextUrl.protocol.replace(":", "");
  return host ? `${proto}://${host}` : req.nextUrl.origin;
}

function redirectUri(req: NextRequest): string {
  return `${getAppUrl(req)}/api/auth/callback`;
}

/**
 * Only allow same-site relative paths as post-login destinations.
 *
 * Browsers treat `\` like `/` and drop tabs/newlines in URLs, so `/\evil.com`
 * or `/\t/evil.com` would leave the site. Reject backslashes and control
 * characters, then confirm the path really resolves on our own origin.
 */
export function safeReturnTo(value: string | null | undefined): string {
  if (typeof value !== "string" || !value) return "/";
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting them is the point
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return "/";
  if (value.startsWith("/login") || value.startsWith("/api/auth/")) return "/";
  const base = "https://app.invalid";
  try {
    const url = new URL(value, base);
    if (url.origin !== base) return "/";
    const normalized = `${url.pathname}${url.search}${url.hash}`;
    // Dot segments can collapse to "//host" (e.g. "/.//evil.com")
    if (normalized.startsWith("//")) return "/";
    if (
      normalized.startsWith("/login") ||
      normalized.startsWith("/api/auth/")
    ) {
      return "/";
    }
    return normalized;
  } catch {
    return "/";
  }
}

function base64url(buf: Buffer): string {
  return buf.toString("base64url");
}

async function flowSession() {
  return getIronSession<OidcFlowState>(await cookies(), {
    password: requireEnv("SESSION_SECRET"),
    cookieName: FLOW_COOKIE,
    cookieOptions: {
      secure: process.env.SESSION_SECURE === "true",
      httpOnly: true,
      sameSite: "lax" as const,
      maxAge: 10 * 60,
      path: "/api/auth",
    },
  });
}

/** Build the Authentik authorization URL and remember state/nonce/PKCE verifier. */
export async function beginLogin(
  req: NextRequest,
  returnTo: string,
  options: { silent?: boolean } = {},
): Promise<string> {
  const doc = await discover();
  const state = base64url(randomBytes(32));
  const nonce = base64url(randomBytes(32));
  const codeVerifier = base64url(randomBytes(32));
  const codeChallenge = base64url(
    createHash("sha256").update(codeVerifier).digest(),
  );

  const flow = await flowSession();
  flow.state = state;
  flow.nonce = nonce;
  flow.codeVerifier = codeVerifier;
  flow.returnTo = safeReturnTo(returnTo);
  flow.silent = options.silent === true;
  await flow.save();

  const url = new URL(doc.authorization_endpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", requireEnv("AUTHENTIK_CLIENT_ID"));
  url.searchParams.set("redirect_uri", redirectUri(req));
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  url.searchParams.set("nonce", nonce);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  // Answer immediately with whoever is signed in, never show a login page
  if (options.silent) url.searchParams.set("prompt", "none");
  return url.toString();
}

/**
 * Compare issuers ignoring scheme and trailing slashes. Behind a reverse proxy
 * Authentik can build the token's issuer as http:// while discovery says
 * https://. The token comes straight from the token endpoint over TLS, so the
 * host and path are what matter.
 */
function normalizeIssuer(value: string): string {
  return value
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

function issuerMatches(iss: unknown, expected: string[]): boolean {
  if (typeof iss !== "string") return false;
  const actual = normalizeIssuer(iss);
  return expected.some((e) => normalizeIssuer(e) === actual);
}

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const parts = jwt.split(".");
  if (parts.length !== 3) throw new Error("Malformed ID token");
  return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
}

/**
 * Complete the code exchange and return the Authentik identity.
 *
 * The ID token comes straight from the token endpoint over TLS with client
 * authentication, so per OIDC Core 3.1.3.7 we validate its claims
 * (iss/aud/exp/nonce) rather than its signature.
 */
export async function completeLogin(
  req: NextRequest,
): Promise<{ identity: OidcIdentity; returnTo: string; silent: boolean }> {
  const flow = await flowSession();
  const { state, nonce, codeVerifier, returnTo, silent } = flow;
  flow.destroy();
  if (!silent) {
    const result = await exchangeCode(req, { state, nonce, codeVerifier });
    return {
      identity: result,
      returnTo: safeReturnTo(returnTo),
      silent: false,
    };
  }
  const params = req.nextUrl.searchParams;
  const error = params.get("error");
  if (error) {
    // Only trust the error if it answers the request we just made
    const ours = !!state && params.get("state") === state;
    throw new SilentLoginError(
      ours ? error : "state_mismatch",
      safeReturnTo(returnTo),
    );
  }
  try {
    const result = await exchangeCode(req, { state, nonce, codeVerifier });
    return { identity: result, returnTo: safeReturnTo(returnTo), silent: true };
  } catch (err) {
    console.error("[Auth] Silent re-check failed:", err);
    throw new SilentLoginError("exchange_failed", safeReturnTo(returnTo));
  }
}

async function exchangeCode(
  req: NextRequest,
  flow: Pick<OidcFlowState, "state" | "nonce" | "codeVerifier">,
): Promise<OidcIdentity> {
  const { state, nonce, codeVerifier } = flow;

  const params = req.nextUrl.searchParams;
  const error = params.get("error");
  if (error) {
    throw new Error(
      `Authentik returned an error: ${params.get("error_description") || error}`,
    );
  }
  const code = params.get("code");
  if (!code || !state || !codeVerifier || params.get("state") !== state) {
    throw new Error("Login session expired or state mismatch, please retry");
  }

  const doc = await discover();
  const clientId = requireEnv("AUTHENTIK_CLIENT_ID");

  const tokenRes = await fetch(doc.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri(req),
      client_id: clientId,
      client_secret: requireEnv("AUTHENTIK_CLIENT_SECRET"),
      code_verifier: codeVerifier,
    }),
    cache: "no-store",
  });
  if (!tokenRes.ok) {
    const body = await tokenRes.text();
    throw new Error(`Token exchange failed (${tokenRes.status}): ${body}`);
  }
  const tokens = (await tokenRes.json()) as {
    access_token: string;
    id_token?: string;
  };
  if (!tokens.id_token) throw new Error("Authentik did not return an ID token");

  const claims = decodeJwtPayload(tokens.id_token);
  const aud = claims.aud;
  const audOk = Array.isArray(aud) ? aud.includes(clientId) : aud === clientId;
  if (!issuerMatches(claims.iss, [doc.issuer, issuer()])) {
    throw new Error(
      `ID token issuer mismatch: got ${JSON.stringify(claims.iss)}, expected ${JSON.stringify(doc.issuer)}`,
    );
  }
  if (claims.iss !== doc.issuer) {
    console.warn(
      `[Auth] ID token issuer ${JSON.stringify(claims.iss)} differs from discovery issuer ${JSON.stringify(doc.issuer)} only by scheme or trailing slash; accepting`,
    );
  }
  if (!audOk) throw new Error("ID token audience mismatch");
  if (typeof claims.exp !== "number" || claims.exp * 1000 < Date.now()) {
    throw new Error("ID token expired");
  }
  if (claims.nonce !== nonce) throw new Error("ID token nonce mismatch");

  const userinfoRes = await fetch(doc.userinfo_endpoint, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
    cache: "no-store",
  });
  const userinfo = userinfoRes.ok
    ? ((await userinfoRes.json()) as Record<string, unknown>)
    : {};
  const merged = { ...claims, ...userinfo };

  if (typeof merged.sub !== "string" || merged.sub !== claims.sub) {
    throw new Error("Subject mismatch between ID token and userinfo");
  }
  const email = typeof merged.email === "string" ? merged.email.trim() : "";
  if (!email) {
    throw new Error(
      "Authentik did not provide an email address (is the 'email' scope mapped?)",
    );
  }
  const name =
    (typeof merged.name === "string" && merged.name) ||
    (typeof merged.preferred_username === "string" &&
      merged.preferred_username) ||
    email;
  const groups = Array.isArray(merged.groups)
    ? merged.groups.filter((g): g is string => typeof g === "string")
    : [];

  return { sub: merged.sub, email, name, groups };
}

/** URL that ends the Authentik session, returning to the login page. */
export async function getLogoutUrl(req: NextRequest): Promise<string> {
  const loggedOutUrl = `${getAppUrl(req)}/login?loggedOut=1`;
  try {
    const doc = await discover();
    if (!doc.end_session_endpoint) return loggedOutUrl;
    const url = new URL(doc.end_session_endpoint);
    url.searchParams.set("client_id", requireEnv("AUTHENTIK_CLIENT_ID"));
    url.searchParams.set("post_logout_redirect_uri", loggedOutUrl);
    return url.toString();
  } catch (error) {
    console.error("[Auth] Could not build Authentik logout URL:", error);
    return loggedOutUrl;
  }
}
