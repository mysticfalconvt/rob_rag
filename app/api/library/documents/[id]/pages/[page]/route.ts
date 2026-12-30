import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { visibleDocumentWhere } from "@/lib/documents/visibility";
import prisma from "@/lib/prisma";
import { getObjectStream } from "@/lib/storage";

/** GET /api/library/documents/[id]/pages/[page] — rendered page image. */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; page: string }> },
) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id, page } = await params;

  const visible = await prisma.document.findFirst({
    where: { AND: [{ id }, visibleDocumentWhere(auth.user.id)] },
    select: { id: true },
  });
  if (!visible) return jsonError("Page image not found", 404);
  const row = await prisma.documentPage.findUnique({
    where: {
      documentId_pageNumber: { documentId: id, pageNumber: Number(page) || 0 },
    },
    select: { imageKey: true },
  });
  if (!row?.imageKey) return jsonError("Page image not found", 404);
  try {
    const obj = await getObjectStream(row.imageKey);
    return new Response(obj.body, {
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "private, max-age=86400",
      },
    });
  } catch {
    return jsonError("Page image not available", 502);
  }
}
