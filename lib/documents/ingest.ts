import { createHash } from "node:crypto";
import type { Document, Prisma } from "@prisma/client";
import { logActivity } from "../activity";
import { enqueueJob } from "../jobs/queue";
import prisma from "../prisma";
import { putObject, storageKeys } from "../storage";
import { PROCESS_JOB } from "./constants";
import { detectFileType, titleFromFilename } from "./fileTypes";
import { VISIBILITY_HOUSEHOLD, type Visibility } from "./visibility";

export { PROCESS_JOB };

export interface IngestInput {
  buffer: Buffer;
  filename: string;
  declaredMime?: string;
  source:
    | "upload"
    | "camera"
    | "paperless"
    | "legacy"
    | "email"
    | "folder"
    | "matrix"
    | "voice"
    | "web";
  sourceRef?: string;
  title?: string;
  capturedAt?: Date | null;
  importedAt?: Date;
  uploadedById?: string | null;
  /** "private": only the owner sees it. Default "household". */
  visibility?: Visibility;
  /** Owner (defaults to the uploader). */
  ownerUserId?: string | null;
  /** Always run vision OCR, ignoring PDF text layers. */
  forceOcr?: boolean;
  /** Bulk import: queue behind documents people add interactively. */
  background?: boolean;
  /** Extra fields set at creation (e.g. Paperless notes, ASN, custom fields). */
  extra?: Partial<
    Pick<Prisma.DocumentUncheckedCreateInput, "notes" | "asn" | "customFields">
  >;
  /** Accept audio files (voice notes; transcribed during processing). */
  allowAudio?: boolean;
  /** Hints passed to metadata extraction (e.g. values from Paperless). */
  hints?: Record<string, string | null | undefined>;
  /**
   * Old IndexedFile path this document replaces (legacy uploads, Paperless).
   * Its index rows are removed once the new document is processed, so the
   * content never drops out of search and never shows up twice.
   */
  legacyFilePath?: string;
}

export interface IngestResult {
  document: Document;
  duplicate: boolean;
}

export class UnsupportedFileError extends Error {}

/**
 * Store an original file and queue it for processing.
 * Content-addressed: the same bytes uploaded twice return the existing document.
 */
export async function ingestDocument(
  input: IngestInput,
): Promise<IngestResult> {
  const type = detectFileType(
    input.buffer,
    input.filename,
    input.declaredMime,
    { allowAudio: input.allowAudio },
  );
  if (!type) {
    throw new UnsupportedFileError(
      `Unsupported file type: ${input.filename || "unnamed file"}`,
    );
  }
  if (input.buffer.length === 0) {
    throw new UnsupportedFileError(`Empty file: ${input.filename}`);
  }

  const sha256 = createHash("sha256").update(input.buffer).digest("hex");
  const existing = await prisma.document.findUnique({ where: { sha256 } });
  if (existing) {
    // Remember the source reference so later imports find it (idempotent re-runs)
    if (input.sourceRef && !existing.sourceRef) {
      const updated = await prisma.document
        .update({
          where: { id: existing.id },
          data: { sourceRef: input.sourceRef },
        })
        .catch(() => existing);
      return { document: updated, duplicate: true };
    }
    return { document: existing, duplicate: true };
  }

  const storageKey = storageKeys.original(sha256, type.ext);
  await putObject(storageKey, input.buffer, type.mimeType);

  let document: Document;
  try {
    document = await prisma.document.create({
      data: {
        title: input.title?.trim() || titleFromFilename(input.filename),
        originalFilename: input.filename || null,
        mimeType: type.mimeType,
        sizeBytes: input.buffer.length,
        sha256,
        storageKey,
        source: input.source,
        sourceRef: input.sourceRef,
        capturedAt: input.capturedAt ?? null,
        importedAt: input.importedAt ?? new Date(),
        uploadedById: input.uploadedById ?? null,
        ownerUserId: input.ownerUserId ?? input.uploadedById ?? null,
        visibility: input.visibility ?? VISIBILITY_HOUSEHOLD,
        status: "pending",
        ...input.extra,
      },
    });
  } catch (error) {
    // Lost a race with an identical upload
    const raced = await prisma.document.findUnique({ where: { sha256 } });
    if (raced) return { document: raced, duplicate: true };
    throw error;
  }

  await logActivity({
    userId: input.uploadedById ?? null,
    action: "document.create",
    targetType: "document",
    targetId: document.id,
    summary: `Added "${document.title}" (${input.source})`,
    metadata: {
      source: input.source,
      sourceRef: input.sourceRef ?? null,
      visibility: document.visibility,
    },
  });

  await enqueueJob(
    PROCESS_JOB,
    {
      documentId: document.id,
      forceOcr: Boolean(input.forceOcr),
      hints: input.hints ?? null,
      legacyFilePath: input.legacyFilePath ?? null,
    },
    {
      dedupeKey: `${PROCESS_JOB}:${document.id}`,
      // Bulk imports wait their turn; things a person just added go first
      interactive: !input.background,
    },
  );
  return { document, duplicate: false };
}

/** Queue (re)processing of an existing document. */
export async function queueReprocess(
  documentId: string,
  options: { forceOcr?: boolean; metadataOnly?: boolean } = {},
) {
  await prisma.document.update({
    where: { id: documentId },
    data: { status: "pending", statusMessage: null },
  });
  return enqueueJob(
    PROCESS_JOB,
    {
      documentId,
      forceOcr: Boolean(options.forceOcr),
      metadataOnly: Boolean(options.metadataOnly),
    },
    {
      dedupeKey: `${PROCESS_JOB}:${documentId}`,
      interactive: true,
      replaceQueued: true,
    },
  );
}
