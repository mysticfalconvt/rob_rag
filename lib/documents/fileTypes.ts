import path from "node:path";

export type DocumentKind = "pdf" | "image" | "text" | "docx" | "audio";

export interface DetectedType {
  kind: DocumentKind;
  mimeType: string;
  ext: string;
}

const TEXT_EXTS: Record<string, string> = {
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  json: "application/json",
  // HTML is kept as text: it is indexed for its words and must never be
  // rendered by the browser (see servePolicy.ts).
  html: "text/plain",
  htm: "text/plain",
};

/**
 * Detect the file type from its bytes, falling back to the extension.
 * Returns null for unsupported files.
 */
export function detectFileType(
  buffer: Buffer,
  filename?: string,
  declaredMime?: string,
  /** Accept audio (voice notes). Off by default so other importers skip it. */
  options: { allowAudio?: boolean } = {},
): DetectedType | null {
  const ext = path
    .extname(filename || "")
    .slice(1)
    .toLowerCase();
  const head = buffer.subarray(0, 16);
  const ascii = head.toString("latin1");

  if (ascii.startsWith("%PDF")) {
    return { kind: "pdf", mimeType: "application/pdf", ext: "pdf" };
  }
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return { kind: "image", mimeType: "image/jpeg", ext: "jpg" };
  }
  if (ascii.startsWith("\x89PNG")) {
    return { kind: "image", mimeType: "image/png", ext: "png" };
  }
  if (ascii.startsWith("GIF8")) {
    return { kind: "image", mimeType: "image/gif", ext: "gif" };
  }
  if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP") {
    return { kind: "image", mimeType: "image/webp", ext: "webp" };
  }
  if (options.allowAudio) {
    const audio = detectAudioType(buffer, ext);
    if (audio) return audio;
  }
  if (ascii.slice(4, 8) === "ftyp") {
    const brand = ascii.slice(8, 12);
    if (["avif", "avis"].includes(brand)) {
      return { kind: "image", mimeType: "image/avif", ext: "avif" };
    }
    // HEIC/HEIF (iPhone): sharp's prebuilt binaries cannot decode HEVC.
    // iOS converts to JPEG when uploading from the browser, so this is rare.
    return null;
  }
  if (
    (head[0] === 0x49 && head[1] === 0x49 && head[2] === 0x2a) ||
    (head[0] === 0x4d && head[1] === 0x4d && head[3] === 0x2a)
  ) {
    return { kind: "image", mimeType: "image/tiff", ext: "tiff" };
  }
  if (
    ascii.startsWith("PK") &&
    (ext === "docx" || declaredMime?.includes("wordprocessingml"))
  ) {
    return {
      kind: "docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ext: "docx",
    };
  }
  if (TEXT_EXTS[ext] && !buffer.subarray(0, 8000).includes(0)) {
    return { kind: "text", mimeType: TEXT_EXTS[ext], ext };
  }
  return null;
}

const AUDIO_EXTS = new Set([
  "m4a",
  "mp4",
  "mp3",
  "wav",
  "webm",
  "ogg",
  "oga",
  "opus",
  "aac",
]);

/** Audio files a transcription server accepts (m4a, mp3, wav, webm, ogg). */
export function detectAudioType(buffer: Buffer, ext = ""): DetectedType | null {
  const head = buffer.subarray(0, 16);
  const ascii = head.toString("latin1");
  if (
    ascii.startsWith("ID3") ||
    (head[0] === 0xff && (head[1] & 0xe0) === 0xe0 && ext === "mp3")
  ) {
    return { kind: "audio", mimeType: "audio/mpeg", ext: "mp3" };
  }
  if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WAVE") {
    return { kind: "audio", mimeType: "audio/wav", ext: "wav" };
  }
  if (ascii.startsWith("OggS")) {
    return { kind: "audio", mimeType: "audio/ogg", ext: "ogg" };
  }
  if (
    head[0] === 0x1a &&
    head[1] === 0x45 &&
    head[2] === 0xdf &&
    head[3] === 0xa3
  ) {
    return { kind: "audio", mimeType: "audio/webm", ext: "webm" };
  }
  if (ascii.slice(4, 8) === "ftyp") {
    const brand = ascii.slice(8, 12);
    if (
      ["M4A ", "M4B ", "mp42", "isom", "mp41", "iso5", "dash"].includes(
        brand,
      ) &&
      (brand.startsWith("M4") || AUDIO_EXTS.has(ext))
    ) {
      return { kind: "audio", mimeType: "audio/mp4", ext: "m4a" };
    }
  }
  if (head[0] === 0xff && (head[1] & 0xf6) === 0xf0 && ext === "aac") {
    return { kind: "audio", mimeType: "audio/aac", ext: "aac" };
  }
  return null;
}

export function isAudioFilename(filename: string, mime?: string): boolean {
  const ext = path
    .extname(filename || "")
    .slice(1)
    .toLowerCase();
  return AUDIO_EXTS.has(ext) || Boolean(mime?.startsWith("audio/"));
}

export const SUPPORTED_UPLOAD_DESCRIPTION =
  "PDF, JPEG, PNG, WebP, GIF, TIFF, AVIF, DOCX, Markdown, text, CSV";

/** Turn a filename into a readable default title. */
export function titleFromFilename(filename: string): string {
  const base = path.basename(filename, path.extname(filename));
  const cleaned = base.replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned || "Untitled document";
}
