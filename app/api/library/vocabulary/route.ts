import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse } from "@/lib/documents/api";
import { visibleDocumentWhere } from "@/lib/documents/visibility";
import { ensureDefaultDocumentTypes } from "@/lib/documents/vocabulary";
import prisma from "@/lib/prisma";

/**
 * GET /api/library/vocabulary
 * Document types, correspondents, people and tags with document counts,
 * for pickers and filters.
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  await ensureDefaultDocumentTypes();
  // Counts leave out other people's private documents
  const visible = visibleDocumentWhere(auth.user.id);

  const [types, correspondents, people, tags] = await Promise.all([
    prisma.documentType.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        description: true,
        _count: { select: { documents: { where: visible } } },
      },
    }),
    prisma.correspondent.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        aliases: true,
        _count: { select: { documents: { where: visible } } },
      },
    }),
    prisma.person.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        aliases: true,
        relationship: true,
        notes: true,
        userId: true,
        user: { select: { id: true, name: true, email: true } },
        _count: { select: { documents: { where: { document: visible } } } },
      },
    }),
    prisma.tag.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        description: true,
        status: true,
        color: true,
        _count: {
          select: { documentAssignments: { where: { document: visible } } },
        },
      },
    }),
  ]);

  const flat = <T extends { _count: Record<string, number> }>(rows: T[]) =>
    rows.map(({ _count, ...rest }) => ({
      ...rest,
      documentCount: Object.values(_count)[0] ?? 0,
    }));

  return NextResponse.json({
    types: flat(types),
    correspondents: flat(correspondents),
    people: flat(people),
    tags: flat(tags),
  });
}
