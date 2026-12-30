import { Prisma } from "@prisma/client";
import prisma from "../prisma";
import { currentViewerId } from "../viewer";
import { defaultTaxYear } from "./collections";
import { VISIBILITY_HOUSEHOLD } from "./visibility";

/**
 * Tax-season checklist: which tax forms arrived for a tax year, which ones
 * we had in one of the previous years but not (yet) this year, and gaps in
 * those earlier years (a form that came before and after a year but not in
 * it, i.e. probably missed that year).
 *
 * Forms are keyed by (form kind, sender, people). The kind comes from the
 * title, document type or the start of the text (`detectFormKind`). The tax
 * year follows the same rules as the "Tax <year>" collection template
 * (lib/documents/collections.ts): forms for year Y are dated Dec 31 of Y or
 * Jan–Apr of Y+1; property tax bills and charity receipts count for the year
 * they are dated; a year in the title wins.
 */

export type FormKind = string;

/** Kinds that are year-end forms (issued after the year ends) */
const YEAR_END_FORM = /^(W-2|1099|1098|1095|K-1)/;

interface Rule {
  kind: (m: RegExpMatchArray) => FormKind;
  re: RegExp;
}

// Order matters: more specific patterns first
const FORM_RULES: Rule[] = [
  { re: /\bw-?2\b/i, kind: () => "W-2" },
  {
    re: /\b1099[- ]?(DIV|INT|B|MISC|NEC|R|G|K|SA|S|Q|C|OID|PATR)\b/i,
    kind: (m) => `1099-${m[1].toUpperCase()}`,
  },
  { re: /\b1099\b/i, kind: () => "1099" },
  { re: /\b1098[- ]?(T|E)\b/i, kind: (m) => `1098-${m[1].toUpperCase()}` },
  { re: /\b1098\b/i, kind: () => "1098" },
  { re: /\b1095[- ]?(A|B|C)\b/i, kind: (m) => `1095-${m[1].toUpperCase()}` },
  { re: /\b1095\b/i, kind: () => "1095" },
  { re: /\b(schedule )?k-1\b/i, kind: () => "K-1" },
  { re: /\b(property|real estate) tax/i, kind: () => "property tax" },
  {
    re: /\b(donation|charitable|charity|contribution receipt|tax[- ]deductible|thank you for your (generous )?(gift|donation|contribution))/i,
    kind: () => "charity receipt",
  },
];

/** "Form 1099-INT" near the start of the text identifies the form itself */
const CONTENT_FORM_RE =
  /\bform\s+(w-?2|1099[- ]?[a-z]{0,4}|1098[- ]?[te]?|1095[- ]?[abc]?)\b/i;

function matchRules(text: string): FormKind | null {
  for (const rule of FORM_RULES) {
    const m = text.match(rule.re);
    if (m) return rule.kind(m);
  }
  return null;
}

/**
 * The tax form a document is, or null. Title first, then the type name, then
 * (only for tax-ish documents, or text that names "Form ...") the start of
 * the text.
 */
export function detectFormKind(input: {
  title: string;
  typeName?: string | null;
  content?: string | null;
}): FormKind | null {
  const fromTitle = matchRules(input.title);
  if (fromTitle) return fromTitle;
  const type = (input.typeName ?? "").toLowerCase();
  const fromType = type ? matchRules(type) : null;
  if (fromType) return fromType;
  const text = (input.content ?? "").slice(0, 3000);
  if (!text) return null;
  const taxish = type.includes("tax") || /\btax\b/i.test(input.title);
  const formMatch = text.match(CONTENT_FORM_RE);
  if (formMatch) return matchRules(formMatch[0]);
  if (taxish) return matchRules(text);
  // Donation receipts are often typed "receipt" or "letter"
  if (/receipt|letter/.test(type)) {
    const k = matchRules(text);
    return k === "charity receipt" ? k : null;
  }
  return null;
}

/** The tax year a form counts for, or null when it can't be told */
export function taxYearFor(
  kind: FormKind,
  documentDate: string | null,
  title: string,
): number | null {
  const docYear = documentDate ? Number(documentDate.slice(0, 4)) : null;
  const titleYears = [...title.matchAll(/\b(19|20)\d{2}\b/g)].map((m) =>
    Number(m[0]),
  );
  // A year in the title wins when it is plausible for the document date
  const plausible = titleYears.filter(
    (y) => docYear === null || (y <= docYear && y >= docYear - 1),
  );
  if (plausible.length === 1) return plausible[0];
  if (docYear === null || !documentDate) return null;
  if (YEAR_END_FORM.test(kind)) {
    const month = Number(documentDate.slice(5, 7));
    return month <= 4 ? docYear - 1 : docYear;
  }
  return docYear;
}

export interface TaxDocRow {
  id: string;
  title: string;
  documentDate: string | null;
  typeName: string | null;
  content: string | null;
  correspondentId: string | null;
  correspondentName: string | null;
  people: Array<{ id: string; name: string }>;
}

export interface ChecklistDoc {
  id: string;
  title: string;
  documentDate: string | null;
}

export interface ChecklistItem {
  key: string;
  kind: FormKind;
  correspondentId: string | null;
  correspondentName: string | null;
  people: Array<{ id: string; name: string }>;
  documents: ChecklistDoc[];
}

/** How many earlier tax years each checklist compares against */
export const TAX_LOOKBACK_YEARS = 3;

export interface MissingItem extends ChecklistItem {
  /** Most recent earlier year it came in (documents are from that year) */
  lastSeenYear: number;
  /** Earlier years it came in, newest first */
  seenYears: number[];
}

export interface GapItem extends ChecklistItem {
  /** The earlier year it seems to be missing from */
  year: number;
  /** Years (within the comparison window) it did come in, newest first */
  seenYears: number[];
}

export interface TaxChecklist {
  year: number;
  /** Earlier years compared against, newest first */
  comparedYears: number[];
  received: ChecklistItem[];
  /** Came in one of the earlier years, nothing matching this year (yet) */
  missing: MissingItem[];
  /** Came in before and after an earlier year, but not in it */
  gaps: GapItem[];
  /** Received this year, not in any earlier year compared */
  newThisYear: string[];
}

function itemKey(
  kind: string,
  correspondentId: string | null,
  people: string[],
) {
  return `${kind}|${correspondentId ?? "-"}|${[...people].sort().join(",") || "-"}`;
}

function groupForms(rows: TaxDocRow[], year: number): ChecklistItem[] {
  const items = new Map<string, ChecklistItem>();
  for (const row of rows) {
    const kind = detectFormKind(row);
    if (!kind) continue;
    if (taxYearFor(kind, row.documentDate, row.title) !== year) continue;
    const key = itemKey(
      kind,
      row.correspondentId,
      row.people.map((p) => p.id),
    );
    const item = items.get(key) ?? {
      key,
      kind,
      correspondentId: row.correspondentId,
      correspondentName: row.correspondentName,
      people: [...row.people].sort((a, b) => a.name.localeCompare(b.name)),
      documents: [],
    };
    item.documents.push({
      id: row.id,
      title: row.title,
      documentDate: row.documentDate,
    });
    items.set(key, item);
  }
  return [...items.values()].sort(
    (a, b) =>
      a.kind.localeCompare(b.kind) ||
      (a.correspondentName ?? "").localeCompare(b.correspondentName ?? ""),
  );
}

const samePeople = (a: ChecklistItem, b: ChecklistItem) =>
  a.people.length === b.people.length &&
  a.people.every((p) => b.people.some((q) => q.id === p.id));

/**
 * Last year's item is matched by this year's when the kind is the same and
 * the sender and people agree; a missing sender or missing people on either
 * side counts as agreeing (tagging is not always complete).
 */
function matches(prev: ChecklistItem, cur: ChecklistItem): boolean {
  if (prev.kind !== cur.kind) return false;
  const senderOk =
    prev.correspondentId === cur.correspondentId ||
    prev.correspondentId === null ||
    cur.correspondentId === null;
  const peopleOk =
    samePeople(prev, cur) ||
    prev.people.length === 0 ||
    cur.people.length === 0;
  return senderOk && peopleOk;
}

/** One recurring form across years (e.g. "W-2 · Stardog · Rob") */
interface Series {
  byYear: Map<number, ChecklistItem>;
}

export function computeTaxChecklist(
  rows: TaxDocRow[],
  year: number,
  lookback: number = TAX_LOOKBACK_YEARS,
): TaxChecklist {
  const comparedYears = Array.from(
    { length: lookback },
    (_, i) => year - 1 - i,
  );
  const received = groupForms(rows, year);

  // Link each year's forms to the same form in other years, newest first
  const series: Series[] = [];
  for (const y of [year, ...comparedYears]) {
    const items = y === year ? received : groupForms(rows, y);
    for (const item of items) {
      const found = series.find(
        (s) =>
          !s.byYear.has(y) &&
          [...s.byYear.values()].some(
            (o) => o.key === item.key || matches(item, o),
          ),
      );
      if (found) found.byYear.set(y, item);
      else series.push({ byYear: new Map([[y, item]]) });
    }
  }

  const yearsOf = (s: Series) => [...s.byYear.keys()].sort((a, b) => b - a);
  const missing: MissingItem[] = [];
  const gaps: GapItem[] = [];
  const newThisYear: string[] = [];
  for (const s of series) {
    const seen = yearsOf(s);
    const earlier = seen.filter((y) => y !== year);
    if (!s.byYear.has(year)) {
      const last = earlier[0];
      missing.push({
        ...(s.byYear.get(last) as ChecklistItem),
        lastSeenYear: last,
        seenYears: earlier,
      });
    } else if (earlier.length === 0) {
      newThisYear.push((s.byYear.get(year) as ChecklistItem).key);
    }
    // A gap: came before and after an earlier year, not in it
    for (const y of comparedYears) {
      if (s.byYear.has(y)) continue;
      const after = seen.find((x) => x > y);
      const before = seen.some((x) => x < y);
      if (after !== undefined && before) {
        gaps.push({
          ...(s.byYear.get(after) as ChecklistItem),
          year: y,
          seenYears: seen,
        });
      }
    }
  }
  const byKind = (a: ChecklistItem, b: ChecklistItem) =>
    a.kind.localeCompare(b.kind) ||
    (a.correspondentName ?? "").localeCompare(b.correspondentName ?? "");
  missing.sort((a, b) => b.lastSeenYear - a.lastSeenYear || byKind(a, b));
  gaps.sort((a, b) => b.year - a.year || byKind(a, b));
  return { year, comparedYears, received, missing, gaps, newThisYear };
}

// ---------------------------------------------------------------------------
// Database access

/**
 * Candidate documents for tax year Y and the `lookback` years before it:
 * dated Jan 1 of the first year through Apr 30 of Y+1, or undated with one
 * of those years in the title.
 */
export async function loadTaxRows(
  year: number,
  viewerId?: string | null,
  lookback: number = TAX_LOOKBACK_YEARS,
): Promise<TaxDocRow[]> {
  const viewer = viewerId === undefined ? currentViewerId() : viewerId;
  const from = `${year - lookback}-01-01`;
  const titleYears = `(${Array.from({ length: lookback + 1 }, (_, i) => year - i).join("|")})`;
  const to = `${year + 1}-04-30`;
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      title: string;
      documentDate: Date | null;
      typeName: string | null;
      content: string | null;
      correspondentId: string | null;
      correspondentName: string | null;
      people: Array<{ id: string; name: string }> | null;
    }>
  >(Prisma.sql`
    SELECT d.id, d.title, d."documentDate", t.name AS "typeName",
           left(d.content, 3000) AS content,
           d."correspondentId", c.name AS "correspondentName",
           (SELECT json_agg(json_build_object('id', p.id, 'name', p.name))
              FROM "DocumentPerson" dp JOIN "Person" p ON p.id = dp."personId"
             WHERE dp."documentId" = d.id) AS people
    FROM "Document" d
    LEFT JOIN "DocumentType" t ON t.id = d."documentTypeId"
    LEFT JOIN "Correspondent" c ON c.id = d."correspondentId"
    WHERE d.status = 'ready'
      AND (d.visibility = ${VISIBILITY_HOUSEHOLD} OR d."ownerUserId" = ${viewer})
      AND (d."duplicateStatus" IS NULL OR d."duplicateStatus" <> 'suspected')
      AND (
        (d."documentDate" >= ${from}::date AND d."documentDate" <= ${to}::date)
        OR (d."documentDate" IS NULL
            AND d.title ~ ${titleYears})
      )
  `);
  return rows.map((r) => ({
    ...r,
    documentDate: r.documentDate
      ? r.documentDate.toISOString().slice(0, 10)
      : null,
    people: r.people ?? [],
  }));
}

export async function getTaxChecklist(
  year: number = defaultTaxYear(),
  viewerId?: string | null,
): Promise<TaxChecklist> {
  return computeTaxChecklist(await loadTaxRows(year, viewerId), year);
}

function describeItem(item: ChecklistItem): string {
  const who = item.people.map((p) => p.name).join(", ");
  return [item.kind, item.correspondentName ?? "unknown sender", who || null]
    .filter(Boolean)
    .join(" · ");
}

/** Plain-text checklist for the chat tool */
export function formatTaxChecklist(c: TaxChecklist): string {
  const lines = [
    `Tax checklist for tax year ${c.year} (forms dated Dec ${c.year} or Jan–Apr ${c.year + 1}; property tax and donations dated in ${c.year}). Page: /documents/tax?year=${c.year}`,
    "",
    `RECEIVED (${c.received.length}):`,
    ...(c.received.length
      ? c.received.map(
          (i) =>
            `- ${describeItem(i)}${c.newThisYear.includes(i.key) ? " (new this year)" : ""}: ${i.documents
              .map((d) => `${d.title} [/documents/${d.id}]`)
              .join("; ")}`,
        )
      : ["- none yet"]),
    "",
    `MISSING — came in ${c.comparedYears.at(-1)}–${c.comparedYears[0]}, nothing matching for ${c.year} yet (${c.missing.length}):`,
    ...(c.missing.length
      ? c.missing.map(
          (i) =>
            `- ${describeItem(i)} (last seen ${i.lastSeenYear}: ${i.documents[0].title} [/documents/${i.documents[0].id}])`,
        )
      : ["- nothing missing"]),
    "",
    `POSSIBLY MISSED IN EARLIER YEARS — came before and after, not that year (${c.gaps.length}):`,
    ...(c.gaps.length
      ? c.gaps.map(
          (g) =>
            `- ${g.year}: ${describeItem(g)} (came in ${g.seenYears.join(", ")})`,
        )
      : ["- no gaps"]),
  ];
  return lines.join("\n");
}
