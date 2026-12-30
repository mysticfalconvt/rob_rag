import { registerJobHandler } from "../jobs/queue";
import { INDEX_JOB, PROCESS_JOB } from "./constants";
import { indexDocument } from "./indexing";
import { LEGACY_MIGRATE_JOB, runLegacyMigration } from "./legacy";
import { processDocument } from "./process";

/** Register all document-library job handlers (called at server startup). */
export function registerDocumentJobs(): void {
  registerJobHandler(PROCESS_JOB, (payload, ctx) =>
    processDocument(payload, ctx),
  );
  registerJobHandler(INDEX_JOB, async (payload) => {
    const chunks = await indexDocument(payload.documentId);
    return { chunks };
  });
  registerJobHandler(LEGACY_MIGRATE_JOB, async (_payload, ctx) =>
    runLegacyMigration((f) => ctx.setProgress(f * 100)),
  );
}
