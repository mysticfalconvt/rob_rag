import Papa from "papaparse";
import { parseStringPromise } from "xml2js";
import prisma from "./prisma";

export interface CSVBookRow {
  "Book Id": string;
  Title: string;
  Author: string;
  "Author l-f": string;
  "Additional Authors": string;
  ISBN: string;
  ISBN13: string;
  "My Rating": string;
  "Average Rating": string;
  Publisher: string;
  Binding: string;
  "Number of Pages": string;
  "Year Published": string;
  "Original Publication Year": string;
  "Date Read": string;
  "Date Added": string;
  Bookshelves: string;
  "Bookshelves with positions": string;
  "Exclusive Shelf": string;
  "My Review": string;
  Spoiler: string;
  "Private Notes": string;
  "Read Count": string;
  "Owned Copies": string;
}

export interface ParsedBook {
  goodreadsBookId: string;
  title: string;
  author: string;
  additionalAuthors?: string;
  isbn?: string;
  isbn13?: string;
  userRating?: number;
  averageRating?: number;
  dateRead?: Date;
  readDates?: string; // JSON array of ISO date strings
  dateAdded?: Date;
  shelves?: string;
  reviewText?: string;
  spoiler: boolean;
  privateNotes?: string;
  pages?: number;
  yearPublished?: number;
  readCount: number;
}

/**
 * Parse Goodreads CSV export file
 */
export function parseGoodreadsCSV(csvContent: string): ParsedBook[] {
  const result = Papa.parse<CSVBookRow>(csvContent, {
    header: true,
    skipEmptyLines: true,
  });

  if (result.errors.length > 0) {
    console.error("CSV parsing errors:", result.errors);
  }

  return result.data.map((row) => {
    const book: ParsedBook = {
      goodreadsBookId: row["Book Id"],
      title: row.Title,
      author: row.Author,
      additionalAuthors: row["Additional Authors"] || undefined,
      isbn: cleanISBN(row.ISBN),
      isbn13: cleanISBN(row.ISBN13),
      userRating: parseRating(row["My Rating"]),
      averageRating: parseFloat(row["Average Rating"]) || undefined,
      dateRead: parseDate(row["Date Read"]),
      dateAdded: parseDate(row["Date Added"]),
      shelves: parseShelves(row.Bookshelves, row["Exclusive Shelf"]),
      reviewText: row["My Review"] || undefined,
      spoiler: row.Spoiler === "true",
      privateNotes: row["Private Notes"] || undefined,
      pages: parseInt(row["Number of Pages"]) || undefined,
      yearPublished: parseInt(row["Year Published"]) || undefined,
      readCount: parseInt(row["Read Count"]) || 1,
    };
    return book;
  });
}

/**
 * Parse Goodreads RSS feed
 */
export async function parseGoodreadsRSS(
  rssContent: string,
): Promise<ParsedBook[]> {
  const result = await parseStringPromise(rssContent);
  const items = result.rss?.channel?.[0]?.item || [];

  return items.map((item: any) => {
    const userRating = parseInt(item.user_rating?.[0]) || undefined;
    const averageRating = parseFloat(item.average_rating?.[0]) || undefined;
    const dateRead = parseDate(item.user_read_at?.[0]);
    const dateAdded = parseDate(item.user_date_created?.[0]);
    const bookId = extractBookIdFromLink(item.book_id?.[0] || item.link?.[0]);

    // Parse shelves from RSS (comma-separated string)
    const shelvesString = item.user_shelves?.[0];
    let shelvesJson;
    if (shelvesString) {
      const shelvesArray = shelvesString
        .split(",")
        .map((s: string) => s.trim())
        .filter(Boolean);
      shelvesJson = JSON.stringify(shelvesArray);
    }

    const book: ParsedBook = {
      goodreadsBookId: bookId,
      title: item.title?.[0] || "",
      author: item.author_name?.[0] || "",
      isbn: item.isbn?.[0] || undefined,
      userRating,
      averageRating,
      dateRead,
      dateAdded,
      reviewText: stripHtml(item.description?.[0]) || undefined,
      pages: parseInt(item.book_published?.[0]) || undefined,
      shelves: shelvesJson,
      spoiler: false,
      readCount: 1,
    };
    return book;
  });
}

/**
 * The old RSS parser stored Goodreads' metadata block ("author: … average
 * rating: … shelves: … review: <text>") as the review. Keep only the text after
 * "review:"; returns the input unchanged when it isn't that block.
 */
export function cleanRssReviewText(text: string | null): string | null {
  if (!text) return text;
  if (!/average rating:/i.test(text) || !/review:/i.test(text)) return text;
  const review = text.slice(text.toLowerCase().lastIndexOf("review:") + 7);
  return review.replace(/\s+/g, " ").trim() || null;
}

/** One-off repair of reviews saved by the old RSS parser (idempotent). */
export async function cleanLegacyGoodreadsReviews(
  userId?: string,
): Promise<number> {
  const rows = await prisma.goodreadsBook.findMany({
    where: {
      ...(userId ? { userId } : {}),
      reviewText: { contains: "average rating:" },
    },
    select: { id: true, reviewText: true },
  });
  for (const row of rows) {
    await prisma.goodreadsBook.update({
      where: { id: row.id },
      data: { reviewText: cleanRssReviewText(row.reviewText) },
    });
  }
  return rows.length;
}

/**
 * Import books for a user from parsed data
 */
export async function importBooksForUser(
  userId: string,
  books: ParsedBook[],
): Promise<{ created: number; updated: number }> {
  let created = 0;
  let updated = 0;

  for (const book of books) {
    let existing = await prisma.goodreadsBook.findUnique({
      where: {
        userId_goodreadsBookId: {
          userId,
          goodreadsBookId: book.goodreadsBookId,
        },
      },
    });
    // The shelf-widget sync creates books without a real Goodreads id when
    // the cover has none ("review-<id>"); adopt them instead of duplicating
    if (!existing && book.title) {
      existing = await prisma.goodreadsBook.findFirst({
        where: {
          userId,
          goodreadsBookId: { startsWith: "review-" },
          title: { equals: book.title, mode: "insensitive" },
        },
      });
    }

    if (existing) {
      // Parse existing read dates
      let existingDates: string[] = [];
      if (existing.readDates) {
        try {
          existingDates = JSON.parse(existing.readDates);
        } catch (e) {
          console.error("Error parsing existing readDates:", e);
        }
      } else if (existing.dateRead) {
        // Migrate old single dateRead to array
        existingDates = [existing.dateRead.toISOString()];
      }

      // A date the daily sync estimated gives way to the export's real one
      const replacesEstimate = existing.dateReadInferred && !!book.dateRead;
      if (replacesEstimate && existing.dateRead) {
        const estimate = existing.dateRead.toISOString();
        existingDates = existingDates.filter((d) => d !== estimate);
      }

      // Check if this is a new read date
      const newDateStr = book.dateRead?.toISOString();
      const isNewRead = newDateStr && !existingDates.includes(newDateStr);

      let updatedDates = existingDates;
      let updatedReadCount = replacesEstimate
        ? Math.max(1, existingDates.length)
        : existing.readCount;

      if (isNewRead && newDateStr) {
        updatedDates = [...existingDates, newDateStr].sort(); // Sort chronologically
        // The first known date is not a re-read (books from the shelf-widget
        // sync start without dates); take the export's own read count then
        updatedReadCount =
          existingDates.length === 0
            ? Math.max(book.readCount || 1, existing.readCount)
            : replacesEstimate
              ? existingDates.length + 1
              : existing.readCount + 1;
      }

      const updateData = {
        ...book,
        readCount: updatedReadCount,
        dateRead: book.dateRead || existing.dateRead, // Keep most recent
        ...(replacesEstimate ? { dateReadInferred: false } : {}),
        readDates: JSON.stringify(updatedDates),
      };

      await prisma.goodreadsBook.update({
        where: { id: existing.id },
        data: updateData,
      });
      updated++;
    } else {
      // New book - initialize readDates array
      const readDatesArray = book.dateRead ? [book.dateRead.toISOString()] : [];

      await prisma.goodreadsBook.create({
        data: {
          userId,
          ...book,
          readDates: JSON.stringify(readDatesArray),
        },
      });
      created++;
    }
  }

  return { created, updated };
}

/**
 * Index books for a user into RAG system (PostgreSQL with pgvector)
 * @param userId - User ID to index books for
 * @param onlyNew - If true, only index books that haven't been indexed or have been updated (incremental)
 */
export async function indexGoodreadsBooks(
  userId: string,
  onlyNew: boolean = true,
): Promise<number> {
  const { generateEmbedding } = await import("./ai");

  // Get user with books
  const user = await prisma.goodreadsUser.findUnique({
    where: { id: userId },
    include: {
      goodreadsBooks: true,
    },
  });

  if (!user) {
    throw new Error("User not found");
  }

  console.log(
    `[indexGoodreadsBooks] User ${user.name} has ${user.goodreadsBooks.length} books`,
  );

  // Generate chunks and embeddings (incremental mode by default)
  let indexed = 0;
  let skipped = 0;

  for (const book of user.goodreadsBooks) {
    const filePath = `goodreads://${userId}/${book.id}`;

    // Check if book needs indexing (incremental mode)
    if (onlyNew) {
      const existingFile = await prisma.indexedFile.findUnique({
        where: { filePath },
      });

      // Skip if already indexed and book hasn't been updated since last index
      if (existingFile && existingFile.lastIndexed && book.updatedAt) {
        if (book.updatedAt <= existingFile.lastIndexed) {
          skipped++;
          continue; // Skip this book, already up-to-date
        }
      }
    }

    // Book needs indexing - delete old chunk for THIS book only
    await prisma.documentChunk.deleteMany({
      where: {
        bookId: book.id,
        userId: userId,
      },
    });

    const chunkText = generateBookChunk(user.name, book);
    const embedding = await generateEmbedding(chunkText);

    const shelves = book.shelves ? JSON.parse(book.shelves) : [];

    // Parse read dates for storage
    let readDates: string[] = [];
    if (book.readDates) {
      try {
        readDates = JSON.parse(book.readDates);
      } catch (e) {
        console.error("Error parsing readDates for indexing:", e);
      }
    }

    // Create or update IndexedFile entry for this book
    const now = new Date();
    await prisma.indexedFile.upsert({
      where: { filePath },
      update: {
        chunkCount: 1,
        lastIndexed: now,
        lastModified: book.updatedAt || now,
        status: "indexed",
      },
      create: {
        filePath,
        fileHash: book.id, // Use book ID as hash
        chunkCount: 1,
        lastIndexed: now,
        lastModified: book.updatedAt || now,
        status: "indexed",
        source: "goodreads",
      },
    });

    // Create DocumentChunk with pgvector embedding using raw SQL
    const { v4: uuidv4 } = await import("uuid");
    const chunkId = uuidv4();
    const embeddingStr = `[${embedding.join(",")}]`;

    await prisma.$executeRaw`
      INSERT INTO "DocumentChunk" (
        id, content, embedding, source, "fileName", "filePath", "fileType",
        "bookId", "chunkIndex", "totalChunks", "userId", "userName",
        "bookTitle", "bookAuthor", "userRating", "dateRead", "readDates",
        "readCount", shelves, "embeddingVersion", "lastEmbedded",
        "createdAt", "updatedAt"
      ) VALUES (
        ${chunkId}, ${chunkText}, ${embeddingStr}::vector, ${"goodreads"},
        ${book.title}, ${filePath}, ${"goodreads"}, ${book.id}, ${0}, ${1},
        ${userId}, ${user.name}, ${book.title}, ${book.author},
        ${book.userRating}, ${book.dateRead?.toISOString()}, ${readDates.join("|")},
        ${book.readCount}, ${shelves.join("|")}, ${1}, NOW(), NOW(), NOW()
      )
    `;
    indexed++;
  }

  console.log(
    `[indexGoodreadsBooks] Successfully indexed ${indexed} books for user ${user.name}${onlyNew ? ` (skipped ${skipped} unchanged)` : ""}`,
  );

  return indexed;
}

/**
 * Generate RAG document chunk for a book
 */
export function generateBookChunk(userName: string, book: any): string {
  const parts: string[] = [];

  // Basic info (the verb follows the exclusive shelf)
  let shelfList: string[] = [];
  try {
    const parsed = book.shelves ? JSON.parse(book.shelves) : [];
    if (Array.isArray(parsed)) shelfList = parsed;
  } catch {
    // comma-separated legacy value; handled below
  }
  const verb = shelfList.includes("to-read")
    ? "wants to read"
    : shelfList.includes("currently-reading")
      ? "is currently reading"
      : "read";
  parts.push(`${userName} ${verb} "${book.title}" by ${book.author}`);

  // Reading dates - handle multiple reads
  let readDates: string[] = [];
  if (book.readDates) {
    try {
      readDates = JSON.parse(book.readDates);
    } catch (e) {
      // Fall back to single dateRead
      if (book.dateRead) {
        readDates = [new Date(book.dateRead).toISOString()];
      }
    }
  } else if (book.dateRead) {
    readDates = [new Date(book.dateRead).toISOString()];
  }

  if (readDates.length === 0 && verb === "read" && book.dateAdded) {
    const added = new Date(book.dateAdded).toLocaleDateString("en-US", {
      month: "long",
      year: "numeric",
    });
    parts.push(`(marked read around ${added})`);
  }

  if (readDates.length > 0) {
    if (readDates.length === 1 && book.dateReadInferred) {
      const date = new Date(readDates[0]).toLocaleDateString("en-US", {
        month: "long",
        day: "numeric",
        year: "numeric",
      });
      parts.push(`finishing around ${date}`);
    } else if (readDates.length === 1) {
      const date = new Date(readDates[0]);
      const monthYear = date.toLocaleDateString("en-US", {
        month: "long",
        year: "numeric",
      });
      parts.push(`in ${monthYear}`);
    } else {
      // Multiple reads
      const formattedDates = readDates.map((d) => {
        const date = new Date(d);
        return date.toLocaleDateString("en-US", {
          month: "long",
          year: "numeric",
        });
      });
      parts.push(`${book.readCount} times (${formattedDates.join(", ")})`);
    }
  }

  // Rating
  if (book.userRating !== null && book.userRating > 0) {
    parts.push(`and rated it ${book.userRating} stars`);
  }

  let mainText = parts.join(" ") + ".";

  // Shelves
  if (book.shelves) {
    try {
      const shelves = JSON.parse(book.shelves);
      if (Array.isArray(shelves) && shelves.length > 0) {
        mainText += ` Shelved as: ${shelves.join(", ")}.`;
      }
    } catch (error) {
      // If shelves is not valid JSON, treat it as a comma-separated string
      const shelvesArray = book.shelves
        .split(",")
        .map((s: string) => s.trim())
        .filter(Boolean);
      if (shelvesArray.length > 0) {
        mainText += ` Shelved as: ${shelvesArray.join(", ")}.`;
      }
    }
  }

  // Review
  const review = cleanRssReviewText(book.reviewText ?? null);
  if (review?.trim()) {
    mainText += ` Review: ${review}`;
  }

  // Additional metadata
  const metadata: string[] = [];
  if (book.pages) metadata.push(`${book.pages} pages`);
  if (book.yearPublished) metadata.push(`published ${book.yearPublished}`);
  if (metadata.length > 0) {
    mainText += ` (${metadata.join(", ")})`;
  }

  return mainText;
}

// Helper functions

function cleanISBN(isbn: string): string | undefined {
  if (!isbn) return undefined;
  // Remove ="..." wrapping that Goodreads adds
  return isbn.replace(/^="?(.+?)"?$/, "$1") || undefined;
}

function parseRating(rating: string): number | undefined {
  const parsed = parseInt(rating);
  return parsed > 0 ? parsed : undefined;
}

function parseDate(dateStr: string): Date | undefined {
  if (!dateStr) return undefined;
  const date = new Date(dateStr);
  return isNaN(date.getTime()) ? undefined : date;
}

function parseShelves(bookshelves: string, exclusiveShelf: string): string {
  const shelves = new Set<string>();

  if (bookshelves) {
    bookshelves.split(",").forEach((shelf) => shelves.add(shelf.trim()));
  }

  if (exclusiveShelf) {
    shelves.add(exclusiveShelf.trim());
  }

  return JSON.stringify(Array.from(shelves).filter((s) => s));
}

function extractBookIdFromLink(link: string): string {
  // Extract book ID from Goodreads URL or return as-is if already an ID
  const match = link?.match(/\/book\/show\/(\d+)/);
  return match ? match[1] : link || "";
}

function stripHtml(html: string): string {
  if (!html) return "";
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .trim();
}
