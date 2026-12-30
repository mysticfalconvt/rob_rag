import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { validateTranscriptionUrl } from "@/lib/documents/transcribe";
import prisma from "@/lib/prisma";

/**
 * GET /api/library/capture — capture options (voice notes, Matrix import).
 * Everyone learns whether voice notes are available; admins also get the
 * settings themselves.
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const settings = await prisma.settings.findFirst({
    select: {
      matrixDocumentImport: true,
      transcriptionBaseUrl: true,
      transcriptionModel: true,
    },
  });
  const voiceNotes = Boolean(settings?.transcriptionBaseUrl?.trim());
  if (auth.user.role !== "admin") return NextResponse.json({ voiceNotes });
  return NextResponse.json({
    voiceNotes,
    matrixDocumentImport: settings?.matrixDocumentImport ?? true,
    transcriptionBaseUrl: settings?.transcriptionBaseUrl ?? null,
    transcriptionModel: settings?.transcriptionModel ?? null,
  });
}

const schema = z.object({
  matrixDocumentImport: z.boolean().optional(),
  transcriptionBaseUrl: z.string().max(500).nullable().optional(),
  transcriptionModel: z.string().max(200).nullable().optional(),
});

/** PATCH /api/library/capture (admin) */
export async function PATCH(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.message);
  const data = { ...parsed.data };
  if (data.transcriptionBaseUrl !== undefined) {
    data.transcriptionBaseUrl = data.transcriptionBaseUrl?.trim() || null;
    if (data.transcriptionBaseUrl) {
      const problem = validateTranscriptionUrl(data.transcriptionBaseUrl);
      if (problem) return jsonError(problem);
    }
  }
  if (data.transcriptionModel !== undefined) {
    data.transcriptionModel = data.transcriptionModel?.trim() || null;
  }
  const existing = await prisma.settings.findFirst({ select: { id: true } });
  if (!existing) return jsonError("Settings not initialized", 409);
  await prisma.settings.update({ where: { id: existing.id }, data });
  return NextResponse.json({ success: true });
}
