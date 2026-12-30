import type { Prisma } from "@prisma/client";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { setBillPaid } from "@/lib/documents/bills";
import { INDEX_JOB } from "@/lib/documents/constants";
import { todayIn } from "@/lib/documents/reminders";
import { enqueueJob } from "@/lib/jobs/queue";
import { visibleDocumentWhere } from "@/lib/documents/visibility";
import prisma from "@/lib/prisma";

type Params = { params: Promise<{ id: string }> };

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const bodySchema = z.object({
  /** true = paid (today, or `paidAt`), false = not paid */
  paid: z.boolean().optional(),
  paidAt: ymd.optional(),
  product: z.string().trim().max(200).nullable().optional(),
  warrantyUntil: ymd.nullable().optional(),
});

/**
 * POST /api/library/documents/[id]/fields
 * Body: { paid?: boolean, paidAt?: "YYYY-MM-DD", product?: string | null,
 *         warrantyUntil?: "YYYY-MM-DD" | null }
 * Merges into customFields (other keys are kept). Marking a bill paid also
 * closes its due-date reminder. Returns the new customFields.
 */
export async function POST(req: NextRequest, { params }: Params) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.message);
  const body = parsed.data;

  const doc = await prisma.document.findFirst({
    where: { AND: [{ id }, visibleDocumentWhere(auth.user.id)] },
    select: { status: true, customFields: true, fieldStatus: true },
  });
  if (!doc) return jsonError("Document not found", 404);

  let customFields = (doc.customFields ?? {}) as Record<string, unknown>;
  if (body.paid !== undefined) {
    customFields = await setBillPaid(
      id,
      body.paid ? (body.paidAt ?? todayIn()) : null,
      auth.user?.id ?? null,
    );
  }

  if (body.product !== undefined || body.warrantyUntil !== undefined) {
    const cf = { ...customFields };
    if (body.product !== undefined) {
      if (body.product) cf.product = body.product;
      else delete cf.product;
    }
    if (body.warrantyUntil !== undefined) {
      if (body.warrantyUntil) cf.warrantyUntil = body.warrantyUntil;
      else delete cf.warrantyUntil;
    }
    // Edited by hand: re-tagging must not overwrite custom fields
    const status = {
      ...((doc.fieldStatus as Record<string, string> | null) ?? {}),
      customFields: "confirmed",
    };
    await prisma.document.update({
      where: { id },
      data: {
        customFields: cf as Prisma.InputJsonValue,
        fieldStatus: status as Prisma.InputJsonValue,
      },
    });
    customFields = cf;
    if (doc.status === "ready") {
      await enqueueJob(
        INDEX_JOB,
        { documentId: id },
        { dedupeKey: `${INDEX_JOB}:${id}`, interactive: true },
      );
    }
  }

  return NextResponse.json({ customFields });
}
