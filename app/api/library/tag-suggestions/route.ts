import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse } from "@/lib/documents/api";
import { getTagSuggestions } from "@/lib/documents/tagHygiene";

/** GET /api/library/tag-suggestions — advisory clean-up list for tags. */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  return NextResponse.json(await getTagSuggestions());
}
