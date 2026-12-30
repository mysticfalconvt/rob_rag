import type { Prisma } from "@prisma/client";
import { type NextRequest, NextResponse } from "next/server";
import { ACTIVITY_ACTIONS } from "@/lib/activity";
import { authOrResponse } from "@/lib/documents/api";
import prisma from "@/lib/prisma";

/**
 * GET /api/admin/activity-log (admin): the activity log, newest first.
 * Query: user (AuthUser id, or "system" for background jobs), action (exact,
 * or a prefix ending in "." such as "document."), from, to (YYYY-MM-DD),
 * q (text in the summary), page, limit.
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;

  const p = req.nextUrl.searchParams;
  const limit = Math.min(Math.max(Number(p.get("limit")) || 50, 1), 200);
  const page = Math.max(Number(p.get("page")) || 1, 1);
  const where: Prisma.AuditLogWhereInput = {};

  const user = p.get("user");
  if (user === "system") where.userId = null;
  else if (user) where.userId = user;
  const action = p.get("action");
  if (action) {
    where.action = action.endsWith(".") ? { startsWith: action } : action;
  }
  const from = p.get("from");
  const to = p.get("to");
  if (from || to) {
    where.at = {
      ...(from && /^\d{4}-\d{2}-\d{2}$/.test(from)
        ? { gte: new Date(`${from}T00:00:00Z`) }
        : {}),
      // Inclusive: up to the end of that day
      ...(to && /^\d{4}-\d{2}-\d{2}$/.test(to)
        ? { lt: new Date(new Date(`${to}T00:00:00Z`).getTime() + 86_400_000) }
        : {}),
    };
  }
  const q = p.get("q")?.trim();
  if (q) where.summary = { contains: q, mode: "insensitive" };

  const [total, rows, users] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      orderBy: { at: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.authUser.findMany({
      where: { role: { not: "matrix" } },
      select: { id: true, name: true, email: true },
      orderBy: { name: "asc" },
    }),
  ]);
  const names = new Map(users.map((u) => [u.id, u.name || u.email]));

  return NextResponse.json({
    total,
    page,
    limit,
    entries: rows.map((r) => ({
      ...r,
      userName: r.userId ? (names.get(r.userId) ?? "Removed account") : null,
    })),
    users,
    actions: ACTIVITY_ACTIONS,
  });
}
