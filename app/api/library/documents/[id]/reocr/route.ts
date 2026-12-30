import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { REOCR_PAGES_JOB } from "@/lib/documents/constants";
import { visibleDocumentWhere } from "@/lib/documents/visibility";
import { enqueueJob } from "@/lib/jobs/queue";
import prisma from "@/lib/prisma";

const bodySchema = z.object({
  pages: z.array(z.number().int().min(1)).min(1).max(500),
  note: z.string().max(500).nullable().optional(),
  reextractMetadata: z.boolean().optional(),
});

/**
 * POST /api/library/documents/[id]/reocr
 * Body: { pages: number[], note?: string, reextractMetadata?: boolean }
 * Re-OCRs the given pages with the vision model at a higher resolution,
 * ignoring the PDF text layer, then re-indexes (and optionally re-tags).
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.message);

  const doc = await prisma.document.findFirst({
    where: { AND: [{ id }, visibleDocumentWhere(auth.user.id)] },
    select: { id: true, status: true, mimeType: true },
  });
  if (!doc) return jsonError("Document not found", 404);
  if (
    doc.mimeType !== "application/pdf" &&
    !doc.mimeType.startsWith("image/")
  ) {
    return jsonError("Only PDFs and images can be re-OCRed");
  }
  const busy = await prisma.job.findFirst({
    where: {
      dedupeKey: { startsWith: "document." },
      payload: { path: ["documentId"], equals: id },
      status: { in: ["queued", "running"] },
      type: { not: "document.index" },
    },
    select: { id: true },
  });
  if (busy) return jsonError("This document is already being processed", 409);

  await prisma.document.update({
    where: { id },
    data: { status: "pending", statusMessage: null },
  });
  const job = await enqueueJob(
    REOCR_PAGES_JOB,
    {
      documentId: id,
      pages: parsed.data.pages,
      note: parsed.data.note?.trim() || null,
      reextractMetadata: Boolean(parsed.data.reextractMetadata),
    },
    { dedupeKey: `${REOCR_PAGES_JOB}:${id}`, interactive: true },
  );
  return NextResponse.json({ success: true, jobId: job.id });
}
