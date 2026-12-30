import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/session";
import { syncGoodreadsUser } from "@/lib/goodreadsWidget";

export async function POST(req: NextRequest) {
  try {
    await requireAuth(req);
    const { userId } = await req.json();

    if (!userId) {
      return NextResponse.json(
        { error: "User ID is required" },
        { status: 400 },
      );
    }

    const result = await syncGoodreadsUser(userId);
    return NextResponse.json({
      success: true,
      ...result,
      total: result.fetched,
      lastSyncedAt: new Date(),
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Error syncing Goodreads:", error);
    return NextResponse.json(
      { error: "Internal Server Error", details: (error as Error).message },
      { status: 500 },
    );
  }
}
