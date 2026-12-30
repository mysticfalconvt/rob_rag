import { detectAudioType } from "./fileTypes";
import { ingestDocument, UnsupportedFileError } from "./ingest";
import { getTranscriptionConfig } from "./transcribe";
import type { Visibility } from "./visibility";

/**
 * Voice notes: the audio is kept as the document's original and transcribed
 * while processing (extract.ts, kind "audio"); the transcript becomes the
 * document text, and metadata extraction titles and tags it as a note.
 */

export class TranscriptionNotConfiguredError extends Error {
  constructor() {
    super(
      "Voice notes need a transcription server (Documents → Manage → Voice notes)",
    );
  }
}

export const VOICE_NOTE_HINTS = {
  documentType: "note",
  recording:
    "this is the transcript of a spoken voice memo; title it after what was said",
};

export async function ingestVoiceNote(input: {
  buffer: Buffer;
  filename?: string;
  mimeType?: string;
  uploadedById: string | null;
  recordedAt?: Date | null;
  source?: "voice" | "matrix";
  sourceRef?: string;
  visibility?: Visibility;
}) {
  if (!(await getTranscriptionConfig())) {
    throw new TranscriptionNotConfiguredError();
  }
  const type = detectAudioType(
    input.buffer,
    (input.filename ?? "").split(".").pop()?.toLowerCase(),
  );
  if (!type) {
    throw new UnsupportedFileError(
      `Unsupported audio format: ${input.filename || input.mimeType || "unknown"} (use m4a, mp3, wav, webm or ogg)`,
    );
  }
  const recordedAt = input.recordedAt ?? new Date();
  const stamp = recordedAt.toISOString().slice(0, 16).replace("T", " ");
  return ingestDocument({
    buffer: input.buffer,
    filename: input.filename || `Voice note ${stamp}.${type.ext}`,
    declaredMime: type.mimeType,
    source: input.source ?? "voice",
    sourceRef: input.sourceRef,
    title: `Voice note ${stamp}`,
    capturedAt: recordedAt,
    uploadedById: input.uploadedById,
    allowAudio: true,
    hints: VOICE_NOTE_HINTS,
    visibility: input.visibility,
  });
}
