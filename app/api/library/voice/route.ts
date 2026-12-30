import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { UnsupportedFileError } from "@/lib/documents/ingest";
import {
  ingestVoiceNote,
  TranscriptionNotConfiguredError,
} from "@/lib/documents/voice";
import { isStorageConfigured } from "@/lib/storage";

const MAX_AUDIO_BYTES = 50 * 1024 * 1024;

/**
 * POST /api/library/voice (multipart/form-data)
 *   audio       the recording (webm/ogg from the browser, or m4a/mp3/wav)
 *   recordedAt  optional ISO time
 * Stores the audio as a "voice" document; processing transcribes it.
 */
export async function POST(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  if (!isStorageConfigured()) {
    return jsonError("Document storage (S3) is not configured", 503);
  }
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return jsonError("Expected multipart/form-data");
  }
  const file = form.get("audio");
  if (!file || typeof file !== "object" || !("arrayBuffer" in file)) {
    return jsonError("No recording uploaded");
  }
  if (file.size > MAX_AUDIO_BYTES) {
    return jsonError("Recording is larger than 50 MB", 413);
  }
  const recordedAtRaw = form.get("recordedAt");
  const recordedAt =
    typeof recordedAtRaw === "string" &&
    !Number.isNaN(Date.parse(recordedAtRaw))
      ? new Date(recordedAtRaw)
      : new Date();
  try {
    const { document, duplicate } = await ingestVoiceNote({
      buffer: Buffer.from(await file.arrayBuffer()),
      filename: file.name && file.name !== "blob" ? file.name : undefined,
      mimeType: file.type,
      uploadedById: auth.user.id,
      recordedAt,
    });
    return NextResponse.json({
      id: document.id,
      title: document.title,
      duplicate,
    });
  } catch (error) {
    if (error instanceof TranscriptionNotConfiguredError) {
      return jsonError(error.message, 409);
    }
    if (error instanceof UnsupportedFileError) return jsonError(error.message);
    console.error("[Library] Voice note failed:", error);
    return jsonError("Couldn't save the voice note", 500);
  }
}
