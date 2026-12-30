import prisma from "../prisma";
import { detectAudioType } from "./fileTypes";

/**
 * Voice notes: speech to text through an OpenAI-compatible
 * `/v1/audio/transcriptions` endpoint (e.g. a local whisper server such as
 * faster-whisper-server or whisper.cpp's server). LM Studio does not serve
 * audio models, so this is a separate, optional setting: with no base URL the
 * voice note UI is hidden and audio uploads are refused.
 */

export interface TranscriptionConfig {
  baseUrl: string;
  model: string;
}

const DEFAULT_MODEL = "whisper-1";
const MAX_AUDIO_BYTES = 50 * 1024 * 1024;

export async function getTranscriptionConfig(): Promise<TranscriptionConfig | null> {
  const settings = await prisma.settings.findFirst({
    select: { transcriptionBaseUrl: true, transcriptionModel: true },
  });
  const baseUrl = settings?.transcriptionBaseUrl?.trim();
  if (!baseUrl) return null;
  return {
    baseUrl,
    model: settings?.transcriptionModel?.trim() || DEFAULT_MODEL,
  };
}

/**
 * Check an admin-entered transcription URL. Returns a problem or null.
 *
 * Only the scheme and shape are checked: the server is expected to be on the
 * local network (that is the point of a self-hosted whisper), so private
 * addresses are deliberately allowed. Only admins can set it.
 */
export function validateTranscriptionUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Transcription URL is not a valid URL";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return "Transcription URL must start with http:// or https://";
  }
  if (url.username || url.password) {
    return "Don't put credentials in the transcription URL";
  }
  if (url.search || url.hash) {
    return "Transcription URL should not have a query string or fragment";
  }
  return null;
}

/** http://host:8000 or …/v1 → …/v1/audio/transcriptions */
export function transcriptionEndpoint(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (/\/audio\/transcriptions$/.test(base)) return base;
  if (/\/v1$/.test(base)) return `${base}/audio/transcriptions`;
  return `${base}/v1/audio/transcriptions`;
}

export async function transcribeAudio(
  buffer: Buffer,
  options: { filename?: string; config?: TranscriptionConfig | null } = {},
): Promise<string> {
  const config = options.config ?? (await getTranscriptionConfig());
  if (!config) {
    throw new Error(
      "Voice transcription is not configured (Documents → Manage → Voice notes)",
    );
  }
  if (buffer.length > MAX_AUDIO_BYTES) {
    throw new Error("Audio is larger than 50 MB");
  }
  const type = detectAudioType(buffer, "");
  const ext = type?.ext ?? "webm";
  const form = new FormData();
  form.append(
    "file",
    new Blob([new Uint8Array(buffer)], {
      type: type?.mimeType ?? "application/octet-stream",
    }),
    options.filename?.replace(/[^\w.-]+/g, "_") || `voice.${ext}`,
  );
  form.append("model", config.model);
  form.append("response_format", "json");
  const apiKey = process.env.TRANSCRIPTION_API_KEY;
  const res = await fetch(transcriptionEndpoint(config.baseUrl), {
    method: "POST",
    body: form,
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
    // Long recordings on a CPU whisper can take a while
    signal: AbortSignal.timeout(15 * 60_000),
    redirect: "error",
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `Transcription API ${res.status}: ${detail.slice(0, 300) || res.statusText}`,
    );
  }
  const raw = await res.text();
  let text: unknown;
  try {
    text = (JSON.parse(raw) as { text?: unknown }).text;
  } catch {
    text = raw; // response_format ignored: plain text
  }
  if (typeof text !== "string") {
    throw new Error("Transcription API returned no text");
  }
  return text.replaceAll("\u0000", "").trim();
}
