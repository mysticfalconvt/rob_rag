import { type NextRequest, NextResponse } from "next/server";
import { beginLogin, getAppUrl } from "@/lib/oidc";

/**
 * GET /api/auth/login?returnTo=/path
 * Starts the Authentik (OIDC) sign-in. This is the only way to log in.
 */
export async function GET(req: NextRequest) {
  try {
    const url = await beginLogin(
      req,
      req.nextUrl.searchParams.get("returnTo") || "/",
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
