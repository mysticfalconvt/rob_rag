import { type NextRequest, NextResponse } from "next/server";
import { config, getActiveConfig } from "@/lib/config";
import { getPaperlessClient } from "@/lib/paperless";
import prisma from "@/lib/prisma";
import { requireAuth } from "@/lib/session";
import { isStorageConfigured } from "@/lib/storage";

/** Notes & files indexed from the synced folder (Obsidian vault etc.). */
const FILE_SOURCES = ["synced", "local", "uploaded", "user_note"];

export async function GET(req: NextRequest) {
  try {
    await requireAuth(req);

    // --- Connections ---------------------------------------------------
    let postgresStatus = "disconnected";
    try {
      await prisma.$queryRaw`SELECT 1`;
      postgresStatus = "connected";
    } catch (e) {
      console.error("PostgreSQL check failed:", e);
    }

    const active = await getActiveConfig();
    let lmStudioStatus = "disconnected";
    try {
      const res = await fetch(`${config.LM_STUDIO_API_URL}/models`, {
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) lmStudioStatus = "connected";
    } catch (e) {
      console.error("LM Studio check failed:", e);
    }

    const settings = await prisma.settings.findUnique({
      where: { id: "singleton" },
    });

    let paperlessStatus:
      | "connected"
      | "disconnected"
      | "not_configured"
      | "disabled" = "not_configured";
    const paperlessEnabled = Boolean(settings?.paperlessEnabled);
    try {
      if (settings?.paperlessUrl && settings.paperlessApiToken) {
        if (!settings.paperlessEnabled) {
          paperlessStatus = "disabled";
        } else {
          const client = await getPaperlessClient();
          paperlessStatus =
            client && (await client.testConnection())
              ? "connected"
              : "disconnected";
        }
      }
    } catch (e) {
      console.error("Paperless-ngx check failed:", e);
      paperlessStatus = "disconnected";
    }

    const goodreadsUsers = await prisma.goodreadsUser.findMany({
      include: {
        goodreadsSources: true,
        _count: { select: { goodreadsBooks: true } },
      },
      orderBy: { name: "asc" },
    });

    // --- Search index, by source ----------------------------------------
    const [chunkRows, fileRows, docStatus, needsReview, duplicates] =
      await Promise.all([
        prisma.$queryRaw<Array<{ source: string; n: number }>>`
          SELECT source, count(*)::int AS n FROM "DocumentChunk" GROUP BY source`,
        prisma.$queryRaw<
          Array<{ source: string; status: string; n: number }>
        >`SELECT source, status, count(*)::int AS n FROM "IndexedFile" GROUP BY source, status`,
        prisma.document.groupBy({ by: ["status"], _count: true }),
        prisma.document.count({ where: { needsReview: true } }),
        prisma.document.count({ where: { duplicateStatus: "suspected" } }),
      ]);
    const chunks = (sources: string[]) =>
      chunkRows
        .filter((r) => sources.includes(r.source))
        .reduce((sum, r) => sum + r.n, 0);
    const files = (sources: string[], status?: string) =>
      fileRows
        .filter(
          (r) => sources.includes(r.source) && (!status || r.status === status),
        )
        .reduce((sum, r) => sum + r.n, 0);
    const docCount = (status: string) =>
      docStatus.find((d) => d.status === status)?._count ?? 0;
    const documents = docStatus.reduce((sum, d) => sum + d._count, 0);
    const calendarEvents = await prisma.calendarEvent.count();
    const goodreadsBooks = goodreadsUsers.reduce(
      (sum, u) => sum + u._count.goodreadsBooks,
      0,
    );

    const index = [
      {
        key: "document",
        label: "Document library",
        href: "/documents",
        items: documents,
        itemLabel: "documents",
        chunks: chunks(["document"]),
        notes: [
          docCount("pending") + docCount("processing")
            ? `${docCount("pending") + docCount("processing")} processing`
            : null,
          docCount("error") ? `${docCount("error")} failed` : null,
          needsReview ? `${needsReview} need review` : null,
          duplicates ? `${duplicates} possible duplicates` : null,
        ].filter(Boolean),
      },
      {
        key: "files",
        label: "Notes & files",
        href: "/files",
        items: files(FILE_SOURCES),
        itemLabel: "files",
        chunks: chunks(FILE_SOURCES),
        notes: [
          files(FILE_SOURCES, "error")
            ? `${files(FILE_SOURCES, "error")} failed to index`
            : null,
        ].filter(Boolean),
      },
      {
        key: "paperless",
        label: "Paperless (not yet imported)",
        href: "/documents/manage",
        items: files(["paperless", "custom_ocr"]),
        itemLabel: "documents",
        chunks: chunks(["paperless", "custom_ocr"]),
        notes: ["Searched directly until imported into the library"],
      },
      {
        key: "goodreads",
        label: "Goodreads",
        href: "/books",
        items: goodreadsBooks,
        itemLabel: "books",
        chunks: chunks(["goodreads"]),
        notes: [],
      },
      {
        key: "google-calendar",
        label: "Google Calendar",
        href: null,
        items: calendarEvents,
        itemLabel: "events",
        chunks: chunks(["google-calendar"]),
        notes: [],
      },
    ];

    // --- Things that need attention -------------------------------------
    const since = new Date(Date.now() - 7 * 86_400_000);
    const [jobCounts, failedJobs, failedFiles] = await Promise.all([
      prisma.job.groupBy({
        by: ["status"],
        where: { status: { in: ["queued", "running"] } },
        _count: true,
      }),
      prisma.job.findMany({
        where: { status: "failed", updatedAt: { gte: since } },
        orderBy: { updatedAt: "desc" },
        take: 10,
        select: { type: true, lastError: true, updatedAt: true },
      }),
      prisma.indexedFile.findMany({
        where: { status: "error" },
        orderBy: { filePath: "asc" },
        take: 100,
        select: { filePath: true, source: true, lastIndexed: true },
      }),
    ]);

    return NextResponse.json({
      postgres: postgresStatus,
      lmStudio: lmStudioStatus,
      paperless: paperlessStatus,
      paperlessEnabled,
      storage: isStorageConfigured() ? "configured" : "not_configured",
      goodreads: goodreadsUsers.length ? "connected" : "not_configured",
      goodreadsUsers: goodreadsUsers.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        bookCount: u._count.goodreadsBooks,
        lastSyncedAt: u.goodreadsSources?.lastSyncedAt ?? null,
      })),
      index,
      totalChunks: chunkRows.reduce((sum, r) => sum + r.n, 0),
      queue: {
        queued: jobCounts.find((j) => j.status === "queued")?._count ?? 0,
        running: jobCounts.find((j) => j.status === "running")?._count ?? 0,
        failedRecently: failedJobs,
      },
      failedFiles,
      dailySyncTime: settings?.dailySyncTime,
      dailySyncLastRun: settings?.dailySyncLastRun,
      dailySyncLastStatus: settings?.dailySyncLastStatus,
      dailySyncLastError: settings?.dailySyncLastError,
      config: {
        embeddingModel: active.EMBEDDING_MODEL_NAME,
        chatModel: active.CHAT_MODEL_NAME,
        visionModel: settings?.visionModel || null,
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Error fetching status:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}
