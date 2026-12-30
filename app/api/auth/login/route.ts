import { type NextRequest, NextResponse } from "next/server";
import { beginLogin, getAppUrl } from "@/lib/oidc";

/**
 * GET /api/auth/login?returnTo=/path[&silent=1]
 * Starts the Authentik (OIDC) sign-in. This is the only way to log in.
 * silent=1 re-checks an existing session without showing Authentik's UI.
 */
export async function GET(req: NextRequest) {
  try {
    const url = await beginLogin(
      req,
      req.nextUrl.searchParams.get("returnTo") || "/",
      { silent: req.nextUrl.searchParams.get("silent") === "1" },
    );
    return NextResponse.redirect(url);
  } catch (error) {
    console.error("[Auth] Failed to start Authentik login:", error);
    const loginUrl = new URL("/login", getAppUrl(req));
    loginUrl.searchParams.set(
      "error",
      "Sign-in is unavailable right now. Check the Authentik configuration.",
    );
    return NextResponse.redirect(loginUrl);
  }
}
