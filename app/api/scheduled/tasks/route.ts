import { type NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/session";
import { logActivity } from "@/lib/activity";
import prisma from "@/lib/prisma";
import { CronExpressionParser } from "cron-parser";
import { config as appConfig } from "@/lib/config";
import { ensureDefaultScheduledTasks } from "@/lib/defaultTasks";

/** Task types that only need a room (no query) */
const ROOM_ONLY_TYPES = ["health_check", "document_reminders", "weekly_digest"];

/**
 * GET /api/scheduled/tasks
 * List all scheduled tasks with optional filters
 */
export async function GET(req: NextRequest) {
  try {
    const session = await requireAuth(req);

    // Require admin role
    const user = await prisma.authUser.findUnique({
      where: { id: session.user.id },
      select: { role: true },
    });

    if (user?.role !== "admin") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    // Defaults show up here even before the background scheduler has run
    await ensureDefaultScheduledTasks();

    const { searchParams } = new URL(req.url);
    const type = searchParams.get("type"); // "matrix_reminder" or "health_check"
    const enabled = searchParams.get("enabled"); // "true" or "false"

    const where: any = {};
    if (type) where.type = type;
    if (enabled !== null) where.enabled = enabled === "true";

    const tasks = await prisma.scheduledTask.findMany({
      where,
      orderBy: [{ enabled: "desc" }, { nextRun: "asc" }],
      include: {
        executions: {
          take: 1,
          orderBy: { startedAt: "desc" },
        },
      },
    });

    return NextResponse.json({ tasks });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    console.error("[Scheduled Tasks API] Error:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}

/**
 * POST /api/scheduled/tasks
 * Create a new scheduled task
 */
export async function POST(req: NextRequest) {
  try {
    const session = await requireAuth(req);

    // Require admin role
    const user = await prisma.authUser.findUnique({
      where: { id: session.user.id },
      select: { role: true },
    });

    if (user?.role !== "admin") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const body = await req.json();
    const {
      type,
      name,
      schedule,
      enabled = true,
      query,
      matrixRoomId,
      syncSource,
      oneTime,
    } = body;

    // Validate required fields
    if (!type || !name || !schedule) {
      return NextResponse.json(
        { error: "Missing required fields: type, name, schedule" },
        { status: 400 },
      );
    }

    // Validate type
    if (type !== "matrix_reminder" && !ROOM_ONLY_TYPES.includes(type)) {
      return NextResponse.json(
        {
          error: `Invalid type. Must be one of: matrix_reminder, ${ROOM_ONLY_TYPES.join(", ")}`,
        },
        { status: 400 },
      );
    }

    if (ROOM_ONLY_TYPES.includes(type) && !matrixRoomId) {
      return NextResponse.json(
        { error: "This task type requires a 'matrixRoomId' to message" },
        { status: 400 },
      );
    }

    // Validate required fields for matrix reminders
    if (type === "matrix_reminder" && (!query || !matrixRoomId)) {
      return NextResponse.json(
        {
          error: "Matrix reminders require 'query' and 'matrixRoomId' fields",
        },
        { status: 400 },
      );
    }

    // Validate cron expression
    let nextRun: Date;
    try {
      const interval = CronExpressionParser.parse(schedule, { tz: appConfig.USER_TIMEZONE });
      nextRun = interval.next().toDate();
    } catch (error) {
      return NextResponse.json(
        {
          error: "Invalid cron expression",
          details: error instanceof Error ? error.message : "Unknown error",
        },
        { status: 400 },
      );
    }

    // Create task
    const task = await prisma.scheduledTask.create({
      data: {
        type,
        name,
        schedule,
        enabled,
        query: query || null,
        matrixRoomId,
        nextRun,
        oneTime: typeof oneTime === "boolean" ? oneTime : null,
        createdByUserId: session.user.id,
      },
    });

    await logActivity({
      userId: session.user.id,
      action: "task.create",
      targetType: "task",
      targetId: task.id,
      summary: `Created scheduled task "${task.name}" (${task.type}, ${task.schedule})`,
      req,
    });

    return NextResponse.json({ task }, { status: 201 });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    console.error("[Scheduled Tasks API] Error creating task:", error);
    return NextResponse.json(
      {
        error: "Internal Server Error",
        details: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 },
    );
  }
}
