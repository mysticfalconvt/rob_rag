import type { Prisma } from "@prisma/client";
import { z } from "zod";
import prisma from "../prisma";
import { localISODate } from "../timezone";
import {
  chatCompletion,
  cosineSimilarity,
  embedTexts,
  imagePart,
  parseJsonObject,
} from "./llm";
import {
  isRedundantTag,
  loadVocabulary,
  matchCorrespondent,
  matchPerson,
  normalizeName,
  type Vocabulary,
} from "./vocabulary";

/**
 * Structured metadata extraction for a processed document.
 *
 * The model sees the first page image (letterheads and logos identify the
 * sender) plus the text, and must answer in a JSON schema. It chooses from
 * the existing document types, correspondents, people and tags; new values
 * are allowed only where the vocabulary is meant to grow (correspondents) or
 * as a single, similarity-checked tag proposal that starts out pending.
 */

const MAX_TEXT_CHARS = 14_000;
const MAX_TAGS = 4;
const TAG_SIMILARITY_THRESHOLD = 0.86;

export const extractionSchema = z.object({
  title: z.string().min(1).max(200),
  documentType: z.string().min(1).max(60),
  documentDate: z.string().nullable(),
  dateConfidence: z.enum(["high", "medium", "low"]),
  correspondent: z.string().max(120).nullable(),
  people: z.array(z.string()).max(10),
  tags: z.array(z.string()).max(8),
  newTag: z.string().max(40).nullable(),
  newTagDescription: z.string().max(200).nullable(),
  summary: z.string().max(1500),
  language: z.string().max(20).nullable(),
  amount: z.number().nullable(),
  currency: z.string().max(8).nullable(),
  dueDate: z.string().nullable(),
  expirationDate: z.string().nullable(),
  // Optional so replies from older prompts/models without them still parse
  product: z.string().max(200).nullable().optional(),
  warrantyUntil: z.string().nullable().optional(),
});
export type Extraction = z.infer<typeof extractionSchema>;

const jsonSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "title",
    "documentType",
    "documentDate",
    "dateConfidence",
    "correspondent",
    "people",
    "tags",
    "newTag",
    "newTagDescription",
    "summary",
    "language",
    "amount",
    "currency",
    "dueDate",
    "expirationDate",
    "product",
    "warrantyUntil",
  ],
  properties: {
    title: { type: "string" },
    documentType: { type: "string" },
    documentDate: { type: ["string", "null"] },
    dateConfidence: { type: "string", enum: ["high", "medium", "low"] },
    correspondent: { type: ["string", "null"] },
    people: { type: "array", items: { type: "string" } },
    tags: { type: "array", items: { type: "string" } },
    newTag: { type: ["string", "null"] },
    newTagDescription: { type: ["string", "null"] },
    summary: { type: "string" },
    language: { type: ["string", "null"] },
    amount: { type: ["number", "null"] },
    currency: { type: ["string", "null"] },
    dueDate: { type: ["string", "null"] },
    expirationDate: { type: ["string", "null"] },
    product: { type: ["string", "null"] },
    warrantyUntil: { type: ["string", "null"] },
  },
} as const;

function list(items: string[], empty = "(none yet)"): string {
  return items.length ? items.map((i) => `- ${i}`).join("\n") : empty;
}

export function buildExtractionPrompt(
  vocab: Vocabulary,
  text: string,
  context: {
    filename?: string | null;
    capturedAt?: Date | null;
    today: Date;
    hints?: Record<string, string | null | undefined> | null;
  },
): string {
  const approvedTags = vocab.tags.filter(
    (t) => t.status === "approved" && !isRedundantTag(t.name, vocab),
  );
  const types = vocab.types.map(
    (t) => `${t.name}${t.description ? `: ${t.description}` : ""}`,
  );
  const people = vocab.people.map((p) => {
    const extra = [
      p.relationship,
      p.aliases.length ? `also written as ${p.aliases.join(", ")}` : null,
    ]
      .filter(Boolean)
      .join("; ");
    return `${p.name}${extra ? ` (${extra})` : ""}`;
  });
  const correspondents = vocab.correspondents.slice(0, 400).map((c) => c.name);
  const tags = approvedTags.map(
    (t) => `${t.name}${t.description ? `: ${t.description}` : ""}`,
  );
  const hintLines = Object.entries(context.hints ?? {})
    .filter(([, v]) => v)
    .map(([k, v]) => `- ${k}: ${v}`);
  const truncated =
    text.length > MAX_TEXT_CHARS
      ? `${text.slice(0, MAX_TEXT_CHARS)}\n\n[... truncated ...]`
      : text;

  return `You file household documents. Read the document (first page image and extracted text) and return its metadata as JSON.

Today's date: ${localISODate(context.today)}
${context.filename ? `Original filename: ${context.filename}\n` : ""}${context.capturedAt ? `Photo/scan taken: ${context.capturedAt.toISOString().slice(0, 10)}\n` : ""}${vocab.householdAddress ? `Household address: ${vocab.householdAddress}\n` : ""}${hintLines.length ? `\nVALUES FROM THE PREVIOUS FILING SYSTEM (often right, sometimes wrong or machine-generated; verify against the document):\n${hintLines.join("\n")}\n` : ""}
FIELDS
- title: short and specific, e.g. "Chase Visa statement - March 2025", "Dr. Patel visit summary", "2024 W-2 - Rob - Acme". No file extensions. Write any date in the title as month name and year, matching documentDate. When the same kind of document exists per person (W-2, report card, vaccination record, license), include the person's first name. Spell household names exactly as in HOUSEHOLD PEOPLE even if the scan misreads them.
- documentType: exactly one name from DOCUMENT TYPES. Use "other" if nothing fits.
- documentDate: the date the document was issued/written/printed, as YYYY-MM-DD. Not the due date, not today's date, not the photo date. Dates are US style (MM/DD/YYYY) unless clearly otherwise. null if the document shows no date.
  Year-end tax forms (W-2, 1099, 1098) without an issue date: use December 31 of the tax year with medium confidence.
- dateConfidence: high = explicit full date on the document; medium = inferred (e.g. statement period end, month and year only -> use the 1st); low = guess.
- correspondent: the organization or person the document is FROM (sender, issuer, store, provider). Reuse a name from KNOWN CORRESPONDENTS when it is the same entity (e.g. "JPMorgan Chase Bank, N.A." -> "Chase"). Otherwise give the short common name ("Green Mountain Power", not "Green Mountain Power Corporation"). null if unknown.
- people: who the document is FOR or ABOUT, chosen only from HOUSEHOLD PEOPLE (match names and aliases on the document; mail to the household address with no name -> []). Never invent people.
- tags: 0-${MAX_TAGS} topics from AVAILABLE TAGS, only when clearly relevant. At most one tag per topic: skip near-synonyms (not both "report card" and "progress report"). Do not use tags to repeat the type, sender, person or year.
- newTag / newTagDescription: only if an important cross-cutting topic is missing from AVAILABLE TAGS (lowercase, 1-3 words, e.g. "home renovation"). Otherwise null. Rarely needed.
- summary: 1-3 sentences: what it is, key facts (amounts, dates, account or policy type), and any action needed. Never write out a Social Security number or full account/card number; say "ending 1234" instead.
- language: ISO code, e.g. "en".
- amount / currency: the main total, balance or amount due, if any; for tax forms the main income figure (W-2 box 1 wages, 1099 total, 1098 interest paid); else null.
- dueDate: YYYY-MM-DD only for a payment or action deadline; else null.
- expirationDate: YYYY-MM-DD when something stops being valid (passes, licenses, policies, IDs); else null. Never copy the same date into both.
- product / warrantyUntil: only for a receipt or invoice for a durable item (appliance, electronics, tool, furniture, vehicle part). product: short name of the main item, e.g. "Bosch 500 dishwasher"; else null. warrantyUntil: YYYY-MM-DD only when the document prints a warranty end date, or a warranty length plus the purchase date (then purchase date + length); never guess a typical warranty; else null.

DOCUMENT TYPES
${list(types)}

HOUSEHOLD PEOPLE
${list(people, "(none configured)")}

KNOWN CORRESPONDENTS
${list(correspondents)}

AVAILABLE TAGS
${list(tags)}

DOCUMENT TEXT
${truncated || "(no text extracted)"}`;
}

function validDate(value: string | null, today: Date): string | null {
  if (!value) return null;
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  const year = Number(m[1]);
  if (year < 1900 || d.getTime() > today.getTime() + 5 * 365 * 86_400_000) {
    return null;
  }
  return value;
}

export async function runExtraction(input: {
  text: string;
  firstPageImage?: Buffer;
  model: string;
  vocab: Vocabulary;
  filename?: string | null;
  capturedAt?: Date | null;
  hints?: Record<string, string | null | undefined> | null;
}): Promise<Extraction> {
  const today = new Date();
  const prompt = buildExtractionPrompt(input.vocab, input.text, {
    filename: input.filename,
    capturedAt: input.capturedAt,
    today,
    hints: input.hints,
  });
  const content = input.firstPageImage
    ? [{ type: "text" as const, text: prompt }, imagePart(input.firstPageImage)]
    : prompt;

  let reply: string;
  try {
    reply = await chatCompletion({
      model: input.model,
      messages: [{ role: "user", content }],
      maxTokens: 1500,
      temperature: 0,
      jsonSchema: { name: "document_metadata", schema: jsonSchema },
      timeoutMs: 240_000,
      retries: 1,
    });
  } catch (error) {
    // Some models/servers reject response_format; fall back to plain JSON.
    console.warn(
      "[Documents] Structured output failed, retrying without schema:",
      error instanceof Error ? error.message : error,
    );
    reply = await chatCompletion({
      model: input.model,
      messages: [
        {
          role: "user",
          content: Array.isArray(content)
            ? [
                {
                  type: "text",
                  text: `${prompt}\n\nAnswer with only a JSON object with keys: ${jsonSchema.required.join(", ")}.`,
                },
                content[1],
              ]
            : `${prompt}\n\nAnswer with only a JSON object with keys: ${jsonSchema.required.join(", ")}.`,
        },
      ],
      maxTokens: 1500,
      temperature: 0,
      timeoutMs: 240_000,
      retries: 1,
    });
  }

  const parsed = extractionSchema.parse(parseJsonObject(reply));
  return {
    ...parsed,
    documentDate: validDate(parsed.documentDate, today),
    dueDate: validDate(parsed.dueDate, today),
    expirationDate: validDate(parsed.expirationDate, today),
    product: normalizeProduct(parsed.product ?? null),
    warrantyUntil: validWarrantyDate(parsed.warrantyUntil ?? null, today),
  };
}

/** Trimmed product name, or null for empty/placeholder answers */
export function normalizeProduct(value: string | null): string | null {
  const v = value?.replace(/\s+/g, " ").trim() ?? "";
  if (!v || v.length > 120 || /^(n\/?a|none|null|unknown)$/i.test(v)) {
    return null;
  }
  return v;
}

/** Warranties can run long (10-year parts warranties): allow up to 30 years ahead */
export function validWarrantyDate(
  value: string | null,
  today: Date,
): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.getUTCFullYear() < 1990) return null;
  if (d.getTime() > today.getTime() + 30 * 366 * 86_400_000) return null;
  return value;
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  $: "USD",
  US$: "USD",
  "€": "EUR",
  "£": "GBP",
  C$: "CAD",
  CA$: "CAD",
};

/** "$" -> "USD"; ISO codes are upper-cased. */
export function normalizeCurrency(value: string | null): string | null {
  if (!value) return null;
  const v = value.trim();
  return CURRENCY_SYMBOLS[v] ?? v.toUpperCase();
}

type FieldStatus = Record<string, "suggested" | "confirmed">;

/**
 * Resolve a proposed new tag: reuse an existing tag when it means the same
 * thing (embedding similarity), otherwise create it as pending.
 */
async function resolveNewTag(
  name: string,
  description: string | null,
  vocab: Vocabulary,
): Promise<string | null> {
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9 -]+/g, "")
    .trim();
  if (!clean || clean.length > 40) return null;
  // A "tag" that is really a type, sender or person is not a tag
  if (isRedundantTag(clean, vocab)) return null;
  const candidates = vocab.tags.filter((t) => !isRedundantTag(t.name, vocab));
  const exact = candidates.find((t) => t.name.toLowerCase() === clean);
  if (exact) return exact.id;
  if (candidates.length > 0) {
    try {
      const [proposed, ...existing] = await embedTexts([
        clean,
        ...candidates.map((t) => t.name),
      ]);
      let best = -1;
      let bestIdx = -1;
      existing.forEach((v, i) => {
        const sim = cosineSimilarity(proposed, v);
        if (sim > best) {
          best = sim;
          bestIdx = i;
        }
      });
      if (best >= TAG_SIMILARITY_THRESHOLD) return candidates[bestIdx].id;
    } catch (error) {
      console.warn("[Documents] Tag similarity check failed:", error);
    }
  }
  const tag = await prisma.tag.upsert({
    where: { name: clean },
    update: {},
    create: { name: clean, status: "pending", description },
  });
  vocab.tags.push({
    id: tag.id,
    name: tag.name,
    description: tag.description,
    status: tag.status,
  });
  return tag.id;
}

/**
 * Write an extraction to the document. Fields the user confirmed are never
 * overwritten; everything written here is marked "suggested".
 */
export async function applyExtraction(
  documentId: string,
  extraction: Extraction,
  vocab: Vocabulary,
): Promise<void> {
  const doc = await prisma.document.findUniqueOrThrow({
    where: { id: documentId },
    include: { tags: true, people: true },
  });
  const status: FieldStatus = {
    ...((doc.fieldStatus as FieldStatus | null) ?? {}),
  };
  const confirmed = (f: string) => status[f] === "confirmed";
  const data: Prisma.DocumentUncheckedUpdateInput = {};

  if (!confirmed("title")) {
    data.title = maskSensitiveNumbers(extraction.title.trim());
    status.title = "suggested";
  }
  if (!confirmed("documentType")) {
    const want = normalizeName(extraction.documentType);
    let type = vocab.types.find((t) => normalizeName(t.name) === want);
    if (!type) type = vocab.types.find((t) => t.name === "other");
    if (type) {
      data.documentTypeId = type.id;
      status.documentType = "suggested";
    }
  }
  if (!confirmed("documentDate")) {
    data.documentDate = extraction.documentDate
      ? new Date(`${extraction.documentDate}T00:00:00Z`)
      : null;
    data.dateConfidence = extraction.documentDate
      ? extraction.dateConfidence
      : null;
    status.documentDate = "suggested";
  }
  if (!confirmed("correspondent")) {
    if (extraction.correspondent?.trim()) {
      const name = extraction.correspondent.trim();
      let match = matchCorrespondent(name, vocab.correspondents);
      if (!match) {
        const created = await prisma.correspondent.upsert({
          where: { name },
          update: {},
          create: { name },
          select: { id: true, name: true, aliases: true },
        });
        vocab.correspondents.push(created);
        match = created;
      }
      data.correspondentId = match.id;
    } else {
      data.correspondentId = null;
    }
    status.correspondent = "suggested";
  }
  if (!confirmed("summary")) {
    data.summary = maskSensitiveNumbers(extraction.summary.trim()) || null;
    status.summary = "suggested";
  }
  if (extraction.language) data.language = extraction.language;

  const custom = {
    ...((doc.customFields as Record<string, unknown> | null) ?? {}),
  };
  if (!confirmed("customFields")) {
    for (const key of [
      "amount",
      "currency",
      "dueDate",
      "expirationDate",
    ] as const) {
      if (extraction[key] !== null && extraction[key] !== "") {
        custom[key] =
          key === "currency"
            ? normalizeCurrency(extraction.currency)
            : extraction[key];
      } else {
        delete custom[key];
      }
    }
    // Warranty fields are only added, never cleared: a re-tag that misses
    // them must not erase what an earlier pass (or the user) found
    if (extraction.product) custom.product = extraction.product;
    if (extraction.warrantyUntil)
      custom.warrantyUntil = extraction.warrantyUntil;
    data.customFields = Object.keys(custom).length
      ? (custom as Prisma.InputJsonValue)
      : undefined;
  }

  // People (suggested links only; confirmed links are kept)
  const personIds = new Set<string>();
  for (const name of extraction.people) {
    const p = matchPerson(name, vocab.people);
    if (p) personIds.add(p.id);
  }

  // Tags: existing approved tags only, plus at most one resolved proposal
  const approved = new Map(
    vocab.tags
      .filter((t) => t.status === "approved" && !isRedundantTag(t.name, vocab))
      .map((t) => [t.name.toLowerCase(), t.id]),
  );
  const tagIds = new Set<string>();
  for (const t of extraction.tags) {
    const id = approved.get(t.toLowerCase().trim());
    if (id && tagIds.size < MAX_TAGS) tagIds.add(id);
  }
  if (extraction.newTag && tagIds.size < MAX_TAGS) {
    const id = await resolveNewTag(
      extraction.newTag,
      extraction.newTagDescription,
      vocab,
    );
    if (id) tagIds.add(id);
  }

  data.fieldStatus = status as Prisma.InputJsonValue;

  await prisma.$transaction([
    prisma.document.update({ where: { id: documentId }, data }),
    prisma.documentPerson.deleteMany({
      where: { documentId, status: "suggested" },
    }),
    prisma.documentPerson.createMany({
      data: [...personIds].map((personId) => ({
        documentId,
        personId,
        status: "suggested",
      })),
      skipDuplicates: true,
    }),
    prisma.documentTagAssignment.deleteMany({
      where: { documentId, status: "suggested" },
    }),
    prisma.documentTagAssignment.createMany({
      data: [...tagIds].map((tagId) => ({
        documentId,
        tagId,
        status: "suggested",
      })),
      skipDuplicates: true,
    }),
  ]);
}

export async function extractAndApplyMetadata(input: {
  documentId: string;
  text: string;
  firstPageImage?: Buffer;
  model: string;
  filename?: string | null;
  capturedAt?: Date | null;
  hints?: Record<string, string | null | undefined> | null;
}): Promise<Extraction> {
  const vocab = await loadVocabulary();
  const extraction = await runExtraction({ ...input, vocab });
  await applyExtraction(input.documentId, extraction, vocab);
  return extraction;
}

/**
 * Summaries and titles are shown in lists, chat answers and Matrix replies:
 * keep Social Security numbers to their last four digits there (the OCR text
 * of the document itself is unchanged and stays searchable).
 */
export function maskSensitiveNumbers(text: string): string {
  return text.replace(
    /\b(?!000|666|9\d\d)\d{3}[- ](?!00)\d{2}[- ](?!0000)(\d{4})\b/g,
    "XXX-XX-$1",
  );
}
