import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { visibleDocumentWhere } from "@/lib/documents/visibility";
import prisma from "@/lib/prisma";
import { getObjectStream } from "@/lib/storage";

/** GET /api/library/documents/[id]/thumbnail */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;

  const doc = await prisma.document.findFirst({
    where: { AND: [{ id }, visibleDocumentWhere(auth.user.id)] },
    select: { thumbnailKey: true },
  });
  if (!doc?.thumbnailKey) return jsonError("No thumbnail", 404);
  try {
    const obj = await getObjectStream(doc.thumbnailKey);
    return new Response(obj.body, {
      headers: {
        "Content-Type": "image/jpeg",
        // URL carries ?v=<processedAt>, so it can be cached for long
        "Cache-Control": "private, max-age=604800, immutable",
      },
    });
  } catch {
    return jsonError("Thumbnail not available", 502);
  }
}
