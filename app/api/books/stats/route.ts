import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse } from "@/lib/documents/api";
import prisma from "@/lib/prisma";
import { computeReadingStats } from "@/lib/readingStats";

/**
 * GET /api/books/stats?user=<GoodreadsUser id> — reading stats for one
 * reader (everyone combined when user is omitted). See lib/readingStats.ts.
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;

  const user = req.nextUrl.searchParams.get("user");
  const rows = await prisma.goodreadsBook.findMany({
    where: user ? { userId: user } : {},
    select: {
      id: true,
      title: true,
      author: true,
      userRating: true,
      dateRead: true,
      dateReadInferred: true,
      readDates: true,
      readCount: true,
      shelves: true,
      pages: true,
    },
  });
  return NextResponse.json(computeReadingStats(rows));
}
