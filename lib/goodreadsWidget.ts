import { cleanLegacyGoodreadsReviews, indexGoodreadsBooks } from "./goodreads";
import prisma from "./prisma";

/**
 * Goodreads retired its RSS feeds in October 2026. The public "custom shelf
 * widget" (meant for embedding on personal sites) still works without login,
 * so the nightly sync reads that instead. It returns at most 20 books per
 * request and carries no read dates, shelves or page counts, so it is used to
 * pick up recent activity; the CSV export remains the way to load full history
 * and exact dates.
 */

const WIDGET_URL = "https://www.goodreads.com/review/custom_widget";

/** Views fetched each sync (20 books each, de-duplicated). */
const VIEWS: Array<{ shelf: string; sort: string }> = [
  { shelf: "read", sort: "date_read" },
  { shelf: "read", sort: "date_added" },
  { shelf: "currently-reading", sort: "date_added" },
  { shelf: "to-read", sort: "date_added" },
];

export interface WidgetBook {
  reviewId: string;
  /** Goodreads book id, from the cover URL (null for "no photo" covers). */
  goodreadsBookId: string | null;
  title: string;
  author: string;
  userRating: number | null;
  reviewText: string | null;
  imageUrl: string | null;
  shelf: string;
}

/**
 * The numeric Goodreads profile id from a stored source URL: an old RSS URL
 * (`/review/list_rss/123?key=...`), a profile URL (`/user/show/123-name`), a
 * shelf URL (`/review/list/123-name`) or just the number.
 */
export function goodreadsProfileId(url: string): string | null {
  const trimmed = url.trim();
  if (/^\d+$/.test(trimmed)) return trimmed;
  const match = trimmed.match(
    /goodreads\.com\/(?:review\/list_rss|review\/list|user\/show|user\/updates_rss)\/(\d+)/,
  );
  return match?.[1] ?? null;
}

const decodeEntities = (s: string) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));

const stripTags = (s: string) =>
  decodeEntities(s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""))
    .replace(/[ \t]+/g, " ")
    .trim();

/** Parse the widget's JavaScript payload into books. Exported for tests. */
export function parseShelfWidget(js: string, shelf: string): WidgetBook[] {
  // The HTML is embedded in a JS string literal with escaped quotes/slashes
  const html = js
    .replace(/\\n/g, "\n")
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
    .replace(/\\\//g, "/")
    .replace(/\\u003c/gi, "<")
    .replace(/\\u003e/gi, ">")
    .replace(/\\u0026/gi, "&");
  // Class names end with the widget_id (gr_custom_title_<id>), so match prefixes
  const blocks = html
    .split(/<div class="gr_custom_each_container_[^"]*">/)
    .slice(1);
  const books: WidgetBook[] = [];
  for (const block of blocks) {
    const reviewId = block.match(/review\/show\/(\d+)/)?.[1];
    const titleHtml = block.match(
      /<div class="gr_custom_title_[^"]*">([\s\S]*?)<\/div>/,
    )?.[1];
    const authorHtml = block.match(
      /<div class="gr_custom_author_[^"]*">([\s\S]*?)<\/div>/,
    )?.[1];
    if (!reviewId || !titleHtml) continue;
    const ratingBlock =
      block.match(
        /<div class="gr_custom_rating_[^"]*">([\s\S]*?)<\/div>/,
      )?.[1] ?? "";
    const stars = (ratingBlock.match(/_star_active/g) ?? []).length;
    const reviewHtml = block.match(
      /<div class="gr_custom_review_[^"]*">([\s\S]*?)<\/div>/,
    )?.[1];
    const cover = block.match(/<img[^>]+src="([^"]+)"/)?.[1] ?? null;
    const isPlaceholder = !cover || /nophoto/.test(cover);
    // e.g. .../books/1475740953l/68427._SY75_.jpg -> book id 68427
    const bookId = isPlaceholder
      ? null
      : (cover.match(/\/books\/\d+[a-z]?\/(\d+)[._]/)?.[1] ?? null);
    books.push({
      reviewId,
      goodreadsBookId: bookId,
      title: stripTags(titleHtml),
      author: stripTags(authorHtml ?? "").replace(/^by\s+/i, ""),
      userRating: stars > 0 ? stars : null,
      reviewText: reviewHtml ? stripTags(reviewHtml) || null : null,
      // Drop the thumbnail size suffix for a full-size cover
      imageUrl: isPlaceholder ? null : cover.replace(/\._S[XY]\d+_/, ""),
      shelf,
    });
  }
  return books;
}

async function fetchView(
  profileId: string,
  shelf: string,
  sort: string,
  options: { numBooks?: number; order?: "a" | "d" } = {},
): Promise<WidgetBook[]> {
  // Use the same URL shape as Goodreads' own embed code (titled path plus a
  // widget_id). The bare /custom_widget/<id> form ignores shelf and sort and
  // always returns the same cached list.
  const params = new URLSearchParams({
    cover_position: "left",
    cover_size: "small",
    num_books: String(options.numBooks ?? 20),
    order: options.order ?? "d",
    shelf,
    show_author: "1",
    show_cover: "1",
    show_rating: "1",
    show_review: "1",
    show_tags: "1",
    show_title: "1",
    sort,
    widget_bg_transparent: "",
    widget_id: `${Date.now()}${Math.floor(Math.random() * 1000)}`,
  });
  const title = encodeURIComponent(`bookshelf: ${shelf}`);
  const res = await fetch(`${WIDGET_URL}/${profileId}.${title}?${params}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new Error(`Goodreads widget returned HTTP ${res.status}`);
  }
  const text = await res.text();
  if (!text.includes("widget_code")) {
    throw new Error("Goodreads widget returned an unexpected response");
  }
  return parseShelfWidget(text, shelf);
}

/** Recent books across shelves for one Goodreads profile. */
export async function fetchRecentGoodreadsBooks(
  profileId: string,
): Promise<WidgetBook[]> {
  const byReview = new Map<string, WidgetBook>();
  for (const view of VIEWS) {
    for (const book of await fetchView(profileId, view.shelf, view.sort)) {
      if (!byReview.has(book.reviewId)) byReview.set(book.reviewId, book);
    }
  }
  return [...byReview.values()];
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/\(.*?\)/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * Merge widget books into a user's library. Existing books (usually from a
 * CSV export) keep their dates, shelves and page counts; only the rating,
 * review and cover are refreshed. New books are created with the day they
 * were first seen as their added date; a later CSV import fills in the rest.
 */
export async function importWidgetBooks(
  userId: string,
  books: WidgetBook[],
  options: { lastSyncedAt?: Date | null } = {},
): Promise<{ created: number; updated: number }> {
  const existingBooks = await prisma.goodreadsBook.findMany({
    where: { userId },
    select: {
      id: true,
      goodreadsBookId: true,
      title: true,
      author: true,
      userRating: true,
      reviewText: true,
      imageUrl: true,
      shelves: true,
      dateRead: true,
      readDates: true,
      readCount: true,
    },
  });
  const today = new Date();
  const finishedOn = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()),
  );
  const byId = new Map(existingBooks.map((b) => [b.goodreadsBookId, b]));
  const byTitle = new Map(
    existingBooks.map((b) => [
      `${normalize(b.title)}|${normalize(b.author)}`,
      b,
    ]),
  );

  const findExisting = (book: WidgetBook) =>
    byId.get(book.goodreadsBookId ?? `review-${book.reviewId}`) ??
    byTitle.get(`${normalize(book.title)}|${normalize(book.author)}`);

  // The sync runs daily, so the first day a book shows up on "read" is when
  // it was finished (give or take a day). That only holds when the previous
  // sync was recent and just a few books changed: a first-ever sync, or one
  // catching up after a gap, would date a whole backlog to today.
  const newlyRead = books.filter((book) => {
    if (book.shelf !== "read") return false;
    const existing = findExisting(book);
    return (
      !existing?.shelves || !safeJsonArray(existing.shelves).includes("read")
    );
  }).length;
  const lastSync = options.lastSyncedAt?.getTime();
  const inferDates =
    existingBooks.length > 0 &&
    lastSync !== undefined &&
    today.getTime() - lastSync < MAX_SYNC_GAP_MS &&
    newlyRead <= MAX_NEWLY_READ_PER_SYNC;

  let created = 0;
  let updated = 0;
  for (const book of books) {
    const key = book.goodreadsBookId ?? `review-${book.reviewId}`;
    const existing = findExisting(book);

    if (existing) {
      const data: Record<string, unknown> = {};
      if (book.userRating && book.userRating !== existing.userRating) {
        data.userRating = book.userRating;
      }
      if (book.reviewText && book.reviewText !== existing.reviewText) {
        data.reviewText = book.reviewText;
      }
      if (book.imageUrl && !existing.imageUrl) data.imageUrl = book.imageUrl;
      // Moving from to-read/currently-reading to read is worth recording
      const shelves: string[] = existing.shelves
        ? safeJsonArray(existing.shelves)
        : [];
      const exclusive = ["read", "currently-reading", "to-read"];
      if (!shelves.includes(book.shelf)) {
        data.shelves = JSON.stringify([
          book.shelf,
          ...shelves.filter((s) => !exclusive.includes(s)),
        ]);
        // Just finished (from currently-reading or to-read, or a re-read)
        if (book.shelf === "read" && inferDates) {
          const dates = existing.readDates
            ? safeJsonArray(existing.readDates)
            : existing.dateRead
              ? [existing.dateRead.toISOString()]
              : [];
          data.dateRead = finishedOn;
          data.dateReadInferred = true;
          data.readDates = JSON.stringify([...dates, finishedOn.toISOString()]);
          data.readCount = dates.length
            ? existing.readCount + 1
            : Math.max(1, existing.readCount);
        }
      }
      if (Object.keys(data).length) {
        await prisma.goodreadsBook.update({ where: { id: existing.id }, data });
        updated++;
      }
      continue;
    }

    const record = await prisma.goodreadsBook.create({
      data: {
        userId,
        goodreadsBookId: key,
        title: book.title,
        author: book.author,
        userRating: book.userRating,
        reviewText: book.reviewText,
        imageUrl: book.imageUrl,
        shelves: JSON.stringify([book.shelf]),
        dateAdded: new Date(),
        ...(book.shelf === "read" && inferDates
          ? {
              dateRead: finishedOn,
              dateReadInferred: true,
              readDates: JSON.stringify([finishedOn.toISOString()]),
            }
          : { readDates: "[]" }),
        readCount: book.shelf === "read" ? 1 : 0,
      },
    });
    byId.set(key, { ...record });
    created++;
  }
  return { created, updated };
}

function safeJsonArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export interface GoodreadsSyncResult {
  fetched: number;
  created: number;
  updated: number;
  indexed: number;
  /** Covers filled in by the weekly backfill (0 when it didn't run) */
  covers: number;
}

/** How often the cover backfill may run per profile */
const COVER_BACKFILL_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Sorted views for the cover backfill. The widget returns at most 100 books
 * per request, but each sort order reaches a different 100, so together they
 * cover most of a shelf. Covers come from Goodreads itself (no other service).
 */
const COVER_VIEWS: Array<{ shelf: string; sort: string; order: "a" | "d" }> = [
  ...(
    [
      ["date_read", "d"],
      ["date_read", "a"],
      ["date_added", "d"],
      ["date_added", "a"],
      ["title", "a"],
      ["title", "d"],
      ["author", "a"],
      ["author", "d"],
      ["rating", "d"],
      ["rating", "a"],
      ["num_pages", "d"],
      ["num_pages", "a"],
      ["avg_rating", "d"],
      ["avg_rating", "a"],
      ["date_pub", "d"],
      ["date_pub", "a"],
    ] as const
  ).map(([sort, order]) => ({ shelf: "read", sort, order })),
  ...(["currently-reading", "to-read"] as const).flatMap((shelf) =>
    (["d", "a"] as const).flatMap((order) => [
      { shelf, sort: "date_added", order },
      { shelf, sort: "title", order },
    ]),
  ),
];

/**
 * Fill in missing covers (books from the CSV export have none, and the daily
 * sync only sees the 20 most recent per shelf). Runs at most weekly per
 * profile and only while some books lack a cover; stops once all have one.
 */
export async function backfillGoodreadsCovers(
  userId: string,
  profileId: string,
  options: { force?: boolean; delayMs?: number } = {},
): Promise<number> {
  const source = await prisma.goodreadsSource.findFirst({ where: { userId } });
  if (!source) return 0;
  if (
    !options.force &&
    source.coversCheckedAt &&
    Date.now() - source.coversCheckedAt.getTime() < COVER_BACKFILL_INTERVAL_MS
  ) {
    return 0;
  }
  const missing = await prisma.goodreadsBook.findMany({
    where: { userId, imageUrl: null },
    select: { id: true, goodreadsBookId: true, title: true, author: true },
  });
  let filled = 0;
  if (missing.length) {
    const byId = new Map(missing.map((b) => [b.goodreadsBookId, b]));
    const byTitle = new Map(
      missing.map((b) => [`${normalize(b.title)}|${normalize(b.author)}`, b]),
    );
    const done = new Set<string>();
    for (const view of COVER_VIEWS) {
      if (done.size === missing.length) break;
      let books: WidgetBook[];
      try {
        books = await fetchView(profileId, view.shelf, view.sort, {
          numBooks: 100,
          order: view.order,
        });
      } catch (error) {
        console.warn(
          `[Goodreads] Cover backfill stopped: ${error instanceof Error ? error.message : error}`,
        );
        break;
      }
      for (const book of books) {
        if (!book.imageUrl) continue;
        const match =
          (book.goodreadsBookId && byId.get(book.goodreadsBookId)) ||
          byId.get(`review-${book.reviewId}`) ||
          byTitle.get(`${normalize(book.title)}|${normalize(book.author)}`);
        if (!match || done.has(match.id)) continue;
        await prisma.goodreadsBook.update({
          where: { id: match.id },
          data: { imageUrl: book.imageUrl },
        });
        done.add(match.id);
        filled++;
      }
      // Be gentle with Goodreads between requests
      await new Promise((r) => setTimeout(r, options.delayMs ?? 750));
    }
  }
  await prisma.goodreadsSource.update({
    where: { id: source.id },
    data: { coversCheckedAt: new Date() },
  });
  return filled;
}

/**
 * Sync one Goodreads user from their configured source. Throws with a clear
 * message on failure (the old RSS sync silently skipped errors).
 */
/** Books created by the widget sync (Goodreads dropped RSS in late Oct 2026). */
const WIDGET_ERA_START = new Date("2026-10-01T00:00:00Z");
/** Estimate finish dates only if the previous sync was this recent... */
const MAX_SYNC_GAP_MS = 3 * 24 * 60 * 60 * 1000;
/** ...and no more than this many books moved to "read" since then. */
const MAX_NEWLY_READ_PER_SYNC = 3;

/**
 * Books the widget sync added to "read" before finish dates were estimated:
 * use the day they were first seen. Older dateless books (from CSV exports)
 * are left alone.
 */
export async function backfillInferredReadDates(
  userId: string,
): Promise<number> {
  const rows = await prisma.goodreadsBook.findMany({
    where: {
      userId,
      dateRead: null,
      shelves: { contains: '"read"' },
      createdAt: { gte: WIDGET_ERA_START },
    },
    select: { id: true, readDates: true, dateAdded: true, createdAt: true },
  });
  // Books first seen together in one sync were a catch-up batch (after the
  // sync had been broken for a while), not finished that day: leave them
  const batchSize = new Map<number, number>();
  const minuteOf = (row: { createdAt: Date }) =>
    Math.floor(row.createdAt.getTime() / 60000);
  for (const row of rows) {
    batchSize.set(minuteOf(row), (batchSize.get(minuteOf(row)) ?? 0) + 1);
  }
  let count = 0;
  for (const row of rows) {
    if (row.readDates && safeJsonArray(row.readDates).length) continue;
    if ((batchSize.get(minuteOf(row)) ?? 0) > MAX_NEWLY_READ_PER_SYNC) continue;
    const seen = row.dateAdded ?? row.createdAt;
    const day = new Date(
      Date.UTC(seen.getUTCFullYear(), seen.getUTCMonth(), seen.getUTCDate()),
    );
    await prisma.goodreadsBook.update({
      where: { id: row.id },
      data: {
        dateRead: day,
        dateReadInferred: true,
        readDates: JSON.stringify([day.toISOString()]),
        readCount: 1,
      },
    });
    count++;
  }
  return count;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Goodreads lists the "read" shelf newest-first by each book's latest read
 * date, but the CSV export only carries one date per book (the first read),
 * and books that arrive in a catch-up batch get none. Given each listed
 * book's newest stored date (undefined when the book isn't in the library,
 * null when it has no date), estimate dates that the order proves are
 * missing: a book listed among newer books than its stored date allows was
 * read again (or first) between its neighbours.
 *
 * The longest run of stored dates that agrees with Goodreads' order is
 * trusted; a stray date that is too new is ignored rather than trusted. Books
 * between the same two trusted neighbours are spaced evenly between them.
 * Returns an estimate (YYYY-MM-DD) or null per position. Exported for tests.
 */
export function planReadOrderEstimates(
  latest: Array<string | null | undefined>,
  today: string,
): Array<string | null> {
  const n = latest.length;
  // Longest non-increasing subsequence over known dates (n is at most 100)
  const best = new Array<number>(n).fill(0);
  const prev = new Array<number>(n).fill(-1);
  let end = -1;
  for (let i = 0; i < n; i++) {
    const di = latest[i];
    if (!di) continue;
    best[i] = 1;
    for (let j = 0; j < i; j++) {
      const dj = latest[j];
      if (dj && dj >= di && best[j] + 1 > best[i]) {
        best[i] = best[j] + 1;
        prev[i] = j;
      }
    }
    // On a tie, end later: an old stray near the bottom must not win
    if (end === -1 || best[i] >= best[end]) end = i;
  }
  const trusted = new Set<number>();
  for (let i = end; i !== -1; i = prev[i]) trusted.add(i);

  const result = new Array<string | null>(n).fill(null);
  let i = 0;
  while (i < n) {
    if (trusted.has(i)) {
      i++;
      continue;
    }
    // A gap between two trusted books: [start, stop)
    const start = i;
    while (i < n && !trusted.has(i)) i++;
    const stop = i;
    if (stop >= n) break; // nothing older to anchor the estimate
    const lower = latest[stop] as string;
    let upper = today;
    for (let j = start - 1; j >= 0; j--) {
      if (trusted.has(j)) {
        upper = latest[j] as string;
        break;
      }
    }
    if (upper < lower) continue;
    const missing: number[] = [];
    for (let j = start; j < stop; j++) {
      const d = latest[j];
      if (d === undefined) continue; // not in the library
      if (d === null || d < lower) missing.push(j);
    }
    const hi = Date.parse(upper);
    const lo = Date.parse(lower);
    missing.forEach((j, k) => {
      const at = hi - ((hi - lo) * (k + 1)) / (missing.length + 1);
      result[j] = isoDay(Math.round(at / DAY_MS) * DAY_MS);
    });
  }
  return result;
}

/** Title for matching: no series/subtitle, letters and digits only */
const titleKey = (title: string) => normalize(title.split(/:\s/)[0] ?? title);

/**
 * Fill in read dates the order of the "read" shelf proves are missing (see
 * planReadOrderEstimates), and put books Goodreads lists as read back on the
 * read shelf (the old RSS sync left some on currently-reading). Estimates are
 * marked like other inferred dates, and a CSV import replaces them.
 */
export async function estimateReadDatesFromOrder(
  userId: string,
  readShelf: WidgetBook[],
  options: { today?: Date; dryRun?: boolean } = {},
): Promise<{ estimated: number; reshelved: number; changes: string[] }> {
  const today = options.today ?? new Date();
  const changes: string[] = [];
  const rows = await prisma.goodreadsBook.findMany({
    where: { userId },
    select: {
      id: true,
      goodreadsBookId: true,
      title: true,
      author: true,
      shelves: true,
      dateRead: true,
      readDates: true,
      readCount: true,
      createdAt: true,
    },
  });
  const datesOf = (row: (typeof rows)[number]) => {
    const dates = row.readDates ? safeJsonArray(row.readDates) : [];
    if (row.dateRead) dates.push(row.dateRead.toISOString());
    return dates.map((d) => d.slice(0, 10)).sort();
  };
  const byId = new Map(rows.map((r) => [r.goodreadsBookId, r]));
  const byTitle = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = `${titleKey(row.title)}|${normalize(row.author)}`;
    byTitle.set(key, [...(byTitle.get(key) ?? []), row]);
  }

  const used = new Set<string>();
  const matches = readShelf.map((book) => {
    const direct =
      (book.goodreadsBookId && byId.get(book.goodreadsBookId)) ||
      byId.get(`review-${book.reviewId}`);
    // The same book can have two rows (an RSS-era copy and a CSV copy)
    const twins =
      byTitle.get(`${titleKey(book.title)}|${normalize(book.author)}`) ?? [];
    const group = [...new Set([...(direct ? [direct] : []), ...twins])];
    const target = direct || group[0];
    if (!target || used.has(target.id)) return null;
    for (const row of group) used.add(row.id);
    const newest = group.flatMap(datesOf).sort().at(-1) ?? null;
    return { target, newest };
  });

  const plan = planReadOrderEstimates(
    matches.map((m) => (m ? m.newest : undefined)),
    isoDay(today.getTime()),
  );

  let estimated = 0;
  let reshelved = 0;
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    if (!match) continue;
    const { target } = match;
    const data: Record<string, unknown> = {};
    const shelves = target.shelves ? safeJsonArray(target.shelves) : [];
    if (!shelves.includes("read")) {
      data.shelves = JSON.stringify([
        "read",
        ...shelves.filter((s) => s !== "currently-reading" && s !== "to-read"),
      ]);
      reshelved++;
    }
    const estimate = plan[i];
    if (estimate) {
      const day = new Date(`${estimate}T00:00:00.000Z`);
      const dates = target.readDates ? safeJsonArray(target.readDates) : [];
      if (!dates.length && target.dateRead) {
        dates.push(target.dateRead.toISOString());
      }
      const next = [...new Set([...dates, day.toISOString()])].sort();
      data.dateRead = day;
      data.dateReadInferred = true;
      data.readDates = JSON.stringify(next);
      data.readCount = Math.max(target.readCount, next.length);
      // Already on the read shelf without a date since the CSV import: that
      // was an earlier, undated read, so this one is a re-read
      if (
        !dates.length &&
        shelves.includes("read") &&
        target.createdAt < WIDGET_ERA_START
      ) {
        data.readBeforeDates = true;
      }
      estimated++;
    }
    if (Object.keys(data).length) {
      changes.push(
        `${target.title}: ${estimate ? `read ~${estimate}` : ""}${data.shelves ? " (back on read)" : ""}`,
      );
    }
    if (Object.keys(data).length && !options.dryRun) {
      await prisma.goodreadsBook.update({ where: { id: target.id }, data });
    }
  }
  return { estimated, reshelved, changes };
}

export async function syncGoodreadsUser(
  userId: string,
): Promise<GoodreadsSyncResult> {
  const source = await prisma.goodreadsSource.findFirst({ where: { userId } });
  if (!source) throw new Error("No Goodreads profile configured");
  const profileId = goodreadsProfileId(source.rssFeedUrl);
  if (!profileId) {
    throw new Error(
      "Could not find a Goodreads user id in the configured URL. Use your profile URL, e.g. https://www.goodreads.com/user/show/123456-name",
    );
  }
  const repaired = await cleanLegacyGoodreadsReviews(userId);
  if (repaired) {
    console.log(
      `[Goodreads] Cleaned ${repaired} reviews saved by the old RSS parser`,
    );
  }
  const backfilled = await backfillInferredReadDates(userId);
  if (backfilled) {
    console.log(`[Goodreads] Estimated finish dates for ${backfilled} books`);
  }
  const books = await fetchRecentGoodreadsBooks(profileId);
  const { created, updated } = await importWidgetBooks(userId, books, {
    lastSyncedAt: source.lastSyncedAt,
  });
  await prisma.goodreadsSource.update({
    where: { id: source.id },
    data: { lastSyncedAt: new Date() },
  });
  // The read shelf in date order exposes re-reads and catch-up batches that
  // have no date (one request, up to 100 books)
  try {
    const readShelf = await fetchView(profileId, "read", "date_read", {
      numBooks: 100,
    });
    const { estimated, reshelved } = await estimateReadDatesFromOrder(
      userId,
      readShelf,
    );
    if (estimated || reshelved) {
      console.log(
        `[Goodreads] Estimated ${estimated} read dates from shelf order; moved ${reshelved} books back to read`,
      );
    }
  } catch (error) {
    console.warn("[Goodreads] Read-order date check failed:", error);
  }
  const indexed = await indexGoodreadsBooks(userId);
  const covers = await backfillGoodreadsCovers(userId, profileId).catch(
    (error) => {
      console.warn("[Goodreads] Cover backfill failed:", error);
      return 0;
    },
  );
  if (covers) console.log(`[Goodreads] Filled in ${covers} book covers`);
  return { fetched: books.length, created, updated, indexed, covers };
}
