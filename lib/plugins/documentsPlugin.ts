import type { Prisma } from "@prisma/client";
import { generateEmbedding } from "../ai";
import type {
  DataSourcePlugin,
  MetadataField,
  QueryParams,
  ScanResult,
  ToolDefinition,
} from "../dataSourceRegistry";
import { DOCUMENT_SOURCE } from "../documents/constants";
import prisma from "../prisma";
import type { SearchResult } from "../retrieval";

/**
 * Document library tools for the chat agent (replaces the Paperless tools
 * once documents are imported). Documents live in the "Document" table with
 * structured metadata; their text is indexed in DocumentChunk with
 * source "document".
 */

const docInclude = {
  documentType: { select: { name: true } },
  correspondent: { select: { name: true } },
  people: { select: { person: { select: { name: true } } } },
  tags: {
    where: { tag: { status: "approved" } },
    select: { tag: { select: { name: true } } },
  },
} as const;

type DocRow = Prisma.DocumentGetPayload<{ include: typeof docInclude }>;

function describe(doc: DocRow): string {
  const parts = [
    `"${doc.title}" (id: ${doc.id})`,
    doc.documentType ? `type: ${doc.documentType.name}` : null,
    doc.correspondent ? `from: ${doc.correspondent.name}` : null,
    doc.people.length
      ? `for: ${doc.people.map((p) => p.person.name).join(", ")}`
      : null,
    doc.documentDate
      ? `date: ${doc.documentDate.toISOString().slice(0, 10)}`
      : null,
    doc.tags.length
      ? `tags: ${doc.tags.map((t) => t.tag.name).join(", ")}`
      : null,
  ].filter(Boolean);
  const custom = doc.customFields as Record<string, unknown> | null;
  if (custom?.amount !== undefined) {
    parts.push(
      `amount: ${custom.amount}${custom.currency ? ` ${custom.currency}` : ""}`,
    );
  }
  if (custom?.dueDate) parts.push(`due: ${custom.dueDate}`);
  if (custom?.expirationDate) parts.push(`expires: ${custom.expirationDate}`);
  return parts.join(" | ");
}

function buildWhere(params: QueryParams): Prisma.DocumentWhereInput {
  const and: Prisma.DocumentWhereInput[] = [{ status: "ready" }];
  const ci = (v: string) => ({
    contains: v.trim(),
    mode: "insensitive" as const,
  });
  if (params.documentType) {
    and.push({ documentType: { name: ci(params.documentType) } });
  }
  if (params.correspondent) {
    and.push({
      correspondent: {
        OR: [
          { name: ci(params.correspondent) },
          { aliases: { has: params.correspondent.trim() } },
        ],
      },
    });
  }
  if (params.person) {
    and.push({
      people: {
        some: {
          person: {
            OR: [
              { name: ci(params.person) },
              { aliases: { has: params.person.trim() } },
            ],
          },
        },
      },
    });
  }
  if (params.tag) {
    and.push({ tags: { some: { tag: { name: ci(params.tag) } } } });
  }
  if (params.startDate || params.endDate) {
    and.push({
      documentDate: {
        ...(params.startDate
          ? {
              gte: new Date(
                `${String(params.startDate).slice(0, 10)}T00:00:00Z`,
              ),
            }
          : {}),
        ...(params.endDate
          ? {
              lte: new Date(`${String(params.endDate).slice(0, 10)}T00:00:00Z`),
            }
          : {}),
      },
    });
  }
  return { AND: and };
}

async function searchDocuments(params: QueryParams): Promise<string> {
  const limit = Math.min(Math.max(Number(params.limit) || 10, 1), 50);
  const where = buildWhere(params);
  const query = typeof params.query === "string" ? params.query.trim() : "";

  if (!query) {
    const [total, docs] = await Promise.all([
      prisma.document.count({ where }),
      prisma.document.findMany({
        where,
        include: docInclude,
        orderBy: [{ documentDate: { sort: "desc", nulls: "last" } }],
        take: limit,
      }),
    ]);
    if (total === 0) return "No documents match those filters. Count: 0";
    return [
      `ACCURATE COUNT: ${total} matching document(s)${total > limit ? `, showing the ${limit} most recent` : ""}.`,
      ...docs.map(
        (d, i) =>
          `[${i + 1}] ${describe(d)}${d.summary ? `\n    ${d.summary}` : ""}`,
      ),
    ].join("\n");
  }

  // Semantic search restricted to documents matching the filters
  const hasFilters = Boolean(
    params.documentType ||
      params.correspondent ||
      params.person ||
      params.tag ||
      params.startDate ||
      params.endDate,
  );
  let candidateIds: string[] | null = null;
  if (hasFilters) {
    candidateIds = (
      await prisma.document.findMany({ where, select: { id: true } })
    ).map((d) => d.id);
    if (candidateIds.length === 0) {
      return "No documents match those filters. Count: 0";
    }
  }

  const embedding = await generateEmbedding(query);
  const vector = `[${embedding.join(",")}]`;
  const rows = candidateIds
    ? await prisma.$queryRaw<
        Array<{
          documentId: string;
          content: string;
          pageNumber: number | null;
          distance: number;
        }>
      >`
        SELECT "documentId", content, "pageNumber", embedding <=> ${vector}::vector AS distance
        FROM "DocumentChunk"
        WHERE source = ${DOCUMENT_SOURCE} AND "documentId" = ANY(${candidateIds})
        ORDER BY distance ASC
        LIMIT ${limit * 6}
      `
    : await prisma.$queryRaw<
        Array<{
          documentId: string;
          content: string;
          pageNumber: number | null;
          distance: number;
        }>
      >`
        SELECT "documentId", content, "pageNumber", embedding <=> ${vector}::vector AS distance
        FROM "DocumentChunk"
        WHERE source = ${DOCUMENT_SOURCE} AND "documentId" IS NOT NULL
        ORDER BY distance ASC
        LIMIT ${limit * 6}
      `;

  const best = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    if (!best.has(r.documentId)) best.set(r.documentId, r);
  }
  const ids = [...best.keys()].slice(0, limit);
  if (ids.length === 0) return "No matching documents found. Count: 0";
  const docs = await prisma.document.findMany({
    where: { id: { in: ids } },
    include: docInclude,
  });
  const byId = new Map(docs.map((d) => [d.id, d]));

  return [
    `Top ${ids.length} document(s) for "${query}" (ranked by relevance):`,
    ...ids.flatMap((id, i) => {
      const d = byId.get(id);
      const hit = best.get(id);
      if (!d || !hit) return [];
      const snippet = hit.content
        .split("\n\n")
        .slice(1)
        .join(" ")
        .slice(0, 400);
      return [
        `[${i + 1}] ${describe(d)}${d.summary ? `\n    Summary: ${d.summary}` : ""}${snippet ? `\n    Match${hit.pageNumber ? ` (page ${hit.pageNumber})` : ""}: ${snippet}` : ""}`,
      ];
    }),
    "Use get_document with an id to read the full text.",
  ].join("\n");
}

async function getDocument(params: QueryParams): Promise<string> {
  const id = String(params.documentId || "").trim();
  if (!id) return "Error: documentId is required";
  const doc = await prisma.document.findUnique({
    where: { id },
    include: { ...docInclude, pages: { orderBy: { pageNumber: "asc" } } },
  });
  if (!doc) return `No document with id ${id}`;
  const page = Number(params.page) || null;
  const pages = page
    ? doc.pages.filter((p) => p.pageNumber === page)
    : doc.pages;
  const MAX = 15_000;
  let text = pages
    .map((p) =>
      doc.pages.length > 1 ? `--- Page ${p.pageNumber} ---\n${p.text}` : p.text,
    )
    .join("\n\n");
  const truncated = text.length > MAX;
  if (truncated)
    text = `${text.slice(0, MAX)}\n[... truncated; ask for a specific page ...]`;
  return [
    describe(doc),
    `pages: ${doc.pageCount ?? doc.pages.length}`,
    doc.summary ? `Summary: ${doc.summary}` : null,
    doc.notes ? `Notes: ${doc.notes}` : null,
    `Link: /documents/${doc.id}`,
    "",
    text || "(no text)",
  ]
    .filter((l) => l !== null)
    .join("\n");
}

export const documentsPlugin: DataSourcePlugin = {
  name: "documents",
  displayName: "Documents",
  capabilities: {
    supportsMetadataQuery: true,
    supportsSemanticSearch: true,
    supportsScanning: false,
    requiresAuthentication: false,
  },

  getMetadataSchema(): MetadataField[] {
    return [
      {
        name: "documentType",
        displayName: "Type",
        type: "string",
        queryable: true,
        filterable: true,
      },
      {
        name: "correspondent",
        displayName: "From",
        type: "string",
        queryable: true,
        filterable: true,
      },
      {
        name: "person",
        displayName: "For",
        type: "string",
        queryable: true,
        filterable: true,
      },
      {
        name: "tag",
        displayName: "Tag",
        type: "string",
        queryable: true,
        filterable: true,
      },
      {
        name: "documentDate",
        displayName: "Document date",
        type: "date",
        queryable: true,
        filterable: true,
      },
    ];
  },

  async queryByMetadata(params: QueryParams): Promise<SearchResult[]> {
    const docs = await prisma.document.findMany({
      where: buildWhere(params),
      include: docInclude,
      take: Math.min(Number(params.limit) || 20, 100),
    });
    return docs.map((d) => ({
      content: d.summary || d.title,
      metadata: {
        fileName: d.title,
        filePath: `document://${d.id}`,
        source: DOCUMENT_SOURCE,
        documentId: d.id,
      },
      score: 1,
    }));
  },

  getAvailableTools(): ToolDefinition[] {
    return [
      {
        name: "search_documents",
        description:
          "Search the household document library (scanned mail, bills, statements, receipts, medical records, tax forms, certificates, manuals, etc.). " +
          "Give `query` for a semantic search, and/or filters. Use filters for questions like 'how many invoices from X in 2025' or 'Sarah's documents'. " +
          "Returns titles, ids, type, sender, people, dates, amounts and summaries.",
        hasCustomExecution: true,
        parameters: [
          {
            name: "query",
            type: "string",
            required: false,
            description:
              "What to look for, in natural language (omit to just filter)",
          },
          {
            name: "documentType",
            type: "string",
            required: false,
            description:
              "Document type, e.g. invoice, receipt, bill, bank statement, tax document, medical record, insurance, letter",
          },
          {
            name: "correspondent",
            type: "string",
            required: false,
            description:
              "Who the document is from (company, provider, agency, person)",
          },
          {
            name: "person",
            type: "string",
            required: false,
            description: "Household member the document is for/about",
          },
          {
            name: "tag",
            type: "string",
            required: false,
            description: "Topic tag",
          },
          {
            name: "startDate",
            type: "string",
            required: false,
            description: "Document date on/after (YYYY-MM-DD)",
          },
          {
            name: "endDate",
            type: "string",
            required: false,
            description: "Document date on/before (YYYY-MM-DD)",
          },
          {
            name: "limit",
            type: "number",
            required: false,
            description: "Max documents to return (default 10, max 50)",
          },
        ],
      },
      {
        name: "get_document",
        description:
          "Read the full text and metadata of one document from the library by id (from search_documents). Optionally one page.",
        hasCustomExecution: true,
        parameters: [
          {
            name: "documentId",
            type: "string",
            required: true,
            description: "Document id",
          },
          {
            name: "page",
            type: "number",
            required: false,
            description: "Page number to read (optional)",
          },
        ],
      },
    ];
  },

  async executeTool(toolName: string, params: QueryParams): Promise<string> {
    try {
      if (toolName === "search_documents") return await searchDocuments(params);
      if (toolName === "get_document") return await getDocument(params);
      return `Unknown tool: ${toolName}`;
    } catch (error) {
      console.error(`[DocumentsPlugin] ${toolName} failed:`, error);
      return `Error: ${error instanceof Error ? error.message : String(error)}`;
    }
  },

  async scan(): Promise<ScanResult> {
    return { indexed: 0, deleted: 0 };
  },

  async isConfigured(): Promise<boolean> {
    return true;
  },
};
