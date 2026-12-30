import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse } from "@/lib/documents/api";
import { getBillStats } from "@/lib/documents/bills";

/**
 * GET /api/library/bills?months=24
 * Bills, invoices and statements per sender: monthly totals, recurring
 * senders, anomalies (amount >30% above the trailing median of the last 6
 * bills, or a usual monthly bill missing this month) and unpaid bills.
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const months = Number(req.nextUrl.searchParams.get("months"));
  const stats = await getBillStats({
    windowMonths:
      Number.isInteger(months) && months >= 3 && months <= 60 ? months : 24,
  }, undefined, auth.user.id);
  return NextResponse.json(stats);
}
