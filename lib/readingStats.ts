/**
 * Reading stats for the Books page, computed from GoodreadsBook rows.
 *
 * Each read is one dated entry in readDates (re-reads add dates), or dateRead
 * when readDates is empty. A date is approximate when dateReadInferred is set
 * and it is the dateRead day (the daily sync's "first seen on Read" guess).
 * Reads the Goodreads read count knows about but has no date for are counted
 * in the totals but not in any year.
 */

export interface StatsBookRow {
  id: string;
  title: string;
  author: string;
  userRating: number | null;
  dateRead: Date | null;
  dateReadInferred: boolean;
  readDates: string | null;
  readCount: number;
  shelves: string | null;
  pages: number | null;
}

export interface YearStats {
  year: number;
  books: number;
  pages: number;
  /** Reads in this year whose date is an estimate */
  approximate: number;
}

export interface BookRef {
  id: string;
  title: string;
  author: string;
  pages: number;
}

export interface ReadingStats {
  totals: {
    booksRead: number;
    reads: number;
    rereads: number;
    pagesRead: number;
    undatedReads: number;
    approximateReads: number;
    ratedBooks: number;
    averageRating: number | null;
  };
  years: YearStats[];
  thisYear: YearStats;
  /** Last year up to the same day of the year */
  lastYearToDate: YearStats;
  lastYear: YearStats;
  topAuthors: { name: string; books: number; averageRating: number | null }[];
  topShelves: { name: string; count: number }[];
  longest: BookRef[];
  shortest: BookRef[];
}

/** Shelves that are reading status, not genre */
export const STATUS_SHELVES = new Set(["read", "to-read", "currently-reading"]);

export function parseShelfList(value: string | null): string[] {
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
}

const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/** Distinct read days of a book, oldest first, each flagged if approximate. */
export function readEvents(
  book: Pick<StatsBookRow, "dateRead" | "dateReadInferred" | "readDates">,
): { date: Date; approximate: boolean }[] {
  let raw: string[] = [];
  if (book.readDates) {
    try {
      const parsed = JSON.parse(book.readDates);
      if (Array.isArray(parsed)) raw = parsed.map(String);
    } catch {
      raw = [];
    }
  }
  const dates = raw
    .map((d) => new Date(d))
    .filter((d) => !Number.isNaN(d.getTime()));
  if (dates.length === 0 && book.dateRead) dates.push(book.dateRead);

  const inferredDay =
    book.dateReadInferred && book.dateRead ? dayKey(book.dateRead) : null;
  const byDay = new Map<string, { date: Date; approximate: boolean }>();
  for (const date of dates) {
    const key = dayKey(date);
    if (!byDay.has(key)) {
      byDay.set(key, { date, approximate: key === inferredDay });
    }
  }
  return [...byDay.values()].sort(
    (a, b) => a.date.getTime() - b.date.getTime(),
  );
}

const emptyYear = (year: number): YearStats => ({
  year,
  books: 0,
  pages: 0,
  approximate: 0,
});

const round2 = (n: number) => Math.round(n * 100) / 100;

export function computeReadingStats(
  rows: StatsBookRow[],
  now: Date = new Date(),
): ReadingStats {
  const years = new Map<number, YearStats>();
  const thisYearNum = now.getUTCFullYear();
  const lastYearNum = thisYearNum - 1;
  // End of "today" last year (Feb 29 rolls to Mar 1, which is fine)
  const lastYearCutoff = Date.UTC(
    lastYearNum,
    now.getUTCMonth(),
    now.getUTCDate(),
    23,
    59,
    59,
    999,
  );
  const lastYearToDate = emptyYear(lastYearNum);

  let booksRead = 0;
  let reads = 0;
  let rereads = 0;
  let pagesRead = 0;
  let undatedReads = 0;
  let approximateReads = 0;
  let ratingSum = 0;
  let ratedBooks = 0;
  const authors = new Map<
    string,
    { books: number; ratingSum: number; rated: number }
  >();
  const shelves = new Map<string, number>();
  const withPages: BookRef[] = [];

  for (const row of rows) {
    const shelfList = parseShelfList(row.shelves);
    const events = readEvents(row);
    const onReadShelf = shelfList.includes("read");
    if (!onReadShelf && events.length === 0) continue;

    // Reads with a date, plus any extra the read count knows about
    const total = Math.max(events.length, row.readCount || 1);
    booksRead++;
    reads += total;
    rereads += total - 1;
    undatedReads += total - events.length;
    const pages = row.pages && row.pages > 0 ? row.pages : 0;
    pagesRead += pages * total;

    for (const ev of events) {
      const y = ev.date.getUTCFullYear();
      const ys = years.get(y) ?? emptyYear(y);
      ys.books++;
      ys.pages += pages;
      if (ev.approximate) {
        ys.approximate++;
        approximateReads++;
      }
      years.set(y, ys);
      if (y === lastYearNum && ev.date.getTime() <= lastYearCutoff) {
        lastYearToDate.books++;
        lastYearToDate.pages += pages;
        if (ev.approximate) lastYearToDate.approximate++;
      }
    }

    if (row.userRating && row.userRating > 0) {
      ratingSum += row.userRating;
      ratedBooks++;
    }
    const author = row.author.trim() || "Unknown";
    const a = authors.get(author) ?? { books: 0, ratingSum: 0, rated: 0 };
    a.books++;
    if (row.userRating && row.userRating > 0) {
      a.ratingSum += row.userRating;
      a.rated++;
    }
    authors.set(author, a);
    for (const s of shelfList) {
      if (!STATUS_SHELVES.has(s)) shelves.set(s, (shelves.get(s) ?? 0) + 1);
    }
    if (pages) {
      withPages.push({ id: row.id, title: row.title, author, pages });
    }
  }

  // Fill gaps so the chart shows years with no reading as zero
  const yearList = [...years.keys()];
  const filled: YearStats[] = [];
  if (yearList.length) {
    const min = Math.min(...yearList);
    const max = Math.max(...yearList);
    for (let y = min; y <= max; y++) filled.push(years.get(y) ?? emptyYear(y));
  }

  const byPagesDesc = [...withPages].sort(
    (a, b) => b.pages - a.pages || a.title.localeCompare(b.title),
  );
  const byPagesAsc = [...withPages].sort(
    (a, b) => a.pages - b.pages || a.title.localeCompare(b.title),
  );

  return {
    totals: {
      booksRead,
      reads,
      rereads,
      pagesRead,
      undatedReads,
      approximateReads,
      ratedBooks,
      averageRating: ratedBooks ? round2(ratingSum / ratedBooks) : null,
    },
    years: filled,
    thisYear: years.get(thisYearNum) ?? emptyYear(thisYearNum),
    lastYearToDate,
    lastYear: years.get(lastYearNum) ?? emptyYear(lastYearNum),
    topAuthors: [...authors.entries()]
      .filter(([name]) => name !== "Unknown")
      .map(([name, a]) => ({
        name,
        books: a.books,
        averageRating: a.rated ? round2(a.ratingSum / a.rated) : null,
      }))
      .sort((a, b) => b.books - a.books || a.name.localeCompare(b.name))
      .slice(0, 8),
    topShelves: [...shelves.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 10),
    longest: byPagesDesc.slice(0, 3),
    shortest: byPagesAsc.slice(0, 3),
  };
}
