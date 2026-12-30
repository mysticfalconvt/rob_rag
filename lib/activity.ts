import type { Prisma } from "@prisma/client";
import { getClientIp } from "./clientIp";
import prisma from "./prisma";

/**
 * Activity log (AuditLog). `logActivity` never throws: a failure to record an
 * event must not break the action it describes, so errors are logged and
 * swallowed. Never put secret values in `summary` or `metadata` (log setting
 * keys, not values); keys that look secret are redacted as a safety net.
 */

export interface ActivityEntry {
  /** AuthUser id; null/omitted for background jobs */
  userId?: string | null;
  /** Dotted action name, e.g. "document.edit" (see ACTIVITY_ACTIONS) */
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  summary: string;
  metadata?: Record<string, unknown> | null;
  /** Request to take the client IP from (or pass `ip`) */
  req?: Request | null;
  ip?: string | null;
}

/** Actions recorded by the app, for the admin page's filter. */
export const ACTIVITY_ACTIONS = [
  "document.create",
  "document.edit",
  "document.review",
  "document.delete",
  "document.visibility",
  "document.reprocess",
  "export.zip",
  "export.library",
  "collection.create",
  "collection.update",
  "collection.delete",
  "settings.update",
  "user.create",
  "user.update",
  "user.delete",
  "person.create",
  "person.update",
  "person.delete",
  "person.link",
  "import.paperless",
  "import.email",
  "task.create",
  "task.update",
  "task.delete",
] as const;

const SECRET_KEY = /secret|token|password|passwd|api[-_]?key|credential/i;

function redact(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_KEY.test(k) ? "[redacted]" : redact(v, depth + 1);
  }
  return out;
}

export async function logActivity(entry: ActivityEntry): Promise<void> {
  try {
    let ip = entry.ip ?? null;
    if (!ip && entry.req) {
      const found = getClientIp(entry.req);
      ip = found === "unknown" ? null : found;
    }
    await prisma.auditLog.create({
      data: {
        userId: entry.userId ?? null,
        action: String(entry.action).slice(0, 100),
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        summary: String(entry.summary ?? "").slice(0, 1000),
        metadata: entry.metadata
          ? (JSON.parse(
              JSON.stringify(redact(entry.metadata)),
            ) as Prisma.InputJsonValue)
          : undefined,
        ip,
      },
    });
  } catch (error) {
    console.error(
      `[Activity] Failed to record ${entry?.action ?? "event"}:`,
      error instanceof Error ? error.message : error,
    );
  }
}

/** Keep a year of history. Returns the number of entries removed. */
export const ACTIVITY_RETENTION_DAYS = 365;

export async function pruneActivityLog(now = new Date()): Promise<number> {
  try {
    const cutoff = new Date(
      now.getTime() - ACTIVITY_RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );
    const { count } = await prisma.auditLog.deleteMany({
      where: { at: { lt: cutoff } },
    });
    if (count > 0) console.log(`[Activity] Pruned ${count} old entries`);
    return count;
  } catch (error) {
    console.error("[Activity] Prune failed:", error);
    return 0;
  }
}
