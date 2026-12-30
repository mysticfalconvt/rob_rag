import { type NextRequest, NextResponse } from "next/server";
import { goodreadsProfileId } from "@/lib/goodreadsWidget";
import prisma from "@/lib/prisma";
import { adminOnlyResponse, requireAuth } from "@/lib/session";

/**
 * Configure a user's Goodreads source. Goodreads retired RSS feeds, so this now
 * stores a profile URL (an old RSS URL still works: only the user id is used).
 */
export async function POST(req: NextRequest) {
  try {
    // Admin only
    const denied = await adminOnlyResponse(req);
    if (denied) return denied;
    const { userId, rssFeedUrl } = await req.json();

    if (!userId || !rssFeedUrl) {
      return NextResponse.json(
        { error: "User ID and Goodreads profile URL are required" },
        { status: 400 },
      );
    }
    if (!goodreadsProfileId(String(rssFeedUrl))) {
      return NextResponse.json(
        {
          error:
            "No Goodreads user id found. Paste your profile URL, e.g. https://www.goodreads.com/user/show/123456-name",
        },
        { status: 400 },
      );
    }

    // Verify user exists
    const user = await prisma.goodreadsUser.findUnique({
      where: { id: userId },
    });
    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    // Create or update RSS source
    const source = await prisma.goodreadsSource.upsert({
      where: {
        userId,
      },
      update: {
        rssFeedUrl,
      },
      create: {
        userId,
        rssFeedUrl,
      },
    });

    return NextResponse.json(source);
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Error configuring Goodreads source:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}

export async function GET(req: NextRequest) {
  try {
    await requireAuth(req);
    const { searchParams } = new URL(req.url);
    const userId = searchParams.get("userId");

    if (!userId) {
      return NextResponse.json(
        { error: "User ID is required" },
        { status: 400 },
      );
    }

    const source = await prisma.goodreadsSource.findFirst({
      where: { userId },
    });

    return NextResponse.json(source);
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Error fetching Goodreads source:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}
