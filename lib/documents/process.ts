import { getActiveConfig } from "../config";
import type { JobContext } from "../jobs/queue";
import prisma from "../prisma";
import {
  deletePrefix,
  getObjectBuffer,
  putObject,
  storageKeys,
} from "../storage";
import { checkForDuplicate } from "./duplicates";
import { shouldStraighten } from "./enhance";
import { extractDocument, makeThumbnail } from "./extract";
import { detectFileType } from "./fileTypes";
import { indexDocument } from "./indexing";
import { applyLearnedProfile } from "./learning";
import { extractAndApplyMetadata } from "./metadata";

export interface ProcessPayload {
  documentId: string;
  forceOcr?: boolean;
  /** Skip OCR; re-run metadata extraction and indexing on the stored text. */
  metadataOnly?: boolean;
  hints?: Record<string, string | null | undefined> | null;
  /** Old IndexedFile path to remove after success (see IngestInput). */
  legacyFilePath?: string | null;
}

/**
 * Job handler: OCR/extract → page images and thumbnail → metadata → index.
 * Metadata failures do not fail the document (the text is still searchable);
 * they are recorded in statusMessage and can be re-run.
 */
export async function processDocument(
  payload: ProcessPayload,
  ctx: JobContext,
) {
  const doc = await prisma.document.findUnique({
    where: { id: payload.documentId },
  });
  if (!doc) return { skipped: "document deleted" };

  await prisma.document.update({
    where: { id: doc.id },
    data: { status: "processing", statusMessage: null },
  });

  try {
    const settings = await prisma.settings.findFirst({
      select: {
        visionModel: true,
        ocrImageMaxEdge: true,
        ocrAlwaysVision: true,
      },
    });
    const visionModel = settings?.visionModel || null;
    const maxEdge = Math.min(
      Math.max(settings?.ocrImageMaxEdge ?? 2000, 768),
      4096,
    );
    let firstPageImage: Buffer | undefined;
    let text = doc.content ?? "";
    let pageCount = doc.pageCount ?? 0;
    let ocrMethod = doc.ocrMethod;

    if (!payload.metadataOnly || !doc.content) {
      const original = await getObjectBuffer(doc.storageKey);
      const type = detectFileType(
        original,
        doc.originalFilename ?? undefined,
        doc.mimeType,
        // Stored originals already passed ingest (voice notes are audio)
        { allowAudio: doc.mimeType.startsWith("audio/") },
      );
      if (!type)
        throw new Error(`Unsupported stored file type: ${doc.mimeType}`);

      const result = await extractDocument(original, {
        kind: type.kind,
        straighten:
          type.kind === "image" &&
          (await shouldStraighten(doc.straighten, doc.source, original)),
        maxEdge,
        forceOcr: Boolean(payload.forceOcr || settings?.ocrAlwaysVision),
        visionModel,
        onProgress: (f) => ctx.setProgress(f * 100),
      });

      await deletePrefix(storageKeys.pagesPrefix(doc.id));
      const pageRows = [];
      for (const page of result.pages) {
        let imageKey: string | null = null;
        if (page.image) {
          imageKey = storageKeys.page(doc.id, page.pageNumber);
          await putObject(imageKey, page.image, "image/jpeg");
        }
        pageRows.push({
          documentId: doc.id,
          pageNumber: page.pageNumber,
          text: page.text,
          imageKey,
          width: page.width ?? null,
          height: page.height ?? null,
          ocrMethod: page.method,
        });
      }

      firstPageImage = result.pages[0]?.image;
      let thumbnailKey: string | null = null;
      if (firstPageImage) {
        thumbnailKey = storageKeys.thumbnail(doc.id);
        await putObject(
          thumbnailKey,
          await makeThumbnail(firstPageImage),
          "image/jpeg",
        );
      }

      text = result.pages
        .map((p) => p.text)
        .filter(Boolean)
        .join("\n\n");
      pageCount = result.pages.length;
      ocrMethod = result.ocrMethod;
      const usedVision = result.pages.some((p) => p.method === "vision");

      await prisma.$transaction([
        prisma.documentPage.deleteMany({ where: { documentId: doc.id } }),
        prisma.documentPage.createMany({ data: pageRows }),
        prisma.document.update({
          where: { id: doc.id },
          data: {
            content: text,
            pageCount,
            ocrMethod,
            ocrModel: usedVision ? visionModel : null,
            thumbnailKey,
            capturedAt: doc.capturedAt ?? result.capturedAt ?? null,
            pagesStraightened: Boolean(result.straightened),
          },
        }),
      ]);
    } else {
      const page1 = await prisma.documentPage.findUnique({
        where: { documentId_pageNumber: { documentId: doc.id, pageNumber: 1 } },
      });
      if (page1?.imageKey) {
        firstPageImage = await getObjectBuffer(page1.imageKey).catch(
          () => undefined,
        );
      }
    }
    await ctx.setProgress(85);

    let statusMessage: string | null = null;
    const metadataModel =
      visionModel || (await getActiveConfig()).CHAT_MODEL_NAME;
    try {
      const fresh = await prisma.document.findUniqueOrThrow({
        where: { id: doc.id },
        select: { originalFilename: true, capturedAt: true },
      });
      const extraction = await extractAndApplyMetadata({
        documentId: doc.id,
        text,
        // A text-only chat model cannot take the image
        firstPageImage: visionModel ? firstPageImage : undefined,
        model: metadataModel,
        filename: fresh.originalFilename,
        capturedAt: fresh.capturedAt,
        hints: payload.hints,
      });
      // Past corrections and confirmed documents from the same sender refine
      // the still-suggested fields (see learning.ts)
      try {
        await applyLearnedProfile(doc.id, {
          proposedCorrespondent: extraction.correspondent,
        });
      } catch (error) {
        console.warn(`[Documents] ${doc.id}: learned profile failed:`, error);
      }
    } catch (error) {
      statusMessage =
        `Metadata extraction failed: ${error instanceof Error ? error.message : String(error)}`.slice(
          0,
          1000,
        );
      console.error(`[Documents] ${doc.id}: ${statusMessage}`);
    }
    await ctx.setProgress(92);

    try {
      await checkForDuplicate(doc.id);
    } catch (error) {
      console.warn(`[Documents] ${doc.id}: duplicate check failed:`, error);
    }

    const chunks = await indexDocument(doc.id);

    if (payload.legacyFilePath) {
      await removeLegacyIndex(payload.legacyFilePath);
    }

    await prisma.document.update({
      where: { id: doc.id },
      data: {
        status: "ready",
        statusMessage,
        processedAt: new Date(),
      },
    });
    return {
      pageCount,
      chunks,
      ocrMethod,
      metadata: statusMessage ? "failed" : "ok",
    };
  } catch (error) {
    await prisma.document
      .update({
        where: { id: doc.id },
        data: {
          status: "error",
          statusMessage: (error instanceof Error
            ? error.message
            : String(error)
          ).slice(0, 1000),
        },
      })
      .catch(() => {});
    throw error;
  }
}

/** Remove an old IndexedFile entry and its chunks (replaced by a Document). */
export async function removeLegacyIndex(filePath: string): Promise<void> {
  await prisma.$transaction([
    prisma.documentChunk.deleteMany({ where: { filePath } }),
    prisma.indexedFile.deleteMany({ where: { filePath } }),
  ]);
}
