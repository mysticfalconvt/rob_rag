import { type NextRequest, NextResponse } from "next/server";
import { INDEX_JOB } from "@/lib/documents/constants";
import { indexFile, scanPaperlessDocuments } from "@/lib/indexer";
import { enqueueJob } from "@/lib/jobs/queue";
import prisma from "@/lib/prisma";
import { requireAdmin } from "@/lib/session";

export async function POST(req: NextRequest) {
  try {
    // Only admins can reindex
    await requireAdmin(req);
    const { source } = await req.json();

    const SOURCES = [
      "synced",
      "paperless",
      "goodreads",
      "google-calendar",
      "document",
      "failed",
    ];
    if (!source || !SOURCES.includes(source)) {
      return NextResponse.json(
        { error: `Invalid source. Must be one of: ${SOURCES.join(", ")}` },
        { status: 400 },
      );
    }

    if (source === "document") {
      // Library documents: re-embed in the background job queue
      const docs = await prisma.document.findMany({
        where: { status: "ready" },
        select: { id: true },
      });
      for (const d of docs) {
        await enqueueJob(
          INDEX_JOB,
          { documentId: d.id },
          { dedupeKey: `${INDEX_JOB}:${d.id}` },
        );
      }
      return NextResponse.json({
        success: true,
        message: `Queued ${docs.length} library documents for re-embedding`,
        count: docs.length,
      });
    }

    console.log(`🔄 Reindexing ${source} documents...`);

    if (source === "google-calendar") {
      // Clean reindex: Delete all calendar data and re-sync from scratch
      console.log("🗑️  Deleting all calendar data...");

      // Delete document chunks for calendar events
      const deletedChunks = await prisma.documentChunk.deleteMany({
        where: { source: "google-calendar" },
      });
      console.log(`Deleted ${deletedChunks.count} document chunks`);

      // Delete indexed files for calendar events
      const deletedIndexedFiles = await prisma.indexedFile.deleteMany({
        where: { source: "google-calendar" },
      });
      console.log(`Deleted ${deletedIndexedFiles.count} indexed files`);

      // Delete all calendar events
      const deletedEvents = await prisma.calendarEvent.deleteMany();
      console.log(`Deleted ${deletedEvents.count} calendar events`);

      // Re-sync from Google Calendar (will exclude birthdays with our new filters)
      console.log("📅 Re-syncing calendar events from Google...");
      const { syncCalendarEvents, indexCalendarEvents } = await import(
        "@/lib/googleCalendar"
      );

      const syncResult = await syncCalendarEvents();
      const indexed = await indexCalendarEvents();

      return NextResponse.json({
        success: true,
        message: `Cleaned and reindexed ${indexed} calendar events (excluded birthdays)`,
        synced: syncResult,
        indexed,
      });
    } else if (source === "goodreads") {
      // Reindex Goodreads books
      const { indexGoodreadsBooks } = await import("@/lib/goodreads");
      const users = await prisma.goodreadsUser.findMany();

      let totalBooks = 0;
      for (const user of users) {
        // Force full reindex (onlyNew=false) since this is an explicit reindex request
        const count = await indexGoodreadsBooks(user.id, false);
        totalBooks += count;
        console.log(`✅ Indexed ${count} books for ${user.name}`);
      }

      return NextResponse.json({
        success: true,
        message: `Reindexed ${totalBooks} Goodreads books`,
        count: totalBooks,
      });
    } else if (source === "paperless") {
      // Reindex Paperless documents
      const result = await scanPaperlessDocuments();

      return NextResponse.json({
        success: true,
        message: `Reindexed Paperless documents`,
        ...result,
      });
    } else {
      // Notes & files from the synced folder, or every file that failed
      const files = await prisma.indexedFile.findMany({
        where:
          source === "failed"
            ? { status: "error" }
            : { source: { in: ["synced", "local", "uploaded", "user_note"] } },
      });

      let indexed = 0;
      let failed = 0;

      for (const file of files) {
        try {
          await indexFile(file.filePath);
          indexed++;
        } catch (error) {
          console.error(`Failed to reindex ${file.filePath}:`, error);
          failed++;
        }
      }

      return NextResponse.json({
        success: true,
        message:
          source === "failed"
            ? `Retried ${files.length} files: ${indexed} indexed, ${failed} still failing`
            : `Reindexed ${indexed} files`,
        indexed,
        failed,
      });
    }
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "Unauthorized") {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
      if (error.message.includes("Forbidden")) {
        return NextResponse.json(
          { error: "Forbidden: Admin access required" },
          { status: 403 },
        );
      }
    }
    console.error("Error during source reindex:", error);
    return NextResponse.json(
      {
        error: "Failed to reindex source",
        details: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 },
    );
  }
}
