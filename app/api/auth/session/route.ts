import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getSession, sessionNeedsRecheck } from "@/lib/session";

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();

    if (!session.isLoggedIn || !session.user) {
      return NextResponse.json(
        { authenticated: false, user: null },
        { status: 200 },
      );
    }

    // Report the current role from the database (the cookie's copy can be
    // stale); fall back to the cookie if the database is unreachable.
    let role = session.user.role;
    try {
      const user = await prisma.authUser.findUnique({
        where: { id: session.user.id },
        select: { role: true, isActive: true },
      });
      if (!user || !user.isActive) {
        return NextResponse.json(
          { authenticated: false, user: null },
          { status: 200 },
        );
      }
      role = user.role;
    } catch (error) {
      console.error("Session role lookup failed:", error);
    }

    return NextResponse.json({
      authenticated: true,
      user: {
        id: session.user.id,
        email: session.user.email,
        name: session.user.name,
        role,
      },
      // The client re-checks with Authentik (silently) when this is true
      recheck: sessionNeedsRecheck(session),
    });
  } catch (error) {
    console.error("Session check error:", error);
    return NextResponse.json(
      { authenticated: false, user: null },
      { status: 200 },
    );
  }
}
