import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  addMemory,
  deleteMemory,
  listMemories,
  MAX_MEMORY_CHARS,
  updateMemory,
} from "@/lib/memory/store";
import prisma from "@/lib/prisma";
import { requireAuth } from "@/lib/session";

/**
 * The signed-in person's memories (what the assistant remembers about them).
 *
 * GET    ?scope=mine|all  list (all: admins, everyone's, with owners)
 * POST   { content, category? }        add one
 * PATCH  { id, content?, category? }   edit one
 * DELETE ?id=                          delete one
 * PUT    { useAllMemories }            admins: use everyone's memories in
 *                                      their own chats
 *
 * People manage their own memories; admins can also manage everyone's.
 */

function errorResponse(error: unknown) {
  if (error instanceof Error && error.message === "Unauthorized") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  console.error("[api/assistant/memory] error:", error);
  return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
}

async function whoAmI(req: NextRequest) {
  const session = await requireAuth(req);
  const isAdmin = session.user.role === "admin";
  /** Whose memories this person may change */
  const editable = async () =>
    isAdmin
      ? (await prisma.authUser.findMany({ select: { id: true } })).map(
          (u) => u.id,
        )
      : [session.user.id];
  return { userId: session.user.id, isAdmin, editable };
}

export async function GET(req: NextRequest) {
  try {
    const me = await whoAmI(req);
    const all = new URL(req.url).searchParams.get("scope") === "all";
    const users = await prisma.authUser.findMany({
      where: all && me.isAdmin ? {} : { id: me.userId },
      select: { id: true, name: true, userName: true, useAllMemories: true },
    });
    const names = new Map(users.map((u) => [u.id, u.userName || u.name]));
    const rows = await listMemories(users.map((u) => u.id));
    return NextResponse.json({
      memories: rows.map((m) => ({
        id: m.id,
        content: m.content,
        category: m.category,
        source: m.source,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
        owner: { id: m.userId, name: names.get(m.userId) ?? "Unknown" },
        mine: m.userId === me.userId,
      })),
      isAdmin: me.isAdmin,
      useAllMemories:
        users.find((u) => u.id === me.userId)?.useAllMemories ?? false,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

const addSchema = z.object({
  content: z.string().min(3).max(MAX_MEMORY_CHARS).optional(),
  // Older save card: { name, body }
  body: z.string().optional(),
  category: z.string().nullable().optional(),
});

export async function POST(req: NextRequest) {
  try {
    const me = await whoAmI(req);
    const parsed = addSchema.safeParse(await req.json().catch(() => null));
    const content = parsed.success
      ? (parsed.data.content ?? parsed.data.body ?? "").trim()
      : "";
    if (content.length < 3) {
      return NextResponse.json(
        { error: "Write what to remember (a short sentence)" },
        { status: 400 },
      );
    }
    const row = await addMemory({
      userId: me.userId,
      content,
      category: parsed.success ? parsed.data.category : null,
      source: "manual",
    });
    return NextResponse.json(row);
  } catch (error) {
    return errorResponse(error);
  }
}

const patchSchema = z.object({
  id: z.string(),
  content: z.string().min(3).max(MAX_MEMORY_CHARS).optional(),
  category: z.string().nullable().optional(),
});

export async function PATCH(req: NextRequest) {
  try {
    const me = await whoAmI(req);
    const parsed = patchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid memory" }, { status: 400 });
    }
    const row = await updateMemory(parsed.data.id, await me.editable(), {
      content: parsed.data.content,
      category: parsed.data.category,
    });
    if (!row) {
      return NextResponse.json({ error: "Memory not found" }, { status: 404 });
    }
    return NextResponse.json(row);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const me = await whoAmI(req);
    const id = new URL(req.url).searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "Missing id" }, { status: 400 });
    }
    const deleted = await deleteMemory(id, await me.editable());
    return NextResponse.json({ deleted });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(req: NextRequest) {
  try {
    const me = await whoAmI(req);
    if (!me.isAdmin) {
      return NextResponse.json(
        { error: "Only admins can use everyone's memories" },
        { status: 403 },
      );
    }
    const body = await req.json().catch(() => null);
    if (typeof body?.useAllMemories !== "boolean") {
      return NextResponse.json(
        { error: "Expected { useAllMemories }" },
        { status: 400 },
      );
    }
    await prisma.authUser.update({
      where: { id: me.userId },
      data: { useAllMemories: body.useAllMemories },
    });
    return NextResponse.json({ useAllMemories: body.useAllMemories });
  } catch (error) {
    return errorResponse(error);
  }
}
