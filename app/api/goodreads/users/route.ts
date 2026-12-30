import { NextRequest, NextResponse } from "next/server";
import { autoLinkGoodreadsUsers } from "@/lib/people";
import { adminOnlyResponse, requireAdmin, requireAuth } from "@/lib/session";
import prisma from "@/lib/prisma";

export async function GET(req: NextRequest) {
  try {
    await requireAuth(req);
    const users = await prisma.goodreadsUser.findMany({
      include: {
        goodreadsSources: true,
        _count: {
          select: { goodreadsBooks: true },
        },
      },
    });

    return NextResponse.json(users);
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Error fetching users:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    // Admin only
    const denied = await adminOnlyResponse(req);
    if (denied) return denied;
    const { name, email } = await req.json();

    if (!name) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }

    const user = await prisma.goodreadsUser.create({
      data: { name, email },
    });
    // Link to the household person with the same name, if there is one
    await autoLinkGoodreadsUsers().catch(() => 0);

    return NextResponse.json(user);
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Error creating user:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}

/**
 * PATCH /api/goodreads/users — { id, personId } links a reader to a household
 * person (null unlinks). Admin only: it decides whose shelves are "mine".
 */
export async function PATCH(req: NextRequest) {
  try {
    await requireAdmin(req);
  } catch (error) {
    const forbidden =
      error instanceof Error && error.message.startsWith("Forbidden");
    return NextResponse.json(
      { error: forbidden ? "Forbidden" : "Unauthorized" },
      { status: forbidden ? 403 : 401 },
    );
  }
  const body = await req.json().catch(() => null);
  const id = typeof body?.id === "string" ? body.id : null;
  const personId =
    typeof body?.personId === "string" && body.personId ? body.personId : null;
  if (!id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }
  try {
    if (personId) {
      const other = await prisma.goodreadsUser.findFirst({
        where: { personId, id: { not: id } },
        select: { name: true },
      });
      if (other) {
        return NextResponse.json(
          { error: `That person is already linked to ${other.name}` },
          { status: 409 },
        );
      }
    }
    const user = await prisma.goodreadsUser.update({
      where: { id },
      data: { personId },
    });
    return NextResponse.json(user);
  } catch (error) {
    console.error("Error linking Goodreads reader:", error);
    return NextResponse.json(
      { error: "Could not link that reader" },
      { status: 400 },
    );
  }
}
