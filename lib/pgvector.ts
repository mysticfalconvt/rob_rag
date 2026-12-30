/**
 * PostgreSQL pgvector utilities
 *
 * Helper functions for working with pgvector embeddings in PostgreSQL
 */

import prisma from "./prisma";
import type { SearchResult } from "./retrieval";

/**
 * HNSW search-list size. The default pgvector value (40) gives poor recall on
 * FILTERED vector searches: with a WHERE clause the index walk can get stuck in a
 * dominant cluster (here, calendar events are ~70% of all chunks) and miss the
 * true nearest neighbours — e.g. a search for "boat" returned calendar events
 * instead of the boat documents. A larger ef_search fixes recall for filtered
 * queries at a small latency cost. Must be applied on the SAME connection as the
 * query, so callers wrap the search in a transaction with `SET LOCAL`.
 */
const HNSW_EF_SEARCH = Math.min(
  1000,
  Math.max(64, Math.floor(Number(process.env.HNSW_EF_SEARCH) || 256)),
);

/**
 * pgvector 0.8+ iterative index scan mode. Complements the ef_search bump: it
 * keeps scanning the HNSW graph when a filter is selective and the first batch
 * doesn't yield enough matching rows (e.g. searching within a single small
 * source). "strict_order" preserves exact distance ordering. Set the env var to
 * "off" for pgvector < 0.8 (where this GUC does not exist). Whitelisted so the
 * value is safe to interpolate into SQL.
 */
const HNSW_ITERATIVE_SCAN = (() => {
  const v = (process.env.HNSW_ITERATIVE_SCAN || "strict_order").toLowerCase();
  return ["off", "strict_order", "relaxed_order"].includes(v)
    ? v
    : "strict_order";
})();

/** Apply per-query HNSW tuning on the current (transaction) connection. */
async function applyHnswTuning(tx: {
  $executeRawUnsafe: (sql: string) => Promise<unknown>;
}): Promise<void> {
  await tx.$executeRawUnsafe(`SET LOCAL hnsw.ef_search = ${HNSW_EF_SEARCH}`);
  if (HNSW_ITERATIVE_SCAN !== "off") {
    await tx.$executeRawUnsafe(
      `SET LOCAL hnsw.iterative_scan = ${HNSW_ITERATIVE_SCAN}`,
    );
  }
}

/**
 * Convert a number array embedding to PostgreSQL vector format
 * @param embedding - Array of numbers (e.g., [0.1, 0.2, ...])
 * @returns String in format "[0.1,0.2,...]" for use in SQL
 */
export function embeddingToSql(embedding: number[]): string {
  return `[${embedding.join(",")}]`;
}

/**
 * Build WHERE clause that respects custom OCR overrides
 * When a paperless doc has custom OCR, we want to exclude the paperless version
 * and only show the custom_ocr version
 * @param filePathFilter - Optional: restrict results to this document path only
 */
function buildSourceWhereClause(
  sourceFilter?:
    | "all"
    | "uploaded"
    | "synced"
    | "paperless"
    | "goodreads"
    | "custom_ocr"
    | "none"
    | string[],
  filePathFilter?: string,
): string {
  const conditions: string[] = [];

  // Restrict to a single document (single-doc chat)
  if (filePathFilter && filePathFilter.trim()) {
    const escaped = filePathFilter.replace(/'/g, "''");
    conditions.push(`"filePath" = '${escaped}'`);
  }

  // Handle source filtering
  if (sourceFilter && sourceFilter !== "all" && sourceFilter !== "none") {
    // Escape quotes: these values reach raw SQL (tool and API input)
    const quote = (s: string) => `'${String(s).replace(/'/g, "''")}'`;
    if (Array.isArray(sourceFilter)) {
      // Multiple sources
      if (sourceFilter.length > 0) {
        conditions.push(`source IN (${sourceFilter.map(quote).join(",")})`);
      }
    } else {
      // Single source
      conditions.push(`source = ${quote(sourceFilter)}`);
    }
  }

  // IMPORTANT: Exclude paperless docs that have been converted to custom OCR
  // Since custom OCR docs now have source='custom_ocr', we don't need the complex check
  // Just ensure we don't show old paperless chunks if the file has been converted
  conditions.push(`
    (source != 'paperless' OR
     NOT EXISTS (
       SELECT 1 FROM "IndexedFile"
       WHERE "IndexedFile"."filePath" = "DocumentChunk"."filePath"
       AND "IndexedFile"."source" = 'custom_ocr'
     ))
  `);

  return conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
}

/**
 * Search using pgvector cosine distance
 * @param queryEmbedding - The query vector
 * @param limit - Maximum number of results
 * @param sourceFilter - Optional source filter
 * @param filePathFilter - Optional: restrict to this document path only (single-doc chat)
 * @returns Array of search results
 */
export async function searchWithPgVector(
  queryEmbedding: number[],
  limit: number = 5,
  sourceFilter?:
    | "all"
    | "uploaded"
    | "synced"
    | "paperless"
    | "goodreads"
    | "custom_ocr"
    | "none"
    | string[],
  filePathFilter?: string,
): Promise<SearchResult[]> {
  const vectorStr = embeddingToSql(queryEmbedding);

  // Build WHERE clause for source filtering and optional single-doc filter
  const whereClause = buildSourceWhereClause(sourceFilter, filePathFilter);

  try {
    // Use cosine distance operator: <=>
    // Returns 0 for identical vectors, 2 for opposite vectors
    // We convert to similarity score: 1 - (distance / 2) to get 0-1 range
    // Run inside a transaction so `SET LOCAL hnsw.ef_search` applies to the query
    // on the same connection (raises filtered-search recall — see HNSW_EF_SEARCH).
    const results = await prisma.$transaction(async (tx) => {
      await applyHnswTuning(tx);
      return tx.$queryRawUnsafe<
        Array<{
          id: string;
          content: string;
          fileName: string;
          filePath: string;
          fileType: string | null;
          source: string;
          distance: number;
          // Optional metadata fields
          userId?: string;
          userName?: string;
          bookTitle?: string;
          bookAuthor?: string;
          userRating?: number;
          dateRead?: string;
          shelves?: string;
          paperlessId?: number;
          paperlessTitle?: string;
          paperlessTags?: string;
          paperlessCorrespondent?: string;
          chunkIndex?: number;
          totalChunks?: number;
        }>
      >(`
        SELECT
          id,
          content,
          "fileName",
          "filePath",
          "fileType",
          source,
          embedding <=> '${vectorStr}'::vector as distance,
          "userId",
          "userName",
          "bookTitle",
          "bookAuthor",
          "userRating",
          "dateRead",
          "shelves",
          "paperlessId",
          "paperlessTitle",
          "paperlessTags",
          "paperlessCorrespondent",
          "chunkIndex",
          "totalChunks"
        FROM "DocumentChunk"
        ${whereClause}
        ORDER BY embedding <=> '${vectorStr}'::vector
        LIMIT ${limit}
      `);
    });

    return results.map((r) => ({
      content: r.content,
      metadata: {
        filePath: r.filePath,
        fileName: r.fileName,
        fileType: r.fileType,
        source: r.source,
        // Include all metadata for context
        userId: r.userId,
        userName: r.userName,
        bookTitle: r.bookTitle,
        bookAuthor: r.bookAuthor,
        userRating: r.userRating,
        dateRead: r.dateRead,
        shelves: r.shelves,
        paperlessId: r.paperlessId,
        paperlessTitle: r.paperlessTitle,
        paperlessTags: r.paperlessTags,
        paperlessCorrespondent: r.paperlessCorrespondent,
        chunkIndex: r.chunkIndex,
        totalChunks: r.totalChunks,
      },
      // Convert cosine distance to similarity score (0-1 range, higher is better)
      score: 1 - r.distance / 2,
    }));
  } catch (error) {
    console.error("[pgvector] Error searching:", error);
    throw error;
  }
}

/** Keyword hits must contain at least this share of the query's words. */
const KEYWORD_MIN_COVERAGE = 0.5;
/** Score bonus for a keyword hit that contains every query word. */
const KEYWORD_BOOST = 0.15;

/**
 * Keyword (full-text) search, to complement vector search: exact terms such
 * as account or policy numbers, names and rare words are often missed by
 * embeddings. Any query word may match (OR); hits must contain at least half
 * of the meaningful words. Each hit is scored by its vector similarity plus a
 * bonus proportional to how many query words it contains, so results merge
 * cleanly with vector results. No index: ~250 ms over the whole library.
 */
export async function searchKeyword(
  query: string,
  queryEmbedding: number[],
  limit: number = 8,
  sourceFilter?: Parameters<typeof buildSourceWhereClause>[0],
  filePathFilter?: string,
): Promise<SearchResult[]> {
  const vectorStr = embeddingToSql(queryEmbedding);
  const whereClause = buildSourceWhereClause(sourceFilter, filePathFilter);
  const extra = whereClause ? `AND ${whereClause.replace(/^WHERE /, "")}` : "";
  const rows = await prisma.$queryRawUnsafe<
    Array<{
      content: string;
      fileName: string;
      filePath: string;
      fileType: string | null;
      source: string;
      chunkIndex: number | null;
      totalChunks: number | null;
      userId: string | null;
      userName: string | null;
      bookTitle: string | null;
      bookAuthor: string | null;
      userRating: number | null;
      dateRead: string | null;
      shelves: string | null;
      distance: number;
      matched: bigint | number;
      total: number;
    }>
  >(
    `
    WITH q AS (
      SELECT
        NULLIF(replace(plainto_tsquery('english', $1)::text, '&', '|'), '') AS tq,
        tsvector_to_array(to_tsvector('english', $1)) AS lex
    ),
    hits AS (
      SELECT "DocumentChunk".*,
        ts_rank_cd(to_tsvector('english', content), q.tq::tsquery) AS rank
      FROM "DocumentChunk", q
      WHERE q.tq IS NOT NULL
        AND to_tsvector('english', content) @@ q.tq::tsquery
        ${extra}
      ORDER BY rank DESC
      LIMIT ${Math.max(1, Math.floor(limit)) * 3}
    )
    SELECT hits.content, hits."fileName", hits."filePath", hits."fileType",
      hits.source, hits."chunkIndex", hits."totalChunks", hits."userId",
      hits."userName", hits."bookTitle", hits."bookAuthor", hits."userRating",
      hits."dateRead", hits.shelves,
      hits.embedding <=> '${vectorStr}'::vector AS distance,
      (SELECT count(*) FROM unnest(q.lex) l
        WHERE to_tsvector('english', hits.content) @@ to_tsquery('english', quote_literal(l))
      ) AS matched,
      cardinality(q.lex) AS total
    FROM hits, q
    ORDER BY hits.rank DESC
    `,
    query,
  );

  return rows
    .map((r) => ({ r, coverage: r.total ? Number(r.matched) / r.total : 0 }))
    .filter(({ coverage }) => coverage >= KEYWORD_MIN_COVERAGE)
    .sort((a, b) => b.coverage - a.coverage)
    .slice(0, limit)
    .map(({ r, coverage }) => ({
      content: r.content,
      metadata: {
        filePath: r.filePath,
        fileName: r.fileName,
        fileType: r.fileType,
        source: r.source,
        userId: r.userId,
        userName: r.userName,
        bookTitle: r.bookTitle,
        bookAuthor: r.bookAuthor,
        userRating: r.userRating,
        dateRead: r.dateRead,
        shelves: r.shelves,
        chunkIndex: r.chunkIndex,
        totalChunks: r.totalChunks,
        keywordMatch: true,
      },
      score: Math.min(1, 1 - r.distance / 2 + KEYWORD_BOOST * coverage),
    }));
}

/**
 * Hybrid search: combine metadata filters with vector similarity
 * This is the key advantage of pgvector - one query for both!
 */
export async function hybridSearch(
  queryEmbedding: number[],
  filters: {
    source?: string | string[];
    minRating?: number;
    maxRating?: number;
    dateStart?: string;
    dateEnd?: string;
    userId?: string;
    author?: string;
  },
  limit: number = 20,
): Promise<SearchResult[]> {
  const vectorStr = embeddingToSql(queryEmbedding);

  // Build WHERE clause dynamically
  const conditions: string[] = [];

  if (filters.source) {
    if (Array.isArray(filters.source)) {
      const sources = filters.source.map((s) => `'${s}'`).join(",");
      conditions.push(`source IN (${sources})`);
    } else {
      conditions.push(`source = '${filters.source}'`);
    }
  }

  if (filters.minRating !== undefined) {
    conditions.push(`"userRating" >= ${filters.minRating}`);
  }

  if (filters.maxRating !== undefined) {
    conditions.push(`"userRating" <= ${filters.maxRating}`);
  }

  if (filters.dateStart) {
    conditions.push(`"dateRead" >= '${filters.dateStart}'`);
  }

  if (filters.dateEnd) {
    conditions.push(`"dateRead" <= '${filters.dateEnd}'`);
  }

  if (filters.userId) {
    conditions.push(`"userId" = '${filters.userId}'`);
  }

  if (filters.author) {
    conditions.push(`"bookAuthor" ILIKE '%${filters.author}%'`);
  }

  // IMPORTANT: Exclude paperless docs that have custom OCR versions
  conditions.push(`
    (source != 'paperless' OR
     NOT EXISTS (
       SELECT 1 FROM "IndexedFile"
       WHERE "IndexedFile"."filePath" = "DocumentChunk"."filePath"
       AND "IndexedFile"."useCustomOcr" = true
       AND "IndexedFile"."sourceOverride" = 'custom_ocr'
     ))
  `);

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  try {
    const results = await prisma.$transaction(async (tx) => {
      await applyHnswTuning(tx);
      return tx.$queryRawUnsafe<
        Array<{
          id: string;
          content: string;
          fileName: string;
          filePath: string;
          fileType: string | null;
          source: string;
          distance: number;
          userId?: string;
          userName?: string;
          bookTitle?: string;
          bookAuthor?: string;
          userRating?: number;
          dateRead?: string;
          shelves?: string;
          paperlessId?: number;
          paperlessTitle?: string;
          chunkIndex?: number;
          totalChunks?: number;
        }>
      >(`
        SELECT
          id,
          content,
          "fileName",
          "filePath",
          "fileType",
          source,
          embedding <=> '${vectorStr}'::vector as distance,
          "userId",
          "userName",
          "bookTitle",
          "bookAuthor",
          "userRating",
          "dateRead",
          "shelves",
          "paperlessId",
          "paperlessTitle",
          "chunkIndex",
          "totalChunks"
        FROM "DocumentChunk"
        ${whereClause}
        ORDER BY embedding <=> '${vectorStr}'::vector
        LIMIT ${limit}
      `);
    });

    return results.map((r) => ({
      content: r.content,
      metadata: {
        filePath: r.filePath,
        fileName: r.fileName,
        fileType: r.fileType,
        source: r.source,
        userId: r.userId,
        userName: r.userName,
        bookTitle: r.bookTitle,
        bookAuthor: r.bookAuthor,
        userRating: r.userRating,
        dateRead: r.dateRead,
        shelves: r.shelves,
        paperlessId: r.paperlessId,
        paperlessTitle: r.paperlessTitle,
        chunkIndex: r.chunkIndex,
        totalChunks: r.totalChunks,
      },
      score: 1 - r.distance / 2,
    }));
  } catch (error) {
    console.error("[pgvector] Error in hybrid search:", error);
    throw error;
  }
}

/**
 * List the distinct sources present in the knowledge base (e.g. "paperless",
 * "google-calendar", "goodreads", "uploaded"). Used to fan out a balanced
 * per-source search so a dominant source can't crowd out the others.
 */
export async function listSources(): Promise<string[]> {
  try {
    const rows = await prisma.$queryRawUnsafe<Array<{ source: string }>>(
      `SELECT DISTINCT source FROM "DocumentChunk" WHERE source IS NOT NULL`,
    );
    return rows.map((r) => r.source).filter(Boolean);
  } catch (error) {
    console.error("[pgvector] Error listing sources:", error);
    return [];
  }
}

/**
 * Count chunks matching filters (for accurate counting in tools)
 */
export async function countChunks(filters: {
  source?: string | string[];
  minRating?: number;
  maxRating?: number;
  dateStart?: string;
  dateEnd?: string;
  userId?: string;
  author?: string;
}): Promise<number> {
  const conditions: string[] = [];

  if (filters.source) {
    if (Array.isArray(filters.source)) {
      const sources = filters.source.map((s) => `'${s}'`).join(",");
      conditions.push(`source IN (${sources})`);
    } else {
      conditions.push(`source = '${filters.source}'`);
    }
  }

  if (filters.minRating !== undefined) {
    conditions.push(`"userRating" >= ${filters.minRating}`);
  }

  if (filters.maxRating !== undefined) {
    conditions.push(`"userRating" <= ${filters.maxRating}`);
  }

  if (filters.dateStart) {
    conditions.push(`"dateRead" >= '${filters.dateStart}'`);
  }

  if (filters.dateEnd) {
    conditions.push(`"dateRead" <= '${filters.dateEnd}'`);
  }

  if (filters.userId) {
    conditions.push(`"userId" = '${filters.userId}'`);
  }

  if (filters.author) {
    conditions.push(`"bookAuthor" ILIKE '%${filters.author}%'`);
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  try {
    const result = await prisma.$queryRawUnsafe<Array<{ count: bigint }>>(
      `SELECT COUNT(*) as count FROM "DocumentChunk" ${whereClause}`,
    );

    return Number(result[0].count);
  } catch (error) {
    console.error("[pgvector] Error counting chunks:", error);
    return 0;
  }
}

/**
 * Insert a chunk with embedding
 */
export async function insertChunk(data: {
  id?: string;
  content: string;
  embedding: number[];
  source: string;
  fileName: string;
  filePath: string;
  fileType?: string;
  chunkIndex?: number;
  totalChunks?: number;
  // Optional metadata
  fileId?: string;
  bookId?: string;
  eventId?: string;
  userId?: string;
  userName?: string;
  bookTitle?: string;
  bookAuthor?: string;
  userRating?: number;
  dateRead?: string;
  readDates?: string;
  readCount?: number;
  shelves?: string;
  paperlessId?: number;
  paperlessTitle?: string;
  paperlessTags?: string;
  paperlessCorrespondent?: string;
  documentDate?: string;
  eventTitle?: string;
  eventStartTime?: string;
  eventEndTime?: string;
  eventLocation?: string;
  eventAttendees?: string;
  calendarName?: string;
}): Promise<string> {
  const embeddingStr = embeddingToSql(data.embedding);
  const id = data.id || crypto.randomUUID();

  try {
    await prisma.$executeRawUnsafe(`
      INSERT INTO "DocumentChunk" (
        id, content, embedding, source, "fileName", "filePath", "fileType",
        "chunkIndex", "totalChunks",
        "fileId", "bookId", "eventId",
        "userId", "userName", "bookTitle", "bookAuthor",
        "userRating", "dateRead", "readDates", "readCount", "shelves",
        "paperlessId", "paperlessTitle", "paperlessTags", "paperlessCorrespondent", "documentDate",
        "eventTitle", "eventStartTime", "eventEndTime", "eventLocation", "eventAttendees", "calendarName",
        "embeddingVersion", "lastEmbedded", "createdAt", "updatedAt"
      ) VALUES (
        '${id}', '${data.content.replace(/'/g, "''")}', '${embeddingStr}'::vector,
        '${data.source}', '${data.fileName.replace(/'/g, "''")}', '${data.filePath.replace(/'/g, "''")}', ${data.fileType ? `'${data.fileType.replace(/'/g, "''")}'` : "NULL"},
        ${data.chunkIndex || 0}, ${data.totalChunks || 1},
        ${data.fileId ? `'${data.fileId}'` : "NULL"}, ${data.bookId ? `'${data.bookId}'` : "NULL"}, ${data.eventId ? `'${data.eventId}'` : "NULL"},
        ${data.userId ? `'${data.userId}'` : "NULL"}, ${data.userName ? `'${data.userName.replace(/'/g, "''")}'` : "NULL"},
        ${data.bookTitle ? `'${data.bookTitle.replace(/'/g, "''")}'` : "NULL"}, ${data.bookAuthor ? `'${data.bookAuthor.replace(/'/g, "''")}'` : "NULL"},
        ${data.userRating || "NULL"}, ${data.dateRead ? `'${data.dateRead}'` : "NULL"},
        ${data.readDates ? `'${data.readDates}'` : "NULL"}, ${data.readCount || "NULL"},
        ${data.shelves ? `'${data.shelves.replace(/'/g, "''")}'` : "NULL"},
        ${data.paperlessId || "NULL"}, ${data.paperlessTitle ? `'${data.paperlessTitle.replace(/'/g, "''")}'` : "NULL"},
        ${data.paperlessTags ? `'${data.paperlessTags.replace(/'/g, "''")}'` : "NULL"},
        ${data.paperlessCorrespondent ? `'${data.paperlessCorrespondent.replace(/'/g, "''")}'` : "NULL"},
        ${data.documentDate ? `'${data.documentDate}'` : "NULL"},
        ${data.eventTitle ? `'${data.eventTitle.replace(/'/g, "''")}'` : "NULL"}, ${data.eventStartTime ? `'${data.eventStartTime}'` : "NULL"},
        ${data.eventEndTime ? `'${data.eventEndTime}'` : "NULL"}, ${data.eventLocation ? `'${data.eventLocation.replace(/'/g, "''")}'` : "NULL"},
        ${data.eventAttendees ? `'${data.eventAttendees.replace(/'/g, "''")}'` : "NULL"}, ${data.calendarName ? `'${data.calendarName.replace(/'/g, "''")}'` : "NULL"},
        1, NOW(), NOW(), NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        content = EXCLUDED.content,
        embedding = EXCLUDED.embedding,
        "lastEmbedded" = NOW(),
        "updatedAt" = NOW()
    `);

    return id;
  } catch (error) {
    console.error("[pgvector] Error inserting chunk:", error);
    throw error;
  }
}
