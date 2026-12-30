import { type NextRequest, NextResponse } from "next/server";
import { resolveOidcUser } from "@/lib/auth";
import {
  completeLogin,
  getAppUrl,
  SIGNED_OUT_ERRORS,
  SilentLoginError,
} from "@/lib/oidc";
import {
  createSession,
  destroySession,
  getSession,
  markSessionVerified,
} from "@/lib/session";

/**
 * GET /api/auth/callback
 * Authentik redirects here after sign-in.
 */
export async function GET(req: NextRequest) {
  const appUrl = getAppUrl(req);
  const fail = (message: string) => {
    const url = new URL("/login", appUrl);
    url.searchParams.set("error", message);
    return NextResponse.redirect(url);
  };

  let identity: Awaited<ReturnType<typeof completeLogin>>["identity"];
  let returnTo: string;
  let silent: boolean;
  try {
    ({ identity, returnTo, silent } = await completeLogin(req));
  } catch (error) {
    if (error instanceof SilentLoginError) {
      if (SIGNED_OUT_ERRORS.has(error.code)) {
        // Nobody is signed in to Authentik any more: end this session too
        console.log(
          `[Auth] Authentik session gone (${error.code}), signing out`,
        );
        await destroySession();
        return NextResponse.redirect(new URL("/login", appUrl));
      }
      // Authentik unreachable or similar: keep the session, try again later
      await markSessionVerified();
      return NextResponse.redirect(new URL(error.returnTo, appUrl));
    }
    console.error("[Auth] Authentik callback failed:", error);
    return fail("Sign-in failed. Please try again.");
  }

  try {
    const user = await resolveOidcUser(identity);
    if (!user) {
      console.warn(
        `[Auth] Login refused for ${identity.email} (inactive or not provisioned)`,
      );
      return fail("Your account does not have access to this app.");
    }
    if (silent) {
      const current = await getSession();
      if (current.isLoggedIn && current.user?.id === user.id) {
        await markSessionVerified();
        return NextResponse.redirect(new URL(returnTo, appUrl));
      }
      console.log(
        `[Auth] Authentik user changed from ${current.user?.email ?? "nobody"} to ${user.email}, switching`,
      );
      await destroySession();
    }
    await createSession(user, req);
    return NextResponse.redirect(new URL(returnTo, appUrl));
  } catch (error) {
    console.error(
      "[Auth] Failed to create session after Authentik login:",
      error,
    );
    return fail("Sign-in failed. Please try again.");
  }
}
