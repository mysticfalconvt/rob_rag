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
): Promise<WidgetBook[]> {
  // Use the same URL shape as Goodreads' own embed code (titled path plus a
  // widget_id). The bare /custom_widget/<id> form ignores shelf and sort and
  // always returns the same cached list.
  const params = new URLSearchParams({
    cover_position: "left",
    cover_size: "small",
    num_books: "20",
    order: "d",
    shelf,
    show_author: "1",
    show_cover: "1",
    show_rating: "1",
    show_review: "1",
    show_tags: "1",
    show_title: "1",
    sort,
    widget_bg_transparent: "",
    widget_id: `${Date.now()}${VIEWS.findIndex((v) => v.shelf === shelf && v.sort === sort)}`,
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
  // The sync runs daily, so the first day a book shows up on "read" is when
  // it was finished (give or take a day). Skip this on a first-ever sync,
  // where everything on the shelf would look newly finished.
  const inferDates = existingBooks.length > 0;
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

  let created = 0;
  let updated = 0;
  for (const book of books) {
    const key = book.goodreadsBookId ?? `review-${book.reviewId}`;
    const existing =
      byId.get(key) ??
      byTitle.get(`${normalize(book.title)}|${normalize(book.author)}`);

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
}

/**
 * Sync one Goodreads user from their configured source. Throws with a clear
 * message on failure (the old RSS sync silently skipped errors).
 */
/** Books created by the widget sync (Goodreads dropped RSS in late Oct 2026). */
const WIDGET_ERA_START = new Date("2026-10-01T00:00:00Z");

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
  let count = 0;
  for (const row of rows) {
    if (row.readDates && safeJsonArray(row.readDates).length) continue;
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
  const { created, updated } = await importWidgetBooks(userId, books);
  await prisma.goodreadsSource.update({
    where: { id: source.id },
    data: { lastSyncedAt: new Date() },
  });
  const indexed = await indexGoodreadsBooks(userId);
  return { fetched: books.length, created, updated, indexed };
}
