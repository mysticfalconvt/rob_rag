import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import prisma from "@/lib/prisma";
import { checkStorage, isStorageConfigured } from "@/lib/storage";

/** GET /api/library/settings — library settings plus storage health. */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const settings = await prisma.settings.findFirst({
    select: {
      householdAddress: true,
      ocrImageMaxEdge: true,
      ocrAlwaysVision: true,
      visionModel: true,
    },
  });
  let storage: { configured: boolean; ok: boolean; error?: string } = {
    configured: isStorageConfigured(),
    ok: false,
  };
  if (storage.configured) {
    try {
      await checkStorage();
      storage = { ...storage, ok: true };
    } catch (error) {
      storage = {
        ...storage,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  return NextResponse.json({
    householdAddress: settings?.householdAddress ?? null,
    ocrImageMaxEdge: settings?.ocrImageMaxEdge ?? 2000,
    ocrAlwaysVision: settings?.ocrAlwaysVision ?? false,
    visionModel: settings?.visionModel ?? null,
    storage,
  });
}

const schema = z.object({
  householdAddress: z.string().max(500).nullable().optional(),
  ocrImageMaxEdge: z.number().int().min(768).max(4096).optional(),
  ocrAlwaysVision: z.boolean().optional(),
});

/** PATCH /api/library/settings (admin) */
export async function PATCH(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.message);
  const existing = await prisma.settings.findFirst({ select: { id: true } });
  if (!existing) return jsonError("Settings not initialized", 409);
  await prisma.settings.update({
    where: { id: existing.id },
    data: parsed.data,
  });
  return NextResponse.json({ success: true });
}
