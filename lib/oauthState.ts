import { randomBytes, timingSafeEqual } from "node:crypto";
import { getSession } from "./session";

/**
 * Random OAuth `state` values stored in the user's session cookie, so an
 * OAuth callback only completes a flow this same browser session started.
 */

export type OAuthFlow = "google-calendar" | "gmail";

const STATE_TTL_MS = 15 * 60 * 1000;

export interface OAuthStateEntry {
  state: string;
  userId: string;
  /** Extra value bound to the flow, e.g. the email account id. */
  bound?: string;
  expiresAt: number;
}

/** Create a state for `flow`, remember it in the session, and return it. */
export async function issueOAuthState(
  flow: OAuthFlow,
  userId: string,
  bound?: string,
): Promise<string> {
  const session = await getSession();
  const state = randomBytes(32).toString("base64url");
  session.oauthStates = {
    ...(session.oauthStates ?? {}),
    [flow]: { state, userId, bound, expiresAt: Date.now() + STATE_TTL_MS },
  };
  await session.save();
  return state;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Check `state` against the one stored for `flow` and clear it (single use).
 * Returns the stored entry, or null when it is missing, expired, belongs to
 * another user, or does not match.
 */
export async function consumeOAuthState(
  flow: OAuthFlow,
  state: string | null,
  userId: string,
): Promise<OAuthStateEntry | null> {
  const session = await getSession();
  const entry = session.oauthStates?.[flow];
  if (entry) {
    const rest = { ...(session.oauthStates ?? {}) };
    delete rest[flow];
    session.oauthStates = rest;
    await session.save();
  }
  if (!entry || !state) return null;
  if (entry.expiresAt < Date.now()) return null;
  if (entry.userId !== userId) return null;
  if (!safeEqual(entry.state, state)) return null;
  return entry;
}
