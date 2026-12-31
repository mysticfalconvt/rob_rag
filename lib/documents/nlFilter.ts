import { localISODate } from "../timezone";
import {
  matchCorrespondent,
  matchPerson,
  normalizeName,
  type Vocabulary,
} from "./vocabulary";

/**
 * Plain-English document filters: "VEC bills 2025", "Gemma's school stuff
 * last year" → structured filters (type, correspondent, person, tags, date
 * range, leftover text). The fast chat model answers in a JSON schema using
 * the known vocabulary; names it returns are mapped back to ids, so it can
 * never invent a filter. A deterministic parser handles the obvious cases
 * when the model is unavailable, and fills in dates the model missed.
 */

export interface NlFilters {
  type: string | null;
  correspondent: string | null;
  person: string | null;
  tags: string[];
  from: string | null;
  to: string | null;
  q: string | null;
}

export interface NlFilterResult {
  filters: NlFilters;
  /** Display names for the chosen ids. */
  labels: {
    type?: string;
    correspondent?: string;
    person?: string;
    tags?: string[];
  };
  method: "llm" | "fallback";
}

export type NlVocabulary = Pick<
  Vocabulary,
  "types" | "correspondents" | "people" | "tags"
>;

/** Sends a prompt with a JSON schema; returns the raw reply. */
export type NlLlm = (
  prompt: string,
  schema: Record<string, unknown>,
) => Promise<string>;

const EMPTY: NlFilters = {
  type: null,
  correspondent: null,
  person: null,
  tags: [],
  from: null,
  to: null,
  q: null,
};

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

const STOPWORDS = new Set(
  `a an the and or of for from to in on at by with about my our me us all any
  show find get list give documents document docs doc papers paper stuff things
  thing files file items everything some that this these those is are was were
  last next past this year years month months week ago since before after
  during between until s whose which what`
    .split(/\s+/)
    .filter(Boolean),
);

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const lastDay = (y: number, m: number) =>
  new Date(Date.UTC(y, m, 0)).getUTCDate();

function validYmd(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(`${m[0]}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  const year = Number(m[1]);
  return year >= 1900 && year <= 2200 ? m[0] : null;
}

/** Dates mentioned in the query, plus the words they used. */
export function parseDates(
  query: string,
  today: Date,
): { from: string | null; to: string | null; used: string[] } {
  const text = query.toLowerCase();
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth() + 1;
  const used: string[] = [];

  const monthYear = text.match(
    new RegExp(`\\b(${MONTHS.join("|")})\\s+((?:19|20)\\d\\d)\\b`),
  );
  if (monthYear) {
    const m = MONTHS.indexOf(monthYear[1]) + 1;
    const y = Number(monthYear[2]);
    used.push(monthYear[0]);
    return { from: ymd(y, m, 1), to: ymd(y, m, lastDay(y, m)), used };
  }
  const range = text.match(
    /\b((?:19|20)\d\d)\s*(?:-|–|to|through|until)\s*((?:19|20)\d\d)\b/,
  );
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    used.push(range[0]);
    return {
      from: ymd(Math.min(a, b), 1, 1),
      to: ymd(Math.max(a, b), 12, 31),
      used,
    };
  }
  const since = text.match(/\b(since|after)\s+((?:19|20)\d\d)\b/);
  if (since) {
    const y = Number(since[2]) + (since[1] === "after" ? 1 : 0);
    used.push(since[0]);
    return { from: ymd(y, 1, 1), to: null, used };
  }
  const before = text.match(/\bbefore\s+((?:19|20)\d\d)\b/);
  if (before) {
    used.push(before[0]);
    return { from: null, to: ymd(Number(before[1]) - 1, 12, 31), used };
  }
  const yearOnly = text.match(/\b((?:19|20)\d\d)\b/);
  if (yearOnly) {
    const y = Number(yearOnly[1]);
    used.push(yearOnly[0]);
    return { from: ymd(y, 1, 1), to: ymd(y, 12, 31), used };
  }
  if (/\blast year\b/.test(text)) {
    used.push("last year");
    return { from: ymd(year - 1, 1, 1), to: ymd(year - 1, 12, 31), used };
  }
  if (/\bthis year\b/.test(text)) {
    used.push("this year");
    return { from: ymd(year, 1, 1), to: ymd(year, 12, 31), used };
  }
  if (/\blast month\b/.test(text)) {
    const y = month === 1 ? year - 1 : year;
    const m = month === 1 ? 12 : month - 1;
    used.push("last month");
    return { from: ymd(y, m, 1), to: ymd(y, m, lastDay(y, m)), used };
  }
  if (/\bthis month\b/.test(text)) {
    used.push("this month");
    return {
      from: ymd(year, month, 1),
      to: ymd(year, month, lastDay(year, month)),
      used,
    };
  }
  const recent = text.match(/\b(?:last|past)\s+(\d{1,2})\s+(month|year)s?\b/);
  if (recent) {
    const n = Number(recent[1]);
    const d = new Date(today);
    if (recent[2] === "month") d.setUTCMonth(d.getUTCMonth() - n);
    else d.setUTCFullYear(d.getUTCFullYear() - n);
    used.push(recent[0]);
    return {
      from: d.toISOString().slice(0, 10),
      to: today.toISOString().slice(0, 10),
      used,
    };
  }
  return { from: null, to: null, used };
}

const words = (s: string) => normalizeName(s).split(" ").filter(Boolean);

/** Does the normalized query contain this phrase as whole words? */
function containsPhrase(queryNorm: string, phrase: string): boolean {
  const p = normalizeName(phrase);
  if (p.length < 2) return false;
  return ` ${queryNorm} `.includes(` ${p} `);
}

function plural(name: string): string[] {
  const n = name.toLowerCase();
  if (n.endsWith("s")) return [n];
  if (/(ch|sh|x)$/.test(n)) return [n, `${n}es`];
  if (/[^aeiou]y$/.test(n)) return [n, `${n.slice(0, -1)}ies`];
  return [n, `${n}s`];
}

function emptyResult(method: NlFilterResult["method"]): NlFilterResult {
  return { filters: { ...EMPTY, tags: [] }, labels: {}, method };
}

/** Deterministic parser for obvious cases (no model needed). */
export function fallbackParse(
  query: string,
  vocab: NlVocabulary,
  today = new Date(),
): NlFilterResult {
  const result = emptyResult("fallback");
  const { filters, labels } = result;
  const q = normalizeName(query.replace(/['’]s\b/g, ""));
  const consumed = new Set<string>();
  const consume = (phrase: string) => {
    for (const w of words(phrase)) consumed.add(w);
  };

  const dates = parseDates(query, today);
  filters.from = dates.from;
  filters.to = dates.to;
  for (const u of dates.used) consume(u);

  // Longest names first, so "Green Mountain Power" beats "Power"
  const byLength = <T extends { name: string }>(list: T[]) =>
    [...list].sort((a, b) => b.name.length - a.name.length);

  for (const c of byLength(vocab.correspondents)) {
    const hit = [c.name, ...c.aliases].find(
      (n) => normalizeName(n).length >= 2 && containsPhrase(q, n),
    );
    if (hit) {
      filters.correspondent = c.id;
      labels.correspondent = c.name;
      consume(hit);
      break;
    }
  }

  for (const p of vocab.people) {
    const names = [p.name, ...p.aliases];
    const hit =
      names.find((n) => containsPhrase(q, n)) ??
      names
        .map((n) => normalizeName(n).split(" ")[0])
        .find((first) => first.length >= 2 && containsPhrase(q, first));
    if (hit) {
      filters.person = p.id;
      labels.person = p.name;
      consume(hit);
      break;
    }
  }

  for (const t of byLength(vocab.types)) {
    const hit = plural(t.name).find((n) => containsPhrase(q, n));
    if (hit && t.name.toLowerCase() !== "other") {
      filters.type = t.id;
      labels.type = t.name;
      consume(hit);
      break;
    }
  }

  for (const t of byLength(vocab.tags.filter((t) => t.status !== "rejected"))) {
    if (consumed.size && words(t.name).every((w) => consumed.has(w))) continue;
    const hit = plural(t.name).find((n) => containsPhrase(q, n));
    if (hit) {
      filters.tags.push(t.id);
      labels.tags = [...(labels.tags ?? []), t.name];
      consume(hit);
    }
  }

  const rest = words(query.replace(/['’]s\b/g, "")).filter(
    (w) => !consumed.has(w) && !STOPWORDS.has(w) && !/^\d+$/.test(w),
  );
  filters.q = rest.length ? rest.join(" ") : null;
  return result;
}

const LLM_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "type",
    "correspondent",
    "person",
    "tags",
    "dateFrom",
    "dateTo",
    "text",
  ],
  properties: {
    type: { type: ["string", "null"] },
    correspondent: { type: ["string", "null"] },
    person: { type: ["string", "null"] },
    tags: { type: "array", items: { type: "string" } },
    dateFrom: { type: ["string", "null"] },
    dateTo: { type: ["string", "null"] },
    text: { type: ["string", "null"] },
  },
} as const;

export function buildNlPrompt(
  query: string,
  vocab: NlVocabulary,
  today: Date,
): string {
  const list = (items: string[]) =>
    items.length ? items.map((i) => `- ${i}`).join("\n") : "(none)";
  return `Turn a search for household documents into filters. Answer with JSON only.

Today's date: ${localISODate(today)}

FIELDS (use null / [] when the search doesn't say)
- type: one name from DOCUMENT TYPES, only if the search names a kind of document ("bills" -> "bill").
- correspondent: one name from SENDERS, only if the search names who the document is from.
- person: one name from PEOPLE, only if the search says who the documents are for or about ("Gemma's" -> Gemma).
- tags: names from TAGS that the search clearly asks for.
- dateFrom / dateTo: YYYY-MM-DD bounds of the document date ("2025" -> 2025-01-01..2025-12-31, "last year" -> the previous calendar year).
- text: remaining words to search for in the text, without words already used above or filler like "stuff", "documents", "show me". null if nothing is left.

Copy names exactly as listed. Never invent a name that isn't listed.

DOCUMENT TYPES
${list(vocab.types.map((t) => t.name))}

SENDERS
${list(vocab.correspondents.slice(0, 400).map((c) => (c.aliases.length ? `${c.name} (also ${c.aliases.slice(0, 3).join(", ")})` : c.name)))}

PEOPLE
${list(vocab.people.map((p) => (p.aliases.length ? `${p.name} (also ${p.aliases.join(", ")})` : p.name)))}

TAGS
${list(vocab.tags.filter((t) => t.status === "approved").map((t) => t.name))}

SEARCH: ${query.slice(0, 300)}`;
}

/** Map a model reply (names) onto vocabulary ids. */
export function resolveLlmReply(
  reply: Record<string, unknown>,
  vocab: NlVocabulary,
): NlFilterResult {
  const result = emptyResult("llm");
  const { filters, labels } = result;
  const str = (v: unknown) =>
    typeof v === "string" && v.trim() ? v.trim() : null;

  const typeName = str(reply.type);
  if (typeName) {
    const n = typeName.toLowerCase();
    const t = vocab.types.find(
      (t) => t.name.toLowerCase() === n || plural(t.name).includes(n),
    );
    if (t) {
      filters.type = t.id;
      labels.type = t.name;
    }
  }
  const corr = str(reply.correspondent);
  if (corr) {
    const c = matchCorrespondent(corr, vocab.correspondents);
    if (c) {
      filters.correspondent = c.id;
      labels.correspondent = c.name;
    }
  }
  const person = str(reply.person);
  if (person) {
    const p =
      matchPerson(person, vocab.people) ??
      vocab.people.find(
        (p) =>
          normalizeName(p.name).split(" ")[0] ===
          normalizeName(person).split(" ")[0],
      );
    if (p) {
      filters.person = p.id;
      labels.person = p.name;
    }
  }
  if (Array.isArray(reply.tags)) {
    for (const name of reply.tags) {
      if (typeof name !== "string") continue;
      const t = vocab.tags.find(
        (t) => t.name.toLowerCase() === name.trim().toLowerCase(),
      );
      if (t && !filters.tags.includes(t.id)) {
        filters.tags.push(t.id);
        labels.tags = [...(labels.tags ?? []), t.name];
      }
    }
  }
  filters.from = validYmd(reply.dateFrom);
  filters.to = validYmd(reply.dateTo);
  if (filters.from && filters.to && filters.from > filters.to) {
    [filters.from, filters.to] = [filters.to, filters.from];
  }
  const text = str(reply.text);
  filters.q = text ? text.slice(0, 200) : null;
  return result;
}

function parseJson(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    return JSON.parse(
      trimmed.slice(trimmed.indexOf("{"), trimmed.lastIndexOf("}") + 1),
    );
  }
}

export async function parseNaturalFilter(
  query: string,
  vocab: NlVocabulary,
  options: { llm?: NlLlm | null; today?: Date } = {},
): Promise<NlFilterResult> {
  const today = options.today ?? new Date();
  const fallback = fallbackParse(query, vocab, today);
  if (!options.llm) return fallback;
  try {
    const reply = await options.llm(
      buildNlPrompt(query, vocab, today),
      LLM_SCHEMA as unknown as Record<string, unknown>,
    );
    const result = resolveLlmReply(parseJson(reply), vocab);
    // Explicit years are unambiguous: trust the deterministic reading
    if (!result.filters.from && !result.filters.to) {
      result.filters.from = fallback.filters.from;
      result.filters.to = fallback.filters.to;
    }
    // A known name the model dropped
    for (const key of ["correspondent", "person", "type"] as const) {
      if (!result.filters[key] && fallback.filters[key]) {
        result.filters[key] = fallback.filters[key];
        result.labels[key] = fallback.labels[key];
      }
    }
    return result;
  } catch (error) {
    console.warn(
      "[Documents] Natural-language filter: model unavailable, using fallback:",
      error instanceof Error ? error.message : error,
    );
    return fallback;
  }
}
