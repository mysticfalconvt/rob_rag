import { type NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuth } from "@/lib/session";

export async function GET(req: NextRequest) {
  try {
    const session = await requireAuth(req);

    // Only the current user's conversations. ?q= searches titles and message
    // text; ?take= pages (the sidebar's "Show more").
    const q = req.nextUrl.searchParams.get("q")?.trim().slice(0, 200) ?? "";
    const take = Math.min(
      Math.max(Number(req.nextUrl.searchParams.get("take")) || 30, 1),
      200,
    );
    const conversations = await prisma.conversation.findMany({
      where: {
        userId: session.user.id,
        ...(q && {
          OR: [
            { title: { contains: q, mode: "insensitive" as const } },
            {
              messages: {
                some: {
                  content: { contains: q, mode: "insensitive" as const },
                },
              },
            },
          ],
        }),
      },
      orderBy: { updatedAt: "desc" },
      take,
      include: {
        _count: {
          select: { messages: true },
        },
      },
    });

    return NextResponse.json(conversations);
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Error fetching conversations:", error);
    return NextResponse.json(
      { error: "Failed to fetch conversations" },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireAuth(req);
    const { title } = await req.json();

    const conversation = await prisma.conversation.create({
      data: {
        title: title || "New Conversation",
        userId: session.user.id,
      },
    });

    return NextResponse.json(conversation);
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Error creating conversation:", error);
    return NextResponse.json(
      { error: "Failed to create conversation" },
      { status: 500 },
    );
  }
}
