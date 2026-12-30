import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import {
  getUpcomingReminders,
  REMINDER_KINDS,
  type ReminderKind,
  setReminderStatus,
} from "@/lib/documents/reminders";
import { visibleDocumentWhere } from "@/lib/documents/visibility";
import prisma from "@/lib/prisma";

const clampDays = (value: string | null, fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) && value !== null && value !== ""
    ? Math.min(Math.max(Math.round(n), 0), 366)
    : fallback;
};

/**
 * GET /api/library/upcoming?ahead=60&overdue=60
 * Due dates and expirations coming up (and recently passed), sorted by date,
 * minus ones marked done or dismissed.
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const p = req.nextUrl.searchParams;
  const items = await getUpcomingReminders({
    aheadDays: clampDays(p.get("ahead"), 60),
    overdueDays: clampDays(p.get("overdue"), 60),
    viewerUserId: auth.user.id,
  });
  return NextResponse.json({ items });
}

/**
 * POST /api/library/upcoming
 * Body: { documentId, kind: "due" | "expires" | "warranty", date: "YYYY-MM-DD",
 *         status: "done" | "dismissed" | "active" }
 * Done or dismissed stops further reminders for that document's date.
 */
export async function POST(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;

  const body = await req.json().catch(() => null);
  const { documentId, kind, date, status } = body ?? {};
  if (typeof documentId !== "string" || !documentId) {
    return jsonError("documentId is required");
  }
  if (!REMINDER_KINDS.includes(kind as ReminderKind)) {
    return jsonError("kind must be 'due', 'expires' or 'warranty'");
  }
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return jsonError("date must be YYYY-MM-DD");
  }
  if (status !== "done" && status !== "dismissed" && status !== "active") {
    return jsonError("status must be 'done', 'dismissed' or 'active'");
  }
  const exists = await prisma.document.count({
    where: { AND: [{ id: documentId }, visibleDocumentWhere(auth.user.id)] },
  });
  if (!exists) return jsonError("Document not found", 404);

  await setReminderStatus(
    { documentId, kind, date },
    status,
    auth.user?.id ?? null,
  );
  return NextResponse.json({ ok: true });
}
