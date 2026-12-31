import { type NextRequest, NextResponse } from "next/server";
import { logActivity } from "@/lib/activity";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import prisma from "@/lib/prisma";

/**
 * POST /api/library/jobs/[id]   Body: { action: "retry" | "dismiss" }
 * Retry a failed job from scratch (fresh attempts), or dismiss it (delete the
 * failed row). Admin only. Use id "all-failed" with "retry" or "dismiss" to
 * act on every failed job.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const action = body?.action;
  if (action !== "retry" && action !== "dismiss") {
    return jsonError('action must be "retry" or "dismiss"');
  }
  const where =
    id === "all-failed" ? { status: "failed" } : { id, status: "failed" };

  const count =
    action === "retry"
      ? (
          await prisma.job.updateMany({
            where,
            data: {
              status: "queued",
              attempts: 0,
              interruptions: 0,
              runAfter: new Date(),
              lastError: null,
              finishedAt: null,
              progress: 0,
              lockedAt: null,
              lockedBy: null,
            },
          })
        ).count
      : (await prisma.job.deleteMany({ where })).count;
  if (count === 0 && id !== "all-failed") {
    return jsonError("No failed job with that id", 404);
  }

  await logActivity({
    userId: auth.user.id,
    action: action === "retry" ? "job.retry" : "job.dismiss",
    targetType: "job",
    targetId: id,
    summary: `${action === "retry" ? "Retried" : "Dismissed"} ${count} failed job${count === 1 ? "" : "s"}`,
    req,
  });
  return NextResponse.json({ success: true, count });
}
