import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import {
  LEGACY_MIGRATE_JOB,
  legacyPathsInProgress,
  planLegacyMigration,
} from "@/lib/documents/legacy";
import { enqueueJob } from "@/lib/jobs/queue";
import prisma from "@/lib/prisma";
import { isStorageConfigured } from "@/lib/storage";

/** GET /api/library/migrate-legacy — dry run: what would be migrated. */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;
  const [items, inProgress] = await Promise.all([
    planLegacyMigration(),
    legacyPathsInProgress(),
  ]);
  const job = await prisma.job.findFirst({
    where: { type: LEGACY_MIGRATE_JOB },
    orderBy: { createdAt: "desc" },
    select: {
      status: true,
      progress: true,
      result: true,
      lastError: true,
      createdAt: true,
    },
  });
  return NextResponse.json({
    items,
    processing: inProgress.size,
    lastRun: job,
  });
}

/** POST /api/library/migrate-legacy — run the migration in the background. */
export async function POST(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;
  if (!isStorageConfigured()) {
    return jsonError("Document storage (S3) is not configured", 503);
  }
  const job = await enqueueJob(
    LEGACY_MIGRATE_JOB,
    {},
    { dedupeKey: LEGACY_MIGRATE_JOB, maxAttempts: 1 },
  );
  return NextResponse.json({ success: true, jobId: job.id });
}
