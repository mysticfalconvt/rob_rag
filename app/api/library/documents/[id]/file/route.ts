import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { visibleDocumentWhere } from "@/lib/documents/visibility";
import { servePolicyFor } from "@/lib/documents/servePolicy";
import prisma from "@/lib/prisma";
import { getObjectStream } from "@/lib/storage";

/**
 * GET /api/library/documents/[id]/file[?download=1]
 * Streams the original from object storage (supports Range for PDF viewers).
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
    select: {
      storageKey: true,
      mimeType: true,
      originalFilename: true,
      title: true,
    },
  });
  if (!doc) return jsonError("Document not found", 404);

  const range = req.headers.get("range") ?? undefined;
  try {
    const obj = await getObjectStream(doc.storageKey, range);
    const ext = doc.storageKey.split(".").pop();
    // Name downloads after the (tagged) title, not "scan_0042.pdf"
    const safeTitle = doc.title
      .replace(/[\\/:*?"<>|]+/g, "-")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 150);
    const filename = safeTitle
      ? `${safeTitle}.${ext}`
      : doc.originalFilename || `document.${ext}`;
    // Only PDFs and safe raster images are shown inline; text is sent as
    // text/plain and anything else downloads (never HTML/SVG inline).
    const policy = servePolicyFor(doc.mimeType || obj.contentType, {
      download: req.nextUrl.searchParams.get("download") === "1",
    });
    const headers: Record<string, string> = {
      ...policy.headers,
      "Content-Type": policy.contentType,
      "Content-Disposition": `${policy.disposition}; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=3600",
    };
    if (obj.contentLength !== undefined) {
      headers["Content-Length"] = String(obj.contentLength);
    }
    if (obj.contentRange) headers["Content-Range"] = obj.contentRange;
    return new Response(obj.body, {
      status: range && obj.contentRange ? 206 : 200,
      headers,
    });
  } catch (error) {
    console.error(`[Documents] Could not stream ${id}:`, error);
    return jsonError("File not available", 502);
  }
}
