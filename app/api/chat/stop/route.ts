import { type NextRequest, NextResponse } from "next/server";
import { stopRun } from "@/lib/agent/activeRuns";
import { requireAuth } from "@/lib/session";

/** POST { runId }: stop an answer in progress (the "Stop" button). */
export async function POST(req: NextRequest) {
  try {
    const session = await requireAuth(req);
    const { runId } = (await req.json().catch(() => ({}))) as {
      runId?: unknown;
    };
    if (typeof runId !== "string") {
      return NextResponse.json({ error: "runId required" }, { status: 400 });
    }
    return NextResponse.json({ stopped: stopRun(runId, session.user.id) });
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}
