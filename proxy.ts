import { type NextRequest, NextResponse } from "next/server";
import { allowedOrigins, isCrossSiteMutation } from "./lib/originCheck";

/**
 * Refuse cross-site POST/PUT/PATCH/DELETE to the API (see lib/originCheck.ts).
 * Same-origin fetches, multipart uploads and requests without an Origin
 * header pass through to the route's own auth checks.
 */
export function proxy(req: NextRequest) {
  const allowed = allowedOrigins({
    appUrl: process.env.APP_URL,
    host: req.headers.get("host"),
    forwardedHost: req.headers.get("x-forwarded-host"),
    forwardedProto: req.headers.get("x-forwarded-proto"),
    requestOrigin: req.nextUrl.origin,
  });
  if (
    isCrossSiteMutation({
      method: req.method,
      pathname: req.nextUrl.pathname,
      origin: req.headers.get("origin"),
      allowed,
    })
  ) {
    return NextResponse.json(
      { error: "Cross-site request refused" },
      { status: 403 },
    );
  }
  return NextResponse.next();
}

export const config = {
  matcher: "/api/:path*",
};
