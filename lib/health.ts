import { config } from "./config";
import { PaperlessClient } from "./documents/paperlessImport";
import prisma from "./prisma";
import { checkStorage, isStorageConfigured } from "./storage";

/**
 * App health checks: is anything quietly broken? Used by the "health_check"
 * scheduled task (messages Matrix only when something is wrong) and the
 * Status page. Checks are deterministic (no LLM) and each one is isolated, so
 * one failing check can't hide the others.
 */

export type HealthStatus = "ok" | "warn" | "fail";

export interface HealthCheck {
  key: string;
  label: string;
  status: HealthStatus;
  message: string;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function ago(date: Date): string {
  const ms = Date.now() - date.getTime();
  if (ms < 2 * HOUR) return `${Math.max(1, Math.round(ms / 60_000))} min ago`;
  if (ms < 2 * DAY) return `${Math.round(ms / HOUR)} hours ago`;
  return `${Math.round(ms / DAY)} days ago (${date.toISOString().slice(0, 10)})`;
}

const short = (text: string | null | undefined, max = 200) => {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

type Check = () => Promise<HealthCheck | HealthCheck[] | null>;

const checkDatabase: Check = async () => {
  await prisma.$queryRaw`SELECT 1`;
  return {
    key: "database",
    label: "Database",
    status: "ok",
    message: "Connected",
  };
};

const checkLmStudio: Check = async () => {
  const res = await fetch(`${config.LM_STUDIO_API_URL}/models`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    return {
      key: "llm",
      label: "LM Studio",
      status: "fail",
      message: `HTTP ${res.status} from ${config.LM_STUDIO_API_URL}`,
    };
  }
  return { key: "llm", label: "LM Studio", status: "ok", message: "Reachable" };
};

const checkDailySync: Check = async () => {
  const s = await prisma.settings.findUnique({
    where: { id: "singleton" },
    select: {
      dailySyncLastRun: true,
      dailySyncLastStatus: true,
      dailySyncLastError: true,
    },
  });
  if (!s?.dailySyncLastRun) {
    return {
      key: "daily-sync",
      label: "Daily sync",
      status: "warn",
      message: "Has never run",
    };
  }
  if (Date.now() - s.dailySyncLastRun.getTime() > 30 * HOUR) {
    return {
      key: "daily-sync",
      label: "Daily sync",
      status: "fail",
      message: `Last ran ${ago(s.dailySyncLastRun)}`,
    };
  }
  if (s.dailySyncLastStatus === "failed") {
    return {
      key: "daily-sync",
      label: "Daily sync",
      status: "fail",
      message: short(s.dailySyncLastError) || "Failed",
    };
  }
  return {
    key: "daily-sync",
    label: "Daily sync",
    status: "ok",
    message: `Ran ${ago(s.dailySyncLastRun)}`,
  };
};

const checkGoodreads: Check = async () => {
  const sources = await prisma.goodreadsSource.findMany({
    include: { user: { select: { name: true } } },
  });
  return sources.map((src) => {
    const label = `Goodreads (${src.user.name})`;
    if (!src.lastSyncedAt) {
      return {
        key: `goodreads-${src.userId}`,
        label,
        status: "fail" as const,
        message: "Has never synced",
      };
    }
    const stale = Date.now() - src.lastSyncedAt.getTime() > 3 * DAY;
    return {
      key: `goodreads-${src.userId}`,
      label,
      status: stale ? ("fail" as const) : ("ok" as const),
      message: stale
        ? `Last successful sync ${ago(src.lastSyncedAt)}`
        : `Synced ${ago(src.lastSyncedAt)}`,
    };
  });
};

const checkCalendar: Check = async () => {
  const s = await prisma.settings.findUnique({
    where: { id: "singleton" },
    select: {
      googleRefreshToken: true,
      googleLastSynced: true,
      googleCalendarIds: true,
    },
  });
  if (!s?.googleRefreshToken) {
    // When Google rejects the sign-in the tokens are cleared but the chosen
    // calendars are kept (a manual disconnect clears those too)
    return s?.googleCalendarIds
      ? {
          key: "calendar",
          label: "Google Calendar",
          status: "fail",
          message:
            "Disconnected: Google rejected the saved sign-in. Reconnect it on the Status page.",
        }
      : null;
  }
  if (!s.googleLastSynced) {
    return {
      key: "calendar",
      label: "Google Calendar",
      status: "warn",
      message: "Has never synced",
    };
  }
  const stale = Date.now() - s.googleLastSynced.getTime() > 2 * DAY;
  return {
    key: "calendar",
    label: "Google Calendar",
    status: stale ? "fail" : "ok",
    message: stale
      ? `Last sync ${ago(s.googleLastSynced)}`
      : `Synced ${ago(s.googleLastSynced)}`,
  };
};

/** Only checked when the nightly Paperless import is on */
const checkPaperless: Check = async () => {
  const s = await prisma.settings.findUnique({
    where: { id: "singleton" },
    select: {
      paperlessEnabled: true,
      paperlessUrl: true,
      paperlessExternalUrl: true,
      paperlessApiToken: true,
    },
  });
  if (
    !s?.paperlessEnabled ||
    !s.paperlessApiToken ||
    !(s.paperlessUrl || s.paperlessExternalUrl)
  ) {
    return null;
  }
  try {
    await PaperlessClient.fromSettings();
    return {
      key: "paperless",
      label: "Paperless",
      status: "ok",
      message: "Reachable",
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      key: "paperless",
      label: "Paperless",
      status: "fail",
      message: `${message}${message.includes("400") ? " (check Paperless ALLOWED_HOSTS, or set its external URL)" : ""}`,
    };
  }
};

const checkStorageHealth: Check = async () => {
  if (!isStorageConfigured()) {
    return {
      key: "storage",
      label: "Document storage",
      status: "fail",
      message: "S3 is not configured, so uploads won't work",
    };
  }
  await checkStorage();
  return {
    key: "storage",
    label: "Document storage",
    status: "ok",
    message: "Connected",
  };
};

const checkJobs: Check = async () => {
  const [failed, stuck, docErrors] = await Promise.all([
    prisma.job.findMany({
      where: {
        status: "failed",
        finishedAt: { gte: new Date(Date.now() - DAY) },
      },
      select: { type: true, lastError: true },
      take: 20,
    }),
    prisma.job.count({
      where: {
        status: "queued",
        createdAt: { lt: new Date(Date.now() - 12 * HOUR) },
        runAfter: { lt: new Date() },
      },
    }),
    prisma.document.count({ where: { status: "error" } }),
  ]);
  const results: HealthCheck[] = [];
  if (failed.length) {
    results.push({
      key: "jobs-failed",
      label: "Background jobs",
      status: "fail",
      message: `${failed.length} failed in the last day (e.g. ${failed[0].type}: ${short(failed[0].lastError, 120)})`,
    });
  }
  if (stuck) {
    results.push({
      key: "jobs-stuck",
      label: "Background jobs",
      status: "warn",
      message: `${stuck} job(s) waiting more than 12 hours; is the worker running?`,
    });
  }
  if (docErrors) {
    results.push({
      key: "documents",
      label: "Documents",
      status: "warn",
      message: `${docErrors} document(s) failed processing (see Documents → Manage)`,
    });
  }
  return results.length
    ? results
    : {
        key: "jobs",
        label: "Background jobs",
        status: "ok",
        message: "No failures",
      };
};

const checkScheduledTasks: Check = async () => {
  const tasks = await prisma.scheduledTask.findMany({
    where: {
      enabled: true,
      lastRunStatus: "failed",
      type: { not: "health_check" },
    },
    select: { id: true, name: true, lastRun: true, lastRunError: true },
  });
  return tasks.map((t) => ({
    key: `task-${t.id}`,
    label: `Scheduled task "${t.name}"`,
    status: "fail" as const,
    message: `Last run failed${t.lastRun ? ` ${ago(t.lastRun)}` : ""}: ${short(t.lastRunError, 150) || "unknown error"}`,
  }));
};

const checkEmail: Check = async () => {
  const accounts = await prisma.emailAccount.findMany({
    where: { enabled: true, connectionError: { not: null } },
    select: { id: true, email: true, connectionError: true },
  });
  return accounts.map((a) => ({
    key: `email-${a.id}`,
    label: `Email (${a.email})`,
    status: "fail" as const,
    message: short(a.connectionError, 150),
  }));
};

const CHECKS: Array<[string, Check]> = [
  ["Database", checkDatabase],
  ["LM Studio", checkLmStudio],
  ["Daily sync", checkDailySync],
  ["Goodreads", checkGoodreads],
  ["Google Calendar", checkCalendar],
  ["Paperless", checkPaperless],
  ["Document storage", checkStorageHealth],
  ["Background jobs", checkJobs],
  ["Scheduled tasks", checkScheduledTasks],
  ["Email", checkEmail],
];

export async function runHealthChecks(): Promise<HealthCheck[]> {
  const results = await Promise.all(
    CHECKS.map(async ([label, check]) => {
      try {
        const r = await check();
        if (!r) return [];
        return Array.isArray(r) ? r : [r];
      } catch (error) {
        return [
          {
            key: label.toLowerCase().replace(/\W+/g, "-"),
            label,
            status: "fail" as const,
            message: short(
              error instanceof Error ? error.message : String(error),
            ),
          },
        ];
      }
    }),
  );
  return results.flat();
}

/** Markdown message listing problems, or null when everything is fine. */
export function formatHealthAlert(checks: HealthCheck[]): string | null {
  const problems = checks.filter((c) => c.status !== "ok");
  if (problems.length === 0) return null;
  const lines = problems.map(
    (c) => `- ${c.status === "fail" ? "❌" : "⚠️"} **${c.label}**: ${c.message}`,
  );
  return `🩺 **App health check: ${problems.length} problem${problems.length === 1 ? "" : "s"}**\n\n${lines.join("\n")}`;
}
