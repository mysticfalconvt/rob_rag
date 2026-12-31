import type {
  DataSourceCapabilities,
  DataSourcePlugin,
  MetadataField,
  QueryParams,
  ScanResult,
  ToolDefinition,
} from "../dataSourceRegistry";
import prisma from "../prisma";
import type { SearchResult } from "../retrieval";
import { localISODate } from "../timezone";

/**
 * Goodreads data source plugin
 */
export class GoodreadsPlugin implements DataSourcePlugin {
  name = "goodreads";
  displayName = "Goodreads Books";

  capabilities: DataSourceCapabilities = {
    supportsMetadataQuery: true,
    supportsSemanticSearch: true,
    supportsScanning: true,
    requiresAuthentication: false, // Goodreads uses per-user RSS feeds
  };

  getMetadataSchema(): MetadataField[] {
    return [
      {
        name: "userRating",
        displayName: "User Rating",
        type: "number",
        queryable: true,
        filterable: true,
        description: "Rating given by the user (0-5 stars)",
      },
      {
        name: "dateRead",
        displayName: "Date Read",
        type: "date",
        queryable: true,
        filterable: true,
        description: "Most recent date the book was read",
      },
      {
        name: "readCount",
        displayName: "Read Count",
        type: "number",
        queryable: true,
        filterable: true,
        description: "Number of times the book has been read",
      },
      {
        name: "bookAuthor",
        displayName: "Author",
        type: "string",
        queryable: true,
        filterable: true,
        description: "Book author name",
      },
      {
        name: "bookTitle",
        displayName: "Title",
        type: "string",
        queryable: true,
        filterable: true,
        description: "Book title",
      },
      {
        name: "shelves",
        displayName: "Shelves",
        type: "array",
        queryable: true,
        filterable: true,
        description: "Goodreads shelves (pipe-separated in storage)",
      },
      {
        name: "userName",
        displayName: "User Name",
        type: "string",
        queryable: true,
        filterable: true,
        description: "Name of the Goodreads user",
      },
      {
        name: "userId",
        displayName: "User ID",
        type: "string",
        queryable: true,
        filterable: true,
        description: "Internal user ID",
      },
    ];
  }

  async queryByMetadata(params: QueryParams): Promise<SearchResult[]> {
    const limit = params.limit && params.limit > 0 ? params.limit : 500;

    try {
      // Build Prisma where clause
      const where: any = {
        source: this.name,
      };

      if (params.userId) {
        where.userId = params.userId;
      } else if (params.reader || params.askingUserId) {
        // Whose shelves: the named reader, else the person asking (if they
        // have a Goodreads account), else everyone's.
        const { findReader } = await import("../readingSummary");
        const reader = await findReader(
          typeof params.reader === "string" ? params.reader : undefined,
          params.reader ? undefined : String(params.askingUserId),
        );
        if (reader) where.userId = reader.id;
        else if (params.reader) {
          throw new Error(`No Goodreads reader named ${params.reader}.`);
        }
      }

      if (params.minRating !== undefined || params.maxRating !== undefined) {
        where.userRating = {};
        if (params.minRating !== undefined) {
          where.userRating.gte = params.minRating;
        }
        if (params.maxRating !== undefined) {
          where.userRating.lte = params.maxRating;
        }
      }

      if (params.author) {
        where.bookAuthor = {
          contains: String(params.author),
          mode: "insensitive",
        };
      }

      // Read dates are calendar dates stored as UTC midnight; a bare
      // YYYY-MM-DD end date covers that whole day.
      if (params.startDate || params.endDate) {
        const bound = (value: string, end: boolean) => {
          const v = String(value).trim();
          if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
            return `${v}T${end ? "23:59:59.999" : "00:00:00.000"}Z`;
          }
          const d = new Date(v);
          if (Number.isNaN(d.getTime())) {
            throw new Error(`Couldn't read date "${v}". Use YYYY-MM-DD.`);
          }
          return d.toISOString();
        };
        where.dateRead = {};
        if (params.startDate)
          where.dateRead.gte = bound(params.startDate, false);
        if (params.endDate) where.dateRead.lte = bound(params.endDate, true);
      }

      if (params.minReadCount !== undefined) {
        where.readCount = { gte: params.minReadCount };
      }

      if (params.shelf) {
        where.shelves = { contains: params.shelf };
      }

      // Query PostgreSQL
      const chunks = await prisma.documentChunk.findMany({
        where,
        take: limit,
        orderBy: { createdAt: "desc" },
      });

      return chunks.map((chunk) => ({
        content: chunk.content,
        metadata: {
          filePath: chunk.filePath,
          fileName: chunk.fileName,
          fileType: chunk.fileType || undefined,
          bookTitle: chunk.bookTitle || undefined,
          bookAuthor: chunk.bookAuthor || undefined,
          userRating: chunk.userRating || undefined,
          dateRead: chunk.dateRead || undefined,
          readDates: chunk.readDates || undefined,
          readCount: chunk.readCount || undefined,
          shelves: chunk.shelves || undefined,
          userId: chunk.userId || undefined,
          userName: chunk.userName || undefined,
        },
        score: 1.0, // Metadata query doesn't have similarity score
      }));
    } catch (error) {
      // Surface it: the tool reports the error instead of "0 books"
      console.error("[GoodreadsPlugin] Error querying by metadata:", error);
      throw error;
    }
  }

  getAvailableTools(): ToolDefinition[] {
    return [
      {
        name: "search_goodreads_books",
        description:
          "Find and count books on Goodreads shelves by author, rating, date read or shelf (all filters optional and combinable). Returns an ACCURATE count plus the list. For a whole year/month recap or stats use goodreads_reading_summary instead.",
        parameters: [
          {
            name: "reader",
            type: "string",
            required: false,
            description:
              "Reader's first name (e.g. Kathy). Omit for the person asking.",
          },
          {
            name: "author",
            type: "string",
            required: false,
            description: "Author name (partial match)",
          },
          {
            name: "minRating",
            type: "number",
            required: false,
            description: "Minimum stars, 1-5 (5 = only 5-star books)",
          },
          {
            name: "maxRating",
            type: "number",
            required: false,
            description: "Maximum stars, 1-5",
          },
          {
            name: "startDate",
            type: "string",
            required: false,
            description: "Read on or after, YYYY-MM-DD",
          },
          {
            name: "endDate",
            type: "string",
            required: false,
            description: "Read on or before, YYYY-MM-DD (inclusive)",
          },
          {
            name: "shelf",
            type: "string",
            required: false,
            description: "Shelf name, e.g. read, currently-reading, to-read",
          },
        ],
      },
      {
        name: "goodreads_reading_summary",
        description:
          "Complete reading summary for one reader over a period: books finished, pages, average rating and rating spread, most-read authors, books per month, 5-star books, longest/shortest, re-reads, and a one-line-per-book list (date, title, author, rating, pages). USE THIS for any question about what someone read in a year or month, reading stats or totals, a 'year in books' / 'wrapped' style recap, or favorite books of a period. One call returns everything; don't search month by month.",
        parameters: [
          {
            name: "reader",
            type: "string",
            required: false,
            description:
              "First name of the reader (e.g. Kathy). Omit for the person asking.",
          },
          {
            name: "year",
            type: "number",
            required: false,
            description:
              "Calendar year, e.g. 2026. Use this OR startDate/endDate. Defaults to the current year.",
          },
          {
            name: "startDate",
            type: "string",
            required: false,
            description:
              "Start date (YYYY-MM-DD), for periods other than a whole year",
          },
          {
            name: "endDate",
            type: "string",
            required: false,
            description: "End date (YYYY-MM-DD), inclusive",
          },
        ],
        hasCustomExecution: true,
      },
      {
        name: "suggest_books",
        description:
          "Suggest what a household member should read next, based on their Goodreads ratings, favorite authors and shelves (prefers the next book of series they rated highly). Uses only local data. Use when someone asks for book recommendations or what to read next.",
        parameters: [
          {
            name: "reader",
            type: "string",
            required: false,
            description:
              "First name of the reader (e.g. Gemma). Omit for the person asking.",
          },
        ],
        hasCustomExecution: true,
      },
    ];
  }

  async executeTool(toolName: string, params: QueryParams): Promise<string> {
    if (toolName === "goodreads_reading_summary") {
      return this.readingSummary(params);
    }
    if (toolName !== "suggest_books") return `Unknown tool: ${toolName}`;
    try {
      const { getBookSuggestions } = await import("../bookSuggestions");
      const name =
        typeof params.reader === "string" ? params.reader.trim() : "";
      const reader = name
        ? await prisma.goodreadsUser.findFirst({
            where: {
              OR: [
                { name: { startsWith: name, mode: "insensitive" } },
                { person: { name: { startsWith: name, mode: "insensitive" } } },
              ],
            },
            select: { id: true },
          })
        : params.userId
          ? await prisma.goodreadsUser.findFirst({
              where: { person: { userId: String(params.userId) } },
              select: { id: true },
            })
          : null;
      if (!reader) {
        return name
          ? `No Goodreads reader named ${name}.`
          : "I don't know whose shelves to use. Ask again with the reader's name.";
      }
      const r = await getBookSuggestions(reader.id);
      const line = (s: { title: string; author: string; reason: string }) =>
        `- ${s.title}${s.author ? ` by ${s.author}` : ""}${s.reason ? `: ${s.reason}` : ""}`;
      const parts = [`Book suggestions for ${r.readerName}:`];
      if (r.upNext.length) {
        parts.push("Already on their Want to read shelf, next in a series:");
        parts.push(...r.upNext.map(line));
      }
      parts.push(
        ...(r.suggestions.length ? r.suggestions.map(line) : ["(none)"]),
      );
      parts.push(`(Books page: /books?user=${r.readerId}&view=next)`);
      return parts.join("\n");
    } catch (error) {
      return `Couldn't make suggestions: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private async readingSummary(params: QueryParams): Promise<string> {
    try {
      const { findReader, getReadingSummary } = await import(
        "../readingSummary"
      );
      const name = typeof params.reader === "string" ? params.reader : "";
      const reader = await findReader(
        name,
        params.userId ? String(params.userId) : undefined,
      );
      if (!reader) {
        const readers = await prisma.goodreadsUser.findMany({
          select: { name: true },
        });
        return `${name ? `No Goodreads reader named ${name}.` : "I don't know whose shelves to use."} Readers: ${readers.map((r) => r.name).join(", ")}. Ask again with the reader's name.`;
      }
      const ymd = /^\d{4}-\d{2}-\d{2}$/;
      const year =
        Number.isInteger(Number(params.year)) && Number(params.year) > 1900
          ? Number(params.year)
          : Number(localISODate().slice(0, 4));
      const from =
        typeof params.startDate === "string" && ymd.test(params.startDate)
          ? params.startDate
          : `${year}-01-01`;
      const to =
        typeof params.endDate === "string" && ymd.test(params.endDate)
          ? params.endDate
          : typeof params.startDate === "string" && ymd.test(params.startDate)
            ? localISODate()
            : `${year}-12-31`;
      return await getReadingSummary(reader.id, reader.name, from, to);
    } catch (error) {
      return `Couldn't build the reading summary: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  async scan(options?: any): Promise<ScanResult> {
    try {
      const { indexGoodreadsBooks } = await import("../goodreads");
      const { syncGoodreadsUser } = await import("../goodreadsWidget");

      let totalSynced = 0;
      let goodreadsCount = 0;

      const users = await prisma.goodreadsUser.findMany({
        include: {
          goodreadsSources: true,
          _count: {
            select: { goodreadsBooks: true },
          },
        },
      });

      console.log(`[GoodreadsPlugin] Found ${users.length} users to process`);

      // Step 1: Sync RSS feeds for users that have them configured
      for (const user of users) {
        if (user.goodreadsSources) {
          const source = user.goodreadsSources;
          try {
            console.log(`[GoodreadsPlugin] Syncing Goodreads for ${user.name}`);
            const syncResult = await syncGoodreadsUser(user.id);
            totalSynced += syncResult.created + syncResult.updated;
            console.log(
              `[GoodreadsPlugin] Synced ${syncResult.fetched} recent books for ${user.name} (${syncResult.created} new, ${syncResult.updated} updated)`,
            );
          } catch (error) {
            console.error(
              `[GoodreadsPlugin] Error syncing Goodreads for ${user.name}:`,
              error,
            );
          }
        }
      }

      // Step 2: Re-fetch users with updated book counts
      const updatedUsers = await prisma.goodreadsUser.findMany({
        include: {
          _count: {
            select: { goodreadsBooks: true },
          },
        },
      });

      // Step 3: Index all books
      for (const user of updatedUsers) {
        console.log(
          `[GoodreadsPlugin] Indexing ${user._count.goodreadsBooks} books for ${user.name}`,
        );
        const count = await indexGoodreadsBooks(user.id);
        goodreadsCount += count;
        console.log(`✅ Indexed ${count} books for ${user.name}`);
      }

      return {
        indexed: goodreadsCount,
        updated: totalSynced,
        deleted: 0,
      };
    } catch (error) {
      console.error("[GoodreadsPlugin] Error during scan:", error);
      return {
        indexed: 0,
        deleted: 0,
        errors: [error instanceof Error ? error.message : "Unknown error"],
      };
    }
  }

  async isConfigured(): Promise<boolean> {
    try {
      const userCount = await prisma.goodreadsUser.count();
      return userCount > 0;
    } catch (error) {
      console.error("[GoodreadsPlugin] Error checking configuration:", error);
      return false;
    }
  }
}

// Export singleton instance
export const goodreadsPlugin = new GoodreadsPlugin();
