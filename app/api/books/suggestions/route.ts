import { type NextRequest, NextResponse } from "next/server";
import { getBookSuggestions, SuggestionError } from "@/lib/bookSuggestions";
import { authOrResponse, jsonError } from "@/lib/documents/api";

/**
 * GET /api/books/suggestions?user=<goodreadsUserId>[&refresh=1]
 * "What should I read next?" (local chat model; cached per reader per day).
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const user = req.nextUrl.searchParams.get("user");
  if (!user) return jsonError("Pick a reader");
  try {
    const result = await getBookSuggestions(user, {
      refresh: req.nextUrl.searchParams.get("refresh") === "1",
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof SuggestionError) return jsonError(error.message, 422);
    console.error("[Books] Suggestions failed:", error);
    return jsonError("Couldn't make suggestions", 500);
  }
}
