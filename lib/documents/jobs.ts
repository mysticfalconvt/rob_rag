import { registerJobHandler } from "../jobs/queue";
import { INDEX_JOB, PROCESS_JOB, REOCR_PAGES_JOB } from "./constants";
import { DEDUPE_SCAN_JOB, runDuplicateScan } from "./duplicates";
import { indexDocument } from "./indexing";
import { LEGACY_MIGRATE_JOB, runLegacyMigration } from "./legacy";
import { PAPERLESS_IMPORT_JOB, runPaperlessImport } from "./paperlessImport";
import { processDocument } from "./process";
import { reocrPages } from "./reocr";

/** Register all document-library job handlers (called at server startup). */
export function registerDocumentJobs(): void {
  registerJobHandler(PROCESS_JOB, (payload, ctx) =>
    processDocument(payload, ctx),
  );
  registerJobHandler(REOCR_PAGES_JOB, (payload, ctx) =>
    reocrPages(payload, ctx),
  );
  registerJobHandler(INDEX_JOB, async (payload) => {
    const chunks = await indexDocument(payload.documentId);
    return { chunks };
  });
  registerJobHandler(DEDUPE_SCAN_JOB, async (_payload, ctx) =>
    runDuplicateScan((f) => ctx.setProgress(f * 100)),
  );
  registerJobHandler(LEGACY_MIGRATE_JOB, async (_payload, ctx) =>
    runLegacyMigration((f) => ctx.setProgress(f * 100)),
  );
  registerJobHandler(PAPERLESS_IMPORT_JOB, async (payload, ctx) =>
    runPaperlessImport(payload ?? {}, (f) => ctx.setProgress(f * 100)),
  );
}
