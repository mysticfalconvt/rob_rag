import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { straightenPhoto } from "@/lib/documents/enhance";
import { detectFileType } from "@/lib/documents/fileTypes";
import { queueReprocess } from "@/lib/documents/ingest";
import { visibleDocumentWhere } from "@/lib/documents/visibility";
import prisma from "@/lib/prisma";
import { getObjectBuffer } from "@/lib/storage";

type Params = { params: Promise<{ id: string }> };

async function findImageDocument(id: string, userId: string) {
  return prisma.document.findFirst({
    where: { AND: [{ id }, visibleDocumentWhere(userId)] },
    select: {
      id: true,
      storageKey: true,
      mimeType: true,
      originalFilename: true,
    },
  });
}

/**
 * GET /api/library/documents/[id]/straighten
 * Preview: the photo's page straightened (cropped, camera angle and curl
 * corrected) as a JPEG, computed from the untouched original. 422 with the
 * reason when no page outline is clear enough.
 */
export async function GET(req: NextRequest, { params }: Params) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const doc = await findImageDocument(id, auth.user.id);
  if (!doc) return jsonError("Document not found", 404);

  const original = await getObjectBuffer(doc.storageKey);
  const type = detectFileType(
    original,
    doc.originalFilename ?? undefined,
    doc.mimeType,
  );
  if (type?.kind !== "image") {
    return jsonError("Only photos can be straightened", 400);
  }
  const result = await straightenPhoto(original, { maxEdge: 1600 });
  if (!result.applied) {
    return jsonError(
      `Couldn't find a clear page outline in this photo (${result.reason})`,
      422,
    );
  }
  return new Response(new Uint8Array(result.buffer), {
    headers: {
      "Content-Type": "image/jpeg",
      "Cache-Control": "private, no-store",
    },
  });
}

const postSchema = z.object({
  /** true = straighten, false = use the photo as taken, null = automatic */
  straighten: z.boolean().nullable(),
});

/**
 * POST /api/library/documents/[id]/straighten  { straighten }
 * Saves the choice and reprocesses the document so its page image (and the
 * OCR text read from it) follow. The original file is never changed.
 */
export async function POST(req: NextRequest, { params }: Params) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const doc = await findImageDocument(id, auth.user.id);
  if (!doc) return jsonError("Document not found", 404);

  const parsed = postSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Expected { straighten }");
  await prisma.document.update({
    where: { id },
    data: { straighten: parsed.data.straighten },
  });
  const job = await queueReprocess(id);
  return NextResponse.json({ success: true, jobId: job.id });
}
