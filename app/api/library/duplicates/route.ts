import { type NextRequest, NextResponse } from "next/server";
import {
  authOrResponse,
  documentListInclude,
  serializeDocument,
} from "@/lib/documents/api";
import { DEDUPE_SCAN_JOB } from "@/lib/documents/duplicates";
import { visibleDocumentWhere } from "@/lib/documents/visibility";
import { enqueueJob } from "@/lib/jobs/queue";
import prisma from "@/lib/prisma";

/** GET /api/library/duplicates — suspected near-duplicate pairs. */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const docs = await prisma.document.findMany({
    where: {
      duplicateStatus: "suspected",
      duplicateOfId: { not: null },
      // Both sides must be visible to the viewer
      AND: [
        visibleDocumentWhere(auth.user.id),
        { duplicateOf: visibleDocumentWhere(auth.user.id) },
      ],
    },
    orderBy: { duplicateScore: "desc" },
    include: {
      ...documentListInclude,
      duplicateOf: { include: documentListInclude },
    },
    take: 200,
  });
  const lastScan = await prisma.job.findFirst({
    where: { type: DEDUPE_SCAN_JOB },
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
    pairs: docs
      .filter((d) => d.duplicateOf)
      .map((d) => ({
        score: d.duplicateScore,
        document: serializeDocument(d),
        original: serializeDocument(d.duplicateOf),
      })),
    lastScan,
  });
}

/** POST /api/library/duplicates — scan the whole library in the background. */
export async function POST(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const job = await enqueueJob(
    DEDUPE_SCAN_JOB,
    {},
    { dedupeKey: DEDUPE_SCAN_JOB, maxAttempts: 1, interactive: true },
  );
  return NextResponse.json({ success: true, jobId: job.id });
}
