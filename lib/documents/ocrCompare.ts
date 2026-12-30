import type { Prisma } from "@prisma/client";
import type { JobContext } from "../jobs/queue";
import prisma from "../prisma";
import { getObjectBuffer } from "../storage";
import { ocrPageImage } from "./extract";
import { type Extraction, runExtraction } from "./metadata";
import { loadVocabulary, normalizeName } from "./vocabulary";
import { VISIBILITY_HOUSEHOLD } from "./visibility";

/**
 * Compare vision models for OCR + metadata extraction on documents a person
 * has reviewed. Everything is a dry run: page OCR and extraction run with
 * each model, the answers are scored against the confirmed values, and
 * nothing is written to the documents.
 */

export const OCR_COMPARE_JOB = "document.ocr_compare";
const MAX_PAGES_PER_DOC = 3;

export interface ComparePayload {
  models: string[];
  sampleSize: number;
  documentIds?: string[];
}

export interface GroundTruth {
  title: string;
  type: string | null;
  correspondent: string | null;
  date: string | null;
  amount: number | null;
  people: string[];
  text: string;
}

export interface DocScore {
  title: number;
  type: boolean;
  correspondent: boolean;
  date: boolean;
  amount: boolean;
  people: boolean;
  text: number;
  /** Weighted 0..1 */
  overall: number;
}

export interface ModelDocResult {
  documentId: string;
  documentTitle: string;
  ms: number;
  score: DocScore | null;
  error?: string;
}

export interface ModelSummary {
  model: string;
  documents: number;
  errors: number;
  avgMs: number;
  title: number;
  type: number;
  correspondent: number;
  date: number;
  amount: number;
  people: number;
  text: number;
  overall: number;
}

export interface CompareResult {
  models: string[];
  documents: { id: string; title: string }[];
  results: Record<string, ModelDocResult[]>;
  summary: ModelSummary[];
  done: boolean;
}

/** Character-bigram Dice coefficient on normalized text (0..1). */
export function bigramSimilarity(a: string, b: string): number {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const x = norm(a);
  const y = norm(b);
  if (!x && !y) return 1;
  if (!x || !y) return 0;
  if (x === y) return 1;
  const grams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) ?? 0) + 1);
    }
    return m;
  };
  const gx = grams(x);
  const gy = grams(y);
  let overlap = 0;
  let total = 0;
  for (const [g, n] of gx) {
    overlap += Math.min(n, gy.get(g) ?? 0);
    total += n;
  }
  for (const n of gy.values()) total += n;
  return total ? (2 * overlap) / total : 0;
}

/** Word-multiset Dice coefficient: a cheap similarity for long page text. */
export function wordSimilarity(a: string, b: string): number {
  const toks = (s: string) =>
    s
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.filter((w) => w.length > 1) ?? [];
  const wa = toks(a);
  const wb = toks(b);
  if (!wa.length && !wb.length) return 1;
  if (!wa.length || !wb.length) return 0;
  const count = new Map<string, number>();
  for (const w of wa) count.set(w, (count.get(w) ?? 0) + 1);
  let overlap = 0;
  for (const w of wb) {
    const n = count.get(w) ?? 0;
    if (n > 0) {
      overlap++;
      count.set(w, n - 1);
    }
  }
  return (2 * overlap) / (wa.length + wb.length);
}

const sameName = (a: string | null, b: string | null) =>
  (a ? normalizeName(a) : "") === (b ? normalizeName(b) : "");

const WEIGHTS = {
  title: 0.15,
  type: 0.15,
  correspondent: 0.2,
  date: 0.15,
  amount: 0.1,
  people: 0.15,
  text: 0.1,
};

/** Score one extraction against confirmed values. Pure. */
export function scoreExtraction(
  extraction: Pick<
    Extraction,
    | "title"
    | "documentType"
    | "correspondent"
    | "documentDate"
    | "amount"
    | "people"
  >,
  ocrText: string,
  truth: GroundTruth,
): DocScore {
  const title = bigramSimilarity(extraction.title ?? "", truth.title);
  const type =
    (extraction.documentType ?? "").trim().toLowerCase() ===
    (truth.type ?? "other").trim().toLowerCase();
  const correspondent = sameName(extraction.correspondent, truth.correspondent);
  const date = (extraction.documentDate ?? null) === (truth.date ?? null);
  const amount =
    extraction.amount == null || truth.amount == null
      ? extraction.amount == null && truth.amount == null
      : Math.abs(extraction.amount - truth.amount) < 0.005;
  const setOf = (list: string[]) =>
    [...new Set(list.map((p) => normalizeName(p).split(" ")[0]))]
      .filter(Boolean)
      .sort()
      .join("|");
  const people = setOf(extraction.people ?? []) === setOf(truth.people);
  const text = truth.text ? wordSimilarity(ocrText, truth.text) : 0;
  const overall =
    WEIGHTS.title * title +
    WEIGHTS.type * Number(type) +
    WEIGHTS.correspondent * Number(correspondent) +
    WEIGHTS.date * Number(date) +
    WEIGHTS.amount * Number(amount) +
    WEIGHTS.people * Number(people) +
    WEIGHTS.text * text;
  return {
    title,
    type,
    correspondent,
    date,
    amount,
    people,
    text,
    overall,
  };
}

/** Average per model; documents that failed count as 0. Pure. */
export function summarize(model: string, rows: ModelDocResult[]): ModelSummary {
  const n = rows.length || 1;
  const avg = (f: (s: DocScore) => number) =>
    rows.reduce((sum, r) => sum + (r.score ? f(r.score) : 0), 0) / n;
  const timed = rows.filter((r) => !r.error);
  return {
    model,
    documents: rows.length,
    errors: rows.filter((r) => r.error).length,
    avgMs: timed.length
      ? Math.round(timed.reduce((s, r) => s + r.ms, 0) / timed.length)
      : 0,
    title: avg((s) => s.title),
    type: avg((s) => Number(s.type)),
    correspondent: avg((s) => Number(s.correspondent)),
    date: avg((s) => Number(s.date)),
    amount: avg((s) => Number(s.amount)),
    people: avg((s) => Number(s.people)),
    text: avg((s) => s.text),
    overall: avg((s) => s.overall),
  };
}

/** Reviewed documents with page images (PDFs and photos), newest first. */
export async function pickSample(sampleSize: number, ids?: string[]) {
  return prisma.document.findMany({
    where: {
      ...(ids?.length ? { id: { in: ids } } : {}),
      status: "ready",
      needsReview: false,
      // Private documents stay out of admin tooling
      visibility: VISIBILITY_HOUSEHOLD,
      OR: [
        { mimeType: "application/pdf" },
        { mimeType: { startsWith: "image/" } },
      ],
      pages: { some: { imageKey: { not: null } } },
    },
    orderBy: { updatedAt: "desc" },
    take: Math.min(Math.max(sampleSize, 1), 50),
    select: {
      id: true,
      title: true,
      content: true,
      documentDate: true,
      customFields: true,
      originalFilename: true,
      capturedAt: true,
      documentType: { select: { name: true } },
      correspondent: { select: { name: true } },
      people: { select: { person: { select: { name: true } } } },
      pages: {
        where: { imageKey: { not: null } },
        orderBy: { pageNumber: "asc" },
        take: MAX_PAGES_PER_DOC,
        select: { pageNumber: true, imageKey: true, text: true },
      },
    },
  });
}

type SampleDoc = Awaited<ReturnType<typeof pickSample>>[number];

export function groundTruthOf(doc: SampleDoc): GroundTruth {
  const fields = (doc.customFields ?? {}) as Record<string, unknown>;
  const amount =
    typeof fields.amount === "number"
      ? fields.amount
      : typeof fields.amount === "string" && fields.amount.trim()
        ? Number(fields.amount)
        : null;
  return {
    title: doc.title,
    type: doc.documentType?.name ?? null,
    correspondent: doc.correspondent?.name ?? null,
    date: doc.documentDate ? doc.documentDate.toISOString().slice(0, 10) : null,
    amount: amount != null && Number.isFinite(amount) ? amount : null,
    people: doc.people.map((p) => p.person.name),
    // The same pages the models see
    text: doc.pages.map((p) => p.text).join("\n\n"),
  };
}

async function saveProgress(jobId: string, result: CompareResult) {
  await prisma.job
    .update({
      where: { id: jobId },
      data: { result: result as unknown as Prisma.InputJsonValue },
    })
    .catch(() => {});
}

/** Job handler: dry-run OCR + extraction per model and document. */
export async function runOcrComparison(
  payload: ComparePayload,
  ctx: JobContext,
): Promise<CompareResult> {
  const models = [...new Set(payload.models)].slice(0, 4);
  if (models.length === 0) throw new Error("Pick at least one model");
  const docs = await pickSample(payload.sampleSize || 10, payload.documentIds);
  if (docs.length === 0) {
    throw new Error(
      "No reviewed PDF or photo documents to compare on. Review a few documents first.",
    );
  }
  const vocab = await loadVocabulary();
  const result: CompareResult = {
    models,
    documents: docs.map((d) => ({ id: d.id, title: d.title })),
    results: Object.fromEntries(models.map((m) => [m, []])),
    summary: [],
    done: false,
  };

  // Load page images once
  const images = new Map<string, Buffer[]>();
  for (const doc of docs) {
    const list: Buffer[] = [];
    for (const page of doc.pages) {
      if (!page.imageKey) continue;
      list.push(await getObjectBuffer(page.imageKey));
    }
    images.set(doc.id, list);
  }

  const total = models.length * docs.length;
  let done = 0;
  for (const model of models) {
    for (const doc of docs) {
      const started = Date.now();
      const row: ModelDocResult = {
        documentId: doc.id,
        documentTitle: doc.title,
        ms: 0,
        score: null,
      };
      try {
        const pages = images.get(doc.id) ?? [];
        const texts: string[] = [];
        for (const image of pages) texts.push(await ocrPageImage(image, model));
        const text = texts.join("\n\n");
        const extraction = await runExtraction({
          text,
          firstPageImage: pages[0],
          model,
          vocab,
          filename: doc.originalFilename,
          capturedAt: doc.capturedAt,
        });
        row.ms = Date.now() - started;
        row.score = scoreExtraction(extraction, text, groundTruthOf(doc));
      } catch (error) {
        row.ms = Date.now() - started;
        row.error = (
          error instanceof Error ? error.message : String(error)
        ).slice(0, 300);
      }
      result.results[model].push(row);
      done++;
      result.summary = models.map((m) => summarize(m, result.results[m]));
      await ctx.setProgress((done / total) * 100);
      await saveProgress(ctx.job.id, result);
    }
  }
  result.done = true;
  result.summary = models
    .map((m) => summarize(m, result.results[m]))
    .sort((a, b) => b.overall - a.overall);
  return result;
}
