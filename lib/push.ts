import webpush from "web-push";
import prisma from "@/lib/prisma";

/**
 * Web Push ("answer ready" notifications to installed apps and browsers).
 * The VAPID key pair is created on first use and kept in the database, so
 * there's nothing to configure. Payloads are end-to-end encrypted to the
 * device by the Web Push standard; keep them short and free of personal
 * details anyway.
 */
let keys: Promise<{ publicKey: string; privateKey: string }> | null = null;

async function loadKeys() {
  const rows = await prisma.appSecret.findMany({
    where: { key: { in: ["vapidPublicKey", "vapidPrivateKey"] } },
  });
  const pub = rows.find((r) => r.key === "vapidPublicKey")?.value;
  const priv = rows.find((r) => r.key === "vapidPrivateKey")?.value;
  if (pub && priv) return { publicKey: pub, privateKey: priv };
  const fresh = webpush.generateVAPIDKeys();
  // Two instances racing: whichever wrote first wins, both read it back
  await prisma.appSecret.createMany({
    data: [
      { key: "vapidPublicKey", value: fresh.publicKey },
      { key: "vapidPrivateKey", value: fresh.privateKey },
    ],
    skipDuplicates: true,
  });
  const again = await prisma.appSecret.findMany({
    where: { key: { in: ["vapidPublicKey", "vapidPrivateKey"] } },
  });
  return {
    publicKey:
      again.find((r) => r.key === "vapidPublicKey")?.value ?? fresh.publicKey,
    privateKey:
      again.find((r) => r.key === "vapidPrivateKey")?.value ?? fresh.privateKey,
  };
}

export function vapidKeys() {
  keys ??= loadKeys().catch((error) => {
    keys = null;
    throw error;
  });
  return keys;
}

export interface PushPayload {
  title: string;
  body: string;
  /** Page to open when the notification is tapped */
  url: string;
  /** Same tag replaces an earlier notification instead of stacking */
  tag?: string;
  /** Show even when a RobRAG window is in view (tests) */
  always?: boolean;
}

/** Send to every device the user turned notifications on for. */
export async function sendPushToUser(
  userId: string,
  payload: PushPayload,
): Promise<number> {
  const subs = await prisma.pushSubscription.findMany({ where: { userId } });
  if (subs.length === 0) return 0;
  const { publicKey, privateKey } = await vapidKeys();
  const subject = process.env.APP_URL || "https://localhost";
  let sent = 0;
  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          JSON.stringify(payload),
          {
            vapidDetails: {
              subject: subject.startsWith("http")
                ? subject
                : `mailto:${subject}`,
              publicKey,
              privateKey,
            },
            TTL: 60 * 60,
            urgency: "normal",
          },
        );
        sent++;
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          // The browser dropped this subscription (app uninstalled, reset)
          await prisma.pushSubscription
            .delete({ where: { id: sub.id } })
            .catch(() => {});
        } else {
          console.error("[Push] send failed:", status ?? error);
        }
      }
    }),
  );
  return sent;
}
