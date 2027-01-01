import { type NextRequest, NextResponse } from "next/server";
import { runningInConversation } from "@/lib/agent/activeRuns";
import { requireAuth } from "@/lib/session";

/**
 * GET ?conversationId=…  → { running, runId }
 * Whether an answer is still being written for this conversation, so a page
 * that lost its connection (or was reopened) can wait for it.
 */
export async function GET(req: NextRequest) {
  try {
    const session = await requireAuth(req);
    const id = req.nextUrl.searchParams.get("conversationId");
    if (!id) {
      return NextResponse.json(
        { error: "conversationId required" },
        { status: 400 },
      );
    }
    const runId = runningInConversation(id, session.user.id);
    return NextResponse.json({ running: Boolean(runId), runId });
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}
