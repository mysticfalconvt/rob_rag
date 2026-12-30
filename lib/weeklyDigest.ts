import {
  formatEntryLine,
  getUpcomingReminders,
  type ReminderEntry,
  todayIn,
} from "./documents/reminders";
import { visibleDocumentWhere } from "./documents/visibility";
import type { HealthCheck } from "./health";
import prisma from "./prisma";

/**
 * Weekly digest posted to Matrix by the "weekly_digest" scheduled task:
 * documents added this week, what's due or expiring soon, the review queue,
 * books finished, and anything broken. `buildWeeklyDigest` is a pure function
 * over `DigestData`; `gatherDigestData` reads it from the database.
 */

export interface DigestData {
  /** Start of the 7-day window (inclusive) */
  since: Date;
  addedCount: number;
  /** Most recent first; only a few are shown */
  addedTitles: Array<{ id: string; title: string }>;
  upcoming: ReminderEntry[];
  /** Unusual bill amounts and missing monthly bills, as Matrix lines */
  billAnomalies?: string[];
  needsReviewCount: number;
  booksFinished: Array<{
    reader: string;
    books: Array<{ title: string; author: string }>;
  }>;
  problems: HealthCheck[];
  appUrl?: string | null;
}

const MAX_TITLES = 5;
const MAX_UPCOMING = 8;
const MAX_BOOKS_PER_READER = 5;

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

export function buildWeeklyDigest(d: DigestData): string {
  const base = (d.appUrl ?? "").replace(/\/+$/, "");
  const sections: string[] = ["🗞️ **Weekly digest**"];

  // Documents added
  if (d.addedCount === 0) {
    sections.push("📄 **Added this week:** nothing new");
  } else {
    const shown = d.addedTitles.slice(0, MAX_TITLES);
    const more = d.addedCount - shown.length;
    const lines = shown.map(
      (doc) => `- [${doc.title}](${base}/documents/${doc.id})`,
    );
    if (more > 0) lines.push(`- …and ${more} more`);
    sections.push(
      `📄 **Added this week:** ${d.addedCount}\n${lines.join("\n")}`,
    );
  }

  // Due / expiring
  if (d.upcoming.length === 0) {
    sections.push("📅 **Due or expiring in the next 2 weeks:** nothing");
  } else {
    const shown = d.upcoming.slice(0, MAX_UPCOMING);
    const lines = shown.map((e) => formatEntryLine(e, d.appUrl));
    if (d.upcoming.length > shown.length) {
      lines.push(
        `- …and ${d.upcoming.length - shown.length} more on the Documents page`,
      );
    }
    sections.push(
      `📅 **Due or expiring in the next 2 weeks:** ${d.upcoming.length}\n${lines.join("\n")}`,
    );
  }

  // Bill anomalies (only when there are any)
  if (d.billAnomalies?.length) {
    const shown = d.billAnomalies.slice(0, MAX_UPCOMING);
    const more = d.billAnomalies.length - shown.length;
    sections.push(
      `💸 **Bills to check:** ${d.billAnomalies.length}\n${shown.join("\n")}${more > 0 ? `\n- …and ${more} more ([bills](${base}/documents/bills))` : ""}`,
    );
  }

  // Review queue
  sections.push(
    d.needsReviewCount === 0
      ? "📝 **Needs review:** all caught up"
      : `📝 **Needs review:** ${plural(d.needsReviewCount, "document")} ([review](${base}/documents?review=1))`,
  );

  // Books
  const readers = d.booksFinished.filter((r) => r.books.length > 0);
  if (readers.length) {
    const lines = readers.map((r) => {
      const shown = r.books.slice(0, MAX_BOOKS_PER_READER);
      const more = r.books.length - shown.length;
      const titles = shown.map((b) => `*${b.title}* (${b.author})`).join(", ");
      return `- ${r.reader}: ${titles}${more > 0 ? `, +${more} more` : ""}`;
    });
    sections.push(`📚 **Books finished:**\n${lines.join("\n")}`);
  }

  // Health
  if (d.problems.length === 0) {
    sections.push("🩺 **App health:** all good");
  } else {
    const lines = d.problems.map(
      (c) =>
        `- ${c.status === "fail" ? "❌" : "⚠️"} **${c.label}**: ${c.message}`,
    );
    sections.push(
      `🩺 **App health:** ${plural(d.problems.length, "problem")}\n${lines.join("\n")}`,
    );
  }

  return sections.join("\n\n");
}

export async function gatherDigestData(
  now: Date = new Date(),
  {
    viewerUserId = null,
  }: {
    /** The one person the digest goes to (a DM): their private documents
     * are included. Otherwise (shared rooms) private documents are skipped. */
    viewerUserId?: string | null;
  } = {},
): Promise<DigestData> {
  const since = new Date(now.getTime() - 7 * 86_400_000);
  const today = todayIn(undefined, now);
  const visible = visibleDocumentWhere(viewerUserId);

  const [addedCount, addedTitles, upcoming, needsReviewCount, books, problems] =
    await Promise.all([
      prisma.document.count({
        where: { AND: [{ importedAt: { gte: since } }, visible] },
      }),
      prisma.document.findMany({
        where: { AND: [{ importedAt: { gte: since } }, visible] },
        orderBy: { importedAt: "desc" },
        take: MAX_TITLES,
        select: { id: true, title: true },
      }),
      getUpcomingReminders(
        { aheadDays: 14, overdueDays: 14, viewerUserId },
        today,
      ),
      prisma.document.count({
        where: { AND: [{ needsReview: true, status: "ready" }, visible] },
      }),
      prisma.goodreadsBook.findMany({
        where: { dateRead: { gte: since, lte: now } },
        orderBy: { dateRead: "asc" },
        select: { title: true, author: true, user: { select: { name: true } } },
      }),
      import("./health")
        .then(({ runHealthChecks }) => runHealthChecks())
        .then((checks) => checks.filter((c) => c.status !== "ok")),
    ]);

  // Not critical: a failure here must not stop the digest
  const billAnomalies = await import("./documents/bills")
    .then(async ({ getBillStats, formatAnomalyLine }) =>
      (await getBillStats({ recentDays: 14 }, today)).anomalies.map((a) =>
        formatAnomalyLine(a, process.env.APP_URL ?? null),
      ),
    )
    .catch((error) => {
      console.warn("[WeeklyDigest] Bill anomalies failed:", error);
      return [] as string[];
    });

  const byReader = new Map<string, Array<{ title: string; author: string }>>();
  for (const b of books) {
    const list = byReader.get(b.user.name) ?? [];
    list.push({ title: b.title, author: b.author });
    byReader.set(b.user.name, list);
  }

  return {
    since,
    addedCount,
    addedTitles,
    upcoming,
    billAnomalies,
    needsReviewCount,
    booksFinished: [...byReader].map(([reader, list]) => ({
      reader,
      books: list,
    })),
    problems,
    appUrl: process.env.APP_URL ?? null,
  };
}
