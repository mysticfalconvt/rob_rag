import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse } from "@/lib/documents/api";
import { visibleDocumentWhere } from "@/lib/documents/visibility";
import prisma from "@/lib/prisma";

/**
 * GET /api/library/problems
 * Documents that need a retry: processing failed outright (status "error"),
 * or processed but automatic tagging failed (no type/sender/date filled in).
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const visible = visibleDocumentWhere(auth.user.id);
  const select = {
    id: true,
    title: true,
    status: true,
    statusMessage: true,
    updatedAt: true,
  } as const;
  const [failed, metadataFailed] = await Promise.all([
    prisma.document.findMany({
      where: { AND: [visible, { status: "error" }] },
      orderBy: { updatedAt: "desc" },
      take: 100,
      select,
    }),
    prisma.document.findMany({
      where: {
        AND: [
          visible,
          { status: "ready" },
          { statusMessage: { startsWith: "Metadata extraction failed" } },
        ],
      },
      orderBy: { updatedAt: "desc" },
      take: 100,
      select,
    }),
  ]);
  return NextResponse.json({ failed, metadataFailed });
}
