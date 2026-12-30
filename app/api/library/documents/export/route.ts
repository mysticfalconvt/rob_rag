import type { Prisma } from "@prisma/client";
import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import {
  collectionWhere,
  openStorageObject,
} from "@/lib/documents/collectionStore";
import {
  buildDocumentWhere,
  filterFromSearchParams,
} from "@/lib/documents/collections";
import {
  buildCsv,
  exportDocumentSelect,
  planEntries,
  sanitizeFileName,
  streamDocumentZip,
  zipResponse,
} from "@/lib/documents/zipExport";
import prisma from "@/lib/prisma";
import { isStorageConfigured } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/library/documents/export
 * Query: collection=<id>, and/or the Documents list filters (q, type,
 * correspondent, person, tag, from, to, year, relativeYear, review, mine).
 * Streams a zip of the matching originals plus index.csv.
 * Add summary=1 for { count, totalBytes } instead of the zip.
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;

  const p = req.nextUrl.searchParams;
  const and: Prisma.DocumentWhereInput[] = [
    buildDocumentWhere(filterFromSearchParams(p)),
  ];
  // Same "Mine" filter as the Documents list
  if (p.get("mine") === "1") {
    and.push({ people: { some: { person: { userId: auth.user.id } } } });
  }
  let name = "Documents";
  const collectionId = p.get("collection");
  if (collectionId) {
    const collection = await collectionWhere(collectionId);
    if (!collection) return jsonError("Collection not found", 404);
    and.push(collection.where);
    name = collection.name;
  }
  const where: Prisma.DocumentWhereInput = { AND: and };

  if (p.get("summary") === "1") {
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
  const entries = planEntries(docs);
  const stream = streamDocumentZip({
    entries,
    openObject: openStorageObject,
    extras: [{ path: "index.csv", content: buildCsv(entries) }],
    signal: req.signal,
  });
  const today = new Date().toISOString().slice(0, 10);
  return zipResponse(stream, `${sanitizeFileName(`${name} ${today}`)}.zip`);
}
