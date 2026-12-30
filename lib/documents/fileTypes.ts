import path from "node:path";

export type DocumentKind = "pdf" | "image" | "text" | "docx";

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

export const SUPPORTED_UPLOAD_DESCRIPTION =
  "PDF, JPEG, PNG, WebP, GIF, TIFF, AVIF, DOCX, Markdown, text, CSV";

/** Turn a filename into a readable default title. */
export function titleFromFilename(filename: string): string {
  const base = path.basename(filename, path.extname(filename));
  const cleaned = base.replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned || "Untitled document";
}
