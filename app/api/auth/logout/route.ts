import { type NextRequest, NextResponse } from "next/server";
import { getLogoutUrl } from "@/lib/oidc";
import { destroySession } from "@/lib/session";

/**
 * POST /api/auth/logout
 * Clears the local session and returns the Authentik end-session URL
 * for the client to navigate to.
 */
export async function POST(req: NextRequest) {
  try {
    await destroySession();
  } catch (error) {
    console.error("[Auth] Failed to destroy session:", error);
  }
  return NextResponse.json({
    success: true,
    redirectUrl: await getLogoutUrl(req),
  });
}
