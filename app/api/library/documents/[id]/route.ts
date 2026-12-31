import type { Prisma } from "@prisma/client";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logActivity } from "@/lib/activity";
import {
  authOrResponse,
  documentListInclude,
  jsonError,
  serializeDocument,
} from "@/lib/documents/api";
import { INDEX_JOB } from "@/lib/documents/constants";
import { recordCorrespondentCorrection } from "@/lib/documents/learning";
import {
  canSeeDocument,
  VISIBILITY_HOUSEHOLD,
  VISIBILITY_PRIVATE,
  visibleDocumentWhere,
} from "@/lib/documents/visibility";
import { enqueueJob } from "@/lib/jobs/queue";
import prisma from "@/lib/prisma";
import { deleteObjects, deletePrefix, storageKeys } from "@/lib/storage";

type Params = { params: Promise<{ id: string }> };

/** GET /api/library/documents/[id] — full detail including page text. */
export async function GET(req: NextRequest, { params }: Params) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;

  const doc = await prisma.document.findFirst({
    // Someone else's private document is "not found", admins included
    where: { AND: [{ id }, visibleDocumentWhere(auth.user.id)] },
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
      duplicateOf: {
        select: { id: true, title: true, visibility: true, ownerUserId: true },
      },
      duplicates: {
        where: {
          AND: [
            { duplicateStatus: "suspected" },
            visibleDocumentWhere(auth.user.id),
          ],
        },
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

  const duplicateOf =
    doc.duplicateStatus === "suspected" &&
    doc.duplicateOf &&
    canSeeDocument(doc.duplicateOf, auth.user.id)
      ? { id: doc.duplicateOf.id, title: doc.duplicateOf.title }
      : null;
  const owner = doc.ownerUserId
    ? await prisma.authUser.findUnique({
        where: { id: doc.ownerUserId },
        select: { id: true, name: true },
      })
    : null;

  return NextResponse.json({
    ...serializeDocument(doc),
    ocrModel: doc.ocrModel,
    language: doc.language,
    uploadedBy: doc.uploadedBy,
    owner,
    // The owner decides; a document nobody owns can be claimed
    canChangeVisibility: !doc.ownerUserId || doc.ownerUserId === auth.user.id,
    duplicateOf,
    duplicates: doc.duplicates,
    straighten: doc.straighten,
    pagesStraightened: doc.pagesStraightened,
    pages: doc.pages.map((p) => ({
      pageNumber: p.pageNumber,
      text: p.text,
      width: p.width,
      height: p.height,
      ocrMethod: p.ocrMethod,
      // Versioned: page images are cached, and change when reprocessed
      imageUrl: p.imageKey
        ? `/api/library/documents/${id}/pages/${p.pageNumber}?v=${doc.processedAt?.getTime() ?? 0}`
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
  /** Owner only (or anyone, for a document nobody owns: they become the owner). */
  visibility: z.enum([VISIBILITY_HOUSEHOLD, VISIBILITY_PRIVATE]).optional(),
  /** Hand the document to another account: its owner, or an admin for a household document. */
  ownerUserId: z.string().min(1).optional(),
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

  const doc = await prisma.document.findFirst({
    where: { AND: [{ id }, visibleDocumentWhere(auth.user.id)] },
  });
  if (!doc) return jsonError("Document not found", 404);

  const isOwner = doc.ownerUserId === auth.user.id;
  if (body.visibility !== undefined && body.visibility !== doc.visibility) {
    if (doc.ownerUserId && !isOwner) {
      return jsonError("Only the document's owner can change who sees it", 403);
    }
  }
  if (body.ownerUserId !== undefined && body.ownerUserId !== doc.ownerUserId) {
    const allowed =
      isOwner ||
      !doc.ownerUserId ||
      (auth.user.role === "admin" && doc.visibility === VISIBILITY_HOUSEHOLD);
    if (!allowed)
      return jsonError("Only the owner can hand this document over", 403);
    const target = await prisma.authUser.findFirst({
      where: { id: body.ownerUserId, isActive: true },
      select: { id: true },
    });
    if (!target) return jsonError("Unknown user");
  }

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
  const visibilityChanged =
    body.visibility !== undefined && body.visibility !== doc.visibility;
  if (visibilityChanged) {
    data.visibility = body.visibility;
    // Claiming a document nobody owns
    if (!doc.ownerUserId) data.ownerUserId = auth.user.id;
  }
  if (body.ownerUserId !== undefined && body.ownerUserId !== doc.ownerUserId) {
    data.ownerUserId = body.ownerUserId;
  }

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

  const editedFields = Object.keys(body).filter(
    (k) =>
      !["reviewed", "visibility", "ownerUserId"].includes(k) &&
      body[k as keyof typeof body] !== undefined,
  );
  if (editedFields.length) {
    await logActivity({
      userId: auth.user.id,
      action: "document.edit",
      targetType: "document",
      targetId: id,
      summary: `Edited ${editedFields.join(", ")} of "${doc.title}"`,
      metadata: { fields: editedFields },
      req,
    });
  }
  if (body.reviewed) {
    await logActivity({
      userId: auth.user.id,
      action: "document.review",
      targetType: "document",
      targetId: id,
      summary: `Marked "${doc.title}" as reviewed`,
      req,
    });
  }
  if (visibilityChanged) {
    await logActivity({
      userId: auth.user.id,
      action: "document.visibility",
      targetType: "document",
      targetId: id,
      summary:
        body.visibility === VISIBILITY_PRIVATE
          ? `Made "${doc.title}" private`
          : `Shared "${doc.title}" with the household`,
      metadata: { from: doc.visibility, to: body.visibility },
      req,
    });
  }
  if (
    data.ownerUserId &&
    data.ownerUserId !== doc.ownerUserId &&
    !visibilityChanged
  ) {
    await logActivity({
      userId: auth.user.id,
      action: "document.edit",
      targetType: "document",
      targetId: id,
      summary: `Changed the owner of "${doc.title}"`,
      metadata: {
        fields: ["owner"],
        from: doc.ownerUserId,
        to: data.ownerUserId,
      },
      req,
    });
  }

  // Only a metadata edit changes the search chunks (visibility is checked
  // at query time against the Document row)
  const reindex = editedFields.length > 0 || body.reviewed;
  // Search chunks embed the metadata header, so refresh them
  if (doc.status === "ready" && reindex) {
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

  const doc = await prisma.document.findFirst({
    where: { AND: [{ id }, visibleDocumentWhere(auth.user.id)] },
  });
  if (!doc) return jsonError("Document not found", 404);

  // Copies flagged against this document are no longer in question once it
  // is gone (the link itself is cleared by onDelete: SetNull)
  await prisma.document.updateMany({
    where: { duplicateOfId: id, duplicateStatus: "suspected" },
    data: { duplicateStatus: null, duplicateScore: null },
  });
  await prisma.document.delete({ where: { id } }); // cascades pages, chunks, links
  // Remember the import source, so the next Paperless sync doesn't bring it back
  if (doc.sourceRef) {
    await prisma.deletedImport
      .upsert({
        where: { sourceRef: doc.sourceRef },
        update: {
          title: doc.title,
          deletedById: auth.user.id,
          deletedAt: new Date(),
        },
        create: {
          sourceRef: doc.sourceRef,
          title: doc.title,
          deletedById: auth.user.id,
        },
      })
      .catch((error) =>
        console.error(`[Documents] Could not record deleted import:`, error),
      );
  }
  await logActivity({
    userId: auth.user.id,
    action: "document.delete",
    targetType: "document",
    targetId: id,
    summary: `Deleted "${doc.title}"`,
    metadata: {
      source: doc.source,
      sourceRef: doc.sourceRef,
      visibility: doc.visibility,
    },
    req,
  });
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
