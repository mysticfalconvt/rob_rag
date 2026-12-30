import type { Prisma } from "@prisma/client";
import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse } from "@/lib/documents/api";
import { cleanRssReviewText } from "@/lib/goodreads";
import prisma from "@/lib/prisma";

const parseShelves = (value: string | null): string[] => {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
};

const parseDates = (value: string | null): string[] => {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
};

/**
 * GET /api/books — Goodreads books for the Books page.
 * Query: user, id (one book), shelf, q, minRating, year (read year),
 * sort=read|added|rating|title,
 * order=asc|desc, page, limit
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;

  const p = req.nextUrl.searchParams;
  const limit = Math.min(Math.max(Number(p.get("limit")) || 48, 1), 200);
  const page = Math.max(Number(p.get("page")) || 1, 1);
  const user = p.get("user");
  const shelf = p.get("shelf");
  const q = p.get("q")?.trim();
  const minRating = Number(p.get("minRating")) || 0;
  const year = Number(p.get("year")) || 0;

  const base: Prisma.GoodreadsBookWhereInput = user ? { userId: user } : {};
  const and: Prisma.GoodreadsBookWhereInput[] = [];
  if (shelf) and.push({ shelves: { contains: JSON.stringify(shelf) } });
  if (q) {
    and.push({
      OR: [
        { title: { contains: q, mode: "insensitive" } },
        { author: { contains: q, mode: "insensitive" } },
        { reviewText: { contains: q, mode: "insensitive" } },
      ],
    });
  }
  if (minRating) and.push({ userRating: { gte: minRating } });
  const id = p.get("id");
  if (id) and.push({ id });
  if (year) {
    and.push({
      dateRead: {
        gte: new Date(`${year}-01-01T00:00:00Z`),
        lt: new Date(`${year + 1}-01-01T00:00:00Z`),
      },
    });
  }
  const where: Prisma.GoodreadsBookWhereInput = and.length
    ? { ...base, AND: and }
    : base;

  const order = p.get("order") === "asc" ? "asc" : "desc";
  const sort = p.get("sort") ?? "read";
  const orderBy: Prisma.GoodreadsBookOrderByWithRelationInput[] =
    sort === "title"
      ? [{ title: order }]
      : sort === "rating"
        ? [{ userRating: { sort: order, nulls: "last" } }, { title: "asc" }]
        : sort === "added"
          ? [
              { dateAdded: { sort: order, nulls: "last" } },
              { createdAt: order },
            ]
          : [
              { dateRead: { sort: order, nulls: "last" } },
              { dateAdded: { sort: order, nulls: "last" } },
            ];

  const [total, books, users, facetRows] = await Promise.all([
    prisma.goodreadsBook.count({ where }),
    prisma.goodreadsBook.findMany({
      where,
      orderBy,
      skip: (page - 1) * limit,
      take: limit,
      include: { user: { select: { id: true, name: true } } },
    }),
    prisma.goodreadsUser.findMany({
      select: {
        id: true,
        name: true,
        _count: { select: { goodreadsBooks: true } },
      },
      orderBy: { name: "asc" },
    }),
    // Facets for the selected person (cheap: ~1k rows of two columns)
    prisma.goodreadsBook.findMany({
      where: base,
      select: { shelves: true, dateRead: true },
    }),
  ]);

  const shelfCounts = new Map<string, number>();
  const yearCounts = new Map<number, number>();
  for (const row of facetRows) {
    for (const s of parseShelves(row.shelves)) {
      shelfCounts.set(s, (shelfCounts.get(s) ?? 0) + 1);
    }
    if (row.dateRead) {
      const y = row.dateRead.getUTCFullYear();
      yearCounts.set(y, (yearCounts.get(y) ?? 0) + 1);
    }
  }

  return NextResponse.json({
    total,
    page,
    limit,
    books: books.map((b) => ({
      id: b.id,
      goodreadsBookId: /^\d+$/.test(b.goodreadsBookId)
        ? b.goodreadsBookId
        : null,
      title: b.title,
      author: b.author,
      additionalAuthors: b.additionalAuthors,
      userRating: b.userRating,
      averageRating: b.averageRating,
      dateRead: b.dateRead,
      dateReadInferred: b.dateReadInferred,
      dateAdded: b.dateAdded,
      readDates: parseDates(b.readDates),
      readCount: b.readCount,
      shelves: parseShelves(b.shelves),
      reviewText: cleanRssReviewText(b.reviewText),
      pages: b.pages,
      yearPublished: b.yearPublished,
      imageUrl: b.imageUrl,
      user: b.user,
    })),
    facets: {
      users: users.map((u) => ({
        id: u.id,
        name: u.name,
        count: u._count.goodreadsBooks,
      })),
      shelves: [...shelfCounts.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count),
      years: [...yearCounts.entries()]
        .map(([y, count]) => ({ year: y, count }))
        .sort((a, b) => b.year - a.year),
    },
  });
}
