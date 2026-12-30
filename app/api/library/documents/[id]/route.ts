import type { Prisma } from "@prisma/client";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  authOrResponse,
  documentListInclude,
  jsonError,
  serializeDocument,
} from "@/lib/documents/api";
import { INDEX_JOB } from "@/lib/documents/constants";
import { recordCorrespondentCorrection } from "@/lib/documents/learning";
import { enqueueJob } from "@/lib/jobs/queue";
import prisma from "@/lib/prisma";
import { deleteObjects, deletePrefix, storageKeys } from "@/lib/storage";

type Params = { params: Promise<{ id: string }> };

/** GET /api/library/documents/[id] — full detail including page text. */
export async function GET(req: NextRequest, { params }: Params) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;

  const doc = await prisma.document.findUnique({
    where: { id },
    include: {
      ...documentListInclude,
      pages: {
        orderBy: { pageNumber: "asc" },
        select: {
          pageNumber: true,
          text: true,
          imageKey: true,
          width: true,
          height: true,
          ocrMethod: true,
        },
      },
      uploadedBy: { select: { id: true, name: true } },
      duplicateOf: { select: { id: true, title: true } },
      duplicates: {
        where: { duplicateStatus: "suspected" },
        select: { id: true, title: true },
      },
    },
  });
  if (!doc) return jsonError("Document not found", 404);

  const job = await prisma.job.findFirst({
    where: {
      dedupeKey: { startsWith: "document." },
      payload: { path: ["documentId"], equals: id },
      status: { in: ["queued", "running", "failed"] },
    },
    orderBy: { createdAt: "desc" },
    select: { status: true, progress: true, lastError: true, attempts: true },
  });

  return NextResponse.json({
    ...serializeDocument(doc),
    ocrModel: doc.ocrModel,
    language: doc.language,
    uploadedBy: doc.uploadedBy,
    duplicateOf: doc.duplicateStatus === "suspected" ? doc.duplicateOf : null,
    duplicates: doc.duplicates,
    pages: doc.pages.map((p) => ({
      pageNumber: p.pageNumber,
      text: p.text,
      width: p.width,
      height: p.height,
      ocrMethod: p.ocrMethod,
      imageUrl: p.imageKey
        ? `/api/library/documents/${id}/pages/${p.pageNumber}`
        : null,
    })),
    job,
  });
}

const patchSchema = z.object({
  title: z.string().min(1).max(300).optional(),
  documentTypeId: z.string().nullable().optional(),
  documentTypeName: z.string().min(1).max(60).optional(),
  correspondentId: z.string().nullable().optional(),
  correspondentName: z.string().min(1).max(120).optional(),
  documentDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  personIds: z.array(z.string()).optional(),
  tagIds: z.array(z.string()).optional(),
  summary: z.string().max(4000).nullable().optional(),
  notes: z.string().max(20000).nullable().optional(),
  customFields: z.record(z.string(), z.unknown()).nullable().optional(),
  /** "Not a duplicate": stop flagging it against duplicateOf. */
  notDuplicate: z.boolean().optional(),
  /** Mark the document as reviewed (accepts all remaining suggestions). */
  reviewed: z.boolean().optional(),
});

/**
 * PATCH /api/library/documents/[id]
 * Edited fields become "confirmed" and are never overwritten by re-tagging.
 * `reviewed: true` confirms everything that is still a suggestion.
 */
export async function PATCH(req: NextRequest, { params }: Params) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.message);
  const body = parsed.data;

  const doc = await prisma.document.findUnique({ where: { id } });
  if (!doc) return jsonError("Document not found", 404);

  const status: Record<string, string> = {
    ...((doc.fieldStatus as Record<string, string> | null) ?? {}),
  };
  const data: Prisma.DocumentUncheckedUpdateInput = {};
  const ops: Prisma.PrismaPromise<unknown>[] = [];

  if (body.title !== undefined) {
    data.title = body.title.trim();
    status.title = "confirmed";
  }
  if (body.documentTypeName !== undefined) {
    const name = body.documentTypeName.trim().toLowerCase();
    const type = await prisma.documentType.upsert({
      where: { name },
      update: {},
      create: { name },
    });
    data.documentTypeId = type.id;
    status.documentType = "confirmed";
  } else if (body.documentTypeId !== undefined) {
    data.documentTypeId = body.documentTypeId;
    status.documentType = "confirmed";
  }
  if (body.correspondentName !== undefined) {
    const name = body.correspondentName.trim();
    const c = await prisma.correspondent.upsert({
      where: { name },
      update: {},
      create: { name },
    });
    data.correspondentId = c.id;
    status.correspondent = "confirmed";
  } else if (body.correspondentId !== undefined) {
    data.correspondentId = body.correspondentId;
    status.correspondent = "confirmed";
  }
  if (body.documentDate !== undefined) {
    data.documentDate = body.documentDate
      ? new Date(`${body.documentDate}T00:00:00Z`)
      : null;
    data.dateConfidence = body.documentDate ? "high" : null;
    status.documentDate = "confirmed";
  }
  if (body.summary !== undefined) {
    data.summary = body.summary;
    status.summary = "confirmed";
  }
  if (body.notes !== undefined) data.notes = body.notes;
  if (body.customFields !== undefined) {
    data.customFields = (body.customFields ?? undefined) as
      | Prisma.InputJsonValue
      | undefined;
    status.customFields = "confirmed";
  }
  if (body.personIds !== undefined) {
    ops.push(
      prisma.documentPerson.deleteMany({ where: { documentId: id } }),
      prisma.documentPerson.createMany({
        data: body.personIds.map((personId) => ({
          documentId: id,
          personId,
          status: "confirmed",
        })),
        skipDuplicates: true,
      }),
    );
    status.people = "confirmed";
  }
  if (body.tagIds !== undefined) {
    ops.push(
      prisma.documentTagAssignment.deleteMany({ where: { documentId: id } }),
      prisma.documentTagAssignment.createMany({
        data: body.tagIds.map((tagId) => ({
          documentId: id,
          tagId,
          status: "confirmed",
        })),
        skipDuplicates: true,
      }),
    );
    status.tags = "confirmed";
  }
  if (body.notDuplicate && doc.duplicateStatus === "suspected") {
    data.duplicateStatus = "dismissed";
  }
  if (body.reviewed) {
    for (const key of Object.keys(status)) status[key] = "confirmed";
    data.needsReview = false;
    ops.push(
      prisma.documentPerson.updateMany({
        where: { documentId: id },
        data: { status: "confirmed" },
      }),
      prisma.documentTagAssignment.updateMany({
        where: { documentId: id },
        data: { status: "confirmed" },
      }),
    );
  }
  data.fieldStatus = status as Prisma.InputJsonValue;

  // Learn from a corrected AI sender: "the tagger said X, it is Y"
  const priorStatus = (doc.fieldStatus as Record<string, string> | null) ?? {};
  const newCorrespondentId =
    typeof data.correspondentId === "string" ? data.correspondentId : null;
  const correctedFrom =
    newCorrespondentId &&
    doc.correspondentId &&
    doc.correspondentId !== newCorrespondentId &&
    priorStatus.correspondent !== "confirmed"
      ? await prisma.correspondent.findUnique({
          where: { id: doc.correspondentId },
          select: { name: true },
        })
      : null;

  await prisma.$transaction([
    prisma.document.update({ where: { id }, data }),
    ...ops,
  ]);

  if (correctedFrom && newCorrespondentId) {
    await recordCorrespondentCorrection(
      correctedFrom.name,
      newCorrespondentId,
    ).catch((error) =>
      console.warn("[Documents] Could not record correction:", error),
    );
  }

  // Search chunks embed the metadata header, so refresh them
  if (doc.status === "ready") {
    await enqueueJob(
      INDEX_JOB,
      { documentId: id },
      { dedupeKey: `${INDEX_JOB}:${id}`, interactive: true },
    );
  }

  const updated = await prisma.document.findUniqueOrThrow({
    where: { id },
    include: documentListInclude,
  });
  return NextResponse.json(serializeDocument(updated));
}

/** DELETE /api/library/documents/[id] — removes the record and its files. */
export async function DELETE(req: NextRequest, { params }: Params) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;

  const doc = await prisma.document.findUnique({ where: { id } });
  if (!doc) return jsonError("Document not found", 404);

  await prisma.document.delete({ where: { id } }); // cascades pages, chunks, links
  try {
    await deleteObjects(
      [doc.storageKey, doc.thumbnailKey ?? ""].filter(Boolean),
    );
    await deletePrefix(storageKeys.pagesPrefix(id));
  } catch (error) {
    console.error(
      `[Documents] Deleted ${id} but could not remove files:`,
      error,
    );
  }
  return NextResponse.json({ success: true });
}
