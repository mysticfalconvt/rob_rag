import type { Prisma } from "@prisma/client";
import { z } from "zod";

/**
 * Smart collections: a name plus a saved document filter. The filter is
 * stored as JSON on DocumentCollection and turned into a Prisma where clause
 * every time the collection is opened, so collections fill themselves as new
 * documents arrive.
 *
 * Ids (types, correspondents, people, tags) behave like the Documents page
 * filters: several types/correspondents/people match ANY of them, several tags
 * must ALL be present. A relative year ("last year") is resolved when the
 * collection is opened, not when it was saved.
 */

const ids = z.array(z.string().min(1).max(100)).max(50);
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const collectionFilterSchema = z.object({
  q: z.string().trim().max(200).optional(),
  types: ids.optional(),
  correspondents: ids.optional(),
  people: ids.optional(),
  tags: ids.optional(),
  from: ymd.optional(),
  to: ymd.optional(),
  /** Calendar year of the document date */
  year: z.number().int().min(1900).max(2200).optional(),
  /** Year relative to the current one: 0 = this year, -1 = last year */
  relativeYear: z.number().int().min(-100).max(1).optional(),
  /** Built-in template; "tax" = tax documents for the (relative) year */
  preset: z.enum(["tax"]).optional(),
  review: z.boolean().optional(),
});

export type CollectionFilter = z.infer<typeof collectionFilterSchema>;

/** Validate and drop empty values. Throws a ZodError on bad input. */
export function normalizeFilter(input: unknown): CollectionFilter {
  const parsed = collectionFilterSchema.parse(input ?? {});
  const out: CollectionFilter = {};
  if (parsed.q) out.q = parsed.q;
  for (const key of ["types", "correspondents", "people", "tags"] as const) {
    const list = [...new Set(parsed[key] ?? [])];
    if (list.length) out[key] = list;
  }
  if (parsed.from) out.from = parsed.from;
  if (parsed.to) out.to = parsed.to;
  if (parsed.year !== undefined) out.year = parsed.year;
  else if (parsed.relativeYear !== undefined) {
    out.relativeYear = parsed.relativeYear;
  }
  if (parsed.preset) out.preset = parsed.preset;
  if (parsed.review) out.review = true;
  return out;
}

/** The calendar year a filter refers to, if any. */
export function resolveYear(
  filter: CollectionFilter,
  now: Date = new Date(),
): number | null {
  if (filter.year !== undefined) return filter.year;
  if (filter.relativeYear !== undefined) {
    return now.getFullYear() + filter.relativeYear;
  }
  return null;
}

const day = (s: string) => new Date(`${s}T00:00:00Z`);
const yearStart = (y: number) => day(`${String(y).padStart(4, "0")}-01-01`);
const yearEnd = (y: number) => day(`${String(y).padStart(4, "0")}-12-31`);

const ci = (contains: string) =>
  ({ contains, mode: "insensitive" }) as const satisfies Prisma.StringFilter;

/**
 * Words that mark a tax *form* (issued after the year ends, so a 2025 W-2 is
 * usually dated January 2026).
 */
export const TAX_FORM_KEYWORDS = [
  "1099",
  "w-2",
  "1098",
  "1095",
  "k-1",
  "tax return",
  "tax form",
];

/** Words that mark anything tax-related (forms included). */
export const TAX_KEYWORDS = [
  ...TAX_FORM_KEYWORDS,
  "tax",
  "donation",
  "charit",
  "contribution receipt",
];

function matchesAny(keywords: string[]): Prisma.DocumentWhereInput {
  return {
    OR: keywords.flatMap((k) => [
      { title: ci(k) },
      { documentType: { name: ci(k) } },
      { tags: { some: { tag: { name: ci(k) } } } },
    ]),
  };
}

/**
 * Negation of matchesAny written without NOT on nullable columns (Prisma's
 * NOT drops rows where the column is NULL): title is required, documentType
 * may be missing.
 */
function matchesNone(keywords: string[]): Prisma.DocumentWhereInput {
  return {
    AND: keywords.flatMap((k) => [
      { NOT: { title: ci(k) } },
      {
        OR: [
          { documentTypeId: null },
          { documentType: { NOT: { name: ci(k) } } },
        ],
      },
      { tags: { none: { tag: { name: ci(k) } } } },
    ]),
  };
}

/**
 * Tax documents for a tax year Y:
 *  - anything tax-related (tax type/tag/title, property tax, IRS or state
 *    revenue mail, charity or donation receipts) dated in Y, except tax forms dated Jan–Apr of Y
 *    (those are normally the previous year's W-2s, 1099s and returns);
 *  - tax forms dated May 1 Y – Apr 30 Y+1 (this year's forms arrive early
 *    next year; returns are filed by April);
 *  - anything tax-related whose title names the year ("2025 Form 1099-INT").
 */
/** Senders that only send tax mail. */
export const TAX_CORRESPONDENT_KEYWORDS = [
  "internal revenue",
  "department of revenue",
  "department of taxes",
  "franchise tax",
];

export function taxWhere(year: number): Prisma.DocumentWhereInput {
  const related: Prisma.DocumentWhereInput = {
    OR: [
      matchesAny(TAX_KEYWORDS),
      ...TAX_CORRESPONDENT_KEYWORDS.map((k) => ({
        correspondent: { name: ci(k) },
      })),
    ],
  };
  const form = matchesAny(TAX_FORM_KEYWORDS);
  return {
    AND: [
      related,
      {
        OR: [
          {
            documentDate: { gte: day(`${year}-05-01`), lte: yearEnd(year) },
          },
          {
            documentDate: { gte: yearStart(year), lt: day(`${year}-05-01`) },
            ...matchesNone(TAX_FORM_KEYWORDS),
          },
          {
            documentDate: {
              gte: yearStart(year + 1),
              lte: day(`${year + 1}-04-30`),
            },
            ...form,
          },
          { title: { contains: String(year) } },
        ],
      },
    ],
  };
}

/** Text search, same fields as the Documents list. */
export function textWhere(q: string): Prisma.DocumentWhereInput {
  return {
    OR: [
      { title: ci(q) },
      { summary: ci(q) },
      { content: ci(q) },
      { notes: ci(q) },
      { originalFilename: ci(q) },
      { correspondent: { name: ci(q) } },
    ],
  };
}

/** Turn a saved filter into a Prisma where clause. */
export function buildDocumentWhere(
  filter: CollectionFilter,
  now: Date = new Date(),
): Prisma.DocumentWhereInput {
  const and: Prisma.DocumentWhereInput[] = [];
  if (filter.q) and.push(textWhere(filter.q));
  if (filter.types?.length) {
    and.push({ documentTypeId: { in: filter.types } });
  }
  if (filter.correspondents?.length) {
    and.push({ correspondentId: { in: filter.correspondents } });
  }
  if (filter.people?.length) {
    and.push({ people: { some: { personId: { in: filter.people } } } });
  }
  for (const tagId of filter.tags ?? []) {
    and.push({ tags: { some: { tagId } } });
  }
  if (filter.from || filter.to) {
    and.push({
      documentDate: {
        ...(filter.from ? { gte: day(filter.from) } : {}),
        ...(filter.to ? { lte: day(filter.to) } : {}),
      },
    });
  }
  const year = resolveYear(filter, now);
  if (filter.preset === "tax") {
    and.push(taxWhere(year ?? now.getFullYear() - 1));
  } else if (year !== null) {
    and.push({ documentDate: { gte: yearStart(year), lte: yearEnd(year) } });
  }
  if (filter.review) and.push({ needsReview: true });
  return and.length ? { AND: and } : {};
}

/**
 * Read the Documents list query string (q, type, correspondent, person, tag,
 * from, to, year, relativeYear, review) into a filter. Repeated params are
 * allowed (type=a&type=b).
 */
export function filterFromSearchParams(p: URLSearchParams): CollectionFilter {
  const all = (key: string) => p.getAll(key).filter(Boolean);
  const num = (key: string) => {
    const v = p.get(key);
    return v !== null && v !== "" && Number.isInteger(Number(v))
      ? Number(v)
      : undefined;
  };
  return normalizeFilter({
    q: p.get("q")?.trim() || undefined,
    types: all("type"),
    correspondents: all("correspondent"),
    people: all("person"),
    tags: all("tag"),
    from: p.get("from") || undefined,
    to: p.get("to") || undefined,
    year: num("year"),
    relativeYear: num("relativeYear"),
    preset: p.get("preset") === "tax" ? "tax" : undefined,
    review: p.get("review") === "1" || undefined,
  });
}

/** The inverse of filterFromSearchParams (for links like "Chat about these"). */
export function filterToSearchParams(filter: CollectionFilter): string {
  const p = new URLSearchParams();
  if (filter.q) p.set("q", filter.q);
  for (const id of filter.types ?? []) p.append("type", id);
  for (const id of filter.correspondents ?? []) p.append("correspondent", id);
  for (const id of filter.people ?? []) p.append("person", id);
  for (const id of filter.tags ?? []) p.append("tag", id);
  if (filter.from) p.set("from", filter.from);
  if (filter.to) p.set("to", filter.to);
  if (filter.year !== undefined) p.set("year", String(filter.year));
  else if (filter.relativeYear !== undefined) {
    p.set("relativeYear", String(filter.relativeYear));
  }
  if (filter.preset) p.set("preset", filter.preset);
  if (filter.review) p.set("review", "1");
  return p.toString();
}

export function isEmptyFilter(filter: CollectionFilter): boolean {
  return Object.keys(filter).length === 0;
}

/** Default name for the built-in tax template. */
export function taxCollectionName(year: number): string {
  return `Tax ${year}`;
}

/** The tax year people most likely want right now (last calendar year). */
export function defaultTaxYear(now: Date = new Date()): number {
  return now.getFullYear() - 1;
}
