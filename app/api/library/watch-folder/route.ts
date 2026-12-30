import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { WATCH_FOLDER_JOB } from "@/lib/documents/watchFolder";
import { enqueueJob } from "@/lib/jobs/queue";
import { isStorageConfigured } from "@/lib/storage";

/** POST /api/library/watch-folder — scan the watch folder now (admin). */
export async function POST(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;
  if (!isStorageConfigured()) {
    return jsonError("Document storage (S3) is not configured", 503);
  }
  const job = await enqueueJob(
    WATCH_FOLDER_JOB,
    { force: true },
    { dedupeKey: WATCH_FOLDER_JOB, maxAttempts: 1, interactive: true },
  );
  return NextResponse.json({ jobId: job.id });
}
