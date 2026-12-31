import { config } from "./config";

/**
 * Household-local time helpers.
 *
 * The container runs in UTC, so `Date#setHours`, `toLocaleString()` and
 * friends silently work in UTC: a 2 PM event printed as 7 PM, "today" ending
 * at 7 PM Eastern, and the 03:00 daily sync firing late in the evening. Use
 * these helpers (which pin USER_TIMEZONE) for anything a person reads or any
 * "day" boundary.
 */

export function userTimeZone(): string {
  return config.USER_TIMEZONE || "America/New_York";
}

interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0 = Sunday
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Wall-clock parts of `date` in the household time zone. */
export function localParts(date: Date = new Date(), tz = userTimeZone()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    hour: Number(get("hour")) % 24,
    minute: Number(get("minute")),
    second: Number(get("second")),
    weekday: WEEKDAYS.indexOf(get("weekday")),
  } satisfies LocalParts;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Today's (or `date`'s) calendar date in the household zone, as YYYY-MM-DD. */
export function localISODate(date: Date = new Date(), tz = userTimeZone()) {
  const p = localParts(date, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** Add whole days to a YYYY-MM-DD string. */
export function addDaysISO(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

/** Day of week (0 = Sunday) of a YYYY-MM-DD string. */
export function weekdayOfISO(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** The instant at which the household clock reads the given wall time. */
export function zonedTime(
  year: number,
  month: number, // 1-12
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  ms = 0,
  tz = userTimeZone(),
): Date {
  const wall = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  // Two passes settle DST edges: guess with the offset at the wall time read
  // as UTC, then correct with the offset at the guessed instant.
  let guess = wall;
  for (let i = 0; i < 2; i++) {
    const p = localParts(new Date(guess), tz);
    const asUtc = Date.UTC(
      p.year,
      p.month - 1,
      p.day,
      p.hour,
      p.minute,
      p.second,
      new Date(guess).getUTCMilliseconds(),
    );
    guess += wall - asUtc;
  }
  return new Date(guess);
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Is this a bare YYYY-MM-DD date (no time part)? */
export function isISODate(value: string): boolean {
  return ISO_DATE.test(value.trim());
}

/** Midnight at the start of a YYYY-MM-DD day, household time. */
export function startOfLocalDay(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return zonedTime(y, m, d);
}

/** Last millisecond of a YYYY-MM-DD day, household time. */
export function endOfLocalDay(iso: string): Date {
  return new Date(startOfLocalDay(addDaysISO(iso, 1)).getTime() - 1);
}

/**
 * Parse a date the model passed to a tool. Accepts YYYY-MM-DD (a whole local
 * day), full ISO timestamps, and a few words ("today", "yesterday",
 * "tomorrow", "last week", "this week", "next week", "last month",
 * "this month"). Returns null if it can't make sense of it, so the tool can
 * say so instead of silently searching nothing.
 */
export function parseToolDate(
  value: string | undefined | null,
  edge: "start" | "end",
): Date | null {
  if (value == null) return null;
  const raw = String(value).trim();
  if (!raw) return null;

  if (isISODate(raw)) {
    return edge === "start" ? startOfLocalDay(raw) : endOfLocalDay(raw);
  }

  const range = relativeRange(raw.toLowerCase());
  if (range) {
    return edge === "start"
      ? startOfLocalDay(range.start)
      : endOfLocalDay(range.end);
  }

  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Named day ranges, as YYYY-MM-DD bounds (inclusive), household time. */
export function relativeRange(
  phrase: string,
  now: Date = new Date(),
): { start: string; end: string } | null {
  const today = localISODate(now);
  const dow = weekdayOfISO(today);
  const p = localParts(now);
  const monthStart = (y: number, m: number) => `${y}-${pad(m)}-01`;
  const monthEnd = (y: number, m: number) =>
    addDaysISO(m === 12 ? `${y + 1}-01-01` : `${y}-${pad(m + 1)}-01`, -1);
  switch (phrase.replace(/\s+/g, " ").trim()) {
    case "today":
    case "now":
      return { start: today, end: today };
    case "yesterday": {
      const d = addDaysISO(today, -1);
      return { start: d, end: d };
    }
    case "tomorrow": {
      const d = addDaysISO(today, 1);
      return { start: d, end: d };
    }
    case "this week": {
      const s = addDaysISO(today, -dow);
      return { start: s, end: addDaysISO(s, 6) };
    }
    case "last week": {
      const s = addDaysISO(today, -dow - 7);
      return { start: s, end: addDaysISO(s, 6) };
    }
    case "next week": {
      const s = addDaysISO(today, 7 - dow);
      return { start: s, end: addDaysISO(s, 6) };
    }
    case "this month":
      return {
        start: monthStart(p.year, p.month),
        end: monthEnd(p.year, p.month),
      };
    case "last month": {
      const y = p.month === 1 ? p.year - 1 : p.year;
      const m = p.month === 1 ? 12 : p.month - 1;
      return { start: monthStart(y, m), end: monthEnd(y, m) };
    }
    case "next month": {
      const y = p.month === 12 ? p.year + 1 : p.year;
      const m = p.month === 12 ? 1 : p.month + 1;
      return { start: monthStart(y, m), end: monthEnd(y, m) };
    }
    case "this year":
      return { start: `${p.year}-01-01`, end: `${p.year}-12-31` };
    case "last year":
      return { start: `${p.year - 1}-01-01`, end: `${p.year - 1}-12-31` };
    default:
      return null;
  }
}

/** Format an instant for people, in household time. */
export function formatLocal(
  date: Date | string | number,
  opts: Intl.DateTimeFormatOptions = {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  },
): string {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return String(date);
  return d.toLocaleString("en-US", { ...opts, timeZone: userTimeZone() });
}

/**
 * Format a calendar date-only value (an all-day event's "2026-12-31", or a
 * date stored as UTC midnight) without shifting it into the previous day.
 */
export function formatDateOnly(
  date: Date | string,
  opts: Intl.DateTimeFormatOptions = {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  },
): string {
  const d =
    typeof date === "string" && isISODate(date)
      ? new Date(`${date.trim()}T00:00:00Z`)
      : new Date(date);
  if (Number.isNaN(d.getTime())) return String(date);
  return d.toLocaleDateString("en-US", { ...opts, timeZone: "UTC" });
}

/** One line for the system prompt: what time it is for the household. */
export function currentDateTimeLine(now: Date = new Date()): string {
  const tz = userTimeZone();
  const when = now.toLocaleString("en-US", {
    timeZone: tz,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  return `Current date and time: ${when} (${localISODate(now)}, time zone ${tz}). Use this for "today", "this week", "last month", etc. — you don't need a tool to know the date.`;
}
