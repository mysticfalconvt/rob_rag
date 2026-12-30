import { Prisma } from "@prisma/client";
import { generateEmbedding } from "../ai";
import type {
  DataSourcePlugin,
  MetadataField,
  QueryParams,
  ScanResult,
  ToolDefinition,
} from "../dataSourceRegistry";
import { DOCUMENT_SOURCE } from "../documents/constants";
import {
  privateChunkFilterSql,
  visibleDocumentWhere,
} from "../documents/visibility";
import {
  matchCorrespondent,
  matchPerson,
  normalizeName,
} from "../documents/vocabulary";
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

/**
 * Household members matching a name: full name, alias ("Kathy" for
 * Katherine), first name ("Gemma"), or a partial name.
 */
export async function resolvePersonIds(name: string): Promise<string[]> {
  const target = normalizeName(name);
  if (!target) return [];
  const people = await prisma.person.findMany({
    select: { id: true, name: true, aliases: true, relationship: true },
  });
  const exact = matchPerson(name, people);
  if (exact) return [exact.id];
  const names = (p: (typeof people)[number]) =>
    [p.name, ...p.aliases].map(normalizeName).filter(Boolean);
  const byFirst = people.filter((p) =>
    names(p).some((n) => n.split(" ")[0] === target),
  );
  if (byFirst.length) return byFirst.map((p) => p.id);
  return people
    .filter((p) =>
      names(p).some((n) => target.length >= 3 && n.includes(target)),
    )
    .map((p) => p.id);
}

/** Correspondents matching a name (alias, containment, fuzzy). */
export async function resolveCorrespondentIds(name: string): Promise<string[]> {
  const target = normalizeName(name);
  if (!target) return [];
  const all = await prisma.correspondent.findMany({
    select: { id: true, name: true, aliases: true },
  });
  const ids = new Set<string>();
  const best = matchCorrespondent(name, all);
  if (best) ids.add(best.id);
  for (const c of all) {
    const names = [c.name, ...c.aliases].map(normalizeName).filter(Boolean);
    if (
      names.some(
        (n) => n.includes(target) || (n.length >= 4 && target.includes(n)),
      )
    ) {
      ids.add(c.id);
    }
  }
  return [...ids];
}

const dayStart = (value: unknown) =>
  new Date(`${String(value).slice(0, 10)}T00:00:00Z`);

/**
 * Turn tool filters into a Prisma filter. People and correspondents are
 * resolved against the vocabulary first; `empty` is set when a named
 * person or sender does not exist (so nothing can match).
 */
async function buildWhere(
  params: QueryParams,
  options: { keyword?: boolean } = {},
): Promise<{ where: Prisma.DocumentWhereInput; empty: string | null }> {
  // Only documents the person chatting may see (lib/viewer.ts)
  const and: Prisma.DocumentWhereInput[] = [
    { status: "ready" },
    visibleDocumentWhere(),
  ];
  let empty: string | null = null;
  const ci = (v: string) => ({
    contains: v.trim(),
    mode: "insensitive" as const,
  });
  if (params.documentType) {
    and.push({ documentType: { name: ci(params.documentType) } });
  }
  if (params.correspondent) {
    const ids = await resolveCorrespondentIds(String(params.correspondent));
    if (ids.length === 0)
      empty = `No sender matches "${params.correspondent}".`;
    and.push({ correspondentId: { in: ids } });
  }
  if (params.person) {
    const ids = await resolvePersonIds(String(params.person));
    if (ids.length === 0) {
      empty = `No household member matches "${params.person}".`;
    }
    and.push({ people: { some: { personId: { in: ids } } } });
  }
  if (params.tag) {
    and.push({ tags: { some: { tag: { name: ci(params.tag) } } } });
  }
  if (params.startDate || params.endDate) {
    and.push({
      documentDate: {
        ...(params.startDate ? { gte: dayStart(params.startDate) } : {}),
        ...(params.endDate ? { lte: dayStart(params.endDate) } : {}),
      },
    });
  }
  if (options.keyword && typeof params.query === "string") {
    // Every word must appear in the title, summary or text
    const words = params.query
      .split(/\s+/)
      .map((w) => w.replace(/[^\p{L}\p{N}'-]+/gu, ""))
      .filter((w) => w.length >= 3)
      .slice(0, 8);
    for (const w of words) {
      and.push({
        OR: [{ title: ci(w) }, { summary: ci(w) }, { content: ci(w) }],
      });
    }
  }
  return { where: { AND: and }, empty };
}

async function searchDocuments(params: QueryParams): Promise<string> {
  const limit = Math.min(Math.max(Number(params.limit) || 10, 1), 50);
  const { where, empty } = await buildWhere(params);
  if (empty) return `${empty} Count: 0`;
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
          AND ${Prisma.raw(privateChunkFilterSql())}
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
    where: { AND: [{ id: { in: ids } }, visibleDocumentWhere()] },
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
  const doc = await prisma.document.findFirst({
    where: { AND: [{ id }, visibleDocumentWhere()] },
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

/** customFields.amount as a number ("$1,234.50" strings are accepted). */
export function parseAmount(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[^0-9.-]/g, "");
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

const money = (n: number) =>
  n.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const totalsSelect = {
  id: true,
  title: true,
  documentDate: true,
  customFields: true,
  correspondent: { select: { name: true } },
  documentType: { select: { name: true } },
  people: { select: { person: { select: { name: true } } } },
} as const;

type TotalsRow = Prisma.DocumentGetPayload<{ select: typeof totalsSelect }>;

interface AmountRow {
  doc: TotalsRow;
  amount: number;
  currency: string;
}

function stats(rows: AmountRow[]) {
  const amounts = rows.map((r) => r.amount);
  const sum = amounts.reduce((a, b) => a + b, 0);
  return {
    count: rows.length,
    sum,
    min: Math.min(...amounts),
    max: Math.max(...amounts),
    avg: sum / rows.length,
  };
}

function groupKey(row: AmountRow, groupBy: string): string {
  const date = row.doc.documentDate?.toISOString().slice(0, 10);
  switch (groupBy) {
    case "month":
      return date ? date.slice(0, 7) : "(no date)";
    case "year":
      return date ? date.slice(0, 4) : "(no date)";
    case "correspondent":
      return row.doc.correspondent?.name ?? "(unknown sender)";
    case "documentType":
      return row.doc.documentType?.name ?? "(no type)";
    case "person":
      return (
        row.doc.people
          .map((p) => p.person.name)
          .sort()
          .join(" & ") || "(nobody)"
      );
    default:
      return "all";
  }
}

/** Sum/min/max/average of document amounts matching the filters. */
async function documentTotals(params: QueryParams): Promise<string> {
  const { where, empty } = await buildWhere(params, { keyword: true });
  if (empty) return `${empty} Count: 0`;
  const listLimit = Math.min(Math.max(Number(params.limit) || 25, 0), 200);
  const groupBy = String(params.groupBy || "").trim();

  const docs = await prisma.document.findMany({
    where,
    select: { ...totalsSelect, duplicateStatus: true },
    orderBy: [{ documentDate: { sort: "asc", nulls: "last" } }],
    take: 5000,
  });
  if (docs.length === 0) return "No documents match those filters. Count: 0";

  // Suspected copies of another document would be counted twice
  const copies = docs.filter((d) => d.duplicateStatus === "suspected");
  const rows: AmountRow[] = [];
  const noAmount: TotalsRow[] = [];
  for (const d of docs) {
    if (d.duplicateStatus === "suspected") continue;
    const custom = (d.customFields as Record<string, unknown> | null) ?? {};
    const amount = parseAmount(custom.amount);
    if (amount === null) {
      noAmount.push(d);
      continue;
    }
    const currency =
      typeof custom.currency === "string" && custom.currency.trim()
        ? custom.currency.trim().toUpperCase()
        : "USD";
    rows.push({ doc: d, amount, currency });
  }

  const lines: string[] = [
    `ACCURATE TOTALS over ${docs.length} matching document(s); ${rows.length} have an amount.`,
  ];
  if (copies.length) {
    lines.push(
      `${copies.length} suspected duplicate cop${copies.length === 1 ? "y was" : "ies were"} left out.`,
    );
  }
  const currencies = [...new Set(rows.map((r) => r.currency))];
  for (const cur of currencies) {
    const forCur = rows.filter((r) => r.currency === cur);
    const st = stats(forCur);
    lines.push(
      `${cur}: total ${money(st.sum)} | count ${st.count} | min ${money(st.min)} | max ${money(st.max)} | average ${money(st.avg)}`,
    );
    if (groupBy && groupBy !== "none") {
      const groups = new Map<string, AmountRow[]>();
      for (const r of forCur) {
        const k = groupKey(r, groupBy);
        groups.set(k, [...(groups.get(k) ?? []), r]);
      }
      lines.push(`  By ${groupBy}:`);
      const keys = [...groups.keys()].sort();
      for (const k of keys) {
        const g = stats(groups.get(k) ?? []);
        lines.push(`  - ${k}: ${money(g.sum)} ${cur} (${g.count} doc(s))`);
      }
    }
  }
  if (rows.length && listLimit > 0) {
    lines.push(
      `Documents with amounts${rows.length > listLimit ? ` (first ${listLimit} of ${rows.length} by date)` : ""}:`,
    );
    for (const r of rows.slice(0, listLimit)) {
      lines.push(
        `- ${r.doc.documentDate?.toISOString().slice(0, 10) ?? "no date"} | ${money(r.amount)} ${r.currency} | "${r.doc.title}" | ${r.doc.correspondent?.name ?? "unknown sender"} | id: ${r.doc.id}`,
      );
    }
  }
  if (noAmount.length) {
    lines.push(
      `${noAmount.length} matching document(s) have no amount recorded${noAmount.length <= 10 ? `: ${noAmount.map((d) => `"${d.title}" (id: ${d.id})`).join(", ")}` : ""}. Use get_document to read them if they matter.`,
    );
  }
  return lines.join("\n");
}

/**
 * Documents for one household member (or everyone), optionally only those
 * with an upcoming due or expiration date.
 */
async function listPersonDocuments(params: QueryParams): Promise<string> {
  const { where, empty } = await buildWhere({
    person: params.person,
    documentType: params.documentType,
    tag: params.tag,
    correspondent: params.correspondent,
  });
  if (empty) return `${empty} Count: 0`;
  const limit = Math.min(Math.max(Number(params.limit) || 20, 1), 100);
  const who = params.person ? String(params.person) : "the household";

  if (!params.upcoming) {
    const [total, docs] = await Promise.all([
      prisma.document.count({ where }),
      prisma.document.findMany({
        where,
        include: docInclude,
        orderBy: [{ documentDate: { sort: "desc", nulls: "last" } }],
        take: limit,
      }),
    ]);
    if (total === 0) return `No documents for ${who} match. Count: 0`;
    return [
      `ACCURATE COUNT: ${total} document(s) for ${who}${total > limit ? `, showing the ${limit} most recent` : ""}.`,
      ...docs.map(
        (d, i) =>
          `[${i + 1}] ${describe(d)}${d.summary ? `\n    ${d.summary}` : ""}`,
      ),
    ].join("\n");
  }

  const today = new Date().toISOString().slice(0, 10);
  const within = Number(params.withinDays) || 0;
  const until =
    within > 0
      ? new Date(Date.now() + within * 86_400_000).toISOString().slice(0, 10)
      : null;
  const docs = await prisma.document.findMany({
    where: { AND: [where, { customFields: { not: Prisma.AnyNull } }] },
    include: docInclude,
    take: 5000,
  });
  const upcoming = docs
    .flatMap((d) => {
      const custom = (d.customFields as Record<string, unknown> | null) ?? {};
      return (["dueDate", "expirationDate"] as const).flatMap((key) => {
        const v = custom[key];
        if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(v)) return [];
        const date = v.slice(0, 10);
        if (date < today || (until && date > until)) return [];
        return [{ doc: d, date, kind: key === "dueDate" ? "due" : "expires" }];
      });
    })
    .sort((a, b) => a.date.localeCompare(b.date));
  if (upcoming.length === 0) {
    return `Nothing upcoming (no future due or expiration dates) for ${who}${until ? ` before ${until}` : ""}. Count: 0`;
  }
  return [
    `ACCURATE COUNT: ${upcoming.length} upcoming date(s) for ${who} (today is ${today}), soonest first${upcoming.length > limit ? `, showing ${limit}` : ""}:`,
    ...upcoming
      .slice(0, limit)
      .map((u, i) => `[${i + 1}] ${u.kind} ${u.date}: ${describe(u.doc)}`),
  ].join("\n");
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
    const { where } = await buildWhere(params);
    const docs = await prisma.document.findMany({
      where,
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
            description:
              "Household member the document is for/about (first name or nickname is fine, e.g. 'Kathy')",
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
        name: "document_totals",
        description:
          "Add up money amounts across library documents: returns an accurate count, total, min, max and average of each document's amount, the matching documents (date, amount, title, id), and optional subtotals. " +
          "Use this (not search_documents) for questions with numbers like 'how much did we spend at Costco this year', 'total mortgage interest 2022-2025', 'what did Green Mountain Power bills cost per month', 'how much were Luna's medical bills'. " +
          "The amount is the main total/amount due of a bill or receipt, or for tax forms the main figure (W-2 wages, 1098 mortgage interest). Combine filters; dates filter on the document date.",
        hasCustomExecution: true,
        parameters: [
          {
            name: "correspondent",
            type: "string",
            required: false,
            description: "Sender/company, fuzzy (e.g. 'Chase', 'Costco')",
          },
          {
            name: "documentType",
            type: "string",
            required: false,
            description:
              "Document type, e.g. bill, receipt, invoice, tax document, pay stub",
          },
          {
            name: "tag",
            type: "string",
            required: false,
            description: "Topic tag",
          },
          {
            name: "person",
            type: "string",
            required: false,
            description:
              "Household member the documents are for (first name or nickname is fine)",
          },
          {
            name: "query",
            type: "string",
            required: false,
            description:
              "Words that must all appear in the document title, summary or text, e.g. 'mortgage interest' or '1098'",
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
            name: "groupBy",
            type: "string",
            required: false,
            description:
              "Optional subtotals: month, year, correspondent, documentType or person",
          },
          {
            name: "limit",
            type: "number",
            required: false,
            description:
              "How many matching documents to list (default 25, 0 for none)",
          },
        ],
      },
      {
        name: "list_person_documents",
        description:
          "List a household member's documents, optionally only what is coming up (future due dates and expiration dates, soonest first). " +
          "Use for 'what's due for Gemma', 'show Luna's school stuff', 'when does Kathy's passport expire', 'what bills are due this month' (omit person for the whole household). First names and nicknames work.",
        hasCustomExecution: true,
        parameters: [
          {
            name: "person",
            type: "string",
            required: false,
            description:
              "Household member (first name or nickname); omit for everyone",
          },
          {
            name: "documentType",
            type: "string",
            required: false,
            description: "Document type, e.g. school, medical record, bill",
          },
          {
            name: "tag",
            type: "string",
            required: false,
            description: "Topic tag",
          },
          {
            name: "correspondent",
            type: "string",
            required: false,
            description: "Sender/company, fuzzy",
          },
          {
            name: "upcoming",
            type: "boolean",
            required: false,
            description:
              "Only documents with a due date or expiration date from today on",
          },
          {
            name: "withinDays",
            type: "number",
            required: false,
            description:
              "With upcoming: only dates within this many days (e.g. 30)",
          },
          {
            name: "limit",
            type: "number",
            required: false,
            description: "Max documents to return (default 20, max 100)",
          },
        ],
      },
      {
        name: "tax_checklist",
        description:
          "Tax-season checklist for a tax year: which tax forms arrived (W-2, 1099-DIV/INT/B/MISC/NEC/R, 1098, 1098-T/E, 1095, K-1, property tax, charity receipts), and which ones we had the year before but not yet this year, per sender and person. " +
          "Use for 'what tax forms are we still missing', 'did Kathy's W-2 come yet', 'are we ready to do our 2025 taxes'. Forms for year Y usually arrive Dec Y–Apr Y+1.",
        hasCustomExecution: true,
        parameters: [
          {
            name: "year",
            type: "number",
            required: false,
            description: "Tax year, e.g. 2025 (default: last calendar year)",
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
      if (toolName === "document_totals") return await documentTotals(params);
      if (toolName === "list_person_documents") {
        return await listPersonDocuments(params);
      }
      if (toolName === "tax_checklist") {
        const { formatTaxChecklist, getTaxChecklist } = await import(
          "../documents/taxChecklist"
        );
        const year = Number(params.year);
        return formatTaxChecklist(
          await getTaxChecklist(
            Number.isInteger(year) && year >= 1990 && year <= 2200
              ? year
              : undefined,
          ),
        );
      }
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
