import { type NextRequest, NextResponse } from "next/server";
import { resolveOidcUser } from "@/lib/auth";
import { completeLogin, getAppUrl } from "@/lib/oidc";
import { createSession } from "@/lib/session";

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
  try {
    ({ identity, returnTo } = await completeLogin(req));
  } catch (error) {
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
