import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logActivity } from "@/lib/activity";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { EMAIL_IMPORT_JOB } from "@/lib/documents/emailImport";
import { enqueueJob } from "@/lib/jobs/queue";
import prisma from "@/lib/prisma";
import { isStorageConfigured } from "@/lib/storage";

/**
 * GET /api/library/email-import — email accounts with their library import
 * ("email in") settings, last results and recently handled messages (admin).
 */
export async function GET(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;
  const accounts = await prisma.emailAccount.findMany({
    orderBy: [{ email: "asc" }],
    select: {
      id: true,
      provider: true,
      email: true,
      label: true,
      enabled: true,
      libraryImportEnabled: true,
      libraryImportFolder: true,
      libraryImportAlias: true,
      libraryImportBody: true,
      libraryImportMark: true,
      libraryImportMarkFolder: true,
      libraryImportLastRun: true,
      libraryImportLastResult: true,
      user: { select: { name: true } },
      importRecords: {
        orderBy: { updatedAt: "desc" },
        take: 10,
        select: {
          id: true,
          subject: true,
          sender: true,
          status: true,
          error: true,
          documentIds: true,
          updatedAt: true,
        },
      },
    },
  });
  const job = await prisma.job.findFirst({
    where: { type: EMAIL_IMPORT_JOB },
    orderBy: { createdAt: "desc" },
    select: { status: true, createdAt: true, lastError: true },
  });
  return NextResponse.json({ accounts, lastJob: job });
}

const patchSchema = z.object({
  accountId: z.string().min(1),
  libraryImportEnabled: z.boolean().optional(),
  libraryImportFolder: z.string().max(200).nullable().optional(),
  libraryImportAlias: z.string().max(320).nullable().optional(),
  libraryImportBody: z.boolean().optional(),
  libraryImportMark: z.boolean().optional(),
  libraryImportMarkFolder: z.string().max(200).nullable().optional(),
});

/** PATCH /api/library/email-import — update one account's import settings. */
export async function PATCH(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.message);
  const { accountId, ...data } = parsed.data;
  for (const key of [
    "libraryImportFolder",
    "libraryImportAlias",
    "libraryImportMarkFolder",
  ] as const) {
    if (data[key] !== undefined) data[key] = data[key]?.trim() || null;
  }
  const account = await prisma.emailAccount.findUnique({
    where: { id: accountId },
  });
  if (!account) return jsonError("Email account not found", 404);
  const next = { ...account, ...data };
  if (
    next.libraryImportEnabled &&
    !next.libraryImportFolder &&
    !next.libraryImportAlias
  ) {
    return jsonError("Set a label/folder or a plus-address to import from");
  }
  if (next.libraryImportMark && !next.libraryImportMarkFolder) {
    return jsonError("Name the label/folder processed messages go to");
  }
  await prisma.emailAccount.update({ where: { id: accountId }, data });
  await logActivity({
    userId: auth.user.id,
    action: "settings.update",
    targetType: "settings",
    targetId: accountId,
    summary: `Changed email import settings of ${account.email ?? "an account"} (${Object.keys(data).join(", ")})`,
    metadata: { keys: Object.keys(data) },
    req,
  });
  return NextResponse.json({ success: true });
}

/** POST /api/library/email-import — "Check email now" (optionally one account). */
export async function POST(req: NextRequest) {
  const auth = await authOrResponse(req, { admin: true });
  if (auth instanceof NextResponse) return auth;
  if (!isStorageConfigured()) {
    return jsonError("Document storage (S3) is not configured", 503);
  }
  const body = await req.json().catch(() => ({}));
  const accountId =
    typeof body?.accountId === "string" ? body.accountId : undefined;
  const job = await enqueueJob(
    EMAIL_IMPORT_JOB,
    accountId ? { accountId } : {},
    {
      dedupeKey: accountId
        ? `${EMAIL_IMPORT_JOB}:${accountId}`
        : EMAIL_IMPORT_JOB,
      maxAttempts: 1,
      interactive: true,
    },
  );
  await logActivity({
    userId: auth.user.id,
    action: "import.email",
    targetType: "import",
    targetId: accountId ?? null,
    summary: "Started an email import check",
    req,
  });
  return NextResponse.json({ jobId: job.id });
}
