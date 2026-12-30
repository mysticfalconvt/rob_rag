import { type NextRequest, NextResponse } from "next/server";
import { scanAllFiles } from "@/lib/indexer";
import prisma from "@/lib/prisma";
import { requireAdmin } from "@/lib/session";

export async function POST(req: NextRequest) {
  try {
    // Only admins can force reindex
    await requireAdmin(req);
    console.log("⚠️  Force reindex requested - clearing index database...");

    // Rebuild notes/files and Goodreads from scratch. Library documents,
    // calendar events and Paperless documents still waiting to be imported
    // are left alone: this scan doesn't rebuild them, so wiping them here
    // would make them unsearchable.
    const KEEP = ["document", "google-calendar", "paperless", "custom_ocr"];
    await prisma.indexedFile.deleteMany({ where: { source: { notIn: KEEP } } });
    await prisma.documentChunk.deleteMany({
      where: { source: { notIn: KEEP } },
    });
    await prisma.$executeRaw`UPDATE "GoodreadsBook" SET "lastEmbedded" = NULL`;
    console.log("✅ Cleared file and Goodreads index entries.");

    console.log("Running full re-scan...");
    const result = await scanAllFiles();

    // Also reindex Goodreads books
    console.log("Re-indexing Goodreads books...");
    let goodreadsCount = 0;
    try {
      const { indexGoodreadsBooks } = await import("@/lib/goodreads");
      const users = await prisma.goodreadsUser.findMany();

      for (const user of users) {
        // Force full reindex (onlyNew=false) since this is an explicit reindex request
        const count = await indexGoodreadsBooks(user.id, false);
        goodreadsCount += count;
        console.log(`✅ Indexed ${count} books for ${user.name}`);
      }
    } catch (error) {
      console.error("Error indexing Goodreads books:", error);
    }

    return NextResponse.json({
      success: true,
      message: "Re-indexing complete",
      ...result,
      goodreadsIndexed: goodreadsCount,
    });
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
    console.error("Error during force reindex:", error);
    return NextResponse.json(
      {
        error: "Failed to reindex files",
        details: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 },
    );
  }
}
