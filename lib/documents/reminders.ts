import { Prisma } from "@prisma/client";
import { config } from "../config";
import prisma from "../prisma";

/**
 * Due-date and expiration reminders for library documents.
 *
 * Dates come from `customFields.dueDate` / `customFields.expirationDate` /
 * `customFields.warrantyUntil` (YYYY-MM-DD calendar dates). A bill with
 * `customFields.paidAt` set is paid: its due date is never reminded. Per document date, a `DocumentReminder` row
 * records what has been announced and whether the user marked it done or
 * dismissed. The selection logic is pure (see `selectUpcoming` and
 * `selectToNotify`) so it can be tested without a database.
 */

export type ReminderKind = "due" | "expires" | "warranty";

export const REMINDER_KINDS: readonly ReminderKind[] = [
  "due",
  "expires",
  "warranty",
];
export type ReminderState = "overdue" | "today" | "upcoming";
export type ReminderStage = "upcoming" | "day";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export interface ReminderOptions {
  /** Announce due dates this many days ahead */
  dueLeadDays: number;
  /** Announce expirations this many days ahead */
  expiryLeadDays: number;
  /** Announce warranty ends this many days ahead */
  warrantyLeadDays: number;
  /** Still announce dates that passed up to this many days ago (once) */
  overdueDays: number;
}

export const DEFAULT_REMINDER_OPTIONS: ReminderOptions = {
  dueLeadDays: 7,
  expiryLeadDays: 30,
  warrantyLeadDays: 30,
  overdueDays: 14,
};

/** One dated item found on a document */
export interface DateItem {
  documentId: string;
  kind: ReminderKind;
  date: string;
}

/** What the DocumentReminder table knows about a dated item */
export interface ReminderRecord {
  documentId: string;
  kind: string;
  date: string;
  status: string;
  notifiedUpcomingAt: Date | null;
  notifiedDayAt: Date | null;
}

export interface UpcomingItem extends DateItem {
  daysUntil: number;
  state: ReminderState;
}

export const itemKey = (i: {
  documentId: string;
  kind: string;
  date: string;
}) => `${i.documentId}|${i.kind}|${i.date}`;

/** Today's calendar date (YYYY-MM-DD) in the household's timezone */
export function todayIn(
  timeZone: string = config.USER_TIMEZONE,
  now: Date = new Date(),
): string {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Whole days from `from` to `to` (both YYYY-MM-DD); negative when `to` is earlier */
export function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS,
  );
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

export function validDate(value: unknown): string | null {
  if (typeof value !== "string" || !DATE_RE.test(value)) return null;
  return Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? null : value;
}

/** customFields.paidAt holds the date a bill was paid */
export function isPaid(customFields: unknown): boolean {
  if (!customFields || typeof customFields !== "object") return false;
  return validDate((customFields as Record<string, unknown>).paidAt) !== null;
}

/** Dated items (due date, expiration, warranty end) found in documents' custom fields */
export function collectDateItems(
  docs: Array<{ id: string; customFields: unknown }>,
): DateItem[] {
  const items: DateItem[] = [];
  for (const doc of docs) {
    const cf =
      doc.customFields && typeof doc.customFields === "object"
        ? (doc.customFields as Record<string, unknown>)
        : {};
    const due = validDate(cf.dueDate);
    const exp = validDate(cf.expirationDate);
    const warranty = validDate(cf.warrantyUntil);
    // A paid bill is done: no due-date reminders
    if (due && !isPaid(cf)) {
      items.push({ documentId: doc.id, kind: "due", date: due });
    }
    if (exp) items.push({ documentId: doc.id, kind: "expires", date: exp });
    if (warranty) {
      items.push({ documentId: doc.id, kind: "warranty", date: warranty });
    }
  }
  return items;
}

function stateFor(daysUntil: number): ReminderState {
  return daysUntil < 0 ? "overdue" : daysUntil === 0 ? "today" : "upcoming";
}

function recordMap(records: ReminderRecord[]) {
  return new Map(records.map((r) => [itemKey(r), r]));
}

/**
 * Items for the Upcoming list: dates in the next `aheadDays` days plus ones
 * that passed within `overdueDays`, minus anything marked done or dismissed.
 * Sorted by date.
 */
export function selectUpcoming(
  items: DateItem[],
  records: ReminderRecord[],
  today: string,
  { aheadDays, overdueDays }: { aheadDays: number; overdueDays: number },
): UpcomingItem[] {
  const byKey = recordMap(records);
  const out: UpcomingItem[] = [];
  for (const item of items) {
    const rec = byKey.get(itemKey(item));
    if (rec && rec.status !== "active") continue;
    const daysUntil = daysBetween(today, item.date);
    if (daysUntil > aheadDays || daysUntil < -overdueDays) continue;
    out.push({ ...item, daysUntil, state: stateFor(daysUntil) });
  }
  return out.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.kind.localeCompare(b.kind) ||
      a.documentId.localeCompare(b.documentId),
  );
}

/**
 * Items to announce now, each at most once per stage:
 * - "upcoming": within the lead time (7 days for due dates, 30 for
 *   expirations by default), not yet announced at all
 * - "day": on the day itself, or overdue (within `overdueDays`) and not yet
 *   announced on/after the day
 * Done or dismissed items are never announced.
 */
export function selectToNotify(
  items: DateItem[],
  records: ReminderRecord[],
  today: string,
  options: ReminderOptions = DEFAULT_REMINDER_OPTIONS,
): Array<UpcomingItem & { stage: ReminderStage }> {
  const byKey = recordMap(records);
  const out: Array<UpcomingItem & { stage: ReminderStage }> = [];
  for (const item of items) {
    const rec = byKey.get(itemKey(item));
    if (rec && rec.status !== "active") continue;
    const daysUntil = daysBetween(today, item.date);
    const lead =
      item.kind === "due"
        ? options.dueLeadDays
        : item.kind === "warranty"
          ? options.warrantyLeadDays
          : options.expiryLeadDays;
    let stage: ReminderStage | null = null;
    if (daysUntil <= 0 && daysUntil >= -options.overdueDays) {
      if (!rec?.notifiedDayAt) stage = "day";
    } else if (daysUntil > 0 && daysUntil <= lead) {
      if (!rec?.notifiedUpcomingAt && !rec?.notifiedDayAt) stage = "upcoming";
    }
    if (stage)
      out.push({ ...item, daysUntil, state: stateFor(daysUntil), stage });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** Parse the reminders task's `query` JSON ({"dueDays":7,"expiryDays":30,"warrantyDays":30,"overdueDays":14}) */
export function parseReminderOptions(
  query: string | null | undefined,
): ReminderOptions {
  let raw: Record<string, unknown> = {};
  try {
    const parsed = query ? JSON.parse(query) : {};
    if (parsed && typeof parsed === "object") raw = parsed;
  } catch {
    // Not JSON: use the defaults
  }
  const num = (v: unknown, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 366 ? Math.round(n) : fallback;
  };
  return {
    dueLeadDays: num(raw.dueDays, DEFAULT_REMINDER_OPTIONS.dueLeadDays),
    expiryLeadDays: num(
      raw.expiryDays,
      DEFAULT_REMINDER_OPTIONS.expiryLeadDays,
    ),
    warrantyLeadDays: num(
      raw.warrantyDays,
      DEFAULT_REMINDER_OPTIONS.warrantyLeadDays,
    ),
    overdueDays: num(raw.overdueDays, DEFAULT_REMINDER_OPTIONS.overdueDays),
  };
}

// ---------------------------------------------------------------------------
// Message formatting (pure)

export interface ReminderEntry extends UpcomingItem {
  title: string;
  correspondent: string | null;
  amount: number | null;
  currency: string | null;
  /** customFields.product (warranty items) */
  product?: string | null;
}

export function formatAmount(
  amount: number | null,
  currency: string | null,
): string {
  if (amount === null || !Number.isFinite(amount)) return "";
  const cur = (currency || "USD").toUpperCase();
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: cur,
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${cur}`;
  }
}

export function formatShortDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function whenLabel(e: Pick<UpcomingItem, "kind" | "daysUntil">): string {
  const verb =
    e.kind === "due"
      ? "Due"
      : e.kind === "warranty"
        ? "Warranty ends"
        : "Expires";
  const past =
    e.kind === "due"
      ? "Was due"
      : e.kind === "warranty"
        ? "Warranty ended"
        : "Expired";
  if (e.daysUntil === 0) return `${verb} today`;
  if (e.daysUntil === 1) return `${verb} tomorrow`;
  if (e.daysUntil > 1) return `${verb} in ${e.daysUntil} days`;
  if (e.daysUntil === -1) return `${past} yesterday`;
  return `${past} ${-e.daysUntil} days ago`;
}

export function documentLink(
  id: string,
  appUrl: string | null | undefined,
): string {
  return `${(appUrl ?? "").replace(/\/+$/, "")}/documents/${id}`;
}

/** One markdown bullet for an item */
export function formatEntryLine(
  e: ReminderEntry,
  appUrl?: string | null,
): string {
  const icon =
    e.daysUntil < 0
      ? "🔴"
      : e.daysUntil === 0
        ? "🟠"
        : e.kind === "due"
          ? "📅"
          : e.kind === "warranty"
            ? "🛡️"
            : "⏳";
  const details = [
    e.kind === "warranty" ? e.product : null,
    e.correspondent,
    formatAmount(e.amount, e.currency),
    `${whenLabel(e)} (${formatShortDate(e.date)})`,
  ].filter(Boolean);
  return `- ${icon} [${e.title}](${documentLink(e.documentId, appUrl)}) · ${details.join(" · ")}`;
}

/** The daily reminder message, or null when there is nothing to say */
export function formatReminderMessage(
  entries: ReminderEntry[],
  appUrl?: string | null,
): string | null {
  if (entries.length === 0) return null;
  const now = entries.filter((e) => e.daysUntil <= 0);
  const soon = entries.filter((e) => e.daysUntil > 0);
  const sections: string[] = [`🔔 **Document reminders** (${entries.length})`];
  if (now.length) {
    sections.push(
      `**Today / overdue**\n${now.map((e) => formatEntryLine(e, appUrl)).join("\n")}`,
    );
  }
  if (soon.length) {
    sections.push(
      `**Coming up**\n${soon.map((e) => formatEntryLine(e, appUrl)).join("\n")}`,
    );
  }
  sections.push(
    "_Open a document to mark a bill paid, or mark items done or dismiss them on the Documents page, to stop reminders._",
  );
  return sections.join("\n\n");
}

// ---------------------------------------------------------------------------
// Database access

/**
 * Ready, non-duplicate library documents with a due or expiration date.
 * Private documents only for their owner (`viewerUserId`); with no viewer
 * (shared rooms) they are skipped entirely.
 */
async function loadDateItems(
  viewerUserId: string | null = null,
): Promise<DateItem[]> {
  const visible = viewerUserId
    ? Prisma.sql`(visibility <> 'private' OR "ownerUserId" = ${viewerUserId})`
    : Prisma.sql`visibility <> 'private'`;
  const rows = await prisma.$queryRaw<
    Array<{ id: string; customFields: unknown }>
  >`
    SELECT id, "customFields"
    FROM "Document"
    WHERE status = 'ready'
      AND ("duplicateStatus" IS NULL OR "duplicateStatus" <> 'suspected')
      AND ${visible}
      AND (
        "customFields"->>'dueDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        OR "customFields"->>'expirationDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        OR "customFields"->>'warrantyUntil' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      )
  `;
  return collectDateItems(rows);
}

async function loadRecords(items: DateItem[]): Promise<ReminderRecord[]> {
  if (items.length === 0) return [];
  const ids = [...new Set(items.map((i) => i.documentId))];
  return prisma.documentReminder.findMany({
    where: { documentId: { in: ids } },
    select: {
      documentId: true,
      kind: true,
      date: true,
      status: true,
      notifiedUpcomingAt: true,
      notifiedDayAt: true,
    },
  });
}

/** Attach title, correspondent and amount to selected items */
export async function hydrate<T extends UpcomingItem>(
  items: T[],
): Promise<Array<T & ReminderEntry>> {
  if (items.length === 0) return [];
  const docs = await prisma.document.findMany({
    where: { id: { in: [...new Set(items.map((i) => i.documentId))] } },
    select: {
      id: true,
      title: true,
      customFields: true,
      correspondent: { select: { name: true } },
    },
  });
  const byId = new Map(docs.map((d) => [d.id, d]));
  return items.flatMap((item) => {
    const doc = byId.get(item.documentId);
    if (!doc) return [];
    const cf = (doc.customFields ?? {}) as Record<string, unknown>;
    const amount = typeof cf.amount === "number" ? cf.amount : null;
    return [
      {
        ...item,
        title: doc.title,
        correspondent: doc.correspondent?.name ?? null,
        amount,
        currency: typeof cf.currency === "string" ? cf.currency : null,
        product: typeof cf.product === "string" ? cf.product : null,
      },
    ];
  });
}

/** Upcoming list for the Documents page and the weekly digest */
export async function getUpcomingReminders(
  {
    aheadDays = 60,
    overdueDays = 60,
    viewerUserId = null,
  }: {
    aheadDays?: number;
    overdueDays?: number;
    /** Whose private documents to include (none by default) */
    viewerUserId?: string | null;
  } = {},
  today: string = todayIn(),
): Promise<ReminderEntry[]> {
  const items = await loadDateItems(viewerUserId);
  const records = await loadRecords(items);
  return hydrate(
    selectUpcoming(items, records, today, { aheadDays, overdueDays }),
  );
}

/**
 * Run the daily reminders: pick what's new, send it with `send`, and only
 * then record it as announced (so a failed send is retried tomorrow).
 */
export async function runDocumentReminders(
  options: ReminderOptions,
  send: (message: string) => Promise<void>,
  {
    today = todayIn(),
    appUrl = process.env.APP_URL ?? null,
    now = new Date(),
    viewerUserId = null,
  }: {
    today?: string;
    appUrl?: string | null;
    now?: Date;
    /** The one person the message goes to (a DM), whose private documents may be included */
    viewerUserId?: string | null;
  } = {},
): Promise<{
  message: string | null;
  entries: Array<ReminderEntry & { stage: ReminderStage }>;
}> {
  const items = await loadDateItems(viewerUserId);
  const records = await loadRecords(items);
  const entries = await hydrate(selectToNotify(items, records, today, options));
  const message = formatReminderMessage(entries, appUrl);
  if (!message) return { message: null, entries };

  await send(message);

  for (const e of entries) {
    const field =
      e.stage === "day" ? { notifiedDayAt: now } : { notifiedUpcomingAt: now };
    await prisma.documentReminder.upsert({
      where: {
        documentId_kind_date: {
          documentId: e.documentId,
          kind: e.kind,
          date: e.date,
        },
      },
      create: {
        documentId: e.documentId,
        kind: e.kind,
        date: e.date,
        ...field,
      },
      update: field,
    });
  }
  return { message, entries };
}

/** Mark a document date done or dismissed (stops further reminders), or reopen it */
export async function setReminderStatus(
  item: DateItem,
  status: "active" | "done" | "dismissed",
  userId: string | null,
): Promise<void> {
  const resolved =
    status === "active"
      ? { resolvedAt: null, resolvedById: null }
      : { resolvedAt: new Date(), resolvedById: userId };
  await prisma.documentReminder.upsert({
    where: {
      documentId_kind_date: {
        documentId: item.documentId,
        kind: item.kind,
        date: item.date,
      },
    },
    create: { ...item, status, ...resolved },
    update: { status, ...resolved },
  });
}
