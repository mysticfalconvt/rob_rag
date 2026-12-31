import type { JobContext } from "../jobs/queue";
import prisma from "../prisma";
import { getObjectBuffer } from "../storage";
import { ocrPageImage, renderPageImage } from "./extract";
import { detectFileType } from "./fileTypes";
import { indexDocument } from "./indexing";
import { processDocument } from "./process";

export interface ReocrPayload {
  documentId: string;
  /** 1-based page numbers to re-OCR. */
  pages: number[];
  /** Guidance for the vision model, e.g. "names are Boskind". */
  note?: string | null;
  /** Re-run metadata extraction on the new text (confirmed fields are kept). */
  reextractMetadata?: boolean;
}

/** Re-OCR renders at 300 DPI with a larger long edge than normal pages. */
const REOCR_DPI = 300;
const REOCR_MIN_EDGE = 2800;
const MAX_EDGE = 4096;

/**
 * Job handler: re-run vision OCR on selected pages at a higher resolution,
 * ignoring any PDF text layer, then rebuild the document text and re-index
 * (optionally re-running metadata extraction first). A failure leaves the
 * old text in place and reports the error on the document.
 */
export async function reocrPages(payload: ReocrPayload, ctx: JobContext) {
  const doc = await prisma.document.findUnique({
    where: { id: payload.documentId },
    include: { pages: { orderBy: { pageNumber: "asc" } } },
  });
  if (!doc) return { skipped: "document deleted" };
  const wanted = [...new Set(payload.pages)]
    .filter((n) => doc.pages.some((p) => p.pageNumber === n))
    .sort((a, b) => a - b);
  if (wanted.length === 0) return { skipped: "no such pages" };

  await prisma.document.update({
    where: { id: doc.id },
    data: { status: "processing", statusMessage: null },
  });

  try {
    const settings = await prisma.settings.findFirst({
      select: { visionModel: true, ocrImageMaxEdge: true },
    });
    const visionModel = settings?.visionModel;
    if (!visionModel) {
      throw new Error("No vision model is configured (Config → Vision model)");
    }
    const maxEdge = Math.min(
      Math.max(
        Math.round((settings?.ocrImageMaxEdge ?? 2000) * 1.5),
        REOCR_MIN_EDGE,
      ),
      MAX_EDGE,
    );
    const original = await getObjectBuffer(doc.storageKey);
    const type = detectFileType(
      original,
      doc.originalFilename ?? undefined,
      doc.mimeType,
    );
    if (!type || (type.kind !== "pdf" && type.kind !== "image")) {
      throw new Error("Only PDFs and images can be re-OCRed");
    }

    const newText = new Map<number, string>();
    for (const [i, n] of wanted.entries()) {
      const { jpeg } = await renderPageImage(original, type.kind, n, {
        maxEdge,
        dpi: REOCR_DPI,
        // Read the same straightened page the page image shows
        straighten: doc.pagesStraightened,
      });
      newText.set(n, await ocrPageImage(jpeg, visionModel, payload.note));
      await ctx.setProgress(((i + 1) / wanted.length) * 80);
    }

    const pages = doc.pages.map((p) => ({
      ...p,
      text: newText.get(p.pageNumber) ?? p.text,
      ocrMethod: newText.has(p.pageNumber) ? "vision" : p.ocrMethod,
    }));
    const content = pages
      .map((p) => p.text)
      .filter(Boolean)
      .join("\n\n");
    const methods = new Set(pages.map((p) => p.ocrMethod ?? "vision"));
    const ocrMethod = methods.size > 1 ? "mixed" : [...methods][0];

    await prisma.$transaction([
      ...wanted.map((n) =>
        prisma.documentPage.update({
          where: {
            documentId_pageNumber: { documentId: doc.id, pageNumber: n },
          },
          data: { text: newText.get(n) ?? "", ocrMethod: "vision" },
        }),
      ),
      prisma.document.update({
        where: { id: doc.id },
        data: { content, ocrMethod, ocrModel: visionModel },
      }),
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Documents] ${doc.id}: re-OCR failed:`, message);
    await prisma.document.update({
      where: { id: doc.id },
      data: {
        status: doc.status === "error" ? "error" : "ready",
        statusMessage: `Re-OCR failed: ${message}`.slice(0, 1000),
      },
    });
    return { error: message };
  }

  if (payload.reextractMetadata) {
    // Metadata, learned profile, duplicate check and indexing on the new text
    const result = await processDocument(
      { documentId: doc.id, metadataOnly: true },
      ctx,
    );
    return { pages: wanted, ...result };
  }

  const chunks = await indexDocument(doc.id);
  await prisma.document.update({
    where: { id: doc.id },
    data: { status: "ready", statusMessage: null, processedAt: new Date() },
  });
  return { pages: wanted, chunks };
}
