import type { Prisma } from "@prisma/client";
import { type NextRequest, NextResponse } from "next/server";
import {
  authOrResponse,
  documentListInclude,
  imagesToPdf,
  jsonError,
  serializeDocument,
} from "@/lib/documents/api";
import { collectionWhere } from "@/lib/documents/collectionStore";
import { enhanceDocumentPhoto } from "@/lib/documents/enhance";
import { readCapturedAt } from "@/lib/documents/extract";
import { detectAudioType, detectFileType } from "@/lib/documents/fileTypes";
import { ingestDocument, UnsupportedFileError } from "@/lib/documents/ingest";
import { notSupersededWhere } from "@/lib/documents/relations";
import {
  canSeeDocument,
  VISIBILITY_HOUSEHOLD,
  VISIBILITY_PRIVATE,
  visibleDocumentWhere,
} from "@/lib/documents/visibility";
import {
  ingestVoiceNote,
  TranscriptionNotConfiguredError,
} from "@/lib/documents/voice";
import prisma from "@/lib/prisma";
import { isStorageConfigured } from "@/lib/storage";

const MAX_FILE_BYTES = 100 * 1024 * 1024;

/**
 * GET /api/library/documents
 * Query: q, type, correspondent, person, tag (ids), from, to (YYYY-MM-DD),
 * status, review=1, mine=1 (for the signed-in user's household person),
 * visibility=private (only the signed-in user's private documents),
 * sort=date|imported|title, order=asc|desc, page, limit,
 * collection (id of a smart collection; combined with the other filters),
 * hideSuperseded=1 (leave out documents a newer version renews/supersedes)
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;

  const p = req.nextUrl.searchParams;
  const limit = Math.min(Math.max(Number(p.get("limit")) || 50, 1), 200);
  const page = Math.max(Number(p.get("page")) || 1, 1);
  const where: Prisma.DocumentWhereInput = {};
  const and: Prisma.DocumentWhereInput[] = [];

  const q = p.get("q")?.trim();
  if (q) {
    and.push({
      OR: [
        { title: { contains: q, mode: "insensitive" } },
        { summary: { contains: q, mode: "insensitive" } },
        { content: { contains: q, mode: "insensitive" } },
        { notes: { contains: q, mode: "insensitive" } },
        { originalFilename: { contains: q, mode: "insensitive" } },
        { correspondent: { name: { contains: q, mode: "insensitive" } } },
      ],
    });
  }
  if (p.get("type")) where.documentTypeId = p.get("type") as string;
  if (p.get("correspondent")) {
    where.correspondentId = p.get("correspondent") as string;
  }
  if (p.get("person")) {
    and.push({ people: { some: { personId: p.get("person") as string } } });
  }
  // Other people's private documents are never listed (admins included)
  and.push(visibleDocumentWhere(auth.user.id));
  if (p.get("visibility") === "private") {
    and.push({ visibility: VISIBILITY_PRIVATE });
  }
  if (p.get("mine") === "1") {
    and.push({ people: { some: { person: { userId: auth.user.id } } } });
  }
  for (const tagId of p.getAll("tag")) {
    and.push({ tags: { some: { tagId } } });
  }
  const from = p.get("from");
  const to = p.get("to");
  if (from || to) {
    where.documentDate = {
      ...(from ? { gte: new Date(`${from}T00:00:00Z`) } : {}),
      ...(to ? { lte: new Date(`${to}T00:00:00Z`) } : {}),
    };
  }
  if (p.get("status")) where.status = p.get("status") as string;
  if (p.get("review") === "1") where.needsReview = true;
  const collectionId = p.get("collection");
  if (collectionId) {
    const collection = await collectionWhere(collectionId);
    if (!collection) return jsonError("Collection not found", 404);
    and.push(collection.where);
  }
  if (p.get("hideSuperseded") === "1") and.push(notSupersededWhere(auth.user.id));
  if (and.length) where.AND = and;

  const order = p.get("order") === "asc" ? "asc" : "desc";
  const sort = p.get("sort");
  const orderBy: Prisma.DocumentOrderByWithRelationInput[] =
    sort === "title"
      ? [{ title: order }]
      : sort === "imported"
        ? [{ importedAt: order }]
        : [
            { documentDate: { sort: order, nulls: "last" } },
            { importedAt: order },
          ];

  const [total, docs] = await Promise.all([
    prisma.document.count({ where }),
    prisma.document.findMany({
      where,
      orderBy,
      skip: (page - 1) * limit,
      take: limit,
      include: documentListInclude,
    }),
  ]);

  return NextResponse.json({
    total,
    page,
    limit,
    documents: docs.map(serializeDocument),
  });
}

/**
 * POST /api/library/documents (multipart/form-data)
 * Fields:
 *   files     one or more files
 *   source    "upload" (default) | "camera"
 *   combine   "1" to merge all uploaded images into one multi-page document
 *   capturedAt  optional ISO time (applies to all files), e.g. from the device
 *   enhance   "1" (camera only) to clean up photos: orient, crop to the page,
 *             contrast, sharpen (lib/documents/enhance.ts). Falls back to the
 *             original photo if that fails.
 *   visibility "private" to keep the documents to yourself (default household)
 */
export async function POST(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  if (!isStorageConfigured()) {
    return jsonError("Document storage (S3) is not configured", 503);
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return jsonError("Expected multipart/form-data");
  }
  const files = form
    .getAll("files")
    .filter((f): f is File => typeof f === "object" && "arrayBuffer" in f);
  if (files.length === 0) return jsonError("No files uploaded");

  const source = form.get("source") === "camera" ? "camera" : "upload";
  const visibility =
    form.get("visibility") === VISIBILITY_PRIVATE
      ? VISIBILITY_PRIVATE
      : VISIBILITY_HOUSEHOLD;
  // Same bytes as someone else's private document: say so without its details
  const shown = (document: {
    id: string;
    title: string;
    visibility: string;
    ownerUserId: string | null;
  }) =>
    canSeeDocument(document, auth.user.id)
      ? { id: document.id, title: document.title }
      : { title: "a private document of another household member" };
  const capturedAtRaw = form.get("capturedAt");
  const capturedAt =
    typeof capturedAtRaw === "string" &&
    !Number.isNaN(Date.parse(capturedAtRaw))
      ? new Date(capturedAtRaw)
      : null;

  const buffers: Array<{ name: string; type: string; buffer: Buffer }> = [];
  for (const file of files) {
    if (file.size > MAX_FILE_BYTES) {
      return jsonError(`${file.name} is larger than 100 MB`, 413);
    }
    buffers.push({
      name: file.name || "upload",
      type: file.type,
      buffer: Buffer.from(await file.arrayBuffer()),
    });
  }

  // Camera photos: optional cleanup. EXIF (capture time) is read first,
  // because the re-encoded image drops it.
  const enhance = source === "camera" && form.get("enhance") === "1";
  const exifCaptured: Array<Date | null> = [];
  if (enhance) {
    for (const b of buffers) {
      if (detectFileType(b.buffer, b.name, b.type)?.kind !== "image") {
        exifCaptured.push(null);
        continue;
      }
      exifCaptured.push(
        (await readCapturedAt(b.buffer).catch(() => null)) ?? null,
      );
      const r = await enhanceDocumentPhoto(b.buffer);
      if (r.enhanced) {
        b.buffer = r.buffer;
        b.type = "image/jpeg";
        b.name = `${b.name.replace(/\.[^.]+$/, "") || "photo"}.jpg`;
      } else if (r.error) {
        console.warn(
          `[Upload] Photo enhancement failed, keeping original: ${r.error}`,
        );
      }
    }
  }

  const results: Array<{
    filename: string;
    id?: string;
    title?: string;
    duplicate?: boolean;
    error?: string;
  }> = [];

  const combine = form.get("combine") === "1" && buffers.length > 1;
  if (combine) {
    const allImages = buffers.every(
      (b) => detectFileType(b.buffer, b.name, b.type)?.kind === "image",
    );
    if (!allImages) {
      return jsonError("Only images can be combined into one document");
    }
    try {
      // Keep the first photo's capture time (EXIF is lost inside the PDF)
      const firstCaptured =
        capturedAt ??
        (enhance ? exifCaptured[0] : await readCapturedAt(buffers[0].buffer)) ??
        null;
      const pdf = await imagesToPdf(buffers.map((b) => b.buffer));
      const stamp = (firstCaptured ?? new Date())
        .toISOString()
        .slice(0, 16)
        .replace("T", " ");
      const { document, duplicate } = await ingestDocument({
        buffer: pdf,
        filename: `${source === "camera" ? "Scan" : "Images"} ${stamp}.pdf`,
        source,
        capturedAt: firstCaptured ?? new Date(),
        uploadedById: auth.user.id,
        visibility,
        // The pages are photos, never trust a text layer
        forceOcr: true,
      });
      results.push({
        filename: `${buffers.length} images`,
        ...shown(document),
        duplicate,
      });
    } catch (error) {
      results.push({
        filename: `${buffers.length} images`,
        error: error instanceof Error ? error.message : "Upload failed",
      });
    }
  } else {
    for (const [i, b] of buffers.entries()) {
      try {
        // Audio files become voice notes when transcription is configured
        const audio =
          !detectFileType(b.buffer, b.name, b.type) &&
          detectAudioType(b.buffer, b.name.split(".").pop()?.toLowerCase());
        const { document, duplicate } = audio
          ? await ingestVoiceNote({
              buffer: b.buffer,
              filename: b.name,
              mimeType: b.type,
              uploadedById: auth.user.id,
              recordedAt: capturedAt,
              visibility,
            })
          : await ingestDocument({
              buffer: b.buffer,
              filename: b.name,
              declaredMime: b.type,
              source,
              capturedAt:
                capturedAt ??
                exifCaptured[i] ??
                (source === "camera" ? new Date() : null),
              uploadedById: auth.user.id,
              visibility,
            });
        results.push({
          filename: b.name,
          ...shown(document),
          duplicate,
        });
      } catch (error) {
        results.push({
          filename: b.name,
          error:
            error instanceof UnsupportedFileError ||
            error instanceof TranscriptionNotConfiguredError
              ? error.message
              : `Upload failed: ${error instanceof Error ? error.message : error}`,
        });
      }
    }
  }

  const status = results.every((r) => r.error) ? 400 : 200;
  return NextResponse.json({ results }, { status });
}
