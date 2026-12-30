import { type NextRequest, NextResponse } from "next/server";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { requireAdmin, requireAuth } from "../session";

export type Session = Awaited<ReturnType<typeof requireAuth>>;

/** requireAuth for route handlers: returns the session or a 401 response. */
export async function authOrResponse(
  req: NextRequest,
  options: { admin?: boolean } = {},
): Promise<Session | NextResponse> {
  try {
    return options.admin ? await requireAdmin(req) : await requireAuth(req);
  } catch (error) {
    const forbidden =
      error instanceof Error && error.message.startsWith("Forbidden");
    return NextResponse.json(
      { error: forbidden ? "Forbidden" : "Unauthorized" },
      { status: forbidden ? 403 : 401 },
    );
  }
}

export function jsonError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

/**
 * Combine several photos (e.g. pages captured with the phone camera) into a
 * single multi-page PDF. Images are auto-rotated and re-encoded as JPEG.
 */
export async function imagesToPdf(images: Buffer[]): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  for (const img of images) {
    const { data, info } = await sharp(img, { failOn: "none" })
      .rotate()
      .flatten({ background: "#ffffff" })
      .resize({
        width: 3000,
        height: 3000,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    const embedded = await pdf.embedJpg(data);
    // Size pages as if scanned at 200 DPI so viewers show a sensible size
    const page = pdf.addPage([
      (info.width / 200) * 72,
      (info.height / 200) * 72,
    ]);
    page.drawImage(embedded, {
      x: 0,
      y: 0,
      width: page.getWidth(),
      height: page.getHeight(),
    });
  }
  return Buffer.from(await pdf.save());
}

export const documentListInclude = {
  documentType: { select: { id: true, name: true } },
  correspondent: { select: { id: true, name: true } },
  people: {
    select: { status: true, person: { select: { id: true, name: true } } },
  },
  tags: {
    select: {
      status: true,
      tag: { select: { id: true, name: true, status: true, color: true } },
    },
  },
} as const;

/** Shape a document row for the API (no full text). */
export function serializeDocument(doc: any) {
  return {
    id: doc.id,
    title: doc.title,
    originalFilename: doc.originalFilename,
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes,
    pageCount: doc.pageCount,
    status: doc.status,
    statusMessage: doc.statusMessage,
    source: doc.source,
    sourceRef: doc.sourceRef,
    documentDate: doc.documentDate
      ? doc.documentDate.toISOString().slice(0, 10)
      : null,
    dateConfidence: doc.dateConfidence,
    capturedAt: doc.capturedAt,
    importedAt: doc.importedAt,
    processedAt: doc.processedAt,
    summary: doc.summary,
    // Start of the text, for a page-style preview when there is no thumbnail
    excerpt:
      !doc.thumbnailKey && typeof doc.content === "string"
        ? doc.content.slice(0, 700)
        : null,
    notes: doc.notes,
    asn: doc.asn,
    customFields: doc.customFields,
    fieldStatus: doc.fieldStatus,
    needsReview: doc.needsReview,
    visibility: doc.visibility ?? "household",
    ownerUserId: doc.ownerUserId ?? null,
    duplicateOfId: doc.duplicateOfId ?? null,
    duplicateStatus: doc.duplicateStatus ?? null,
    ocrMethod: doc.ocrMethod,
    documentType: doc.documentType ?? null,
    correspondent: doc.correspondent ?? null,
    people: (doc.people ?? []).map((p: any) => ({
      ...p.person,
      status: p.status,
    })),
    tags: (doc.tags ?? []).map((t: any) => ({
      ...t.tag,
      assignment: t.status,
    })),
    thumbnailUrl: doc.thumbnailKey
      ? `/api/library/documents/${doc.id}/thumbnail?v=${doc.processedAt ? new Date(doc.processedAt).getTime() : 0}`
      : null,
    fileUrl: `/api/library/documents/${doc.id}/file`,
  };
}
