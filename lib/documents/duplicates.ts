import type { Prisma } from "@prisma/client";
import prisma from "../prisma";
import { VISIBILITY_PRIVATE, visibleDocumentWhere } from "./visibility";

/**
 * Near-duplicate detection: the same paper scanned twice, or a document that
 * was imported from Paperless and also uploaded. Exact copies are already
 * rejected at ingest by content hash; this catches different files of the
 * same document.
 *
 * Text similarity alone is not enough. Two OCR passes over the same form can
 * differ a lot, while monthly bills or two kids' birth certificates from the
 * same office share most of their wording. So text overlap is combined with
 * the extracted metadata: a different date, different people or a different
 * amount rules a pair out, and a moderate text match also needs the same
 * sender and the same date.
 */

export const DEDUPE_SCAN_JOB = "document.dedupe-scan";

const MIN_WORDS = 30;
const NEAR_IDENTICAL = 0.85; // 3-word shingle Jaccard
const SAME_DOCUMENT_TEXT = 0.45; // unique-word Jaccard, with matching metadata
const DATE_TOLERANCE_DAYS = 3;

export interface DedupeFeatures {
  id: string;
  content: string | null;
  documentDate: Date | null;
  correspondentId: string | null;
  personIds: string[];
  amount: number | null;
}

export interface DuplicateVerdict {
  duplicate: boolean;
  score: number;
  reason: string;
}

interface TextSets {
  words: Set<string>;
  shingles: Set<string>;
  /** Long codes with digits: VINs, account, policy and serial numbers */
  identifiers: string[];
}

/** At most one edit apart (OCR misreads a character). */
function nearlyEqual(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

function textSets(content: string | null): TextSets {
  const tokens =
    (content ?? "")
      .toLowerCase()
      .normalize("NFKD")
      .match(/[a-z0-9]+/g) ?? [];
  const shingles = new Set<string>();
  for (let i = 0; i + 3 <= tokens.length; i++) {
    shingles.add(`${tokens[i]} ${tokens[i + 1]} ${tokens[i + 2]}`);
  }
  const identifiers = [
    ...new Set(
      (content ?? "")
        .toUpperCase()
        .match(/[A-Z0-9]*\d[A-Z0-9]*/g)
        ?.filter((t) => t.length >= 8) ?? [],
    ),
  ].slice(0, 60);
  return { words: new Set(tokens), shingles, identifiers };
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const x of small) if (large.has(x)) shared++;
  return shared / (a.size + b.size - shared);
}

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}

/** Compare two documents. Pure; exported for tests. */
export function compareDocuments(
  a: DedupeFeatures,
  b: DedupeFeatures,
  cache?: Map<string, TextSets>,
): DuplicateVerdict {
  const sets = (d: DedupeFeatures) => {
    let s = cache?.get(d.id);
    if (!s) {
      s = textSets(d.content);
      cache?.set(d.id, s);
    }
    return s;
  };
  const ta = sets(a);
  const tb = sets(b);
  if (ta.words.size < MIN_WORDS || tb.words.size < MIN_WORDS) {
    return { duplicate: false, score: 0, reason: "too little text" };
  }

  // Conflicting facts rule a pair out, however similar the wording
  if (a.documentDate && b.documentDate) {
    const days =
      Math.abs(a.documentDate.getTime() - b.documentDate.getTime()) /
      86_400_000;
    if (days > DATE_TOLERANCE_DAYS) {
      return { duplicate: false, score: 0, reason: "different dates" };
    }
  }
  if (
    a.personIds.length &&
    b.personIds.length &&
    !sameSet(a.personIds, b.personIds)
  ) {
    return { duplicate: false, score: 0, reason: "different people" };
  }
  if (a.amount !== null && b.amount !== null) {
    const diff = Math.abs(a.amount - b.amount);
    if (diff > Math.max(0.01, Math.abs(a.amount) * 0.01)) {
      return { duplicate: false, score: 0, reason: "different amounts" };
    }
  }

  // Both carry long ID numbers and none match: e.g. a boat and its trailer
  // registered the same day
  if (
    ta.identifiers.length &&
    tb.identifiers.length &&
    !ta.identifiers.some((x) => tb.identifiers.some((y) => nearlyEqual(x, y)))
  ) {
    return { duplicate: false, score: 0, reason: "different identifiers" };
  }

  const shingleSim = jaccard(ta.shingles, tb.shingles);
  if (shingleSim >= NEAR_IDENTICAL) {
    return {
      duplicate: true,
      score: shingleSim,
      reason: "near-identical text",
    };
  }
  const wordSim = jaccard(ta.words, tb.words);
  const sameSender =
    a.correspondentId !== null && a.correspondentId === b.correspondentId;
  const sameDate = a.documentDate !== null && b.documentDate !== null;
  if (wordSim >= SAME_DOCUMENT_TEXT && sameSender && sameDate) {
    return {
      duplicate: true,
      score: wordSim,
      reason: "same sender, date and similar text",
    };
  }
  return { duplicate: false, score: Math.max(wordSim, shingleSim), reason: "" };
}

const featureSelect = {
  id: true,
  content: true,
  documentDate: true,
  correspondentId: true,
  documentTypeId: true,
  customFields: true,
  importedAt: true,
  duplicateOfId: true,
  duplicateStatus: true,
  visibility: true,
  ownerUserId: true,
  people: { select: { personId: true } },
} satisfies Prisma.DocumentSelect;

type FeatureRow = Prisma.DocumentGetPayload<{ select: typeof featureSelect }>;

function toFeatures(row: FeatureRow): DedupeFeatures {
  const amount = (row.customFields as Record<string, unknown> | null)?.amount;
  return {
    id: row.id,
    content: row.content,
    documentDate: row.documentDate,
    correspondentId: row.correspondentId,
    personIds: row.people.map((p) => p.personId),
    amount: typeof amount === "number" ? amount : null,
  };
}

/**
 * Check one document against the library and record the best match.
 * `onlyOlder` (used by the full scan) compares only with documents imported
 * before it, so each pair is flagged once, on the newer copy.
 */
export async function checkForDuplicate(
  documentId: string,
  options: { onlyOlder?: boolean; cache?: Map<string, TextSets> } = {},
): Promise<DuplicateVerdict & { duplicateOfId: string | null }> {
  const doc = await prisma.document.findUnique({
    where: { id: documentId },
    select: featureSelect,
  });
  const none = { duplicate: false, score: 0, reason: "", duplicateOfId: null };
  if (!doc) return none;
  // Never flag a household document as a copy of someone's private one (that
  // would reveal it); a private document may match household ones or its
  // owner's other private documents.
  const visibilityScope = visibleDocumentWhere(
    doc.visibility === VISIBILITY_PRIVATE ? doc.ownerUserId : null,
  );

  // Same sender, same date or same type: anything else can't pass the rules
  const or: Prisma.DocumentWhereInput[] = [];
  if (doc.correspondentId) or.push({ correspondentId: doc.correspondentId });
  if (doc.documentDate) or.push({ documentDate: doc.documentDate });
  if (doc.documentTypeId) or.push({ documentTypeId: doc.documentTypeId });
  if (!or.length) return none;

  const candidates = await prisma.document.findMany({
    where: {
      id: { not: doc.id },
      status: "ready",
      OR: or,
      AND: [
        // Never point back at a document already flagged as a copy of this
        // one. Spelled out with an explicit null branch: Prisma's NOT on a
        // nullable column also drops the NULL rows (i.e. every unflagged doc).
        { OR: [{ duplicateOfId: null }, { duplicateOfId: { not: doc.id } }] },
        visibilityScope,
        ...(options.onlyOlder
          ? [
              {
                OR: [
                  { importedAt: { lt: doc.importedAt } },
                  { importedAt: doc.importedAt, id: { lt: doc.id } },
                ],
              },
            ]
          : []),
      ],
    },
    select: featureSelect,
    take: 500,
  });

  const self = toFeatures(doc);
  let best: (DuplicateVerdict & { duplicateOfId: string }) | null = null;
  for (const c of candidates) {
    // The user said this pair is not a duplicate
    if (doc.duplicateStatus === "dismissed" && doc.duplicateOfId === c.id) {
      continue;
    }
    const verdict = compareDocuments(self, toFeatures(c), options.cache);
    if (verdict.duplicate && (!best || verdict.score > best.score)) {
      best = { ...verdict, duplicateOfId: c.id };
    }
  }

  if (best) {
    await prisma.document.update({
      where: { id: doc.id },
      data: {
        duplicateOfId: best.duplicateOfId,
        duplicateScore: best.score,
        duplicateStatus: "suspected",
      },
    });
    return best;
  }
  // Clear a stale suspicion (e.g. after the metadata was corrected)
  if (doc.duplicateStatus === "suspected") {
    await prisma.document.update({
      where: { id: doc.id },
      data: {
        duplicateOfId: null,
        duplicateScore: null,
        duplicateStatus: null,
      },
    });
  }
  return none;
}

/** Scan the whole library, oldest first. Dismissed pairs stay dismissed. */
export async function runDuplicateScan(
  onProgress?: (fraction: number) => Promise<void> | void,
): Promise<{ checked: number; suspected: number }> {
  const ids = await prisma.document.findMany({
    where: { status: "ready" },
    orderBy: [{ importedAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  const cache = new Map<string, TextSets>();
  let suspected = 0;
  for (let i = 0; i < ids.length; i++) {
    const result = await checkForDuplicate(ids[i].id, {
      onlyOlder: true,
      cache,
    });
    if (result.duplicate) suspected++;
    if (i % 10 === 0) await onProgress?.(i / ids.length);
  }
  return { checked: ids.length, suspected };
}
