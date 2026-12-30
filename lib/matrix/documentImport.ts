import type { MatrixClient, MatrixEvent } from "matrix-js-sdk";
import { imagesToPdf } from "../documents/api";
import { enhanceDocumentPhoto } from "../documents/enhance";
import { readCapturedAt } from "../documents/extract";
import { detectAudioType, detectFileType } from "../documents/fileTypes";
import { ingestDocument, UnsupportedFileError } from "../documents/ingest";
import {
  ingestVoiceNote,
  TranscriptionNotConfiguredError,
} from "../documents/voice";
import prisma from "../prisma";
import { matrixClient } from "./client";
import { sendFormattedMessage } from "./sender";

/**
 * Photos and files sent to the Matrix bot go to the document library.
 *
 * Only senders mapped to a real app user are accepted: an active AuthUser
 * linked by matrixUserId (not an auto-provisioned "matrix" identity), or a
 * sender listed in matrixAllowedUsers (filed as the admin, the same mapping
 * the chat uses). Everyone else is ignored without a reply.
 *
 * Photos are cleaned up like camera uploads (enhance.ts). A photo captioned
 * "pages" or "#combine" starts a batch: photos the same person sends in the
 * same room within two minutes of the last one become one PDF.
 */

export const MATRIX_IMPORT_MSGTYPES = new Set(["m.image", "m.file", "m.audio"]);
const MAX_BYTES = 100 * 1024 * 1024;
const BATCH_WINDOW_MS = 2 * 60_000;
const BATCH_MAX_PAGES = 40;
const RATE_WINDOW_MS = 10 * 60_000;
const RATE_MAX = 30;
const COMBINE_RE = /(^|\s)(#combine|#pages|pages|combine)(\s|$|[.!])/i;
const SAVE_RE = /(^|\s)#(save|file|doc|combine|pages)\b/i;

// biome-ignore lint/suspicious/noExplicitAny: Matrix event content is untyped JSON
type EventContent = Record<string, any>;

export interface MatrixMediaEvent {
  roomId: string;
  eventId: string;
  sender: string;
  content: EventContent;
  /** Thread root to reply in, if any. */
  threadRootId?: string;
}

export interface MatrixImportDeps {
  client: Pick<
    MatrixClient,
    "mxcUrlToHttp" | "getAccessToken" | "getUserId" | "getHomeserverUrl"
  >;
  send: (roomId: string, text: string, threadRootId?: string) => Promise<void>;
  fetchImpl?: typeof fetch;
  ingest?: typeof ingestDocument;
  ingestVoice?: typeof ingestVoiceNote;
  enhance?: typeof enhanceDocumentPhoto;
  /** Post again when processing finishes (default true). */
  followUp?: boolean;
  batchWindowMs?: number;
}

export type MatrixImportOutcome =
  | { status: "ignored"; reason: string }
  | { status: "imported"; documentId: string; duplicate: boolean }
  | { status: "batched"; pages: number }
  | { status: "error"; message: string };

interface Batch {
  roomId: string;
  sender: string;
  userId: string;
  firstEventId: string;
  threadRootId?: string;
  pages: Buffer[];
  capturedAt: Date | null;
  timer: NodeJS.Timeout | null;
  deps: MatrixImportDeps;
}

const g = globalThis as unknown as {
  __robragMatrixBatches?: Map<string, Batch>;
  __robragMatrixImportSeen?: Set<string>;
  __robragMatrixImportRate?: Map<string, number[]>;
};
const batches: Map<string, Batch> = g.__robragMatrixBatches ?? new Map();
g.__robragMatrixBatches = batches;
const seen: Set<string> = g.__robragMatrixImportSeen ?? new Set();
g.__robragMatrixImportSeen = seen;
const rate: Map<string, number[]> = g.__robragMatrixImportRate ?? new Map();
g.__robragMatrixImportRate = rate;

export function isMatrixMediaMessage(content: EventContent): boolean {
  return MATRIX_IMPORT_MSGTYPES.has(content?.msgtype);
}

/** The app user a Matrix sender files documents as, or null (ignore). */
export async function resolveImportUser(
  sender: string,
): Promise<string | null> {
  const linked = await prisma.authUser.findUnique({
    where: { matrixUserId: sender },
    select: { id: true, role: true, isActive: true },
  });
  // Auto-provisioned chat identities (role "matrix") are not household users
  if (linked && linked.role !== "matrix" && linked.isActive) return linked.id;

  const settings = await prisma.settings.findFirst({
    select: { matrixAllowedUsers: true },
  });
  let allowed: unknown = [];
  try {
    allowed = JSON.parse(settings?.matrixAllowedUsers || "[]");
  } catch {
    allowed = [];
  }
  if (Array.isArray(allowed) && allowed.includes(sender)) {
    const admin = await prisma.authUser.findFirst({
      where: { role: "admin", isActive: true },
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
    return admin?.id ?? null;
  }
  return null;
}

/** Caption text, when the client sent one (MSC2530: body differs from filename). */
export function captionOf(content: EventContent): string | null {
  const body = typeof content.body === "string" ? content.body.trim() : "";
  const filename =
    typeof content.filename === "string" ? content.filename.trim() : "";
  if (filename && body && body !== filename) return body;
  return null;
}

export function wantsCombine(content: EventContent): boolean {
  const caption = captionOf(content);
  return Boolean(caption && COMBINE_RE.test(caption));
}

function docLink(id: string): string {
  const base = process.env.APP_URL?.replace(/\/+$/, "");
  return base ? `${base}/documents/${id}` : `/documents/${id}`;
}

function rateLimited(sender: string): boolean {
  const now = Date.now();
  const list = (rate.get(sender) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (list.length >= RATE_MAX) {
    rate.set(sender, list);
    return true;
  }
  list.push(now);
  rate.set(sender, list);
  return false;
}

/** Download an mxc:// URI with the bot's credentials (authenticated media). */
export async function downloadMatrixMedia(
  mxc: string,
  deps: Pick<MatrixImportDeps, "client" | "fetchImpl">,
): Promise<Buffer> {
  const doFetch = deps.fetchImpl ?? fetch;
  const token = deps.client.getAccessToken();
  const attempts = [
    // Authenticated media (Matrix 1.11+), then the legacy endpoint
    deps.client.mxcUrlToHttp(
      mxc,
      undefined,
      undefined,
      undefined,
      false,
      true,
      true,
    ),
    deps.client.mxcUrlToHttp(
      mxc,
      undefined,
      undefined,
      undefined,
      false,
      true,
      false,
    ),
  ].filter((u): u is string => Boolean(u));
  if (attempts.length === 0) throw new Error("Not a valid mxc:// URL");
  // Only ever talk to the configured homeserver
  const homeserver = new URL(deps.client.getHomeserverUrl()).origin;
  let lastError: Error | null = null;
  for (const url of attempts) {
    if (new URL(url).origin !== homeserver) continue;
    const res = await doFetch(url, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      lastError = new Error(`Media download failed (${res.status})`);
      continue;
    }
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_BYTES) {
      throw new Error("File is larger than 100 MB");
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > MAX_BYTES)
      throw new Error("File is larger than 100 MB");
    return buffer;
  }
  throw lastError ?? new Error("Media download failed");
}

async function maybeEnhance(
  buffer: Buffer,
  deps: MatrixImportDeps,
): Promise<{ buffer: Buffer; capturedAt: Date | null; enhanced: boolean }> {
  const capturedAt = (await readCapturedAt(buffer).catch(() => null)) ?? null;
  try {
    const r = await (deps.enhance ?? enhanceDocumentPhoto)(buffer);
    if (r.enhanced) return { buffer: r.buffer, capturedAt, enhanced: true };
  } catch (error) {
    console.warn("[Matrix] Photo enhancement failed:", error);
  }
  return { buffer, capturedAt, enhanced: false };
}

/** Post a second message once the document has been processed. */
function followUpWhenProcessed(
  documentId: string,
  roomId: string,
  threadRootId: string | undefined,
  deps: MatrixImportDeps,
) {
  if (deps.followUp === false) return;
  const started = Date.now();
  const tick = async () => {
    try {
      const doc = await prisma.document.findUnique({
        where: { id: documentId },
        select: {
          status: true,
          title: true,
          statusMessage: true,
          documentDate: true,
          documentType: { select: { name: true } },
          correspondent: { select: { name: true } },
        },
      });
      if (!doc) return;
      if (doc.status === "ready") {
        const details = [
          doc.documentType?.name,
          doc.correspondent?.name ? `from ${doc.correspondent.name}` : null,
          doc.documentDate?.toISOString().slice(0, 10),
        ]
          .filter(Boolean)
          .join(" · ");
        await deps.send(
          roomId,
          `✅ Filed: [${doc.title}](${docLink(documentId)})${details ? ` (${details})` : ""}`,
          threadRootId,
        );
        return;
      }
      if (doc.status === "error") {
        await deps.send(
          roomId,
          `⚠️ Couldn't process [${doc.title}](${docLink(documentId)}): ${doc.statusMessage ?? "unknown error"}`,
          threadRootId,
        );
        return;
      }
    } catch (error) {
      console.warn("[Matrix] Follow-up check failed:", error);
    }
    if (Date.now() - started < 30 * 60_000) {
      setTimeout(tick, 15_000).unref?.();
    }
  };
  setTimeout(tick, 15_000).unref?.();
}

async function confirm(
  deps: MatrixImportDeps,
  ev: Pick<MatrixMediaEvent, "roomId" | "threadRootId">,
  doc: { id: string; title: string },
  duplicate: boolean,
  extra = "",
) {
  await deps.send(
    ev.roomId,
    duplicate
      ? `📄 Already in the library: [${doc.title}](${docLink(doc.id)})`
      : `📥 Added to the library${extra}: [${doc.title}](${docLink(doc.id)}). I'll file and tag it now.`,
    ev.threadRootId,
  );
  if (!duplicate)
    followUpWhenProcessed(doc.id, ev.roomId, ev.threadRootId, deps);
}

async function flushBatch(key: string): Promise<MatrixImportOutcome> {
  const batch = batches.get(key);
  if (!batch) return { status: "ignored", reason: "no batch" };
  batches.delete(key);
  if (batch.timer) clearTimeout(batch.timer);
  const { deps } = batch;
  try {
    const pdf = await imagesToPdf(batch.pages);
    const when = batch.capturedAt ?? new Date();
    const stamp = when.toISOString().slice(0, 16).replace("T", " ");
    const { document, duplicate } = await (deps.ingest ?? ingestDocument)({
      buffer: pdf,
      filename: `Scan ${stamp}.pdf`,
      source: "matrix",
      sourceRef: `matrix:${batch.roomId}:${batch.firstEventId}`,
      capturedAt: when,
      uploadedById: batch.userId,
      forceOcr: true,
    });
    await confirm(
      deps,
      batch,
      document,
      duplicate,
      ` as one PDF (${batch.pages.length} page${batch.pages.length === 1 ? "" : "s"})`,
    );
    return { status: "imported", documentId: document.id, duplicate };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[Matrix] Combining photos failed:", error);
    await deps
      .send(
        batch.roomId,
        `❌ Couldn't combine the photos: ${message}`,
        batch.threadRootId,
      )
      .catch(() => {});
    return { status: "error", message };
  }
}

/** Flush every pending photo batch now (tests, shutdown). */
export async function flushMatrixBatches(): Promise<MatrixImportOutcome[]> {
  const keys = [...batches.keys()];
  const out: MatrixImportOutcome[] = [];
  for (const key of keys) out.push(await flushBatch(key));
  return out;
}

function scheduleFlush(key: string, batch: Batch) {
  if (batch.timer) clearTimeout(batch.timer);
  batch.timer = setTimeout(() => {
    flushBatch(key).catch((error) =>
      console.error("[Matrix] Batch flush failed:", error),
    );
  }, batch.deps.batchWindowMs ?? BATCH_WINDOW_MS);
  batch.timer.unref?.();
}

/**
 * Handle an m.image / m.file / m.audio event. Returns what happened (tests).
 */
export async function importMatrixMedia(
  ev: MatrixMediaEvent,
  deps: MatrixImportDeps,
): Promise<MatrixImportOutcome> {
  const { content } = ev;
  if (!isMatrixMediaMessage(content)) {
    return { status: "ignored", reason: "not a media message" };
  }
  if (ev.sender === deps.client.getUserId()) {
    return { status: "ignored", reason: "own message" };
  }
  if (seen.has(ev.eventId)) return { status: "ignored", reason: "seen" };
  seen.add(ev.eventId);
  if (seen.size > 2000) {
    for (const id of [...seen].slice(0, 1000)) seen.delete(id);
  }

  const settings = await prisma.settings.findFirst({
    select: { matrixDocumentImport: true },
  });
  if (settings && settings.matrixDocumentImport === false) {
    return { status: "ignored", reason: "disabled" };
  }
  const room = await prisma.matrixRoom.findUnique({
    where: { roomId: ev.roomId },
    select: { enabled: true, mentionsOnly: true },
  });
  if (!room?.enabled) return { status: "ignored", reason: "room not enabled" };

  const userId = await resolveImportUser(ev.sender);
  if (!userId) return { status: "ignored", reason: "unmapped sender" };

  const caption = captionOf(content);
  const key = `${ev.roomId}|${ev.sender}`;
  const batch = batches.get(key);
  // Mention-only rooms: only files explicitly meant for the library
  if (
    room.mentionsOnly &&
    !batch &&
    !(caption && (SAVE_RE.test(caption) || COMBINE_RE.test(caption)))
  ) {
    return { status: "ignored", reason: "mentions-only room" };
  }

  const sourceRef = `matrix:${ev.roomId}:${ev.eventId}`;
  const already = await prisma.document.findFirst({
    where: { source: "matrix", sourceRef },
    select: { id: true, title: true },
  });
  if (already) {
    return { status: "imported", documentId: already.id, duplicate: true };
  }

  if (rateLimited(ev.sender)) {
    await deps.send(
      ev.roomId,
      "⚠️ That's a lot of files at once. Please wait a few minutes, or upload them on the Documents page.",
      ev.threadRootId,
    );
    return { status: "ignored", reason: "rate limited" };
  }

  if (typeof content.url !== "string" || !content.url.startsWith("mxc://")) {
    await deps.send(
      ev.roomId,
      content.file
        ? "⚠️ I can't read files in encrypted rooms yet. Send it in an unencrypted chat or upload it on the Documents page."
        : "⚠️ I couldn't find that file's content.",
      ev.threadRootId,
    );
    return { status: "error", message: "no mxc url" };
  }
  const declaredSize = Number(content.info?.size);
  if (Number.isFinite(declaredSize) && declaredSize > MAX_BYTES) {
    await deps.send(
      ev.roomId,
      "⚠️ That file is larger than 100 MB.",
      ev.threadRootId,
    );
    return { status: "error", message: "too large" };
  }

  const filename =
    (typeof content.filename === "string" && content.filename.trim()) ||
    (!caption && typeof content.body === "string" && content.body.trim()) ||
    (content.msgtype === "m.image" ? "photo.jpg" : "file");
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "html" || ext === "htm") {
    await deps.send(
      ev.roomId,
      "⚠️ HTML files aren't imported. Send a link and I'll save the page on the Documents page instead.",
      ev.threadRootId,
    );
    return { status: "error", message: "html refused" };
  }

  let buffer: Buffer;
  try {
    buffer = await downloadMatrixMedia(content.url, deps);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[Matrix] Media download failed:", error);
    await deps.send(
      ev.roomId,
      `❌ Couldn't download that file: ${message}`,
      ev.threadRootId,
    );
    return { status: "error", message };
  }

  const declaredMime =
    typeof content.info?.mimetype === "string"
      ? content.info.mimetype
      : undefined;
  const type = detectFileType(buffer, filename, declaredMime);

  try {
    // Voice messages and audio files: transcribed voice notes
    if (
      !type &&
      (content.msgtype === "m.audio" || detectAudioType(buffer, ext))
    ) {
      const { document, duplicate } = await (
        deps.ingestVoice ?? ingestVoiceNote
      )({
        buffer,
        filename,
        mimeType: declaredMime,
        uploadedById: userId,
        source: "matrix",
        sourceRef,
      });
      await confirm(deps, ev, document, duplicate, " as a voice note");
      return { status: "imported", documentId: document.id, duplicate };
    }

    if (type?.kind === "image") {
      const photo = await maybeEnhance(buffer, deps);
      if (batch || wantsCombine(content)) {
        const current: Batch = batch ?? {
          roomId: ev.roomId,
          sender: ev.sender,
          userId,
          firstEventId: ev.eventId,
          threadRootId: ev.threadRootId,
          pages: [],
          capturedAt: photo.capturedAt,
          timer: null,
          deps,
        };
        current.pages.push(photo.buffer);
        batches.set(key, current);
        if (!batch) {
          await deps.send(
            ev.roomId,
            "📑 Collecting pages. Send the rest within 2 minutes and I'll combine them into one PDF.",
            ev.threadRootId,
          );
        }
        if (current.pages.length >= BATCH_MAX_PAGES) {
          return flushBatch(key);
        }
        scheduleFlush(key, current);
        return { status: "batched", pages: current.pages.length };
      }
      const { document, duplicate } = await (deps.ingest ?? ingestDocument)({
        buffer: photo.buffer,
        filename: photo.enhanced
          ? `${filename.replace(/\.[^.]+$/, "") || "photo"}.jpg`
          : filename,
        declaredMime: photo.enhanced ? "image/jpeg" : declaredMime,
        source: "matrix",
        sourceRef,
        capturedAt: photo.capturedAt ?? new Date(),
        uploadedById: userId,
      });
      await confirm(deps, ev, document, duplicate);
      return { status: "imported", documentId: document.id, duplicate };
    }

    const { document, duplicate } = await (deps.ingest ?? ingestDocument)({
      buffer,
      filename,
      declaredMime,
      source: "matrix",
      sourceRef,
      uploadedById: userId,
    });
    await confirm(deps, ev, document, duplicate);
    return { status: "imported", documentId: document.id, duplicate };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      !(error instanceof UnsupportedFileError) &&
      !(error instanceof TranscriptionNotConfiguredError)
    ) {
      console.error("[Matrix] Import failed:", error);
    }
    await deps.send(
      ev.roomId,
      `❌ Couldn't add that file: ${message}`,
      ev.threadRootId,
    );
    return { status: "error", message };
  }
}

/** Reset in-memory state (tests). */
export function resetMatrixImportState() {
  for (const b of batches.values()) if (b.timer) clearTimeout(b.timer);
  batches.clear();
  seen.clear();
  rate.clear();
}

/** Entry point from the Matrix timeline listener (messageHandler.ts). */
export async function handleMatrixMediaEvent(
  event: MatrixEvent,
): Promise<void> {
  try {
    const client = matrixClient.getClient();
    const roomId = event.getRoomId();
    const eventId = event.getId();
    const sender = event.getSender();
    if (!client || !roomId || !eventId || !sender) return;
    const content = event.getContent();
    const relatesTo = content?.["m.relates_to"];
    if (relatesTo?.rel_type === "m.replace") return;
    const outcome = await importMatrixMedia(
      {
        roomId,
        eventId,
        sender,
        content,
        threadRootId:
          relatesTo?.rel_type === "m.thread" ? relatesTo.event_id : undefined,
      },
      {
        client,
        send: (room, text, thread) =>
          sendFormattedMessage(room, text, undefined, thread),
      },
    );
    if (outcome.status === "ignored" && outcome.reason === "unmapped sender") {
      console.log(`[Matrix] Ignored a file from unmapped sender ${sender}`);
    }
  } catch (error) {
    console.error("[Matrix] Error handling media message:", error);
  }
}
