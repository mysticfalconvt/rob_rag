import type { Prisma } from "@prisma/client";
import { config, getActiveConfig } from "./config";
import { chatCompletion, parseJsonObject } from "./documents/llm";
import prisma from "./prisma";
import { parseShelfList, STATUS_SHELVES } from "./readingStats";

/**
 * "What should I read next?" for one Goodreads reader, entirely local: a
 * profile of their best-rated books, authors and shelves goes to the local
 * chat model, and its suggestions are checked against everything already on
 * their shelves. The next book of a series they rated highly comes first.
 * Results are cached per reader per day.
 */

export interface ShelfBook {
  title: string;
  author: string;
  userRating: number | null;
  shelves: string[];
  dateRead: Date | null;
}

export interface BookSuggestion {
  title: string;
  author: string;
  reason: string;
  /** Continues a series the reader rated highly */
  series: boolean;
}

export interface SuggestionsResult {
  readerId: string;
  readerName: string;
  day: string;
  generatedAt: string;
  suggestions: BookSuggestion[];
  /** Next-in-series books already on the Want to read shelf */
  upNext: BookSuggestion[];
  cached: boolean;
}

export type SuggestLlm = (
  prompt: string,
  schema: Record<string, unknown>,
) => Promise<string>;

/** "The Name of the Wind (The Kingkiller Chronicle, #1)" → series info. */
export function parseSeries(
  title: string,
): { base: string; series: string; number: number } | null {
  const m = title.match(/^(.*?)\s*\(([^()]+?),?\s*#\s*(\d+(?:\.\d+)?)\)\s*$/);
  if (!m) return null;
  return {
    base: m[1].trim(),
    series: m[2].trim(),
    number: Number(m[3]),
  };
}

/** Title for matching: no series suffix, no subtitle, no punctuation. */
export function normalizeTitle(title: string): string {
  return title
    .replace(/\s*\([^()]*#\s*\d+(?:\.\d+)?\)\s*$/, "")
    .replace(/\s*[:–—]\s.*$/, "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/^(the|a|an) /, "")
    .replace(/\s+/g, " ")
    .trim();
}

const normalizeAuthor = (a: string) =>
  a
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z ]+/g, " ")
    .split(" ")
    .filter((w) => w.length > 1)
    .pop() ?? "";

function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur.push(
        Math.min(
          prev[j] + 1,
          cur[j - 1] + 1,
          prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Fuzzy "is this book already on their shelves?" (any shelf). */
export function findOnShelves(
  title: string,
  author: string | null,
  shelf: ShelfBook[],
): ShelfBook | null {
  const t = normalizeTitle(title);
  if (!t) return null;
  const a = author ? normalizeAuthor(author) : "";
  for (const book of shelf) {
    const bt = normalizeTitle(book.title);
    if (!bt) continue;
    const sameAuthor = !a || normalizeAuthor(book.author) === a;
    if (bt === t) return book;
    if (!sameAuthor) continue;
    const [short, long] = bt.length < t.length ? [bt, t] : [t, bt];
    // "The Hobbit" vs "The Hobbit, or There and Back Again" (same author)
    if (a && short.length >= 5 && long.startsWith(`${short} `)) return book;
    if (short.length >= 10 && editDistance(bt, t, 2) <= 2) return book;
  }
  return null;
}

const isRead = (b: ShelfBook) => b.shelves.includes("read") || !!b.dateRead;

export interface SeriesContinuation {
  series: string;
  author: string;
  lastReadNumber: number;
  nextNumber: number;
  lastReadTitle: string;
  rating: number;
  /** The next book, when it is already on a shelf */
  onShelf: ShelfBook | null;
}

/**
 * Series the reader rated highly (average ≥ 4) whose next number they have
 * not read yet.
 */
export function seriesContinuations(books: ShelfBook[]): SeriesContinuation[] {
  const groups = new Map<
    string,
    { name: string; items: { book: ShelfBook; n: number }[] }
  >();
  for (const book of books) {
    const s = parseSeries(book.title);
    if (!s) continue;
    const key = s.series.toLowerCase();
    const g = groups.get(key) ?? { name: s.series, items: [] };
    g.items.push({ book, n: s.number });
    groups.set(key, g);
  }
  const out: SeriesContinuation[] = [];
  for (const g of groups.values()) {
    const read = g.items.filter((i) => isRead(i.book));
    if (!read.length) continue;
    const rated = read.filter((i) => i.book.userRating);
    if (!rated.length) continue;
    const avg =
      rated.reduce((s, i) => s + (i.book.userRating ?? 0), 0) / rated.length;
    if (avg < 4) continue;
    const last = read.reduce((a, b) => (b.n > a.n ? b : a));
    const nextNumber = Math.floor(last.n) + 1;
    const next = g.items.find((i) => Math.floor(i.n) === nextNumber);
    // Already read or reading the next one: nothing to suggest
    if (
      next &&
      (isRead(next.book) || next.book.shelves.includes("currently-reading"))
    ) {
      continue;
    }
    if (next?.book.shelves.includes("did-not-finish")) continue;
    out.push({
      series: g.name,
      author: last.book.author,
      lastReadNumber: last.n,
      nextNumber,
      lastReadTitle: last.book.title,
      rating: Math.round(avg * 10) / 10,
      onShelf: next?.book ?? null,
    });
  }
  return out.sort((a, b) => b.rating - a.rating);
}

export interface ReaderProfile {
  favorites: ShelfBook[];
  recent: ShelfBook[];
  disliked: ShelfBook[];
  authors: { name: string; books: number; rating: number }[];
  shelves: { name: string; count: number }[];
  readCount: number;
}

export function buildProfile(books: ShelfBook[]): ReaderProfile {
  const read = books.filter(isRead);
  const byDate = (a: ShelfBook, b: ShelfBook) =>
    (b.dateRead?.getTime() ?? 0) - (a.dateRead?.getTime() ?? 0);
  const favorites = read
    .filter((b) => (b.userRating ?? 0) >= 4)
    .sort((a, b) => (b.userRating ?? 0) - (a.userRating ?? 0) || byDate(a, b))
    .slice(0, 30);
  const recent = [...read].sort(byDate).slice(0, 10);
  const disliked = read
    .filter((b) => b.userRating && b.userRating <= 2)
    .slice(0, 8);

  const authors = new Map<
    string,
    { books: number; total: number; rated: number }
  >();
  for (const b of read) {
    const a = authors.get(b.author) ?? { books: 0, total: 0, rated: 0 };
    a.books++;
    if (b.userRating) {
      a.total += b.userRating;
      a.rated++;
    }
    authors.set(b.author, a);
  }
  const topAuthors = [...authors.entries()]
    .map(([name, a]) => ({
      name,
      books: a.books,
      rating: a.rated ? Math.round((a.total / a.rated) * 10) / 10 : 0,
    }))
    .filter((a) => a.rating >= 4 || (a.books >= 3 && a.rating === 0))
    .sort((a, b) => b.books * b.rating - a.books * a.rating)
    .slice(0, 12);

  const shelfCounts = new Map<string, number>();
  for (const b of books) {
    for (const s of b.shelves) {
      if (STATUS_SHELVES.has(s) || s === "did-not-finish") continue;
      shelfCounts.set(s, (shelfCounts.get(s) ?? 0) + 1);
    }
  }
  const shelves = [...shelfCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  return {
    favorites,
    recent,
    disliked,
    authors: topAuthors,
    shelves,
    readCount: read.length,
  };
}

export function buildSuggestionPrompt(
  readerName: string,
  profile: ReaderProfile,
  continuations: SeriesContinuation[],
  count = 12,
): string {
  const line = (b: ShelfBook) =>
    `- ${b.title} by ${b.author}${b.userRating ? ` (${b.userRating}★)` : ""}`;
  const list = (items: string[]) =>
    items.length ? items.join("\n") : "(none)";
  const wanted = continuations.filter((c) => !c.onShelf).slice(0, 5);
  return `You recommend books to ${readerName}, a member of a family, based on their reading history. Suggest ${count} books they have NOT read.

Rules:
- Real, published books only. Give the exact title and the author.
- Never suggest a book from the lists below.
- First suggest the next book of each series listed under SERIES TO CONTINUE (title of that exact book).
- Then a mix: more by favorite authors, and similar books by other authors that match the favorites and shelves.
- Avoid what they rated low.
- reason: one short sentence that links it to their taste, e.g. "Next in the Murderbot Diaries, which you rated 5★" or "Like Project Hail Mary: a lone problem-solver in space".
- continuesSeries: true only for the next book in a series they're reading.

READ ${profile.readCount} books. FAVORITES (highest rated)
${list(profile.favorites.map(line))}

RECENTLY READ
${list(profile.recent.map(line))}

FAVORITE AUTHORS
${list(profile.authors.map((a) => `- ${a.name} (${a.books} read${a.rating ? `, avg ${a.rating}★` : ""})`))}

THEIR SHELVES
${list(profile.shelves.map((s) => `- ${s.name} (${s.count})`))}

DIDN'T LIKE
${list(profile.disliked.map(line))}

SERIES TO CONTINUE
${list(wanted.map((c) => `- ${c.series} by ${c.author}: read up to #${c.lastReadNumber} ("${c.lastReadTitle}", avg ${c.rating}★); suggest #${c.nextNumber}`))}`;
}

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["suggestions"],
  properties: {
    suggestions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "author", "reason", "continuesSeries"],
        properties: {
          title: { type: "string" },
          author: { type: "string" },
          reason: { type: "string" },
          continuesSeries: { type: "boolean" },
        },
      },
    },
  },
} as const;

/** Clean model output: drop books on their shelves and duplicates. Pure. */
export function filterSuggestions(
  raw: unknown,
  shelf: ShelfBook[],
  max = 8,
): BookSuggestion[] {
  const items = Array.isArray((raw as { suggestions?: unknown })?.suggestions)
    ? ((raw as { suggestions: unknown[] }).suggestions as Record<
        string,
        unknown
      >[])
    : [];
  const out: BookSuggestion[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const title = typeof item?.title === "string" ? item.title.trim() : "";
    const author = typeof item?.author === "string" ? item.author.trim() : "";
    if (!title || title.length > 200) continue;
    const key = normalizeTitle(title);
    if (!key || seen.has(key)) continue;
    if (findOnShelves(title, author || null, shelf)) continue;
    seen.add(key);
    out.push({
      title,
      author: author.slice(0, 120),
      reason:
        typeof item.reason === "string" ? item.reason.trim().slice(0, 240) : "",
      series: item.continuesSeries === true,
    });
  }
  // Series continuations first, otherwise keep the model's order
  out.sort((a, b) => Number(b.series) - Number(a.series));
  return out.slice(0, max);
}

/** Today's date in the household time zone (the cache key). */
export function localDay(now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: config.USER_TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export async function loadShelf(goodreadsUserId: string): Promise<ShelfBook[]> {
  const rows = await prisma.goodreadsBook.findMany({
    where: { userId: goodreadsUserId },
    select: {
      title: true,
      author: true,
      userRating: true,
      shelves: true,
      dateRead: true,
    },
  });
  return rows.map((r) => ({
    ...r,
    userRating: r.userRating || null,
    shelves: parseShelfList(r.shelves),
  }));
}

export class SuggestionError extends Error {}

export async function getBookSuggestions(
  goodreadsUserId: string,
  options: { refresh?: boolean; llm?: SuggestLlm; now?: Date } = {},
): Promise<SuggestionsResult> {
  const reader = await prisma.goodreadsUser.findUnique({
    where: { id: goodreadsUserId },
    select: { id: true, name: true },
  });
  if (!reader) throw new SuggestionError("Reader not found");
  const day = localDay(options.now);

  if (!options.refresh) {
    const cached = await prisma.bookSuggestionCache.findUnique({
      where: { goodreadsUserId_day: { goodreadsUserId, day } },
    });
    if (cached) {
      return {
        ...(cached.suggestions as unknown as SuggestionsResult),
        cached: true,
      };
    }
  }

  const shelf = await loadShelf(goodreadsUserId);
  const profile = buildProfile(shelf);
  if (profile.readCount === 0) {
    throw new SuggestionError(
      `${reader.name.split(" ")[0]} hasn't read anything on Goodreads yet`,
    );
  }
  const continuations = seriesContinuations(shelf);
  const upNext: BookSuggestion[] = continuations
    .filter((c) => c.onShelf?.shelves.includes("to-read"))
    .map((c) => ({
      title: c.onShelf?.title ?? "",
      author: c.onShelf?.author ?? c.author,
      reason: `Next in ${c.series} (you rated it ${c.rating}★), already on your Want to read shelf`,
      series: true,
    }));

  const llm: SuggestLlm =
    options.llm ??
    (async (prompt, schema) =>
      chatCompletion({
        model: (await getActiveConfig()).CHAT_MODEL_NAME,
        messages: [{ role: "user", content: prompt }],
        maxTokens: 2000,
        temperature: 0.4,
        jsonSchema: { name: "book_suggestions", schema },
        timeoutMs: 180_000,
        retries: 1,
      }));
  let raw: unknown;
  try {
    raw = parseJsonObject(
      await llm(
        buildSuggestionPrompt(reader.name, profile, continuations),
        SCHEMA as unknown as Record<string, unknown>,
      ),
    );
  } catch (error) {
    throw new SuggestionError(
      `The chat model couldn't make suggestions: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const result: SuggestionsResult = {
    readerId: reader.id,
    readerName: reader.name,
    day,
    generatedAt: new Date().toISOString(),
    suggestions: filterSuggestions(raw, shelf),
    upNext,
    cached: false,
  };
  await prisma.bookSuggestionCache.upsert({
    where: { goodreadsUserId_day: { goodreadsUserId, day } },
    create: {
      goodreadsUserId,
      day,
      suggestions: result as unknown as Prisma.InputJsonValue,
    },
    update: { suggestions: result as unknown as Prisma.InputJsonValue },
  });
  // Old days are never read again
  await prisma.bookSuggestionCache
    .deleteMany({ where: { goodreadsUserId, day: { lt: day } } })
    .catch(() => {});
  return result;
}
