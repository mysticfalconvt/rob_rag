import prisma from "./prisma";
import { readsInRange, type SummaryRead } from "./readingSummary";

/**
 * Stats for the shareable "year in books" card: one reader, one calendar
 * year, built from the same reads as the chat reading summary so the numbers
 * agree.
 */

export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export interface YearCover {
  title: string;
  author: string;
  imageUrl: string | null;
  rating: number | null;
}

export interface YearInBooks {
  year: number;
  readerName: string;
  books: number;
  pages: number;
  /** Books with a known page count (the export often lacks them) */
  pagesKnown: number;
  avgRating: number | null;
  fiveStars: number;
  rereads: number;
  authors: number;
  topAuthor: { name: string; count: number } | null;
  busiestMonth: { name: string; count: number } | null;
  longest: { title: string; pages: number } | null;
  /** Books finished per month, January first */
  months: number[];
  /** Distinct books, favourites first, covers before cover-less ones */
  covers: YearCover[];
}

/** Drop the "(Series, #3)" suffix Goodreads adds to titles */
const shortTitle = (title: string) =>
  title.replace(/\s*\([^)]*#[^)]*\)\s*$/, "").trim();

export function buildYearInBooks(
  reads: SummaryRead[],
  readerName: string,
  year: number,
): YearInBooks {
  const rated = reads.filter((r) => r.rating !== null);
  const months = new Array<number>(12).fill(0);
  for (const r of reads) months[Number(r.date.slice(5, 7)) - 1]++;
  const busiest = months.reduce(
    (best, n, i) => (n > months[best] ? i : best),
    0,
  );

  const byAuthor = new Map<string, number>();
  for (const r of reads) {
    byAuthor.set(r.author, (byAuthor.get(r.author) ?? 0) + 1);
  }
  const [topName, topCount] = [...byAuthor.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )[0] ?? ["", 0];

  const withPages = reads.filter((r) => r.pages !== null);
  const longest = [...withPages].sort(
    (a, b) => (b.pages ?? 0) - (a.pages ?? 0),
  )[0];

  // One cover per book (a re-read shows once), keeping its best rating
  const distinct = new Map<string, SummaryRead>();
  for (const r of reads) {
    const key = `${r.title.toLowerCase()}|${r.author.toLowerCase()}`;
    const seen = distinct.get(key);
    if (
      !seen ||
      (r.rating ?? 0) > (seen.rating ?? 0) ||
      (!seen.imageUrl && r.imageUrl)
    ) {
      distinct.set(key, { ...r, imageUrl: r.imageUrl ?? seen?.imageUrl });
    }
  }
  const covers = [...distinct.values()]
    .sort(
      (a, b) =>
        Number(!!b.imageUrl) - Number(!!a.imageUrl) ||
        (b.rating ?? 0) - (a.rating ?? 0) ||
        b.date.localeCompare(a.date),
    )
    .map((r) => ({
      title: shortTitle(r.title),
      author: r.author,
      imageUrl: r.imageUrl ?? null,
      rating: r.rating,
    }));

  return {
    year,
    readerName,
    books: reads.length,
    pages: withPages.reduce((s, r) => s + (r.pages ?? 0), 0),
    pagesKnown: withPages.length,
    avgRating: rated.length
      ? rated.reduce((s, r) => s + (r.rating ?? 0), 0) / rated.length
      : null,
    fiveStars: rated.filter((r) => r.rating === 5).length,
    rereads: reads.filter((r) => r.reread).length,
    authors: byAuthor.size,
    topAuthor: topCount > 1 ? { name: topName, count: topCount } : null,
    busiestMonth: reads.length
      ? { name: MONTH_NAMES[busiest], count: months[busiest] }
      : null,
    longest: longest?.pages
      ? { title: shortTitle(longest.title), pages: longest.pages }
      : null,
    months,
    covers,
  };
}

export async function getYearInBooks(
  readerId: string,
  year: number,
): Promise<YearInBooks | null> {
  const reader = await prisma.goodreadsUser.findUnique({
    where: { id: readerId },
    select: { name: true, person: { select: { name: true } } },
  });
  if (!reader) return null;
  const books = await prisma.goodreadsBook.findMany({
    where: { userId: readerId },
    select: {
      title: true,
      author: true,
      userRating: true,
      pages: true,
      dateRead: true,
      dateReadInferred: true,
      readDates: true,
      imageUrl: true,
    },
  });
  const reads = readsInRange(books, `${year}-01-01`, `${year}-12-31`);
  const name = (reader.person?.name ?? reader.name).split(" ")[0];
  return buildYearInBooks(reads, name, year);
}

/** Years (newest first) in which a reader finished at least one book */
export async function readingYears(readerId: string): Promise<number[]> {
  const books = await prisma.goodreadsBook.findMany({
    where: { userId: readerId },
    select: {
      title: true,
      author: true,
      userRating: true,
      pages: true,
      dateRead: true,
      dateReadInferred: true,
      readDates: true,
    },
  });
  const years = new Set(
    readsInRange(books, "0000-01-01", "9999-12-31").map((r) =>
      Number(r.date.slice(0, 4)),
    ),
  );
  return [...years].sort((a, b) => b - a);
}
