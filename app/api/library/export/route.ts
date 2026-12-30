import { type NextRequest, NextResponse } from "next/server";
import { logActivity } from "@/lib/activity";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import {
  libraryMetadataJson,
  openStorageObject,
} from "@/lib/documents/collectionStore";
import { visibleDocumentWhere } from "@/lib/documents/visibility";
import {
  buildCsv,
  exportDocumentSelect,
  planEntries,
  streamDocumentZip,
  zipResponse,
} from "@/lib/documents/zipExport";
import prisma from "@/lib/prisma";
import { isStorageConfigured } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/library/export (admin): the whole library as a zip, originals in
 * documents/ plus metadata.csv and metadata.json (full metadata including
 * page texts, notes, fieldStatus and customFields). Streams.
 * summary=1 returns { count, totalBytes } for the confirmation step.
 *
 * Other people's private documents are left out, even for the admin: private
 * means private to its owner. (The database backups still hold everything.)
 * The admin's own private documents are included.
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;

  const where = visibleDocumentWhere(auth.user.id);
  if (req.nextUrl.searchParams.get("summary") === "1") {
    const agg = await prisma.document.aggregate({
      where,
      _count: { _all: true },
      _sum: { sizeBytes: true },
    });
    return NextResponse.json({
      count: agg._count._all,
      totalBytes: agg._sum.sizeBytes ?? 0,
    });
  }
  if (!isStorageConfigured()) {
    return jsonError("Document storage (S3) is not configured", 503);
  }

  const docs = await prisma.document.findMany({
    where,
    select: exportDocumentSelect,
    orderBy: [
      { documentDate: { sort: "asc", nulls: "last" } },
      { title: "asc" },
    ],
  });
  const entries = planEntries(docs, "documents/");
  const files = new Map(entries.map((e) => [e.doc.id, e.path]));
  const stream = streamDocumentZip({
    entries,
    openObject: openStorageObject,
    extras: [
      { path: "metadata.csv", content: buildCsv(entries) },
      {
        path: "metadata.json",
        content: () => libraryMetadataJson(files, where),
      },
    ],
    signal: req.signal,
  });
  await logActivity({
    userId: auth.user.id,
    action: "export.library",
    targetType: "export",
    summary: `Exported the library (${entries.length} documents)`,
    metadata: { count: entries.length },
    req,
  });
  const today = new Date().toISOString().slice(0, 10);
  return zipResponse(stream, `RobRAG library ${today}.zip`);
}
