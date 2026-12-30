import { Prisma } from "@prisma/client";
import prisma from "../prisma";
import { visibleDocumentWhere } from "./visibility";
import { setReminderStatus, todayIn, validDate } from "./reminders";

/**
 * Bill tracking: paid status (customFields.paidAt), monthly amounts per
 * sender, recurring senders and anomaly flags.
 *
 * The statistics are pure functions over `BillRow`s (see `computeBillStats`)
 * so they can be tested without a database; `getBillStats` loads the rows.
 */

/** Document types that count as bills (matched as substrings, lowercase). */
export const BILL_TYPE_WORDS = ["bill", "invoice", "statement"];

/** An amount this much above the trailing median is flagged. */
export const ANOMALY_RATIO = 1.3;
/** Bills used for the trailing median. */
export const TRAILING_BILLS = 6;
/** Fewer previous bills than this: no median, no flag. */
export const MIN_HISTORY = 3;

export function isBillType(typeName: string | null | undefined): boolean {
  const t = (typeName ?? "").toLowerCase();
  return BILL_TYPE_WORDS.some((w) => t.includes(w));
}

export interface BillRow {
  id: string;
  title: string;
  /** YYYY-MM-DD (document date, or due date when the document has none) */
  date: string;
  amount: number;
  currency: string;
  correspondentId: string;
  correspondentName: string;
  dueDate: string | null;
  paidAt: string | null;
}

export type Cadence = "monthly" | "quarterly" | "yearly" | "irregular";

export interface AmountAnomaly {
  kind: "amount";
  documentId: string;
  title: string;
  date: string;
  correspondentId: string;
  correspondentName: string;
  amount: number;
  currency: string;
  median: number;
  /** amount / median, e.g. 1.45 */
  ratio: number;
}

export interface MissingAnomaly {
  kind: "missing";
  correspondentId: string;
  correspondentName: string;
  /** YYYY-MM the bill is missing for */
  month: string;
  /** Day of the month the bill usually arrives */
  usualDay: number;
  lastDate: string;
  lastDocumentId: string;
}

export type BillAnomaly = AmountAnomaly | MissingAnomaly;

export interface SenderMonth {
  month: string;
  total: number;
  count: number;
  documentIds: string[];
  /** One of the month's bills was flagged as unusually high */
  flagged: boolean;
}

export interface BillSender {
  correspondentId: string;
  name: string;
  currency: string;
  count: number;
  /** Every month in the window, oldest first (empty months have total 0) */
  months: SenderMonth[];
  cadence: Cadence;
  recurring: boolean;
  /** Median of the last TRAILING_BILLS amounts */
  median: number;
  average: number;
  last: {
    documentId: string;
    title: string;
    date: string;
    amount: number;
    paidAt: string | null;
    dueDate: string | null;
  };
}

export interface BillStats {
  today: string;
  months: string[];
  senders: BillSender[];
  anomalies: BillAnomaly[];
  /** Bills with a due date that are not marked paid, soonest first */
  unpaid: Array<{
    documentId: string;
    title: string;
    correspondentName: string;
    amount: number;
    currency: string;
    dueDate: string;
  }>;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const monthOf = (date: string) => date.slice(0, 7);

/** YYYY-MM shifted by `delta` months */
export function addMonths(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const idx = y * 12 + (m - 1) + delta;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

/** The `count` months ending with `last`, oldest first */
export function monthRange(last: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) =>
    addMonths(last, i - count + 1),
  );
}

const DAY_MS = 86_400_000;
const daysApart = (a: string, b: string) =>
  Math.round(
    (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS,
  );

export function cadenceOf(dates: string[]): Cadence {
  if (dates.length < 2) return "irregular";
  const sorted = [...dates].sort();
  const gaps = sorted.slice(1).map((d, i) => daysApart(sorted[i], d));
  const g = median(gaps.filter((x) => x > 0));
  if (g >= 20 && g <= 40) return "monthly";
  if (g >= 75 && g <= 105) return "quarterly";
  if (g >= 330 && g <= 400) return "yearly";
  return "irregular";
}

/**
 * Bills more than ANOMALY_RATIO above the median of the sender's previous
 * TRAILING_BILLS bills (needs at least MIN_HISTORY of them). `bills` must be
 * one sender's bills; any order.
 */
export function amountAnomalies(bills: BillRow[]): AmountAnomaly[] {
  const sorted = [...bills].sort(
    (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
  );
  const out: AmountAnomaly[] = [];
  sorted.forEach((bill, i) => {
    const previous = sorted.slice(Math.max(0, i - TRAILING_BILLS), i);
    if (previous.length < MIN_HISTORY) return;
    const med = median(previous.map((b) => b.amount));
    if (med <= 0 || bill.amount <= med * ANOMALY_RATIO) return;
    out.push({
      kind: "amount",
      documentId: bill.id,
      title: bill.title,
      date: bill.date,
      correspondentId: bill.correspondentId,
      correspondentName: bill.correspondentName,
      amount: bill.amount,
      currency: bill.currency,
      median: med,
      ratio: bill.amount / med,
    });
  });
  return out;
}

/**
 * A usual monthly bill that hasn't arrived this month: the sender had bills
 * in at least 4 of the 6 months before this one, none so far this month, and
 * today is a week past the day it usually comes.
 */
export function missingThisMonth(
  bills: BillRow[],
  today: string,
): MissingAnomaly | null {
  if (bills.length === 0) return null;
  const current = monthOf(today);
  if (bills.some((b) => monthOf(b.date) === current)) return null;
  const previous = new Set(monthRange(addMonths(current, -1), 6));
  const seen = new Set(
    bills.map((b) => monthOf(b.date)).filter((m) => previous.has(m)),
  );
  if (seen.size < 4) return null;
  const recent = bills.filter((b) => previous.has(monthOf(b.date)));
  const usualDay = Math.round(
    median(recent.map((b) => Number(b.date.slice(8, 10)))),
  );
  const graceDay = Math.min(usualDay + 7, 28);
  if (Number(today.slice(8, 10)) <= graceDay) return null;
  const last = [...bills].sort((a, b) => b.date.localeCompare(a.date))[0];
  return {
    kind: "missing",
    correspondentId: last.correspondentId,
    correspondentName: last.correspondentName,
    month: current,
    usualDay,
    lastDate: last.date,
    lastDocumentId: last.id,
  };
}

/**
 * Per-sender monthly totals for the last `windowMonths` months (ending with
 * today's month), recurring senders, anomalies (amount flags from the last
 * `recentDays`, plus missing monthly bills) and unpaid bills.
 */
export function computeBillStats(
  rows: BillRow[],
  today: string,
  {
    windowMonths = 24,
    recentDays = 90,
  }: { windowMonths?: number; recentDays?: number } = {},
): BillStats {
  const months = monthRange(monthOf(today), windowMonths);
  const firstMonth = months[0];
  const bySender = new Map<string, BillRow[]>();
  for (const row of rows) {
    if (row.date > today) continue;
    const list = bySender.get(row.correspondentId) ?? [];
    list.push(row);
    bySender.set(row.correspondentId, list);
  }

  const senders: BillSender[] = [];
  const anomalies: BillAnomaly[] = [];
  for (const [correspondentId, all] of bySender) {
    // One currency per sender: the most common one
    const currencyCounts = new Map<string, number>();
    for (const b of all) {
      currencyCounts.set(b.currency, (currencyCounts.get(b.currency) ?? 0) + 1);
    }
    const currency = [...currencyCounts].sort((a, b) => b[1] - a[1])[0][0];
    const bills = all
      .filter((b) => b.currency === currency)
      .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

    const flags = amountAnomalies(bills);
    const flaggedIds = new Set(flags.map((f) => f.documentId));
    for (const f of flags) {
      if (daysApart(f.date, today) <= recentDays) anomalies.push(f);
    }
    const missing = missingThisMonth(bills, today);
    if (missing) anomalies.push(missing);

    const inWindow = bills.filter((b) => monthOf(b.date) >= firstMonth);
    if (inWindow.length === 0) continue;
    const monthRows = months.map((month) => {
      const list = inWindow.filter((b) => monthOf(b.date) === month);
      return {
        month,
        total: Math.round(list.reduce((s, b) => s + b.amount, 0) * 100) / 100,
        count: list.length,
        documentIds: list.map((b) => b.id),
        flagged: list.some((b) => flaggedIds.has(b.id)),
      };
    });
    const last = bills[bills.length - 1];
    const cadence = cadenceOf(bills.map((b) => b.date));
    const distinctMonths = new Set(bills.map((b) => monthOf(b.date))).size;
    senders.push({
      correspondentId,
      name: last.correspondentName,
      currency,
      count: inWindow.length,
      months: monthRows,
      cadence,
      recurring:
        bills.length >= 3 && distinctMonths >= 3 && cadence !== "irregular",
      median: median(bills.slice(-TRAILING_BILLS).map((b) => b.amount)),
      average: inWindow.reduce((s, b) => s + b.amount, 0) / inWindow.length,
      last: {
        documentId: last.id,
        title: last.title,
        date: last.date,
        amount: last.amount,
        paidAt: last.paidAt,
        dueDate: last.dueDate,
      },
    });
  }

  senders.sort(
    (a, b) =>
      Number(b.recurring) - Number(a.recurring) ||
      b.count - a.count ||
      a.name.localeCompare(b.name),
  );
  anomalies.sort((a, b) =>
    (b.kind === "amount" ? b.date : b.lastDate).localeCompare(
      a.kind === "amount" ? a.date : a.lastDate,
    ),
  );

  const unpaid = rows
    .filter((r) => r.dueDate && !r.paidAt)
    .map((r) => ({
      documentId: r.id,
      title: r.title,
      correspondentName: r.correspondentName,
      amount: r.amount,
      currency: r.currency,
      dueDate: r.dueDate as string,
    }))
    .filter((r) => daysApart(r.dueDate, today) <= 60)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  return { today, months, senders, anomalies, unpaid };
}

// ---------------------------------------------------------------------------
// Database access

/** customFields.amount as a number ("$1,234.50" strings are accepted) */
function amountOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[^0-9.-]/g, "");
  const n = cleaned ? Number(cleaned) : Number.NaN;
  return Number.isFinite(n) ? n : null;
}

/** Ready, non-duplicate bill documents with a sender, date and amount */
export async function loadBillRows(
  viewerId?: string | null,
): Promise<BillRow[]> {
  const docs = await prisma.document.findMany({
    where: {
      AND: [visibleDocumentWhere(viewerId)],
      status: "ready",
      correspondentId: { not: null },
      OR: [
        { duplicateStatus: null },
        { duplicateStatus: { not: "suspected" } },
      ],
      documentType: {
        OR: BILL_TYPE_WORDS.map((w) => ({
          name: { contains: w, mode: "insensitive" as const },
        })),
      },
    },
    select: {
      id: true,
      title: true,
      documentDate: true,
      customFields: true,
      correspondentId: true,
      correspondent: { select: { name: true } },
    },
    take: 20_000,
  });
  return docs.flatMap((d) => {
    const cf = (d.customFields ?? {}) as Record<string, unknown>;
    const amount = amountOf(cf.amount);
    const dueDate = validDate(cf.dueDate);
    const date = d.documentDate
      ? d.documentDate.toISOString().slice(0, 10)
      : dueDate;
    if (amount === null || amount <= 0 || !date || !d.correspondentId) {
      return [];
    }
    return [
      {
        id: d.id,
        title: d.title,
        date,
        amount,
        currency:
          typeof cf.currency === "string" && cf.currency
            ? cf.currency.toUpperCase()
            : "USD",
        correspondentId: d.correspondentId,
        correspondentName: d.correspondent?.name ?? "Unknown",
        dueDate,
        paidAt: validDate(cf.paidAt),
      },
    ];
  });
}

export async function getBillStats(
  options: { windowMonths?: number; recentDays?: number } = {},
  today: string = todayIn(),
  /** Whose private bills to include; omitted = the request's viewer */
  viewerId?: string | null,
): Promise<BillStats> {
  return computeBillStats(await loadBillRows(viewerId), today, options);
}

/** One line per anomaly, for Matrix (weekly digest) and chat */
export function formatAnomalyLine(
  a: BillAnomaly,
  appUrl?: string | null,
): string {
  const base = (appUrl ?? "").replace(/\/+$/, "");
  const money = (n: number, cur: string) => {
    try {
      return new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: cur,
      }).format(n);
    } catch {
      return `${n.toFixed(2)} ${cur}`;
    }
  };
  if (a.kind === "amount") {
    return `- ⚠️ [${a.correspondentName}: ${a.title}](${base}/documents/${a.documentId}) · ${money(a.amount, a.currency)}, ${Math.round((a.ratio - 1) * 100)}% above the usual ${money(a.median, a.currency)}`;
  }
  return `- ❓ ${a.correspondentName}: no bill yet for ${a.month} (usually arrives around day ${a.usualDay}; last one [${a.lastDate}](${base}/documents/${a.lastDocumentId}))`;
}

/**
 * Mark a bill paid on `date` (YYYY-MM-DD) or unpaid (null). Also closes (or
 * reopens) its due-date reminder.
 */
export async function setBillPaid(
  documentId: string,
  date: string | null,
  userId: string | null,
): Promise<Record<string, unknown>> {
  const doc = await prisma.document.findUniqueOrThrow({
    where: { id: documentId },
    select: { customFields: true },
  });
  const cf = { ...((doc.customFields ?? {}) as Record<string, unknown>) };
  if (date) cf.paidAt = date;
  else delete cf.paidAt;
  await prisma.document.update({
    where: { id: documentId },
    data: {
      customFields: Object.keys(cf).length
        ? (cf as Prisma.InputJsonValue)
        : Prisma.DbNull,
    },
  });
  const due = validDate(cf.dueDate);
  if (due) {
    await setReminderStatus(
      { documentId, kind: "due", date: due },
      date ? "done" : "active",
      userId,
    );
  }
  return cf;
}
