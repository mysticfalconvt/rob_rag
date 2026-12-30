import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { visibleDocumentWhere } from "@/lib/documents/visibility";
import prisma from "@/lib/prisma";

/**
 * GET /api/library/documents/[id]/history: the document's activity-log
 * entries, newest first, for anyone who can see the document.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;

  const doc = await prisma.document.findFirst({
    where: { AND: [{ id }, visibleDocumentWhere(auth.user.id)] },
    select: { id: true },
  });
  if (!doc) return jsonError("Document not found", 404);

  const rows = await prisma.auditLog.findMany({
    where: { targetType: "document", targetId: id },
    orderBy: { at: "desc" },
    take: 100,
    select: { id: true, at: true, userId: true, action: true, summary: true },
  });
  const ids = [...new Set(rows.map((r) => r.userId).filter(Boolean))];
  const users = ids.length
    ? await prisma.authUser.findMany({
        where: { id: { in: ids as string[] } },
        select: { id: true, name: true },
      })
    : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  return NextResponse.json({
    entries: rows.map((r) => ({
      id: r.id,
      at: r.at,
      action: r.action,
      summary: r.summary,
      userName: r.userId ? (names.get(r.userId) ?? "Removed account") : null,
    })),
  });
}
