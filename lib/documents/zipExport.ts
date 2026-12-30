import { Readable } from "node:stream";
import type { Prisma } from "@prisma/client";
import { ZipFile } from "yazl";

/**
 * Streaming zip exports of library documents: each original file plus a CSV
 * index (and, for the full library export, a metadata.json). Built on yazl,
 * which writes entries one at a time and asks for each file's stream only
 * when it is that file's turn, so memory stays flat however large the
 * library is and only one storage request is open at a time. yazl switches to
 * ZIP64 automatically past 4 GB / 65,535 entries.
 */

/** Columns needed to name, fetch and describe a document in an export. */
export const exportDocumentSelect = {
  id: true,
  title: true,
  originalFilename: true,
  mimeType: true,
  sizeBytes: true,
  storageKey: true,
  documentDate: true,
  customFields: true,
  documentType: { select: { name: true } },
  correspondent: { select: { name: true } },
  people: { select: { person: { select: { name: true } } } },
  tags: { select: { tag: { select: { name: true } } } },
} as const satisfies Prisma.DocumentSelect;

export type ExportDocument = Prisma.DocumentGetPayload<{
  select: typeof exportDocumentSelect;
}>;

const MIME_EXT: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/tiff": "tiff",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/html": "html",
  "text/csv": "csv",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
  "application/msword": "doc",
  "message/rfc822": "eml",
};

function extOf(name: string | null | undefined): string | null {
  const m = name?.match(/\.([A-Za-z0-9]{1,8})$/);
  return m ? m[1].toLowerCase() : null;
}

/** File extension for a document's original, best source first. */
export function originalExtension(doc: {
  originalFilename?: string | null;
  mimeType?: string | null;
  storageKey?: string | null;
}): string {
  return (
    extOf(doc.originalFilename) ??
    (doc.mimeType ? MIME_EXT[doc.mimeType.toLowerCase()] : undefined) ??
    extOf(doc.storageKey) ??
    "bin"
  );
}

const MAX_BASE_LENGTH = 150;

/**
 * Make a string safe as a file name on Windows, macOS and Linux: no path
 * separators, reserved characters or control characters, no leading/trailing
 * dots or spaces, bounded length.
 */
export function sanitizeFileName(name: string): string {
  let s = name
    .normalize("NFC")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strip control chars
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[<>:"/\\|?*]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "");
  if (s.length > MAX_BASE_LENGTH) s = s.slice(0, MAX_BASE_LENGTH).trimEnd();
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = `_${s}`;
  return s || "untitled";
}

/** "<YYYY-MM-DD> <title>.<ext>", or "undated <title>.<ext>". */
export function exportFileName(doc: {
  title: string;
  documentDate: Date | string | null;
  originalFilename?: string | null;
  mimeType?: string | null;
  storageKey?: string | null;
}): string {
  const date =
    doc.documentDate instanceof Date
      ? doc.documentDate.toISOString().slice(0, 10)
      : doc.documentDate
        ? String(doc.documentDate).slice(0, 10)
        : "undated";
  const ext = originalExtension(doc);
  // Don't repeat the extension if the title already ends with it
  const title = doc.title.replace(new RegExp(`\\.${ext}$`, "i"), "");
  return `${sanitizeFileName(`${date} ${title}`)}.${ext}`;
}

/**
 * Hands out unique names (case-insensitively, since zips are often extracted
 * on case-insensitive file systems): "a.pdf", "a (2).pdf", "a (3).pdf".
 */
export class UniqueNames {
  private used = new Set<string>();

  take(name: string): string {
    const dot = name.lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    let candidate = name;
    for (let n = 2; this.used.has(candidate.toLowerCase()); n++) {
      candidate = `${base} (${n})${ext}`;
    }
    this.used.add(candidate.toLowerCase());
    return candidate;
  }
}

/**
 * One CSV field (RFC 4180): quoted when it contains a comma, quote or line
 * break. Values that a spreadsheet would run as a formula (=, +, -, @, tab,
 * CR at the start) get a leading apostrophe.
 */
export function csvField(value: unknown): string {
  if (value === null || value === undefined) return "";
  let s = value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvRow(values: unknown[]): string {
  return `${values.map(csvField).join(",")}\r\n`;
}

export const CSV_COLUMNS = [
  "file",
  "title",
  "date",
  "type",
  "correspondent",
  "people",
  "tags",
  "amount",
  "currency",
  "due_date",
  "expiration_date",
  "document_id",
];

function custom(doc: { customFields: unknown }, key: string): unknown {
  const fields = doc.customFields;
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
    return null;
  }
  return (fields as Record<string, unknown>)[key] ?? null;
}

export function csvRecord(doc: ExportDocument, file: string): unknown[] {
  return [
    file,
    doc.title,
    doc.documentDate ? doc.documentDate.toISOString().slice(0, 10) : "",
    doc.documentType?.name ?? "",
    doc.correspondent?.name ?? "",
    doc.people.map((p) => p.person.name).join("; "),
    doc.tags.map((t) => t.tag.name).join("; "),
    custom(doc, "amount"),
    custom(doc, "currency"),
    custom(doc, "dueDate"),
    custom(doc, "expirationDate"),
    doc.id,
  ];
}

/** Assign every document its unique path inside the zip. */
export function planEntries(
  docs: ExportDocument[],
  folder = "",
): Array<{ doc: ExportDocument; path: string }> {
  const names = new UniqueNames();
  // Reserve the metadata names so a document can't collide with them
  for (const reserved of ["index.csv", "metadata.csv", "metadata.json"]) {
    if (!folder) names.take(reserved);
  }
  return docs.map((doc) => ({
    doc,
    path: `${folder}${names.take(exportFileName(doc))}`,
  }));
}

export function buildCsv(
  entries: Array<{ doc: ExportDocument; path: string }>,
): string {
  // UTF-8 BOM so Excel opens accented names correctly
  return `\ufeff${csvRow(CSV_COLUMNS)}${entries
    .map((e) => csvRow(csvRecord(e.doc, e.path)))
    .join("")}`;
}

export type OpenObject = (key: string) => Promise<Readable>;

export interface ZipExtraEntry {
  path: string;
  /** Fixed content, or a factory called when it is this entry's turn. */
  content: string | Buffer | (() => Readable);
  /** Write before the documents (default) or after them. */
  position?: "start" | "end";
}

/**
 * Stream a zip of the documents' originals plus extra entries. Returns the
 * zip as a Node stream. A file that can't be read from storage doesn't
 * abort the export: it is listed in export-errors.txt at the end.
 */
export function streamDocumentZip(options: {
  entries: Array<{ doc: ExportDocument; path: string }>;
  openObject: OpenObject;
  extras?: ZipExtraEntry[];
  /** Called when a source fails or the consumer goes away. */
  signal?: AbortSignal;
}): Readable {
  const zip = new ZipFile();
  const errors: string[] = [];
  const mtime = new Date();
  let current: Readable | null = null;

  const addExtra = (extra: ZipExtraEntry) => {
    const compress = true;
    if (typeof extra.content === "function") {
      const factory = extra.content;
      zip.addReadStreamLazy(extra.path, { mtime, compress }, (cb) =>
        cb(null, factory()),
      );
    } else {
      zip.addBuffer(
        Buffer.isBuffer(extra.content)
          ? extra.content
          : Buffer.from(extra.content, "utf8"),
        extra.path,
        { mtime, compress },
      );
    }
  };

  for (const extra of options.extras ?? []) {
    if (extra.position !== "end") addExtra(extra);
  }

  // A source stream failing mid-file leaves a broken archive: end the
  // download with an error instead of crashing on an unhandled "error"
  zip.on("error", (error: Error) => {
    console.error("[zipExport] aborted:", error);
    current?.destroy();
    (zip.outputStream as unknown as Readable).destroy(error);
  });

  options.signal?.addEventListener("abort", () => {
    current?.destroy();
    (zip.outputStream as unknown as Readable).destroy();
  });

  let remaining = options.entries.length;
  const finish = () => {
    for (const extra of options.extras ?? []) {
      if (extra.position === "end") addExtra(extra);
    }
    if (errors.length) {
      zip.addBuffer(
        Buffer.from(
          `These files could not be read from storage:\r\n\r\n${errors.join("\r\n")}\r\n`,
          "utf8",
        ),
        "export-errors.txt",
        { mtime },
      );
    }
    zip.end();
  };

  for (const { doc, path } of options.entries) {
    zip.addReadStreamLazy(
      path,
      {
        mtime,
        // Originals are PDFs and photos: already compressed
        compress: false,
      },
      (cb) => {
        const done = () => {
          current = null;
          remaining--;
          // All documents written: add the trailing entries and close
          if (remaining === 0) setImmediate(finish);
        };
        options
          .openObject(doc.storageKey)
          .then((stream) => {
            current = stream;
            stream.once("end", done);
            cb(null, stream);
          })
          .catch((error: unknown) => {
            errors.push(
              `${path} (document ${doc.id}): ${error instanceof Error ? error.message : String(error)}`,
            );
            const empty = Readable.from([]);
            empty.once("end", done);
            cb(null, empty);
          });
      },
    );
  }
  if (remaining === 0) finish();

  return zip.outputStream as unknown as Readable;
}

/** A Content-Disposition header value for a download name. */
export function attachmentHeader(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/** Turn a Node stream into a streaming zip Response. */
export function zipResponse(stream: Readable, filename: string): Response {
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": attachmentHeader(filename),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
