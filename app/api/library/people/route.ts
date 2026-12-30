import { type NextRequest, NextResponse } from "next/server";
import { logActivity } from "@/lib/activity";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { personSchema } from "@/lib/documents/schemas";
import { visibleDocumentWhere } from "@/lib/documents/visibility";
import prisma from "@/lib/prisma";

/** GET /api/library/people — household members (with or without a login). */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const people = await prisma.person.findMany({
    orderBy: { name: "asc" },
    include: {
      user: { select: { id: true, name: true, email: true } },
      _count: {
        select: {
          documents: {
            where: { document: visibleDocumentWhere(auth.user.id) },
          },
        },
      },
    },
  });
  return NextResponse.json(
    people.map(({ _count, ...p }) => ({
      ...p,
      documentCount: _count.documents,
    })),
  );
}

/** POST /api/library/people */
export async function POST(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const parsed = personSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.message);
  // Only admins decide which account is which person ("me" on every page)
  if (parsed.data.userId !== undefined && auth.user.role !== "admin") {
    return jsonError("Only admins can link accounts to people", 403);
  }
  const { aliases, ...rest } = parsed.data;
  try {
    const person = await prisma.person.create({
      data: {
        ...rest,
        aliases: [...new Set((aliases ?? []).map((a) => a.trim()))],
      },
    });
    await logActivity({
      userId: auth.user.id,
      action: person.userId ? "person.link" : "person.create",
      targetType: "person",
      targetId: person.id,
      summary: `Added ${person.name} to the household${person.userId ? " (linked to an account)" : ""}`,
      req,
    });
    return NextResponse.json(person);
  } catch {
    return jsonError("That account is already linked to another person", 409);
  }
}
