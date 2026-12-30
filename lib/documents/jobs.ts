import { registerJobHandler } from "../jobs/queue";
import { PROCESS_JOB } from "./ingest";
import { processDocument } from "./process";

/** Register all document-library job handlers (called at server startup). */
export function registerDocumentJobs(): void {
  registerJobHandler(PROCESS_JOB, (payload, ctx) =>
    processDocument(payload, ctx),
  );
}
