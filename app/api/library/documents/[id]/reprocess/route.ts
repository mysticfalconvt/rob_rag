import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { queueReprocess } from "@/lib/documents/ingest";
import { visibleDocumentWhere } from "@/lib/documents/visibility";
import prisma from "@/lib/prisma";

/**
 * POST /api/library/documents/[id]/reprocess
 * Body: { forceOcr?: boolean, metadataOnly?: boolean }
 * metadataOnly re-runs auto-tagging on the existing text (fast);
 * forceOcr re-OCRs every page with the vision model.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;

  const exists = await prisma.document.findFirst({
    where: { AND: [{ id }, visibleDocumentWhere(auth.user.id)] },
    select: { id: true },
  });
  if (!exists) return jsonError("Document not found", 404);

  const body = await req.json().catch(() => ({}));
  const job = await queueReprocess(id, {
    forceOcr: Boolean(body?.forceOcr),
    metadataOnly: Boolean(body?.metadataOnly),
  });
  return NextResponse.json({ success: true, jobId: job.id });
}
