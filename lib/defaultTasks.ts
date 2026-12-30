import prisma from "./prisma";
import { computeSchedule } from "./scheduledTaskRunner";

/**
 * Default scheduled tasks, created once each. `SeededDefaultTask` remembers
 * which defaults were created, so one the user deleted stays deleted.
 *
 * The Matrix room is borrowed from an existing health check or reminder, or
 * the only enabled room; with no room to use, the task is created disabled so
 * it can be edited and switched on from the Scheduled page.
 */

export const DEFAULT_TASKS = [
  {
    type: "document_reminders",
    name: "Document due dates & expirations",
    schedule: "0 8 * * *", // Daily 8am
    query: JSON.stringify({ dueDays: 7, expiryDays: 30 }),
  },
  {
    type: "weekly_digest",
    name: "Weekly digest",
    schedule: "0 18 * * 0", // Sunday 6pm
    query: null,
  },
] as const;

async function pickDefaultRoom(): Promise<string | null> {
  // Prefer the health check's room (the "household admin" room), then the
  // most recently edited reminder's
  for (const type of ["health_check", "matrix_reminder"]) {
    const task = await prisma.scheduledTask.findFirst({
      where: { type, matrixRoomId: { not: null } },
      orderBy: { updatedAt: "desc" },
      select: { matrixRoomId: true },
    });
    if (task?.matrixRoomId) return task.matrixRoomId;
  }
  const rooms = await prisma.matrixRoom.findMany({
    where: { enabled: true },
    select: { roomId: true },
    take: 2,
  });
  return rooms.length === 1 ? rooms[0].roomId : null;
}

const globalSeed = globalThis as typeof globalThis & {
  __robrag_default_tasks?: Promise<void>;
};

async function seed(): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // Serialise seeding across processes
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('robrag_default_tasks'))`;
    const done = new Set(
      (await tx.seededDefaultTask.findMany({ select: { type: true } })).map(
        (s) => s.type,
      ),
    );
    const pending = DEFAULT_TASKS.filter((t) => !done.has(t.type));
    if (pending.length === 0) return;

    const room = await pickDefaultRoom();
    for (const def of pending) {
      const existing = await tx.scheduledTask.count({
        where: { type: def.type },
      });
      if (existing === 0) {
        await tx.scheduledTask.create({
          data: {
            type: def.type,
            name: def.name,
            schedule: def.schedule,
            query: def.query,
            matrixRoomId: room,
            enabled: Boolean(room),
            nextRun: computeSchedule(def.schedule).nextRun,
          },
        });
        console.log(
          `[DefaultTasks] Created "${def.name}"${room ? "" : " (disabled: pick a Matrix room on the Scheduled page)"}`,
        );
      }
      await tx.seededDefaultTask.create({ data: { type: def.type } });
    }
  });
}

/** Create any default task not created before. Safe to call repeatedly. */
export function ensureDefaultScheduledTasks(): Promise<void> {
  globalSeed.__robrag_default_tasks ??= seed().catch((error) => {
    console.error("[DefaultTasks] Failed to create default tasks:", error);
    globalSeed.__robrag_default_tasks = undefined; // retry next time
  });
  return globalSeed.__robrag_default_tasks;
}
