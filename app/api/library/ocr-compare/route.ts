import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { OCR_COMPARE_JOB, pickSample } from "@/lib/documents/ocrCompare";
import { enqueueJob } from "@/lib/jobs/queue";
import prisma from "@/lib/prisma";

/**
 * GET /api/library/ocr-compare[?id=<jobId>] (admin)
 * The latest (or given) model comparison job with its results so far, plus
 * how many reviewed documents are available to compare on.
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;
  const id = req.nextUrl.searchParams.get("id");
  const [job, eligible, settings] = await Promise.all([
    prisma.job.findFirst({
      where: { type: OCR_COMPARE_JOB, ...(id ? { id } : {}) },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        status: true,
        progress: true,
        lastError: true,
        payload: true,
        result: true,
        createdAt: true,
        finishedAt: true,
      },
    }),
    pickSample(50).then((docs) => docs.length),
    prisma.settings.findFirst({ select: { visionModel: true } }),
  ]);
  return NextResponse.json({
    job,
    eligible,
    visionModel: settings?.visionModel ?? null,
  });
}

const startSchema = z.object({
  models: z.array(z.string().min(1).max(200)).min(1).max(4),
  sampleSize: z.number().int().min(1).max(50).default(10),
});

/** POST /api/library/ocr-compare { models, sampleSize } (admin) */
export async function POST(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;
  const parsed = startSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Pick 1–4 models and a sample size");
  const job = await enqueueJob(
    OCR_COMPARE_JOB,
    {
      models: [...new Set(parsed.data.models)],
      sampleSize: parsed.data.sampleSize,
    },
    { dedupeKey: OCR_COMPARE_JOB, maxAttempts: 1, interactive: true },
  );
  return NextResponse.json({ jobId: job.id, status: job.status });
}

const winnerSchema = z.object({ visionModel: z.string().min(1).max(200) });

/** PATCH /api/library/ocr-compare { visionModel } (admin): use the winner */
export async function PATCH(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;
  const parsed = winnerSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Give a model name");
  const existing = await prisma.settings.findFirst({ select: { id: true } });
  if (!existing) return jsonError("Settings not initialized", 409);
  await prisma.settings.update({
    where: { id: existing.id },
    data: { visionModel: parsed.data.visionModel },
  });
  return NextResponse.json({ success: true });
}
