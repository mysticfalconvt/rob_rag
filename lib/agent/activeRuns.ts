/**
 * Web chat answers in progress. A reply keeps running when the browser goes
 * away (phone locked, app in the background), so the page can check back and
 * the user can be notified; "Stop" is an explicit call rather than a dropped
 * connection. In memory: one app instance, and a restart ends any runs anyway.
 */
export interface ActiveRun {
  runId: string;
  userId: string;
  conversationId: string | null;
  startedAt: number;
  stopped: boolean;
}

const runs = new Map<string, ActiveRun>();

export function startRun(runId: string, userId: string): ActiveRun {
  const run: ActiveRun = {
    runId,
    userId,
    conversationId: null,
    startedAt: Date.now(),
    stopped: false,
  };
  runs.set(runId, run);
  return run;
}

export function endRun(runId: string) {
  runs.delete(runId);
}

/** Ask a run to stop; only its owner can. */
export function stopRun(runId: string, userId: string): boolean {
  const run = runs.get(runId);
  if (!run || run.userId !== userId) return false;
  run.stopped = true;
  return true;
}

/** The run still writing an answer in this conversation, if any. */
export function runningInConversation(
  conversationId: string,
  userId: string,
): string | null {
  for (const run of runs.values()) {
    if (run.conversationId === conversationId && run.userId === userId)
      return run.runId;
  }
  return null;
}

/** Thrown from the streaming callbacks to end a run the user stopped. */
export class RunStoppedError extends Error {
  constructor() {
    super("Stopped by user");
    this.name = "RunStoppedError";
  }
}
