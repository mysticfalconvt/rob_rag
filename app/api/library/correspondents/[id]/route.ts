import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import prisma from "@/lib/prisma";

type Params = { params: Promise<{ id: string }> };

const schema = z.object({
  name: z.string().min(1).max(120).optional(),
  aliases: z.array(z.string().min(1).max(120)).max(30).optional(),
  /** Merge this correspondent into another one (moves documents, keeps aliases). */
  mergeInto: z.string().optional(),
});

/** PATCH /api/library/correspondents/[id] — rename, set aliases, or merge. */
export async function PATCH(req: NextRequest, { params }: Params) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.message);
  const body = parsed.data;

  const current = await prisma.correspondent.findUnique({ where: { id } });
  if (!current) return jsonError("Correspondent not found", 404);

  if (body.mergeInto) {
    if (body.mergeInto === id) return jsonError("Cannot merge into itself");
    const target = await prisma.correspondent.findUnique({
      where: { id: body.mergeInto },
    });
    if (!target) return jsonError("Merge target not found", 404);
    await prisma.$transaction([
      prisma.document.updateMany({
        where: { correspondentId: id },
        data: { correspondentId: target.id },
      }),
      prisma.correspondent.update({
        where: { id: target.id },
        data: {
          aliases: [
            ...new Set([...target.aliases, current.name, ...current.aliases]),
          ].filter((a) => a !== target.name),
        },
      }),
      prisma.correspondent.delete({ where: { id } }),
    ]);
    return NextResponse.json({ success: true, mergedInto: target.id });
  }

  try {
    const updated = await prisma.correspondent.update({
      where: { id },
      data: {
        ...(body.name ? { name: body.name.trim() } : {}),
        ...(body.aliases
          ? { aliases: [...new Set(body.aliases.map((a) => a.trim()))] }
          : {}),
      },
    });
    return NextResponse.json(updated);
  } catch {
    return jsonError("A correspondent with that name already exists", 409);
  }
}

/** DELETE /api/library/correspondents/[id] — documents keep no sender. */
export async function DELETE(req: NextRequest, { params }: Params) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  await prisma.correspondent.delete({ where: { id } }).catch(() => null);
  return NextResponse.json({ success: true });
}
