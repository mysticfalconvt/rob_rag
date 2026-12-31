import prisma from "./prisma";
import { claimDueTask, runScheduledTask } from "./scheduledTaskRunner";
import { localISODate, localParts } from "./timezone";

/**
 * Background scheduler for periodic tasks
 * Runs in the Next.js server context
 */

/**
 * Scheduler state lives on globalThis, not on the class instance.
 *
 * Next.js compiles `instrumentation.ts` into a different bundle than the API
 * route handlers, so `import { backgroundScheduler }` can resolve to two
 * separate module instances in the same process — each with its own `isRunning`
 * flag. Both then started their own 60s interval and every due task fired twice.
 * `lib/init.ts` handles the same hazard the same way.
 */
interface SchedulerState {
  intervalId: NodeJS.Timeout | null;
  isRunning: boolean;
  matrixInitTriggered: boolean;
}

const globalScheduler = globalThis as typeof globalThis & {
  __robrag_scheduler?: SchedulerState;
};

globalScheduler.__robrag_scheduler ??= {
  intervalId: null,
  isRunning: false,
  matrixInitTriggered: false,
};

const state = globalScheduler.__robrag_scheduler;

class BackgroundScheduler {
  private checkIntervalMs = 60000; // Check every minute

  start() {
    if (state.isRunning) {
      console.log("[Scheduler] Already running");
      return;
    }

    // Background scheduler started
    state.isRunning = true;

    // Initialize Matrix client after a delay to avoid module loading issues
    if (!state.matrixInitTriggered) {
      state.matrixInitTriggered = true;
      setTimeout(async () => {
        try {
          const { initializeMatrix } = await import("./init");
          initializeMatrix();
        } catch (error) {
          console.error("[Scheduler] Failed to initialize Matrix:", error);
        }
      }, 10000); // 10 second delay to ensure app is fully started
    }

    // Create default tasks (document reminders, weekly digest) once, then run
    // immediately on start
    import("./defaultTasks")
      .then(({ ensureDefaultScheduledTasks }) => ensureDefaultScheduledTasks())
      .catch((error) =>
        console.error("[Scheduler] Failed to create default tasks:", error),
      )
      .finally(() => this.checkScheduledTasks());

    // Then run periodically
    state.intervalId = setInterval(() => {
      this.checkScheduledTasks();
    }, this.checkIntervalMs);
  }

  stop() {
    if (state.intervalId) {
      clearInterval(state.intervalId);
      state.intervalId = null;
    }
    state.isRunning = false;
    console.log("[Scheduler] Stopped background scheduler");
  }

  private async checkScheduledTasks() {
    try {
      // Check if daily sync is due
      await this.checkDailySync();

      // Library watch folder (every ~10 minutes)
      await this.checkWatchFolder();

      // Email-in document import (hourly)
      await this.checkEmailImport();

      // Activity log retention (once a day)
      await this.checkActivityPrune();

      // Check for due ScheduledTask records (Matrix reminders only)
      await this.executeScheduledTasks();
    } catch (error) {
      console.error("[Scheduler] Error running scheduled tasks:", error);
    }
  }

  /**
   * Delete activity-log entries older than a year, once a day (and once
   * after start). Running twice is harmless, so no cross-instance lock.
   */
  private async checkActivityPrune() {
    const DAY_MS = 24 * 60 * 60 * 1000;
    if (Date.now() - lastActivityPrune < DAY_MS) return;
    lastActivityPrune = Date.now();
    const { pruneActivityLog } = await import("./activity");
    await pruneActivityLog();
    // LLM usage tracking and task run history grow forever otherwise (every
    // chat step and tool call is a row). Half a year is plenty for the
    // usage charts and run history.
    try {
      const cutoff = new Date(Date.now() - 180 * DAY_MS);
      const [requests, executions] = await Promise.all([
        prisma.lLMRequest.deleteMany({ where: { createdAt: { lt: cutoff } } }),
        prisma.taskExecution.deleteMany({
          where: { startedAt: { lt: cutoff } },
        }),
      ]);
      if (requests.count || executions.count) {
        console.log(
          `[Scheduler] Pruned ${requests.count} old LLM request(s), ${executions.count} task run(s)`,
        );
      }
    } catch (error) {
      console.error("[Scheduler] Usage history prune failed:", error);
    }
  }

  /**
   * Queue a scan of the document-library watch folder every ~10 minutes.
   * The job's dedupe key keeps a second scheduler instance from doubling it.
   */
  private async checkWatchFolder() {
    try {
      const settings = await prisma.settings.findUnique({
        where: { id: "singleton" },
        select: { watchFolderEnabled: true, watchFolderLastRun: true },
      });
      if (!settings?.watchFolderEnabled) return;
      const { WATCH_FOLDER_INTERVAL_MS, WATCH_FOLDER_JOB } = await import(
        "./documents/watchFolder"
      );
      const last = settings.watchFolderLastRun?.getTime() ?? 0;
      if (Date.now() - last < WATCH_FOLDER_INTERVAL_MS) return;
      const { enqueueJob } = await import("./jobs/queue");
      await enqueueJob(
        WATCH_FOLDER_JOB,
        {},
        { dedupeKey: WATCH_FOLDER_JOB, maxAttempts: 1 },
      );
    } catch (error) {
      console.error("[Scheduler] Watch folder check failed:", error);
    }
  }

  /**
   * Queue the email-in document import about once an hour (it used to run
   * only with the daily sync). The job's dedupe key prevents doubles.
   */
  private async checkEmailImport() {
    try {
      const accounts = await prisma.emailAccount.findMany({
        where: { enabled: true, libraryImportEnabled: true },
        select: { libraryImportLastRun: true },
      });
      if (accounts.length === 0) return;
      const HOUR_MS = 60 * 60 * 1000;
      const oldest = Math.min(
        ...accounts.map((a) => a.libraryImportLastRun?.getTime() ?? 0),
      );
      if (Date.now() - oldest < HOUR_MS) return;
      const { isStorageConfigured } = await import("./storage");
      if (!isStorageConfigured()) return;
      const { EMAIL_IMPORT_JOB } = await import("./documents/emailImport");
      const { enqueueJob } = await import("./jobs/queue");
      await enqueueJob(
        EMAIL_IMPORT_JOB,
        {},
        { dedupeKey: EMAIL_IMPORT_JOB, maxAttempts: 1 },
      );
    } catch (error) {
      console.error("[Scheduler] Email import check failed:", error);
    }
  }

  /**
   * Check if daily sync is due and execute it
   */
  private async checkDailySync() {
    try {
      const settings = await prisma.settings.findUnique({
        where: { id: "singleton" },
        select: {
          dailySyncTime: true,
          dailySyncLastRun: true,
        },
      });

      if (!settings?.dailySyncTime) {
        return; // No sync time configured
      }

      // dailySyncTime is household wall-clock time; the server runs in UTC.
      const now = new Date();
      const [hours, minutes] = settings.dailySyncTime.split(":").map(Number);
      const local = localParts(now);
      if (local.hour * 60 + local.minute < hours * 60 + (minutes || 0)) {
        return; // Scheduled time hasn't come yet today
      }

      // Already ran today (household date)?
      if (
        settings.dailySyncLastRun &&
        localISODate(settings.dailySyncLastRun) === localISODate(now)
      ) {
        return;
      }

      // Claim the run before starting it, by compare-and-swapping the
      // `dailySyncLastRun` value we just read. `syncAllDataSources` only stamps
      // that field when it *finishes*, so without this a sync that outlasts the
      // check interval gets started again on every tick.
      const claimed = await prisma.settings.updateMany({
        where: {
          id: "singleton",
          dailySyncLastRun: settings.dailySyncLastRun,
        },
        data: { dailySyncLastRun: now },
      });

      if (claimed.count !== 1) {
        return; // Someone else already claimed today's sync
      }

      // Time to run the daily sync!
      console.log("[Scheduler] Running daily data sync...");
      const { syncAllDataSources } = await import("./syncAll");
      await syncAllDataSources();
    } catch (error) {
      console.error("[Scheduler] Error checking daily sync:", error);
    }
  }

  /**
   * Execute any ScheduledTask records that are due
   */
  private async executeScheduledTasks() {
    try {
      const now = new Date();

      // Find all enabled tasks where nextRun <= now
      const dueTasks = await prisma.scheduledTask.findMany({
        where: {
          enabled: true,
          nextRun: {
            lte: now,
          },
        },
      });

      if (dueTasks.length === 0) {
        return;
      }

      // Every task type posts to Matrix. Right after a restart the Matrix
      // client takes a little while to connect; running now would fail (and
      // one-time reminders would be spent). Wait for it, but only for the
      // first few minutes — if Matrix stays down, run anyway so the failure
      // is recorded and the health check reports it.
      if (!(await matrixReadyOrGivenUp())) {
        console.log(
          `[Scheduler] ${dueTasks.length} due task(s) waiting for Matrix to connect`,
        );
        return;
      }

      console.log(`[Scheduler] Found ${dueTasks.length} due tasks`);

      // Execute each task
      for (const task of dueTasks) {
        try {
          // Claim before executing: this advances `nextRun` atomically, so a
          // concurrent loop — or a later tick while this run is still in flight
          // — can't send the same reminder a second time.
          const claimed = await claimDueTask(task);
          if (!claimed) {
            console.log(
              `[Scheduler] Task ${task.name} already claimed elsewhere, skipping`,
            );
            continue;
          }

          await runScheduledTask(task, { trigger: "scheduled" });
        } catch (error) {
          console.error(`[Scheduler] Error executing task ${task.id}:`, error);
        }
      }
    } catch (error) {
      console.error("[Scheduler] Error checking scheduled tasks:", error);
    }
  }

  getStatus() {
    return {
      isRunning: state.isRunning,
      checkIntervalMs: this.checkIntervalMs,
    };
  }
}

// Singleton instance
let lastActivityPrune = 0;

const MATRIX_STARTUP_GRACE_MS = 5 * 60 * 1000;

async function matrixReadyOrGivenUp(): Promise<boolean> {
  if (process.uptime() * 1000 > MATRIX_STARTUP_GRACE_MS) return true;
  try {
    const settings = await prisma.settings.findUnique({
      where: { id: "singleton" },
      select: { matrixEnabled: true },
    });
    if (!settings?.matrixEnabled) return true;
    const { matrixClient } = await import("./matrix/client");
    return matrixClient.isReady();
  } catch {
    return true;
  }
}

export const backgroundScheduler = new BackgroundScheduler();

// Auto-start in production (but not during build)
if (typeof window === "undefined" && process.env.NODE_ENV === "production") {
  // Delay start to ensure database is ready
  setTimeout(() => {
    backgroundScheduler.start();
  }, 5000);
}
