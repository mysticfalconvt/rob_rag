import { type NextRequest, NextResponse } from "next/server";
import { runHealthChecks } from "@/lib/health";
import { requireAuth } from "@/lib/session";

/** GET /api/health/checks — run the app health checks (same as the scheduled task). */
export async function GET(req: NextRequest) {
  try {
    await requireAuth(req);
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.json({ checks: await runHealthChecks() });
}
