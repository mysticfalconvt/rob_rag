import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { saveWebPage, WebPageError } from "@/lib/documents/webPage";
import { isStorageConfigured } from "@/lib/storage";

const schema = z.object({ url: z.string().trim().min(1).max(4000) });

/**
 * POST /api/library/web { url } — save a web page to the library.
 * The page is fetched server-side through the SSRF guard (lib/web/safeFetch.ts).
 */
export async function POST(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  if (!isStorageConfigured()) {
    return jsonError("Document storage (S3) is not configured", 503);
  }
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Give a URL to save");
  try {
    const result = await saveWebPage(parsed.data.url, {
      uploadedById: auth.user.id,
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof WebPageError) return jsonError(error.message, 422);
    console.error("[Library] Save web page failed:", error);
    return jsonError("Couldn't save that page", 500);
  }
}
