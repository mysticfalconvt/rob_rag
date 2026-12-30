import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse } from "@/lib/documents/api";
import { applyLearningToReviewQueue } from "@/lib/documents/learning";
import prisma from "@/lib/prisma";

/** GET /api/library/learning — what the tagger has learned so far. */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;
  const [corrections, reviewed, inReview] = await Promise.all([
    prisma.correspondentCorrection.count(),
    prisma.document.count({
      where: { needsReview: false, correspondentId: { not: null } },
    }),
    prisma.document.count({ where: { needsReview: true, status: "ready" } }),
  ]);
  return NextResponse.json({ corrections, reviewed, inReview });
}

/**
 * POST /api/library/learning — apply learned sender profiles to every
 * document still in review. Confirmed fields are never changed.
 */
export async function POST(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;
  const result = await applyLearningToReviewQueue();
  return NextResponse.json(result);
}
