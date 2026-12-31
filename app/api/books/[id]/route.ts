import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse } from "@/lib/documents/api";
import prisma from "@/lib/prisma";

/**
 * PATCH /api/books/<GoodreadsBook id> { readBeforeDates: boolean } — mark a
 * book as read before its first recorded date (so that read is a re-read).
 * Allowed for admins and for the reader whose shelves these are.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;

  const body = await req.json().catch(() => null);
  if (typeof body?.readBeforeDates !== "boolean") {
    return NextResponse.json(
      { error: "readBeforeDates (boolean) is required" },
      { status: 400 },
    );
  }

  const book = await prisma.goodreadsBook.findUnique({
    where: { id },
    select: { user: { select: { person: { select: { userId: true } } } } },
  });
  if (!book) {
    return NextResponse.json({ error: "Book not found" }, { status: 404 });
  }
  const isOwner = book.user.person?.userId === auth.user.id;
  if (auth.user.role !== "admin" && !isOwner) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  await prisma.goodreadsBook.update({
    where: { id },
    data: { readBeforeDates: body.readBeforeDates },
  });
  return NextResponse.json({ ok: true });
}
