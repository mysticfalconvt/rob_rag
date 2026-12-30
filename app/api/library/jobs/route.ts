import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse } from "@/lib/documents/api";
import prisma from "@/lib/prisma";

/**
 * GET /api/library/jobs[?active=1]
 * Background job overview (queued/running/failed, plus recent completions).
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const activeOnly = req.nextUrl.searchParams.get("active") === "1";

  const [counts, jobs] = await Promise.all([
    prisma.job.groupBy({ by: ["type", "status"], _count: { _all: true } }),
    prisma.job.findMany({
      where: activeOnly
        ? { status: { in: ["queued", "running"] } }
        : {
            OR: [
              { status: { in: ["queued", "running", "failed"] } },
              { finishedAt: { gte: new Date(Date.now() - 86_400_000) } },
            ],
          },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true,
        type: true,
        status: true,
        progress: true,
        attempts: true,
        maxAttempts: true,
        lastError: true,
        payload: true,
        createdAt: true,
        finishedAt: true,
        runAfter: true,
      },
    }),
  ]);

  return NextResponse.json({
    counts: counts.map((c) => ({
      type: c.type,
      status: c.status,
      count: c._count._all,
    })),
    jobs,
  });
}
