import { type NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/session";
import { getAuthUrl } from "@/lib/googleCalendar";
import { issueOAuthState } from "@/lib/oauthState";

/**
 * Initiate Google OAuth flow
 */
export async function GET(req: NextRequest) {
  try {
    // Connecting the household calendar is an admin action
    const session = await requireAdmin(req);

    // Get origin from request - check multiple headers for production environments
    const forwardedHost = req.headers.get("x-forwarded-host");
    const forwardedProto = req.headers.get("x-forwarded-proto");
    const host = req.headers.get("host");
    const urlOrigin = new URL(req.url).origin;

    let origin: string;
    if (forwardedHost && forwardedProto) {
      origin = `${forwardedProto}://${forwardedHost}`;
    } else if (forwardedHost) {
      // If forwarded host exists but no proto, assume https (common in reverse proxies)
      origin = `https://${forwardedHost}`;
    } else if (host) {
      // Detect protocol from host: localhost or has port = http, otherwise https
      const proto = host.includes("localhost") || /:\d+$/.test(host) ? "http" : "https";
      origin = `${proto}://${host}`;
    } else {
      origin = urlOrigin;
    }

    console.log("[GoogleAuth] Initiating OAuth with origin:", origin, "headers:", {
      forwardedHost,
      forwardedProto,
      host,
      urlOrigin
    });
    const state = await issueOAuthState("google-calendar", session.user.id);
    const authUrl = await getAuthUrl(origin, state);

    return NextResponse.json({ authUrl });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (error instanceof Error && error.message.startsWith("Forbidden")) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    console.error("[GoogleAuth] Error initiating OAuth:", error);
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to initiate OAuth",
      },
      { status: 500 }
    );
  }
}
