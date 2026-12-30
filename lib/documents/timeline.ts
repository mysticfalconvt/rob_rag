/**
 * Per-person timeline: pure helpers shared by the API route and the page
 * (no database access here, so the client can import it).
 */

export type TimelineKind = "document" | "book" | "event";

export interface TimelineItem {
  kind: TimelineKind;
  id: string;
  /** YYYY-MM-DD */
  date: string;
  /** True when the date is when the item was added, not written on it */
  dateApprox?: boolean;
  title: string;
  /** Document type name, "book" or "event" */
  typeName: string | null;
  subtitle?: string | null;
  href: string | null;
  private?: boolean;
}

export interface TimelineYear {
  year: string;
  items: TimelineItem[];
}

const ICONS: Array<[RegExp, string]> = [
  [/report card|grade|transcript/i, "fa-graduation-cap"],
  [/vaccin|immuni[sz]/i, "fa-syringe"],
  [
    /medical|doctor|health|dental|prescription|lab|clinic|hospital/i,
    "fa-notes-medical",
  ],
  [/passport|licen[cs]e|birth|social security|\bid\b|identity/i, "fa-id-card"],
  [/certificat|award|diploma/i, "fa-award"],
  [/school|form|permission|enrol/i, "fa-school"],
  [/insurance|policy/i, "fa-shield-alt"],
  [/receipt|bill|invoice|statement/i, "fa-receipt"],
  [/tax/i, "fa-file-invoice-dollar"],
  [/letter|correspondence/i, "fa-envelope"],
];

/** Font Awesome icon class for a timeline item. */
export function timelineIcon(
  item: Pick<TimelineItem, "kind" | "typeName">,
): string {
  if (item.kind === "book") return "fa-book";
  if (item.kind === "event") return "fa-calendar-day";
  const name = item.typeName ?? "";
  for (const [re, icon] of ICONS) if (re.test(name)) return icon;
  return "fa-file-alt";
}

/** Newest first, grouped by year (newest year first). */
export function groupTimeline(items: TimelineItem[]): TimelineYear[] {
  const sorted = [...items].sort(
    (a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title),
  );
  const years: TimelineYear[] = [];
  for (const item of sorted) {
    const year = item.date.slice(0, 4);
    const last = years[years.length - 1];
    if (last?.year === year) last.items.push(item);
    else years.push({ year, items: [item] });
  }
  return years;
}

/** Whole-word, case-insensitive match of any of the names in `text`. */
export function mentionsName(text: string, names: string[]): boolean {
  return names.some((n) => {
    const name = n.trim();
    if (name.length < 2) return false;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(
      `(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`,
      "iu",
    ).test(text);
  });
}
