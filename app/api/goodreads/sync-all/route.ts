import { NextRequest, NextResponse } from "next/server";
import { adminOnlyResponse } from "@/lib/session";
import prisma from "@/lib/prisma";
import { syncGoodreadsUser } from "@/lib/goodreadsWidget";

/**
 * Sync all RSS feeds for all users
 * This endpoint can be called by a cron job or scheduled task
 */
export async function POST(req: NextRequest) {
  try {
    // Admin only
    const denied = await adminOnlyResponse(req);
    if (denied) return denied;
    console.log("Starting Goodreads sync for all users...");

    // Get all sources that need syncing
    const sources = await prisma.goodreadsSource.findMany({
      include: {
        user: true,
      },
    });

    if (sources.length === 0) {
      return NextResponse.json({ message: "No Goodreads profiles configured" });
    }

    const results = [];

    for (const source of sources) {
      try {
        console.log(`Syncing Goodreads for user: ${source.user.name}`);

        const syncResult = await syncGoodreadsUser(source.userId);
        const importResult = {
          created: syncResult.created,
          updated: syncResult.updated,
        };
        const indexedCount = syncResult.indexed;

        results.push({
          userId: source.userId,
          userName: source.user.name,
          success: true,
          ...importResult,
          indexedCount,
        });

        console.log(
          `✅ Synced ${source.user.name}: Created ${importResult.created}, Updated ${importResult.updated}`,
        );
      } catch (error) {
        console.error(`Error syncing Goodreads for user ${source.user.name}:`, error);
        results.push({
          userId: source.userId,
          userName: source.user.name,
          success: false,
          error: (error as Error).message,
        });
      }
    }

    const successCount = results.filter((r) => r.success).length;
    const failedCount = results.filter((r) => !r.success).length;

    console.log(
      `Goodreads sync complete: ${successCount} succeeded, ${failedCount} failed`,
    );

    return NextResponse.json({
      success: true,
      totalSources: sources.length,
      successCount,
      failedCount,
      results,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Error syncing all RSS feeds:", error);
    return NextResponse.json(
      { error: "Internal Server Error", details: (error as Error).message },
      { status: 500 },
    );
  }
}
