import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logActivity } from "@/lib/activity";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import {
  PAPERLESS_IMPORT_JOB,
  planPaperlessImport,
} from "@/lib/documents/paperlessImport";
import { enqueueJob } from "@/lib/jobs/queue";
import prisma from "@/lib/prisma";
import { isStorageConfigured } from "@/lib/storage";

/**
 * GET /api/library/paperless-import — dry run: documents to import and a
 * tag-mapping preview (which Paperless tags are worth keeping).
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;
  try {
    const plan = await planPaperlessImport();
    const lastRun = await prisma.job.findFirst({
      where: { type: PAPERLESS_IMPORT_JOB },
      orderBy: { createdAt: "desc" },
      select: {
        status: true,
        progress: true,
        result: true,
        lastError: true,
        createdAt: true,
      },
    });
    return NextResponse.json({ ...plan, lastRun });
  } catch (error) {
    return jsonError(
      error instanceof Error ? error.message : "Could not read Paperless",
      502,
    );
  }
}

const schema = z.object({
  keepTags: z.array(z.string().max(60)).max(200).optional(),
  limit: z.number().int().min(1).max(10000).optional(),
  ids: z.array(z.number().int()).max(10000).optional(),
});

/** POST /api/library/paperless-import — start (or continue) the import. */
export async function POST(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;
  if (!isStorageConfigured()) {
    return jsonError("Document storage (S3) is not configured", 503);
  }
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return jsonError(parsed.error.message);
  const job = await enqueueJob(PAPERLESS_IMPORT_JOB, parsed.data, {
    dedupeKey: PAPERLESS_IMPORT_JOB,
    maxAttempts: 1,
  });
  await logActivity({
    userId: auth.user.id,
    action: "import.paperless",
    targetType: "import",
    summary: "Started a Paperless import",
    metadata: {
      limit: parsed.data.limit ?? null,
      ids: parsed.data.ids?.length ?? null,
    },
    req,
  });
  return NextResponse.json({ success: true, jobId: job.id });
}
