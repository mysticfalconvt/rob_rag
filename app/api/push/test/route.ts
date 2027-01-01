import { type NextRequest, NextResponse } from "next/server";
import { sendPushToUser } from "@/lib/push";
import { requireAuth } from "@/lib/session";

/** POST: send a test notification to the signed-in user's devices */
export async function POST(req: NextRequest) {
  try {
    const session = await requireAuth(req);
    const sent = await sendPushToUser(session.user.id, {
      title: "Notifications are on",
      body: "RobRAG will let you know when a long answer is ready.",
      url: "/",
      tag: "test",
      // Shown even with the app open, so the test is visible
      always: true,
    });
    return NextResponse.json({ sent });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("[Push] test failed:", error);
    return NextResponse.json({ error: "Push failed" }, { status: 500 });
  }
}
