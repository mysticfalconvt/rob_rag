import exifReader from "exif-reader";
import mammoth from "mammoth";
import sharp from "sharp";
import { straightenPhoto } from "./enhance";
import type { DocumentKind } from "./fileTypes";
import { imagePart, streamCompletion } from "./llm";
import { cleanOcrText, findRepetitionStart } from "./repetition";

/**
 * Turn an original file into pages of text plus page images.
 *
 * PDFs: use the embedded text layer when it is good enough (born-digital
 * documents), otherwise run vision OCR on the rendered page. Page images are
 * always rendered: they are reused for previews, thumbnails, metadata
 * extraction and re-OCR.
 *
 * Rendering: 200 DPI with the aspect ratio kept, long edge capped at
 * `maxEdge` (Settings.ocrImageMaxEdge), JPEG quality 85. The old pipeline
 * used 120 DPI squeezed into 1000x1000 at quality 60.
 */

export interface ExtractedPage {
  pageNumber: number;
  text: string;
  method: "text_layer" | "vision" | "plain_text" | "transcription";
  image?: Buffer; // JPEG
  width?: number;
  height?: number;
}

export interface ExtractOptions {
  kind: DocumentKind;
  maxEdge: number;
  /** Ignore PDF text layers and OCR every page with the vision model. */
  forceOcr: boolean;
  visionModel: string | null;
  ocrConcurrency?: number;
  onProgress?: (fraction: number) => Promise<void> | void;
  /** Images: straighten the page (crop, keystone, curl) for the page image */
  straighten?: boolean;
}

export interface ExtractResult {
  pages: ExtractedPage[];
  ocrMethod: "text_layer" | "vision" | "mixed" | "plain_text" | "transcription";
  capturedAt?: Date;
  /** The page image was straightened (see enhance.ts straightenPhoto) */
  straightened?: boolean;
}

const RENDER_DPI = 200;
const JPEG_QUALITY = 85;

/** Heuristic: is this text layer real text rather than empty/garbage? */
export function isUsableTextLayer(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length < 80) return false;
  const letters = (t.match(/[\p{L}\p{N}]/gu) || []).length;
  const words = t.split(" ").filter((w) => w.length >= 2).length;
  return letters / t.length > 0.6 && words >= 15;
}

async function toJpeg(
  input: Buffer,
  maxEdge: number,
): Promise<{ jpeg: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(input, { failOn: "none" })
    .rotate() // apply EXIF orientation (phone photos)
    .flatten({ background: "#ffffff" }) // transparent PNG/PDF pages -> white
    .resize({
      width: maxEdge,
      height: maxEdge,
      fit: "inside",
      withoutEnlargement: true,
    })
    .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });
  return { jpeg: data, width: info.width, height: info.height };
}

export async function readCapturedAt(image: Buffer): Promise<Date | undefined> {
  try {
    const meta = await sharp(image).metadata();
    if (!meta.exif) return undefined;
    const exif = exifReader(meta.exif);
    const date = exif.Photo?.DateTimeOriginal || exif.Image?.DateTime;
    return date instanceof Date && !Number.isNaN(date.getTime())
      ? date
      : undefined;
  } catch {
    return undefined;
  }
}

const OCR_PROMPT = `Transcribe this document page exactly as written.

Rules:
- Output only the page content as Markdown. No commentary, no preamble, no code fences.
- Keep the reading order. Use headings, lists and Markdown tables where the page has them.
- Copy names, numbers, dates, amounts and addresses exactly, including punctuation.
- Handwriting: transcribe it; mark unreadable parts as [illegible].
- Briefly describe logos, stamps, signatures or photos in [brackets], e.g. [signature], [logo: Chase].
- Never repeat a line or emit empty table rows; stop when the page content ends.
- If the page is blank, output [blank page].`;

const stripFences = (text: string) =>
  text
    .replace(/^```(?:markdown|md)?\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();

/**
 * OCR one page image with the vision model. Output is streamed and watched
 * for repetition loops (a known failure mode that otherwise burns minutes on
 * a page until max_tokens); a looping attempt is cut off and retried once
 * with a repetition penalty, keeping whichever transcription is better.
 */
export async function ocrPageImage(
  jpeg: Buffer,
  visionModel: string,
  /** Extra guidance from a person, e.g. "the surname is Boskind". */
  note?: string | null,
): Promise<string> {
  const prompt = note?.trim()
    ? `${OCR_PROMPT}\n\nNote from the person who filed this document (use it to read unclear words, never copy it into the output): ${note.trim().slice(0, 500)}`
    : OCR_PROMPT;
  const messages = [
    {
      role: "user" as const,
      content: [{ type: "text" as const, text: prompt }, imagePart(jpeg)],
    },
  ];
  const attempt = (retry: boolean) =>
    streamCompletion({
      model: visionModel,
      messages,
      maxTokens: 6000,
      temperature: retry ? 0.2 : 0,
      frequencyPenalty: retry ? 0.4 : undefined,
      repeatPenalty: retry ? 1.15 : undefined,
      timeoutMs: 240_000,
      shouldStop: (text) => findRepetitionStart(text) >= 0,
    });

  let first: Awaited<ReturnType<typeof attempt>>;
  try {
    first = await attempt(false);
  } catch {
    // Transient API failure: one plain retry before giving up
    await new Promise((r) => setTimeout(r, 3000));
    first = await attempt(false);
  }
  const firstText = cleanOcrText(stripFences(first.text));
  if (first.finish === "stop") return firstText;

  console.warn(
    `[OCR] Page output ended with "${first.finish}" after ${first.text.length} chars; retrying with repetition penalty`,
  );
  try {
    const second = await attempt(true);
    const secondText = cleanOcrText(stripFences(second.text));
    if (second.finish === "stop" || secondText.length > firstText.length) {
      return secondText;
    }
  } catch (error) {
    console.warn("[OCR] Retry failed:", error);
  }
  return firstText;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i], i);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

async function extractPdf(
  buffer: Buffer,
  options: ExtractOptions,
): Promise<ExtractedPage[]> {
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const textResult = await parser.getText();
    const total = textResult.total;
    const layerText = new Map<number, string>();
    // NUL characters can't be stored in Postgres text columns
    for (const p of textResult.pages) {
      layerText.set(p.num, (p.text || "").replaceAll("\u0000", ""));
    }

    const pages: ExtractedPage[] = [];
    for (let n = 1; n <= total; n++) {
      // Render one page at a time to keep memory flat on long documents
      const shot = await parser.getScreenshot({
        partial: [n],
        scale: RENDER_DPI / 72,
        imageBuffer: true,
        imageDataUrl: false,
      });
      const png = shot.pages[0]?.data;
      let image: Buffer | undefined;
      let width: number | undefined;
      let height: number | undefined;
      if (png) {
        const out = await toJpeg(Buffer.from(png), options.maxEdge);
        image = out.jpeg;
        width = out.width;
        height = out.height;
      }
      const layer = layerText.get(n) || "";
      const useLayer = !options.forceOcr && isUsableTextLayer(layer);
      pages.push({
        pageNumber: n,
        text: useLayer ? layer.trim() : "",
        method: useLayer ? "text_layer" : "vision",
        image,
        width,
        height,
      });
      await options.onProgress?.((n / total) * 0.2);
    }
    return pages;
  } finally {
    await parser.destroy();
  }
}

export async function extractDocument(
  buffer: Buffer,
  options: ExtractOptions,
): Promise<ExtractResult> {
  let pages: ExtractedPage[];
  let capturedAt: Date | undefined;
  let straightened = false;

  switch (options.kind) {
    case "pdf":
      pages = await extractPdf(buffer, options);
      break;
    case "image": {
      capturedAt = await readCapturedAt(buffer);
      let source = buffer;
      if (options.straighten) {
        const s = await straightenPhoto(buffer).catch(() => null);
        if (s?.applied) {
          source = s.buffer;
          straightened = true;
        }
      }
      const out = await toJpeg(source, options.maxEdge);
      pages = [
        {
          pageNumber: 1,
          text: "",
          method: "vision",
          image: out.jpeg,
          width: out.width,
          height: out.height,
        },
      ];
      break;
    }
    case "audio": {
      // Voice note: the transcript is the document's text (lib/documents/transcribe.ts)
      const { transcribeAudio } = await import("./transcribe");
      await options.onProgress?.(0.05);
      const text = await transcribeAudio(buffer);
      pages = [
        {
          pageNumber: 1,
          text: text || "[no speech detected]",
          method: "transcription",
        },
      ];
      break;
    }
    case "docx": {
      const { value } = await mammoth.extractRawText({ buffer });
      pages = [{ pageNumber: 1, text: value.trim(), method: "plain_text" }];
      break;
    }
    default:
      pages = [
        {
          pageNumber: 1,
          text: buffer.toString("utf8").trim(),
          method: "plain_text",
        },
      ];
  }

  // Vision OCR for pages without a usable text layer
  const needOcr = pages.filter((p) => p.method === "vision");
  if (needOcr.length > 0) {
    if (!options.visionModel) {
      throw new Error(
        "This document needs OCR but no vision model is configured (Config → Vision model)",
      );
    }
    let done = 0;
    await mapLimit(needOcr, options.ocrConcurrency ?? 2, async (page) => {
      if (!page.image) {
        page.text = "";
        return;
      }
      page.text = await ocrPageImage(page.image, options.visionModel as string);
      done++;
      await options.onProgress?.(0.2 + (done / needOcr.length) * 0.6);
    });
  }

  const methods = new Set(pages.map((p) => p.method));
  const ocrMethod =
    methods.size > 1
      ? "mixed"
      : ((pages[0]?.method ?? "plain_text") as ExtractResult["ocrMethod"]);

  return { pages, ocrMethod, capturedAt, straightened };
}

/**
 * Render one page of an original (PDF or image) as a JPEG, e.g. at a higher
 * resolution than the stored page image for a re-OCR.
 */
export async function renderPageImage(
  buffer: Buffer,
  kind: DocumentKind,
  pageNumber: number,
  options: { maxEdge: number; dpi?: number; straighten?: boolean },
): Promise<{ jpeg: Buffer; width: number; height: number }> {
  if (kind === "image") {
    if (pageNumber !== 1) throw new Error("Images have a single page");
    if (options.straighten) {
      const s = await straightenPhoto(buffer, {
        maxEdge: Math.max(options.maxEdge, 3000),
      }).catch(() => null);
      if (s?.applied) return toJpeg(s.buffer, options.maxEdge);
    }
    return toJpeg(buffer, options.maxEdge);
  }
  if (kind !== "pdf") {
    throw new Error("Only PDFs and images have pages to OCR");
  }
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const shot = await parser.getScreenshot({
      partial: [pageNumber],
      scale: (options.dpi ?? RENDER_DPI) / 72,
      imageBuffer: true,
      imageDataUrl: false,
    });
    const png = shot.pages[0]?.data;
    if (!png) throw new Error(`Could not render page ${pageNumber}`);
    return toJpeg(Buffer.from(png), options.maxEdge);
  } finally {
    await parser.destroy();
  }
}

/** Small JPEG thumbnail from a page image. */
export async function makeThumbnail(pageImage: Buffer): Promise<Buffer> {
  return sharp(pageImage)
    .resize({
      width: 480,
      height: 640,
      fit: "inside",
      withoutEnlargement: true,
    })
    .jpeg({ quality: 80, mozjpeg: true })
    .toBuffer();
}
