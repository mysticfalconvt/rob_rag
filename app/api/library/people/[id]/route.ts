import { type NextRequest, NextResponse } from "next/server";
import { logActivity } from "@/lib/activity";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { personSchema } from "@/lib/documents/schemas";
import prisma from "@/lib/prisma";

type Params = { params: Promise<{ id: string }> };

/** PATCH /api/library/people/[id] */
export async function PATCH(req: NextRequest, { params }: Params) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const parsed = personSchema
    .partial()
    .safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.message);
  // Only admins decide which account is which person ("me" on every page)
  if (parsed.data.userId !== undefined && auth.user.role !== "admin") {
    return jsonError("Only admins can link accounts to people", 403);
  }
  const { aliases, ...rest } = parsed.data;
  try {
    const person = await prisma.person.update({
      where: { id },
      data: {
        ...rest,
        ...(aliases
          ? { aliases: [...new Set(aliases.map((a) => a.trim()))] }
          : {}),
      },
    });
    const linkChanged = parsed.data.userId !== undefined;
    await logActivity({
      userId: auth.user.id,
      action: linkChanged ? "person.link" : "person.update",
      targetType: "person",
      targetId: id,
      summary: linkChanged
        ? person.userId
          ? `Linked ${person.name} to an account`
          : `Unlinked ${person.name} from their account`
        : `Updated ${person.name} (${Object.keys(parsed.data).join(", ")})`,
      metadata: {
        fields: Object.keys(parsed.data),
        ...(linkChanged ? { linkedUserId: person.userId } : {}),
      },
      req,
    });
    return NextResponse.json(person);
  } catch {
    return jsonError("Could not update person", 400);
  }
}

/** DELETE /api/library/people/[id] — unlinks them from documents. */
export async function DELETE(req: NextRequest, { params }: Params) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const removed = await prisma.person
    .delete({ where: { id } })
    .catch(() => null);
  if (removed) {
    await logActivity({
      userId: auth.user.id,
      action: "person.delete",
      targetType: "person",
      targetId: id,
      summary: `Removed ${removed.name} from the household`,
      req,
    });
  }
  return NextResponse.json({ success: true });
}
