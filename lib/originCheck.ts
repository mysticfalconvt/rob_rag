/**
 * CSRF hardening: reject cross-site state-changing API requests.
 *
 * Browsers send an Origin header on every cross-origin request and on
 * same-origin POST/PUT/PATCH/DELETE. If it is present and is not this app's
 * origin, the request came from another site and is refused. Requests without
 * an Origin (curl, server-to-server, older same-origin navigations) are left to
 * the normal session checks; the session cookie is SameSite=Lax as well.
 */

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** API paths that must accept requests from other origins. */
const EXEMPT_PATHS = ["/api/health", "/api/auth/callback"];

function originOf(url: string | undefined | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Origins this app is reachable at: APP_URL (if set) and the origin the
 * request was addressed to (Host / X-Forwarded-Host as set by the proxy).
 */
export function allowedOrigins(input: {
  appUrl?: string | null;
  host?: string | null;
  forwardedHost?: string | null;
  forwardedProto?: string | null;
  requestOrigin?: string | null;
}): Set<string> {
  const origins = new Set<string>();
  const app = originOf(input.appUrl);
  if (app) origins.add(app);
  const host = input.forwardedHost?.split(",")[0].trim() || input.host;
  if (host) {
    const proto =
      input.forwardedProto?.split(",")[0].trim() ||
      (input.requestOrigin
        ? new URL(input.requestOrigin).protocol
        : "https:"
      ).replace(":", "");
    const derived = originOf(`${proto}://${host}`);
    if (derived) origins.add(derived);
  }
  const reqOrigin = originOf(input.requestOrigin);
  if (reqOrigin) origins.add(reqOrigin);
  return origins;
}

/** Whether a request must be refused as cross-site. */
export function isCrossSiteMutation(input: {
  method: string;
  pathname: string;
  origin: string | null;
  allowed: Set<string>;
}): boolean {
  if (!STATE_CHANGING.has(input.method.toUpperCase())) return false;
  if (!input.pathname.startsWith("/api/")) return false;
  if (
    EXEMPT_PATHS.some(
      (p) => input.pathname === p || input.pathname.startsWith(`${p}/`),
    )
  ) {
    return false;
  }
  if (input.origin === null) return false; // no Origin header
  return !input.allowed.has(input.origin);
}
