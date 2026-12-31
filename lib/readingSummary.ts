import prisma from "./prisma";

/**
 * Reading summary for one reader and date range ("my year in books"): counts,
 * pages, ratings, authors, months and a one-line-per-book list. Built from the
 * GoodreadsBook table directly so the assistant gets complete, compact facts
 * in one tool call instead of many broad text searches.
 */

export interface SummaryBook {
  title: string;
  author: string;
  userRating: number | null;
  pages: number | null;
  dateRead: Date | null;
  dateReadInferred: boolean;
  readDates: string | null;
  imageUrl?: string | null;
  id?: string;
  shelves?: string | null;
  readBeforeDates?: boolean;
  createdAt?: Date;
}

export interface SummaryRead {
  title: string;
  author: string;
  rating: number | null;
  pages: number | null;
  date: string; // YYYY-MM-DD
  estimated: boolean;
  reread: boolean;
  /** Why it counts as a re-read: earlier dates, or marked by hand */
  rereadSource?: "dates" | "marked" | null;
  imageUrl?: string | null;
  bookId?: string;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** Every finish date of a book (re-reads included), as YYYY-MM-DD */
function finishDates(book: SummaryBook): string[] {
  let dates: string[] = [];
  if (book.readDates) {
    try {
      const parsed = JSON.parse(book.readDates);
      if (Array.isArray(parsed)) {
        dates = parsed
          .filter((d): d is string => typeof d === "string")
          .map((d) => d.slice(0, 10));
      }
    } catch {
      // fall back to dateRead
    }
  }
  if (book.dateRead) {
    const last = book.dateRead.toISOString().slice(0, 10);
    if (!dates.includes(last)) dates.push(last);
  }
  return [...new Set(dates)].sort();
}

/** Same book across editions: no series, subtitle or punctuation */
export const bookKey = (title: string, author: string) =>
  [title, author]
    .map((s) =>
      s
        .toLowerCase()
        .replace(/\(.*?\)/g, "")
        .split(/:\s/)[0]
        .replace(/[^a-z0-9]+/g, " ")
        .trim(),
    )
    .join("|");

const onReadShelf = (book: SummaryBook) =>
  !!book.shelves && book.shelves.includes('"read"');

/**
 * Reads finished between `from` and `to` (inclusive, YYYY-MM-DD). A read is
 * a re-read when the same book has an earlier date, in the same row or in
 * another edition's row (Goodreads keeps a re-read of a different edition as
 * a separate book), when another edition is on the read shelf without a
 * date, or when the book is marked as read before its first date.
 * readCount is deliberately ignored: the old RSS sync inflated it.
 */
export function readsInRange(
  books: SummaryBook[],
  from: string,
  to: string,
): SummaryRead[] {
  const editions = new Map<string, SummaryBook[]>();
  for (const book of books) {
    const key = bookKey(book.title, book.author);
    editions.set(key, [...(editions.get(key) ?? []), book]);
  }
  const reads: SummaryRead[] = [];
  const seen = new Set<string>();
  for (const book of books) {
    const dates = finishDates(book);
    const key = bookKey(book.title, book.author);
    const others = (editions.get(key) ?? []).filter((b) => b !== book);
    dates.forEach((date, i) => {
      if (date < from || date > to) return;
      // Two rows for one read (an RSS-era copy and a CSV copy) count once
      if (seen.has(`${key}|${date}`)) return;
      seen.add(`${key}|${date}`);
      const earlier =
        i > 0 ||
        others.some((b) => {
          const d = finishDates(b);
          if (d.some((x) => x < date)) return true;
          // A dateless read edition that existed before this read (not a
          // duplicate row the sync made afterwards)
          return (
            !d.length &&
            onReadShelf(b) &&
            (!b.createdAt || b.createdAt.toISOString().slice(0, 10) < date)
          );
        });
      const marked = i === 0 && !!book.readBeforeDates;
      reads.push({
        title: book.title.replace(/\s+/g, " ").trim(),
        author: book.author.replace(/\s+/g, " ").trim(),
        rating: book.userRating && book.userRating > 0 ? book.userRating : null,
        pages: book.pages && book.pages > 0 ? book.pages : null,
        date,
        estimated: book.dateReadInferred && i === dates.length - 1,
        reread: earlier || marked,
        rereadSource: earlier ? "dates" : marked ? "marked" : null,
        imageUrl: book.imageUrl ?? null,
        bookId: book.id,
      });
    });
  }
  return reads.sort((a, b) => a.date.localeCompare(b.date));
}

const stars = (n: number | null) => (n ? `${n}★` : "unrated");

export function formatReadingSummary(
  readerName: string,
  from: string,
  to: string,
  reads: SummaryRead[],
): string {
  const period =
    from.slice(0, 4) === to.slice(0, 4) &&
    from.endsWith("-01-01") &&
    to.endsWith("-12-31")
      ? from.slice(0, 4)
      : `${from} to ${to}`;
  if (reads.length === 0) {
    return `${readerName} has no books marked as read for ${period} on Goodreads.`;
  }
  const rated = reads.filter((r) => r.rating !== null);
  const avg = rated.length
    ? rated.reduce((s, r) => s + (r.rating ?? 0), 0) / rated.length
    : null;
  const withPages = reads.filter((r) => r.pages !== null);
  const pages = withPages.reduce((s, r) => s + (r.pages ?? 0), 0);
  const byAuthor = new Map<string, number>();
  for (const r of reads) {
    byAuthor.set(r.author, (byAuthor.get(r.author) ?? 0) + 1);
  }
  const topAuthors = [...byAuthor.entries()]
    .filter(([, n]) => n > 1)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8);
  const byMonth = new Map<string, number>();
  for (const r of reads) {
    const key = r.date.slice(0, 7);
    byMonth.set(key, (byMonth.get(key) ?? 0) + 1);
  }
  const months = [...byMonth.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  );
  const busiest = [...months].sort((a, b) => b[1] - a[1])[0];
  const monthLabel = (ym: string) =>
    `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
  const distribution = [5, 4, 3, 2, 1]
    .map((n) => `${n}★ ${rated.filter((r) => r.rating === n).length}`)
    .join(", ");
  const longest = [...withPages].sort(
    (a, b) => (b.pages ?? 0) - (a.pages ?? 0),
  );
  const rereads = reads.filter((r) => r.reread);
  const estimated = reads.filter((r) => r.estimated).length;

  const lines = [
    `READING SUMMARY: ${readerName}, ${period} (from Goodreads; these counts are complete and accurate)`,
    `Books finished: ${reads.length}${rereads.length ? ` (including ${rereads.length} re-read${rereads.length === 1 ? "" : "s"})` : ""}`,
    `Pages: ${pages.toLocaleString("en-US")}${withPages.length < reads.length ? ` (page count known for ${withPages.length} of ${reads.length})` : ""}`,
    `Average rating: ${avg !== null ? `${avg.toFixed(2)}★ over ${rated.length} rated` : "no ratings"}; ${distribution}, unrated ${reads.length - rated.length}`,
    `Busiest month: ${monthLabel(busiest[0])} (${busiest[1]} books)`,
    `By month: ${months.map(([m, n]) => `${monthLabel(m)} ${n}`).join(", ")}`,
  ];
  if (topAuthors.length) {
    lines.push(
      `Most-read authors: ${topAuthors.map(([a, n]) => `${a} (${n})`).join(", ")}`,
    );
  }
  const favorites = reads.filter((r) => r.rating === 5);
  if (favorites.length) {
    lines.push(
      `5-star books: ${favorites
        .slice(0, 25)
        .map((r) => `${r.title} by ${r.author}`)
        .join(
          "; ",
        )}${favorites.length > 25 ? ` (+${favorites.length - 25} more)` : ""}`,
    );
  }
  if (longest.length) {
    lines.push(
      `Longest: ${longest[0].title} (${longest[0].pages} pages); shortest: ${longest.at(-1)?.title} (${longest.at(-1)?.pages} pages)`,
    );
  }
  if (rereads.length) {
    lines.push(`Re-reads: ${rereads.map((r) => r.title).join("; ")}`);
  }
  if (estimated) {
    lines.push(
      `Note: ${estimated} finish date${estimated === 1 ? " is" : "s are"} estimated from the daily sync (marked ~).`,
    );
  }
  const LIST_MAX = 200;
  lines.push(
    "",
    "ALL BOOKS (date finished · title · author · rating · pages):",
  );
  for (const r of reads.slice(0, LIST_MAX)) {
    lines.push(
      `- ${r.estimated ? "~" : ""}${r.date} · ${r.title} · ${r.author} · ${stars(r.rating)}${r.pages ? ` · ${r.pages}p` : ""}${r.reread ? " · re-read" : ""}`,
    );
  }
  if (reads.length > LIST_MAX) {
    lines.push(`(+${reads.length - LIST_MAX} more not listed)`);
  }
  return lines.join("\n");
}

/** Resolve a reader by first name, or by the asking user's linked person. */
export async function findReader(
  name: string | undefined,
  askingUserId: string | undefined,
): Promise<{ id: string; name: string } | null> {
  const clean = name?.trim();
  if (clean) {
    return prisma.goodreadsUser.findFirst({
      where: {
        OR: [
          { name: { startsWith: clean, mode: "insensitive" } },
          { person: { name: { startsWith: clean, mode: "insensitive" } } },
          { person: { aliases: { has: clean } } },
        ],
      },
      select: { id: true, name: true },
    });
  }
  if (!askingUserId) return null;
  return prisma.goodreadsUser.findFirst({
    where: { person: { userId: askingUserId } },
    select: { id: true, name: true },
  });
}

export async function getReadingSummary(
  readerId: string,
  readerName: string,
  from: string,
  to: string,
): Promise<string> {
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
      shelves: true,
      readBeforeDates: true,
      createdAt: true,
    },
  });
  return formatReadingSummary(
    readerName,
    from,
    to,
    readsInRange(books, from, to),
  );
}
