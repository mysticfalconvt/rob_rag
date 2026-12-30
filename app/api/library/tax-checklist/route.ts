import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse } from "@/lib/documents/api";
import { defaultTaxYear } from "@/lib/documents/collections";
import { getTaxChecklist } from "@/lib/documents/taxChecklist";

/**
 * GET /api/library/tax-checklist?year=2025
 * Tax forms received for the year, and the ones we had the year before but
 * haven't seen yet (keyed by form kind, sender and people).
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const raw = Number(req.nextUrl.searchParams.get("year"));
  const year =
    Number.isInteger(raw) && raw >= 1990 && raw <= 2200
      ? raw
      : defaultTaxYear();
  return NextResponse.json(await getTaxChecklist(year, auth.user.id));
}
