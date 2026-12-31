import { hostname } from "node:os";
import type { Job, Prisma } from "@prisma/client";
import prisma from "../prisma";

/**
 * Durable background job queue backed by the Postgres "Job" table.
 *
 * - Jobs survive restarts; a job whose worker died is reclaimed after
 *   STALE_LOCK_MINUTES.
 * - Claiming uses FOR UPDATE SKIP LOCKED, so several workers (or containers
 *   during a zero-downtime deploy) never run the same job twice.
 * - Failed jobs retry with exponential backoff until maxAttempts.
 *
 * API routes only call enqueue(); the worker runs in the server process
 * started from instrumentation.ts, where handlers are registered.
 */

export interface JobContext {
  job: Job;
  setProgress(progress: number): Promise<void>;
}

export type JobHandler = (
  payload: any,
  ctx: JobContext,
) => Promise<Prisma.InputJsonValue | undefined | void>;

const STALE_LOCK_MINUTES = 30;
const POLL_INTERVAL_MS = 2000;
const DONE_RETENTION_DAYS = 14;

const g = globalThis as unknown as {
  __robragJobHandlers?: Map<string, JobHandler>;
  __robragJobWorker?: { stop: () => void };
};
const handlers: Map<string, JobHandler> =
  g.__robragJobHandlers ?? new Map<string, JobHandler>();
g.__robragJobHandlers = handlers;

export function registerJobHandler(type: string, handler: JobHandler): void {
  handlers.set(type, handler);
}

export interface EnqueueOptions {
  /** At most one queued/running job per key; returns the existing job. */
  dedupeKey?: string;
  runAfter?: Date;
  maxAttempts?: number;
  /**
   * Something a person is waiting on (an upload, a re-tag): jump ahead of
   * bulk imports. Jobs are claimed in runAfter order, so this backdates it.
   */
  interactive?: boolean;
  /** If a queued (not yet running) job has the same key, replace its payload. */
  replaceQueued?: boolean;
}

const INTERACTIVE_RUN_AFTER = new Date(0);

export async function enqueueJob(
  type: string,
  payload: Prisma.InputJsonValue,
  options: EnqueueOptions = {},
): Promise<Job> {
  if (options.dedupeKey) {
    const existing = await prisma.job.findFirst({
      where: {
        dedupeKey: options.dedupeKey,
        status: { in: ["queued", "running"] },
      },
    });
    if (existing) {
      if (options.replaceQueued && existing.status === "queued") {
        return prisma.job.update({
          where: { id: existing.id },
          data: {
            payload,
            ...(options.interactive ? { runAfter: INTERACTIVE_RUN_AFTER } : {}),
          },
        });
      }
      if (options.interactive && existing.status === "queued") {
        return prisma.job.update({
          where: { id: existing.id },
          data: { runAfter: INTERACTIVE_RUN_AFTER },
        });
      }
      return existing;
    }
  }
  return prisma.job.create({
    data: {
      type,
      payload,
      dedupeKey: options.dedupeKey,
      runAfter:
        options.runAfter ??
        (options.interactive ? INTERACTIVE_RUN_AFTER : new Date()),
      maxAttempts: options.maxAttempts ?? 3,
    },
  });
}

/** Restarts a job may live through before it's treated as the crash cause. */
const MAX_INTERRUPTIONS = 3;

async function claimJob(workerId: string): Promise<Job | null> {
  const types = [...handlers.keys()];
  if (types.length === 0) return null;
  // Timestamps come from JS so they match how Prisma stores them (UTC)
  const now = new Date();
  const staleBefore = new Date(now.getTime() - STALE_LOCK_MINUTES * 60_000);
  const rows = await prisma.$queryRaw<Job[]>`
    UPDATE "Job" SET
      status = 'running',
      "lockedAt" = ${now},
      "lockedBy" = ${workerId},
      attempts = attempts + 1,
      "updatedAt" = ${now}
    WHERE id = (
      SELECT id FROM "Job"
      WHERE type = ANY(${types})
        AND (
          (status = 'queued' AND "runAfter" <= ${now})
          OR (status = 'running' AND "lockedAt" < ${staleBefore})
        )
      ORDER BY "runAfter" ASC, "createdAt" ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING *
  `;
  return rows[0] ?? null;
}

async function runJob(job: Job): Promise<void> {
  const handler = handlers.get(job.type);
  if (!handler) return;
  const started = Date.now();
  const ctx: JobContext = {
    job,
    async setProgress(progress: number) {
      await prisma.job.update({
        where: { id: job.id },
        data: { progress: Math.max(0, Math.min(100, Math.round(progress))) },
      });
    },
  };
  try {
    const result = await handler(job.payload, ctx);
    await prisma.job.update({
      where: { id: job.id },
      data: {
        status: "done",
        progress: 100,
        result: result ?? undefined,
        finishedAt: new Date(),
        lockedAt: null,
        lockedBy: null,
        lastError: null,
      },
    });
    console.log(
      `[Jobs] ${job.type} ${job.id} done in ${((Date.now() - started) / 1000).toFixed(1)}s`,
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : String(error ?? "error");
    const finalAttempt = job.attempts >= job.maxAttempts;
    const backoffMs = Math.min(30_000 * 2 ** (job.attempts - 1), 30 * 60_000);
    await prisma.job.update({
      where: { id: job.id },
      data: finalAttempt
        ? {
            status: "failed",
            lastError: message.slice(0, 4000),
            finishedAt: new Date(),
            lockedAt: null,
            lockedBy: null,
          }
        : {
            status: "queued",
            lastError: message.slice(0, 4000),
            runAfter: new Date(Date.now() + backoffMs),
            lockedAt: null,
            lockedBy: null,
          },
    });
    console.error(
      `[Jobs] ${job.type} ${job.id} failed (attempt ${job.attempts}/${job.maxAttempts})${finalAttempt ? "" : `, retrying in ${Math.round(backoffMs / 1000)}s`}: ${message}`,
    );
  }
}

async function cleanupOldJobs(): Promise<void> {
  const cutoff = new Date(Date.now() - DONE_RETENTION_DAYS * 86_400_000);
  await prisma.job.deleteMany({
    where: { status: "done", finishedAt: { lt: cutoff } },
  });
}

/**
 * Start the worker loop (idempotent). Concurrency defaults to 1 because the
 * heavy jobs share one local LLM server.
 */
export function startJobWorker(
  concurrency = Number(process.env.JOB_WORKER_CONCURRENCY || 1),
): void {
  if (g.__robragJobWorker) return;
  const workerId = `${hostname()}:${process.pid}`;
  let stopped = false;
  let lastCleanup = 0;

  const lane = async (laneNo: number) => {
    while (!stopped) {
      let job: Job | null = null;
      try {
        job = await claimJob(`${workerId}#${laneNo}`);
      } catch (error) {
        console.error("[Jobs] Failed to claim job:", error);
      }
      if (job) {
        await runJob(job);
        continue;
      }
      if (laneNo === 0 && Date.now() - lastCleanup > 3_600_000) {
        lastCleanup = Date.now();
        cleanupOldJobs().catch((e) =>
          console.error("[Jobs] Cleanup failed:", e),
        );
      }
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
    }
  };

  // The app runs as a single instance, so any job still marked running at
  // startup was interrupted by a restart or deploy: put it back in the queue
  // right away instead of waiting for the stale-lock timeout. The interrupted
  // attempt isn't counted against it — but a job that keeps getting cut off
  // may be what's crashing the server (a huge PDF running it out of memory),
  // so after MAX_INTERRUPTIONS it's failed instead of looping forever.
  const requeue =
    process.env.JOB_WORKER_REQUEUE_ON_START === "false"
      ? Promise.resolve()
      : (async () => {
          const failed = await prisma.job.updateMany({
            where: {
              status: "running",
              interruptions: { gte: MAX_INTERRUPTIONS - 1 },
            },
            data: {
              status: "failed",
              lockedAt: null,
              lockedBy: null,
              interruptions: { increment: 1 },
              finishedAt: new Date(),
              lastError: `Stopped: the server restarted while this was running ${MAX_INTERRUPTIONS} times. It may be crashing the server; retry it from the Jobs list if that was just deploys.`,
            },
          });
          const { count } = await prisma.job.updateMany({
            where: { status: "running" },
            data: {
              status: "queued",
              lockedAt: null,
              lockedBy: null,
              attempts: { decrement: 1 },
              interruptions: { increment: 1 },
              runAfter: new Date(),
            },
          });
          if (count) console.log(`[Jobs] Requeued ${count} interrupted job(s)`);
          if (failed.count)
            console.warn(
              `[Jobs] Gave up on ${failed.count} job(s) interrupted ${MAX_INTERRUPTIONS} times`,
            );
        })().catch((e) => console.error("[Jobs] Requeue failed:", e));

  requeue.then(() => {
    for (let i = 0; i < Math.max(1, concurrency); i++) {
      lane(i).catch((e) => console.error("[Jobs] Worker lane crashed:", e));
    }
  });
  g.__robragJobWorker = {
    stop: () => {
      stopped = true;
    },
  };
  console.log(
    `[Jobs] Worker started (${workerId}, concurrency ${concurrency}, types: ${[...handlers.keys()].join(", ") || "none"})`,
  );
}
