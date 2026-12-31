import { type NextRequest, NextResponse } from "next/server";
import { adminOnlyResponse } from "@/lib/session";
import { syncCalendarEvents, indexCalendarEvents, GoogleAuthError } from "@/lib/googleCalendar";

/**
 * POST: Sync and index calendar events
 */
export async function POST(req: NextRequest) {
  try {
    // Admin only
    const denied = await adminOnlyResponse(req);
    if (denied) return denied;

    console.log("[GoogleSync] Starting calendar sync...");

    // Sync events from Google Calendar API
    // A calendar that fails to load doesn't stop the others from indexing;
    // its error is reported after.
    let syncError: unknown = null;
    const syncResult = await syncCalendarEvents().catch((error: unknown) => {
      if (error instanceof GoogleAuthError) throw error;
      syncError = error;
      return { created: 0, updated: 0, removed: 0, total: 0 };
    });

    console.log("[GoogleSync] Sync complete, starting indexing...");

    // Index events (create embeddings) - only index new/changed events for efficiency
    const indexed = await indexCalendarEvents(true);
    if (syncError) throw syncError;

    return NextResponse.json({
      success: true,
      synced: syncResult,
      indexed,
      message: `Synced ${syncResult.created} new, ${syncResult.updated} updated and ${syncResult.removed} removed events. Indexed ${indexed} events.`,
    });
  } catch (error) {
    console.error("[GoogleSync] Error syncing calendar:", error);

    // Handle authentication errors specifically
    if (error instanceof GoogleAuthError) {
      return NextResponse.json(
        {
          error: error.message,
          authError: true,
        },
        { status: 401 }
      );
    }

    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to sync calendar",
      },
      { status: 500 }
    );
  }
}
