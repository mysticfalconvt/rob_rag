import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The signed-in person on whose behalf the current request reads data.
 *
 * Search helpers deep in the call stack (lib/pgvector.ts, the documents
 * plugin, the RAG tool) use this to hide other people's private documents
 * without threading a user id through every signature. It fails closed: with
 * no viewer set (background jobs, scheduled tasks, shared Matrix rooms), only
 * household-visible documents are returned.
 */
const viewerStore = new AsyncLocalStorage<{ userId: string | null }>();

/** Run `fn` with `userId` as the viewer (null = nobody: household only). */
export function runAsViewer<T>(userId: string | null, fn: () => T): T {
  return viewerStore.run({ userId }, fn);
}

/** The current viewer's AuthUser id, or null when there is none. */
export function currentViewerId(): string | null {
  return viewerStore.getStore()?.userId ?? null;
}
