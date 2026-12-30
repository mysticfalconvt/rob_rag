import prisma from "../prisma";

/**
 * Controlled vocabularies the tagger chooses from.
 *
 * Tagging design (docs/documents-rework.md): type, sender (correspondent),
 * people and dates are fields, not tags. Tags are cross-cutting topics only,
 * kept small by making the model choose from the existing list.
 */

export const DEFAULT_DOCUMENT_TYPES: Array<{
  name: string;
  description: string;
}> = [
  { name: "invoice", description: "Request for payment for goods or services" },
  { name: "receipt", description: "Proof of a completed purchase or payment" },
  {
    name: "bill",
    description: "Recurring utility, phone, internet or service bill",
  },
  {
    name: "bank statement",
    description: "Checking, savings or brokerage account statement",
  },
  {
    name: "credit card statement",
    description: "Monthly credit card statement",
  },
  {
    name: "tax document",
    description:
      "W-2, 1099, 1098, tax return, property tax or other tax paperwork",
  },
  { name: "pay stub", description: "Paycheck or earnings statement" },
  {
    name: "check",
    description: "A check (payment written to or from someone) or deposit slip",
  },
  {
    name: "insurance",
    description:
      "Insurance policy, declarations page, card or explanation of benefits",
  },
  {
    name: "medical record",
    description:
      "Visit summary, test result, referral, immunization or other health record",
  },
  { name: "prescription", description: "Prescription or pharmacy document" },
  {
    name: "letter",
    description: "General correspondence or notice addressed to someone",
  },
  {
    name: "contract",
    description: "Agreement, lease, terms or signed contract",
  },
  {
    name: "legal",
    description:
      "Court, attorney, will, power of attorney or other legal document",
  },
  {
    name: "government",
    description:
      "Letter or form from a government agency (DMV, IRS, town, state)",
  },
  {
    name: "identification",
    description: "ID card, passport, license, birth or social security card",
  },
  {
    name: "certificate",
    description: "Certificate, diploma, award or registration",
  },
  {
    name: "warranty",
    description: "Warranty, guarantee or product registration",
  },
  {
    name: "manual",
    description: "Product manual, instructions or specifications",
  },
  {
    name: "school",
    description: "Report card, school letter, enrollment or transcript",
  },
  { name: "form", description: "Blank or filled-in form or application" },
  {
    name: "vehicle",
    description:
      "Title, registration, inspection or service record for a vehicle",
  },
  {
    name: "property",
    description: "Deed, mortgage, closing, HOA or home improvement document",
  },
  {
    name: "ticket",
    description:
      "Event, travel or admission ticket, boarding pass or itinerary",
  },
  { name: "note", description: "Handwritten or informal note, list or memo" },
  { name: "other", description: "Anything that fits none of the other types" },
];

let defaultTypesEnsured = false;

/** Create any missing default types (once per process). */
export async function ensureDefaultDocumentTypes(): Promise<void> {
  if (defaultTypesEnsured) return;
  await prisma.documentType.createMany({
    data: DEFAULT_DOCUMENT_TYPES,
    skipDuplicates: true,
  });
  defaultTypesEnsured = true;
}

export interface Vocabulary {
  types: Array<{ id: string; name: string; description: string | null }>;
  correspondents: Array<{ id: string; name: string; aliases: string[] }>;
  people: Array<{
    id: string;
    name: string;
    aliases: string[];
    relationship: string | null;
  }>;
  tags: Array<{
    id: string;
    name: string;
    description: string | null;
    status: string;
  }>;
  householdAddress: string | null;
}

export async function loadVocabulary(): Promise<Vocabulary> {
  await ensureDefaultDocumentTypes();
  const [types, correspondents, people, tags, settings] = await Promise.all([
    prisma.documentType.findMany({
      select: { id: true, name: true, description: true },
      orderBy: { name: "asc" },
    }),
    prisma.correspondent.findMany({
      select: { id: true, name: true, aliases: true },
      orderBy: { name: "asc" },
    }),
    prisma.person.findMany({
      select: { id: true, name: true, aliases: true, relationship: true },
      orderBy: { name: "asc" },
    }),
    prisma.tag.findMany({
      select: { id: true, name: true, description: true, status: true },
      orderBy: { name: "asc" },
    }),
    prisma.settings.findFirst({ select: { householdAddress: true } }),
  ]);
  return {
    types,
    correspondents,
    people,
    tags,
    householdAddress: settings?.householdAddress ?? null,
  };
}

/** Normalize an organization or person name for matching. */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(
      /\b(inc|llc|ltd|corp|corporation|co|company|na|n a|plc|the|of america|bank)\b/g,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
}

/** Find an existing correspondent matching a name (exact, alias, or containment). */
/** Words that make "<known name> <word>" a different organization. */
const DISTINCT_ENTITY_WORDS = new Set([
  "school",
  "schools",
  "district",
  "department",
  "dept",
  "elementary",
  "junior",
  "high",
  "middle",
  "college",
  "university",
  "hospital",
  "clinic",
  "police",
  "fire",
  "office",
  "library",
  "union",
  "court",
  "county",
  "foundation",
  "association",
  "chamber",
  "church",
]);

export function matchCorrespondent(
  name: string,
  correspondents: Vocabulary["correspondents"],
): Vocabulary["correspondents"][number] | null {
  const target = normalizeName(name);
  if (!target) return null;
  for (const c of correspondents) {
    const names = [c.name, ...c.aliases].map(normalizeName);
    if (names.includes(target)) return c;
  }
  // "JPMorgan Chase Bank" -> known "Chase": the proposed name may contain a
  // known one. Not the reverse ("Town of Derby" is not "Town of Derby School
  // District"), and not when the extra words name a separate institution.
  if (target.length >= 4) {
    for (const c of correspondents) {
      const names = [c.name, ...c.aliases]
        .map(normalizeName)
        .filter((n) => n.length >= 4);
      for (const n of names) {
        if (!new RegExp(`\\b${escapeRegex(n)}\\b`).test(target)) continue;
        const extra = target.replace(n, " ").split(" ").filter(Boolean);
        if (!extra.some((w) => DISTINCT_ENTITY_WORDS.has(w))) return c;
      }
    }
  }
  return null;
}

export function matchPerson(
  name: string,
  people: Vocabulary["people"],
): Vocabulary["people"][number] | null {
  const target = normalizeName(name);
  if (!target) return null;
  for (const p of people) {
    if ([p.name, ...p.aliases].map(normalizeName).includes(target)) return p;
  }
  // An alias with the surname: "Kathy Boskind" for Katherine (alias Kathy)
  const tokens = target.split(" ");
  if (tokens.length >= 2) {
    const first = tokens[0];
    const last = tokens[tokens.length - 1];
    const matches = people.filter((p) => {
      const names = [p.name, ...p.aliases].map(normalizeName).filter(Boolean);
      const surname = normalizeName(p.name).split(" ").pop();
      return surname === last && names.some((n) => n.split(" ")[0] === first);
    });
    if (matches.length === 1) return matches[0];
  }
  return null;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Tags that only repeat something already captured as a field (type, sender,
 * person) or that are junk. These are never offered to or accepted from the
 * tagger, which keeps the tag list small and meaningful.
 */
/** Levenshtein distance, capped: returns max+1 as soon as it is exceeded. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      cur.push(v);
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Close misspelling of a name ("braondon sanderson"), for longer names only. */
function nearName(norm: string, name: string): boolean {
  return (
    norm.length >= 8 && name.length >= 8 && editDistance(norm, name, 2) <= 2
  );
}

export function isRedundantTag(
  name: string,
  vocab: Pick<Vocabulary, "types" | "correspondents" | "people">,
): boolean {
  const raw = name.trim().toLowerCase();
  if (raw.length < 2 || /[<>|{}[\]\\]/.test(raw)) return true;
  if (/^(19|20)\d\d$/.test(raw)) return true;
  for (const t of vocab.types) {
    const type = t.name.toLowerCase();
    if (raw === type || raw.endsWith(` ${type}`) || raw === `${type}s`) {
      return true;
    }
  }
  const norm = normalizeName(raw);
  if (!norm) return true;
  // Plain lowercase words (normalizeName drops words like "bank")
  const words = (s: string) => s.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const rawWords = words(raw);
  for (const c of vocab.correspondents) {
    const names = [c.name, ...c.aliases];
    if (names.some((n) => normalizeName(n) === norm)) return true;
    if (names.some((n) => nearName(norm, normalizeName(n)))) return true;
    // "community bank" for "Community National Bank"
    if (
      rawWords.length >= 2 &&
      names.some((n) => {
        const w = new Set(words(n));
        return rawWords.every((x) => w.has(x));
      })
    ) {
      return true;
    }
  }
  const tokens = norm.split(" ");
  for (const p of vocab.people) {
    const names = [p.name, ...p.aliases].map(normalizeName).filter(Boolean);
    if (names.includes(norm)) return true;
    if (names.some((n) => nearName(norm, n))) return true;
    // Any first name or alias, alone or with a surname: "kathy boskind"
    const firsts = new Set(names.map((n) => n.split(" ")[0]));
    if (tokens.length <= 3 && firsts.has(tokens[0])) return true;
  }
  return false;
}
