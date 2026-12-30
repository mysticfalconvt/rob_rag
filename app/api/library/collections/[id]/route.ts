import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logActivity } from "@/lib/activity";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { serializeCollection } from "@/lib/documents/collectionStore";
import {
  collectionFilterSchema,
  normalizeFilter,
} from "@/lib/documents/collections";
import prisma from "@/lib/prisma";

type Params = { params: Promise<{ id: string }> };

const patchSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  filter: collectionFilterSchema.optional(),
});

/** PATCH /api/library/collections/[id]: rename and/or replace the filter. */
export async function PATCH(req: NextRequest, { params }: Params) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.message);
  try {
    const collection = await prisma.documentCollection.update({
      where: { id },
      data: {
        ...(parsed.data.name ? { name: parsed.data.name } : {}),
        ...(parsed.data.filter
          ? { filter: normalizeFilter(parsed.data.filter) }
          : {}),
      },
    });
    await logActivity({
      userId: auth.user.id,
      action: "collection.update",
      targetType: "collection",
      targetId: id,
      summary: `Updated collection "${collection.name}"`,
      metadata: { fields: Object.keys(parsed.data) },
      req,
    });
    return NextResponse.json(serializeCollection(collection));
  } catch {
    return jsonError("Collection not found", 404);
  }
}

/** DELETE /api/library/collections/[id] (documents are not touched). */
export async function DELETE(req: NextRequest, { params }: Params) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const removed = await prisma.documentCollection
    .delete({ where: { id } })
    .catch(() => null);
  if (removed) {
    await logActivity({
      userId: auth.user.id,
      action: "collection.delete",
      targetType: "collection",
      targetId: id,
      summary: `Deleted collection "${removed.name}"`,
      req,
    });
  }
  return NextResponse.json({ success: true });
}
