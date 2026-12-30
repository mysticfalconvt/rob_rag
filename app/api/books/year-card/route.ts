import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse } from "@/lib/documents/api";
import { type CardFormat, MAX_COVERS, renderYearCard } from "@/lib/yearCard";
import { getYearInBooks, readingYears } from "@/lib/yearInBooks";

export const runtime = "nodejs";

/**
 * GET /api/books/year-card?user=<GoodreadsUser id>&year=2026&format=square|story
 * — a shareable PNG of one reader's year in books.
 * &books=<id,id,...> picks the covers (GoodreadsBook ids, in order).
 * GET /api/books/year-card?user=<id>&years=1 — the years with finished books.
 * GET /api/books/year-card?user=<id>&year=2026&list=1 — that year's books
 * (for choosing covers and marking re-reads).
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;

  const params = req.nextUrl.searchParams;
  const user = params.get("user");
  if (!user) {
    return NextResponse.json({ error: "user is required" }, { status: 400 });
  }
  if (params.get("years")) {
    return NextResponse.json({ years: await readingYears(user) });
  }

  const year = Number(params.get("year") ?? new Date().getFullYear());
  if (!Number.isInteger(year) || year < 1900 || year > 2100) {
    return NextResponse.json({ error: "Invalid year" }, { status: 400 });
  }
  const format: CardFormat =
    params.get("format") === "story" ? "story" : "square";

  const coverIds = (params.get("books") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .slice(0, 50);
  const stats = await getYearInBooks(user, year, { coverIds });
  if (!stats) {
    return NextResponse.json({ error: "Reader not found" }, { status: 404 });
  }
  if (params.get("list")) {
    return NextResponse.json({
      books: stats.covers,
      rereads: stats.rereads,
      total: stats.books,
      maxCovers: MAX_COVERS,
    });
  }
  if (stats.books === 0) {
    return NextResponse.json(
      { error: `No books marked read in ${year}` },
      { status: 404 },
    );
  }
  return renderYearCard(stats, format);
}
