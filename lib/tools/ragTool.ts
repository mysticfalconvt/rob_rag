import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import { visibleDocumentWhere } from "../documents/visibility";
import { readFileContent } from "../files";
import {
  retrieveAdditionalContext,
  shouldRetrieveMore,
} from "../iterativeRetrieval";
import type { LLMCallMetrics } from "../llmTracking";
import prisma from "../prisma";
import { routeQuery } from "../queryRouter";
import { balancedSearch, type SearchResult, search } from "../retrieval";

export interface RagToolConfig {
  sourceFilter: string | string[] | undefined;
  sourceCount: number;
  documentPath: string | null;
  /** Scoped chat: search only these document paths (document://id). */
  scopePaths?: string[] | null;
  userName: string | null;
  userBio: string | null;
  isFirstMessage: boolean;
  conversationHistory: any[];
  onEmbeddingMetrics?: (metrics: LLMCallMetrics) => void | Promise<void>;
  /** Callback to report structured search results back to the caller for source attribution */
  onSearchResults?: (results: SearchResult[]) => void;
}

/**
 * Create a per-request RAG tool that encapsulates the full retrieval flow:
 * query enhancement, smart search, context optimization, and iterative retrieval.
 */
export function createRagTool(config: RagToolConfig): DynamicStructuredTool {
  return new DynamicStructuredTool({
    name: "search_knowledge_base",
    description:
      `Search the user's personal knowledge base including their synced files, uploaded documents, ` +
      `books (Goodreads), their document library (bills, tax forms, scans, letters), and Google Calendar events. ` +
      `Use this tool when the user asks about their personal data, documents, books they've read, ` +
      `calendar events, notes, or any stored information. ` +
      `Do NOT use this for general knowledge questions you can answer directly (jokes, definitions, math, common facts). ` +
      `When in doubt about whether the user is asking about personal data, use this tool.`,
    schema: z.object({
      query: z
        .string()
        .describe(
          "The search query to find relevant documents. Rephrase the user's question as a clear search query.",
        ),
      source_filter: z
        .enum([
          "all",
          "goodreads",
          "document",
          "uploaded",
          "synced",
          "google-calendar",
        ])
        .optional()
        .describe(
          "Optional: filter to search only a specific data source. Use 'goodreads' for books, " +
            "'document' for the document library, 'google-calendar' for calendar events, etc. " +
            "Default is to search all sources.",
        ),
    }),
    func: async ({ query, source_filter }) => {
      try {
        console.log(
          `[RAGTool] Searching knowledge base: "${query.substring(0, 80)}"`,
        );

        // Determine effective source filter (UI filter takes precedence)
        const effectiveFilter = resolveSourceFilter(
          config.sourceFilter,
          source_filter,
        );

        // Scoped chat ("chat about these documents"): only chunks from the
        // documents in scope.
        if (config.scopePaths) {
          const results = await search(
            query,
            25,
            undefined,
            config.onEmbeddingMetrics,
            config.scopePaths,
          );
          if (results.length === 0) {
            return "No passages in the selected documents matched this search. Try other words, or use get_document on one of the listed documents.";
          }
          config.onSearchResults?.(results);
          return (await buildContextFromResults(results)).join("\n\n");
        }

        // Single-document mode
        if (config.documentPath) {
          return await searchSingleDocument(
            config.documentPath,
            query,
            config.onEmbeddingMetrics,
          );
        }

        // The agent writes this query itself with the whole conversation in
        // view, so follow-ups ("what about the second one?") arrive already
        // resolved — no separate rephrasing model call.
        //
        // We deliberately do NOT inject the user's name/bio into the embedding
        // query. Doing so poisons semantic search: e.g. prefixing "User: Rob
        // Boskind\nBackground: ..." to "boat" made the nearest chunks calendar
        // events named "Rob ..." instead of the user's boat documents. User
        // context belongs in the system prompt, not the retrieval query.
        const searchQuery = query;

        // Route query (used to decide whether iterative retrieval is worthwhile
        // on the single-source path).
        const queryRoute = routeQuery(
          query,
          config.isFirstMessage,
          config.conversationHistory,
        );

        // Execute search
        const clampedSourceCount = Math.max(
          1,
          Math.min(35, config.sourceCount),
        );
        let searchResults: SearchResult[];
        let didBalanced = false;

        if (!effectiveFilter || effectiveFilter === "all") {
          // Balanced multi-source search: pull the best few from EACH source so a
          // dominant source (e.g. calendar events) can't crowd out the source
          // that holds the answer.
          console.log("[RAGTool] Balanced multi-source search");
          searchResults = await balancedSearch(
            searchQuery,
            config.onEmbeddingMetrics,
          );
          didBalanced = true;
        } else {
          // Specific source(s) requested — search just those.
          searchResults = await search(
            searchQuery,
            clampedSourceCount,
            effectiveFilter as any,
            config.onEmbeddingMetrics,
          );
        }

        if (searchResults.length === 0) {
          return "No relevant documents found in the knowledge base for this query.";
        }

        // Report structured results back for source attribution
        if (config.onSearchResults) {
          config.onSearchResults(searchResults);
        }

        // Context optimization: group by file, load full content for small files
        const contextParts = await buildContextFromResults(searchResults);

        // Iterative retrieval: only for the single-source path. The balanced
        // multi-source search already spans every source, so topping it up would
        // just reintroduce source imbalance.
        if (
          !didBalanced &&
          !queryRoute.skipIterativeRetrieval &&
          searchResults.length < 35
        ) {
          const additionalContext = await tryIterativeRetrieval(
            query,
            searchResults,
            effectiveFilter,
            contextParts,
          );
          if (additionalContext.length > 0) {
            contextParts.push(...additionalContext);
          }
        }

        const context = contextParts.join("\n\n");
        console.log(
          `[RAGTool] Returning ${searchResults.length} results, ${context.length} chars`,
        );
        return context;
      } catch (error) {
        console.error("[RAGTool] Error:", error);
        return `Error searching knowledge base: ${error instanceof Error ? error.message : "Unknown error"}`;
      }
    },
  });
}

/**
 * Resolve the effective source filter: UI filter takes precedence over LLM's choice.
 */
function resolveSourceFilter(
  uiFilter: string | string[] | undefined,
  llmFilter: string | undefined,
): string | string[] | undefined {
  // If UI has a specific filter set (not "all" or undefined), enforce it
  if (uiFilter && uiFilter !== "all" && uiFilter !== "none") {
    return uiFilter;
  }
  // Otherwise use LLM's suggestion. Paperless documents not yet imported
  // into the library still count as library documents.
  if (llmFilter === "document") return ["document", "paperless"];
  return llmFilter || "all";
}

const LIBRARY_DOCUMENT_PREFIX = "document://";

/**
 * Single-document chat about a library document: small documents are given
 * whole, with their metadata; larger ones are searched chunk by chunk.
 */
async function searchLibraryDocument(
  documentPath: string,
  query: string,
  onEmbeddingMetrics?: (metrics: LLMCallMetrics) => void | Promise<void>,
): Promise<string> {
  const id = documentPath.slice(LIBRARY_DOCUMENT_PREFIX.length);
  const doc = await prisma.document.findFirst({
    // Someone else's private document reads as missing
    where: { AND: [{ id }, visibleDocumentWhere()] },
    include: {
      documentType: true,
      correspondent: true,
      people: { include: { person: true } },
      tags: { include: { tag: true } },
    },
  });
  if (!doc) return `Document not found: ${documentPath}`;

  const custom = Object.entries(
    (doc.customFields as Record<string, unknown> | null) ?? {},
  )
    .filter(([k, v]) => k !== "paperless" && v !== null && v !== "")
    .map(([k, v]) => `${k}: ${String(v)}`);
  const header = [
    `Document: ${doc.title}`,
    doc.documentType ? `Type: ${doc.documentType.name}` : null,
    doc.correspondent ? `From: ${doc.correspondent.name}` : null,
    doc.people.length
      ? `For: ${doc.people.map((p) => p.person.name).join(", ")}`
      : null,
    doc.documentDate
      ? `Date: ${doc.documentDate.toISOString().slice(0, 10)}`
      : null,
    doc.tags.length
      ? `Tags: ${doc.tags.map((t) => t.tag.name).join(", ")}`
      : null,
    ...custom,
    doc.pageCount ? `Pages: ${doc.pageCount}` : null,
    doc.summary ? `Summary: ${doc.summary}` : null,
    doc.notes ? `Notes: ${doc.notes}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const text = doc.content ?? "";
  if (text.length <= 16000) {
    return `${header}\n(Full text - single document chat)\n${text || "(no text extracted)"}`;
  }
  const results = await search(
    query,
    12,
    undefined,
    onEmbeddingMetrics,
    documentPath,
  );
  if (results.length === 0) {
    return `${header}\n(No sections of this document matched the question.)`;
  }
  const sections = results
    .sort((a, b) => (a.metadata.chunkIndex ?? 0) - (b.metadata.chunkIndex ?? 0))
    .map((r) => r.content);
  return `${header}\n(Relevant sections of a long document)\n${sections.join("\n---\n")}`;
}

/**
 * Search within a single document (for document-chat mode).
 */
async function searchSingleDocument(
  documentPath: string,
  query: string,
  onEmbeddingMetrics?: (metrics: LLMCallMetrics) => void | Promise<void>,
): Promise<string> {
  if (documentPath.startsWith(LIBRARY_DOCUMENT_PREFIX)) {
    return searchLibraryDocument(documentPath, query, onEmbeddingMetrics);
  }
  const fileRecord = await prisma.indexedFile.findUnique({
    where: { filePath: documentPath },
    select: { chunkCount: true, source: true, paperlessTitle: true },
  });

  if (!fileRecord) {
    return `Document not found: ${documentPath}`;
  }

  const docDisplayName =
    fileRecord.paperlessTitle ??
    documentPath.split("/").filter(Boolean).pop() ??
    "document";
  const isVirtualSource =
    fileRecord.source === "goodreads" ||
    fileRecord.source === "paperless" ||
    fileRecord.source === "google-calendar";
  const fullContentMaxChars = 12000;
  const fullContentMaxChunks = 20;

  // Try to load full content for small, non-virtual files
  if (!isVirtualSource && fileRecord.chunkCount <= fullContentMaxChunks) {
    try {
      const { content: fullContent } = await readFileContent(documentPath);
      if (fullContent.length <= fullContentMaxChars) {
        return `Document: ${docDisplayName}\n(Full content - single document chat)\n${fullContent}`;
      }
    } catch (e) {
      // Fall through to chunk search
    }
  }

  // Chunk search scoped to document
  const results = await search(
    query,
    25,
    undefined,
    onEmbeddingMetrics,
    documentPath,
  );
  if (results.length === 0) {
    return `No relevant sections found in document: ${docDisplayName}`;
  }

  const parts: string[] = [];
  const processedFiles = new Set<string>();
  for (const result of results) {
    const filePath = result.metadata.filePath;
    if (!filePath || processedFiles.has(filePath)) continue;
    processedFiles.add(filePath);
    parts.push(
      `Document: ${result.metadata.fileName}\nContent: ${result.content}`,
    );
  }
  return parts.join("\n\n");
}

/**
 * Build context from search results with full-file loading optimization.
 *
 * Loads full document content when:
 * 1. File is small (<= 5 chunks) or we have >30% of its chunks (existing logic)
 * 2. A chunk has a significantly higher score than the average — strong signal
 *    that the whole document is highly relevant (score-based loading)
 *
 * Full-file loading is capped at 20k chars per file and 3 files max to avoid
 * overwhelming the context window.
 */
async function buildContextFromResults(
  searchResults: SearchResult[],
): Promise<string[]> {
  const contextParts: string[] = [];
  // Keep the whole result to a few thousand tokens: every character here is
  // re-read by the local model on each later step of the conversation turn.
  const FULL_CONTENT_MAX_CHARS = 8000; // ~2k tokens per file
  const MAX_FULL_FILES = 2;
  const TOTAL_BUDGET_CHARS = 16000;
  let used = 0;
  let fullFilesLoaded = 0;
  const push = (part: string) => {
    if (used >= TOTAL_BUDGET_CHARS) return false;
    const room = TOTAL_BUDGET_CHARS - used;
    const text =
      part.length > room ? `${part.slice(0, room)}\n… (cut for length)` : part;
    contextParts.push(text);
    used += text.length;
    return true;
  };

  // Group by file
  const groupedResults: Record<string, SearchResult[]> = {};
  searchResults.forEach((r) => {
    const path = r.metadata.filePath;
    if (path) {
      if (!groupedResults[path]) groupedResults[path] = [];
      groupedResults[path].push(r);
    }
  });

  // Compute average score across all results for score-based full-doc loading
  const avgScore =
    searchResults.length > 0
      ? searchResults.reduce((sum, r) => sum + r.score, 0) /
        searchResults.length
      : 0;

  const processedFiles = new Set<string>();

  for (const result of searchResults) {
    const filePath = result.metadata.filePath;
    if (!filePath || processedFiles.has(filePath)) continue;

    const fileResults = groupedResults[filePath];
    const totalChunks = result.metadata.totalChunks || 100;
    const source = result.metadata.source;

    const isVirtualSource =
      source === "goodreads" ||
      source === "paperless" ||
      source === "google-calendar";

    // Existing heuristics
    const isSmallFile = totalChunks <= 5;
    const hasSignificantPortion = fileResults.length / totalChunks > 0.3;

    // Score-based heuristic: if the best chunk from this file scores >25% above
    // the overall average, the document is a strong match — load full content
    const bestFileScore = Math.max(...fileResults.map((r) => r.score));
    const hasHighScoreChunk = avgScore > 0 && bestFileScore > avgScore * 1.25;

    const shouldLoadFull =
      !isVirtualSource &&
      fullFilesLoaded < MAX_FULL_FILES &&
      (isSmallFile || hasSignificantPortion || hasHighScoreChunk);

    if (shouldLoadFull) {
      try {
        const { content: fullContent } = await readFileContent(filePath);
        if (fullContent.length <= FULL_CONTENT_MAX_CHARS) {
          const reason =
            hasHighScoreChunk && !isSmallFile && !hasSignificantPortion
              ? "high relevance score"
              : isSmallFile
                ? "small file"
                : "significant chunk coverage";
          console.log(
            `[RAGTool] Loading full document: ${result.metadata.fileName} (${reason}, score: ${bestFileScore.toFixed(3)} vs avg: ${avgScore.toFixed(3)})`,
          );
          push(
            `Document: ${result.metadata.fileName}\n(Full Content)\n${fullContent}`,
          );
          processedFiles.add(filePath);
          fullFilesLoaded++;
          continue;
        }
        // File too large for full load — fall through to chunk mode
      } catch (e) {
        // Fall through to chunk mode
      }
    }

    // Chunk mode: add individual chunks for this file
    for (const chunk of fileResults) {
      push(`Document: ${chunk.metadata.fileName}\nContent: ${chunk.content}`);
    }
    processedFiles.add(filePath);
    if (used >= TOTAL_BUDGET_CHARS) break;
  }

  return contextParts;
}

/**
 * Try iterative retrieval to get more context if needed.
 */
async function tryIterativeRetrieval(
  query: string,
  searchResults: SearchResult[],
  sourceFilter: string | string[] | undefined,
  _existingContextParts: string[],
): Promise<string[]> {
  const MAX_TOTAL_CHUNKS = 35;
  const additionalParts: string[] = [];

  try {
    const analysis = await shouldRetrieveMore(
      query,
      "", // No partial response yet — check based on result count
      searchResults.length,
      MAX_TOTAL_CHUNKS,
    );

    if (analysis.shouldRetrieve && analysis.suggestedCount) {
      const iterativeFilter =
        sourceFilter === "all" || !sourceFilter
          ? ("all" as const)
          : (sourceFilter as string[]);
      const moreResults = await retrieveAdditionalContext(
        query,
        searchResults,
        iterativeFilter,
        analysis.suggestedCount,
      );

      for (const result of moreResults) {
        additionalParts.push(
          `Document: ${result.metadata.fileName}\nContent: ${result.content}`,
        );
      }

      if (additionalParts.length > 0) {
        console.log(
          `[RAGTool] Iterative retrieval added ${additionalParts.length} more chunks`,
        );
      }
    }
  } catch (error) {
    console.error("[RAGTool] Iterative retrieval error:", error);
  }

  return additionalParts;
}
