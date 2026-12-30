import type { Prisma } from "@prisma/client";
import prisma from "../prisma";
import { visibleDocumentWhere } from "./visibility";

/**
 * Links between documents (DocumentRelation) and renewal-chain suggestions.
 *
 * Direction: `from` renews / supersedes / is the manual for `to`. "related"
 * has no direction. A document that is the `to` of a renews or supersedes
 * link is superseded; it stays searchable, but the Documents list can hide it.
 */

export const RELATION_KINDS = [
  "renews",
  "supersedes",
  "manual",
  "related",
] as const;
export type RelationKind = (typeof RELATION_KINDS)[number];

/** Kinds that make the `to` document an older version */
export const SUPERSEDING_KINDS: RelationKind[] = ["renews", "supersedes"];

export const isRelationKind = (v: unknown): v is RelationKind =>
  typeof v === "string" && (RELATION_KINDS as readonly string[]).includes(v);

/** How a link reads from one side */
export function relationLabel(kind: string, direction: "out" | "in"): string {
  switch (kind) {
    case "renews":
      return direction === "out" ? "Renewal of" : "Renewed by";
    case "supersedes":
      return direction === "out" ? "Supersedes" : "Superseded by";
    case "manual":
      return direction === "out" ? "Manual for" : "Manual";
    default:
      return "Related";
  }
}

/**
 * Prisma filter: documents that no renews/supersedes link points to. Only
 * newer versions the viewer can see count (someone's private renewal must not
 * hide the household copy from everyone else).
 */
export function notSupersededWhere(
  viewerId?: string | null,
): Prisma.DocumentWhereInput {
  return {
    relationsTo: {
      none: {
        kind: { in: SUPERSEDING_KINDS },
        from: visibleDocumentWhere(viewerId),
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Renewal suggestions (pure)

/** Types where same-sender documents are a series, not renewals */
const SERIES_TYPE_RE =
  /bill|invoice|statement|receipt|pay ?stub|check|tax|medical|prescription/i;

const MONTHS =
  /\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?)\b/gi;

/** Title words without dates, years and filler */
export function titleTokens(title: string): Set<string> {
  const cleaned = title
    .toLowerCase()
    .replace(MONTHS, " ")
    .replace(/\b\d{1,4}[-/.]\d{1,2}([-/.]\d{1,4})?\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ");
  const stop = new Set([
    "the",
    "a",
    "an",
    "of",
    "for",
    "and",
    "to",
    "on",
    "in",
  ]);
  return new Set(
    cleaned.split(" ").filter((w) => w && !stop.has(w) && !/^\d{1,4}$/.test(w)),
  );
}

/**
 * Identifier-like tokens: plates, VINs, policy and account numbers. At least
 * 5 characters with a digit, or 6+ digits; never a plain year or date.
 */
export function identifiers(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text
    .toUpperCase()
    .match(/[A-Z0-9][A-Z0-9-]{3,}[A-Z0-9]/g) ?? []) {
    const tok = raw.replace(/-/g, "");
    if (tok.length < 5 || tok.length > 20) continue;
    if (!/\d/.test(tok)) continue;
    if (/^\d+$/.test(tok) && tok.length < 6) continue;
    if (/^(19|20)\d{6}$/.test(tok)) continue; // 20250131
    if (/^[A-Z]+\d{1,2}$/.test(tok) || /^\d{1,2}[A-Z]+$/.test(tok)) continue; // "MARCH1"
    out.add(tok);
  }
  return out;
}

const LABELED_ID_RE =
  /\b(?:policy|plate|vin|registration|certificate|member|account|contract|license|licence|serial)\s*(?:no\.?|number|num|#|id)?\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{3,}[A-Z0-9])/gi;

/**
 * Identifiers of a document: identifier-like tokens in the title, plus ones
 * the text labels as a policy, plate, VIN, account... number (other numbers
 * in the text are often boilerplate such as phone numbers).
 */
export function documentIdentifiers(
  title: string,
  content?: string | null,
): Set<string> {
  const out = identifiers(title);
  const text = (content ?? "").slice(0, 3000);
  for (const m of text.matchAll(LABELED_ID_RE)) {
    for (const id of identifiers(m[1])) out.add(id);
  }
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

export interface RelationCandidate {
  id: string;
  title: string;
  documentDate: string | null;
  documentTypeId: string | null;
  typeName: string | null;
  correspondentId: string | null;
  /** Start of the text, for identifiers */
  content?: string | null;
}

export interface RenewalSuggestion {
  id: string;
  title: string;
  documentDate: string;
  score: number;
  reason: string;
}

const MIN_GAP_DAYS = 14;

/**
 * Older documents that `doc` looks like a renewal of: same sender, same type
 * (not a bill/statement series), at least two weeks older, and a similar title
 * or a shared identifier (plate, VIN, policy number). When both sides have
 * identifiers but share none, it is a different policy or vehicle. Returns the
 * best match first; only the most recent older version per chain is useful,
 * so at most `limit`.
 */
export function suggestRenewals(
  doc: RelationCandidate,
  candidates: RelationCandidate[],
  { exclude = new Set<string>(), limit = 3 } = {},
): RenewalSuggestion[] {
  if (!doc.documentDate || !doc.correspondentId || !doc.documentTypeId) {
    return [];
  }
  if (SERIES_TYPE_RE.test(doc.typeName ?? "")) return [];
  const docTime = Date.parse(`${doc.documentDate}T00:00:00Z`);
  const docTokens = titleTokens(doc.title);
  const docIds = documentIdentifiers(doc.title, doc.content);

  const out: RenewalSuggestion[] = [];
  for (const c of candidates) {
    if (c.id === doc.id || exclude.has(c.id) || !c.documentDate) continue;
    if (c.correspondentId !== doc.correspondentId) continue;
    if (c.documentTypeId !== doc.documentTypeId) continue;
    const gap =
      (docTime - Date.parse(`${c.documentDate}T00:00:00Z`)) / 86_400_000;
    if (gap < MIN_GAP_DAYS) continue;
    const sim = jaccard(docTokens, titleTokens(c.title));
    const cIds = documentIdentifiers(c.title, c.content);
    const shared = [...docIds].filter((x) => cIds.has(x));
    let score = 0;
    let reason = "";
    if (shared.length > 0 && sim >= 0.3) {
      score = 1 + sim;
      reason = `Same number (${shared[0]})`;
    } else if (docIds.size > 0 && cIds.size > 0 && shared.length === 0) {
      continue;
    } else if (sim >= 0.7) {
      score = sim;
      reason = "Similar title";
    } else {
      continue;
    }
    out.push({
      id: c.id,
      title: c.title,
      documentDate: c.documentDate,
      score,
      reason,
    });
  }
  // Prefer the strongest, then the most recent older version
  return out
    .sort(
      (a, b) =>
        b.score - a.score || b.documentDate.localeCompare(a.documentDate),
    )
    .slice(0, limit);
}

// ---------------------------------------------------------------------------
// Database access

const docRef = {
  id: true,
  title: true,
  documentDate: true,
  documentType: { select: { name: true } },
} as const;

const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

export interface RelationView {
  id: string;
  kind: string;
  direction: "out" | "in";
  label: string;
  createdAt: string;
  document: {
    id: string;
    title: string;
    documentDate: string | null;
    type: string | null;
  };
}

export async function getRelations(
  documentId: string,
  viewerId?: string | null,
): Promise<{
  relations: RelationView[];
  supersededBy: RelationView | null;
}> {
  // Links to documents the viewer can't see are left out entirely
  const visible = visibleDocumentWhere(viewerId);
  const [out, inc] = await Promise.all([
    prisma.documentRelation.findMany({
      where: { fromId: documentId, to: visible },
      include: { to: { select: docRef } },
      orderBy: { createdAt: "asc" },
    }),
    prisma.documentRelation.findMany({
      where: { toId: documentId, from: visible },
      include: { from: { select: docRef } },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  const view = (
    r: { id: string; kind: string; createdAt: Date },
    direction: "out" | "in",
    d: {
      id: string;
      title: string;
      documentDate: Date | null;
      documentType: { name: string } | null;
    },
  ): RelationView => ({
    id: r.id,
    kind: r.kind,
    direction,
    label: relationLabel(r.kind, direction),
    createdAt: r.createdAt.toISOString(),
    document: {
      id: d.id,
      title: d.title,
      documentDate: ymd(d.documentDate),
      type: d.documentType?.name ?? null,
    },
  });
  const relations = [
    ...out.map((r) => view(r, "out", r.to)),
    ...inc.map((r) => view(r, "in", r.from)),
  ];
  const supersededBy =
    relations
      .filter(
        (r) =>
          r.direction === "in" &&
          (SUPERSEDING_KINDS as string[]).includes(r.kind),
      )
      .sort((a, b) =>
        (b.document.documentDate ?? "").localeCompare(
          a.document.documentDate ?? "",
        ),
      )[0] ?? null;
  return { relations, supersededBy };
}

/** Renewal suggestions for a document, minus anything already linked */
export async function getRenewalSuggestions(
  documentId: string,
  viewerId?: string | null,
): Promise<RenewalSuggestion[]> {
  const doc = await prisma.document.findUnique({
    where: { id: documentId },
    select: {
      id: true,
      title: true,
      documentDate: true,
      documentTypeId: true,
      correspondentId: true,
      content: true,
      documentType: { select: { name: true } },
    },
  });
  if (!doc?.correspondentId || !doc.documentTypeId || !doc.documentDate) {
    return [];
  }
  const [candidates, linked] = await Promise.all([
    prisma.document.findMany({
      where: {
        AND: [visibleDocumentWhere(viewerId)],
        id: { not: documentId },
        status: "ready",
        correspondentId: doc.correspondentId,
        documentTypeId: doc.documentTypeId,
        documentDate: { lt: doc.documentDate },
      },
      select: {
        id: true,
        title: true,
        documentDate: true,
        documentTypeId: true,
        correspondentId: true,
        content: true,
      },
      orderBy: { documentDate: "desc" },
      take: 50,
    }),
    prisma.documentRelation.findMany({
      where: { OR: [{ fromId: documentId }, { toId: documentId }] },
      select: { fromId: true, toId: true },
    }),
  ]);
  // Already renewed by something else: suggest the newer version instead
  const superseded = await prisma.documentRelation.findMany({
    where: {
      toId: { in: candidates.map((c) => c.id) },
      kind: { in: SUPERSEDING_KINDS },
    },
    select: { toId: true },
  });
  const exclude = new Set<string>([
    ...linked.flatMap((l) => [l.fromId, l.toId]),
    ...superseded.map((s) => s.toId),
  ]);
  const typeName = doc.documentType?.name ?? null;
  return suggestRenewals(
    { ...doc, documentDate: ymd(doc.documentDate), typeName },
    candidates.map((c) => ({
      ...c,
      documentDate: ymd(c.documentDate),
      typeName,
      content: c.content?.slice(0, 3000) ?? null,
    })),
    { exclude },
  );
}

export async function createRelation(
  fromId: string,
  toId: string,
  kind: RelationKind,
  createdById: string | null,
) {
  if (fromId === toId) throw new Error("A document can't link to itself");
  return prisma.documentRelation.upsert({
    where: { fromId_toId_kind: { fromId, toId, kind } },
    create: { fromId, toId, kind, createdById },
    update: {},
  });
}
