import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { vapidKeys } from "@/lib/push";
import { requireAuth } from "@/lib/session";

/** GET → { publicKey, subscribed? } for turning notifications on */
export async function GET(req: NextRequest) {
  try {
    const session = await requireAuth(req);
    const { publicKey } = await vapidKeys();
    const endpoint = req.nextUrl.searchParams.get("endpoint");
    const subscribed = endpoint
      ? Boolean(
          await prisma.pushSubscription.findFirst({
            where: { endpoint, userId: session.user.id },
            select: { id: true },
          }),
        )
      : undefined;
    return NextResponse.json({ publicKey, subscribed });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("[Push] key error:", error);
    return NextResponse.json({ error: "Push unavailable" }, { status: 500 });
  }
}

const subscriptionSchema = z.object({
  endpoint: z.string().url().max(2000),
  keys: z.object({
    p256dh: z.string().min(1).max(500),
    auth: z.string().min(1).max(200),
  }),
});

/** POST a PushSubscription (from pushManager.subscribe) for this device */
export async function POST(req: NextRequest) {
  try {
    const session = await requireAuth(req);
    const parsed = subscriptionSchema.safeParse(
      await req.json().catch(() => null),
    );
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid subscription" },
        { status: 400 },
      );
    }
    const { endpoint, keys } = parsed.data;
    if (!/^https:\/\//i.test(endpoint)) {
      return NextResponse.json(
        { error: "Invalid subscription" },
        { status: 400 },
      );
    }
    const userAgent = req.headers.get("user-agent")?.slice(0, 300) ?? null;
    // An endpoint belongs to one browser profile; re-subscribing (or a
    // different family member signing in on it) moves it to this user
    await prisma.pushSubscription.upsert({
      where: { endpoint },
      update: {
        userId: session.user.id,
        p256dh: keys.p256dh,
        auth: keys.auth,
        userAgent,
      },
      create: {
        userId: session.user.id,
        endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
        userAgent,
      },
    });
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}

/** DELETE { endpoint }: turn notifications off on this device */
export async function DELETE(req: NextRequest) {
  try {
    const session = await requireAuth(req);
    const { endpoint } = (await req.json().catch(() => ({}))) as {
      endpoint?: unknown;
    };
    if (typeof endpoint === "string") {
      await prisma.pushSubscription.deleteMany({
        where: { endpoint, userId: session.user.id },
      });
    }
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
}
