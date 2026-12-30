/**
 * OCR resolution benchmark for the document pipeline.
 *
 * Renders page 1 of each input at several long-edge sizes, OCRs it with the
 * vision model and reports time, output length, how many dates/amounts were
 * found, and similarity to the largest size's output.
 *
 * Usage:
 *   LM_STUDIO_API_URL=http://host:1234/v1 VISION_MODEL=google/gemma-4-26b-a4b \
 *   pnpm exec tsx scripts/ocr-benchmark.mts out-dir file1.pdf [file2.jpg ...]
 *
 * A file name ending in "@photo" (e.g. bill.pdf@photo) is rendered, rotated
 * slightly and JPEG-compressed to imitate a phone photo.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { ocrPageImage } from "../lib/documents/extract";

const SIZES = (process.env.SIZES || "1000,1600,2000,2400")
  .split(",")
  .map(Number);
const model = process.env.VISION_MODEL || "google/gemma-4-26b-a4b";
const [outDir, ...inputs] = process.argv.slice(2);
if (!outDir || inputs.length === 0) {
  console.error("usage: ocr-benchmark.mts out-dir file [file ...]");
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });

async function sourceImage(spec: string): Promise<Buffer> {
  const [file, flag] = spec.split("@");
  let buf = fs.readFileSync(file);
  if (buf.subarray(0, 4).toString() === "%PDF") {
    const { PDFParse } = await import("pdf-parse");
    const p = new PDFParse({ data: new Uint8Array(buf) });
    const shot = await p.getScreenshot({ partial: [1], scale: 300 / 72 });
    buf = Buffer.from(shot.pages[0].data);
    await p.destroy();
  }
  if (flag === "photo") {
    buf = await sharp(buf)
      .rotate(4, { background: "#cfcac0" })
      .modulate({ brightness: 0.92 })
      .jpeg({ quality: 80 })
      .toBuffer();
  }
  return buf;
}

function tokens(s: string): Set<string> {
  return new Set(s.toLowerCase().match(/[a-z0-9$.,/-]{2,}/g) || []);
}
function jaccard(a: string, b: string): number {
  const A = tokens(a);
  const B = tokens(b);
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return A.size + B.size - inter ? inter / (A.size + B.size - inter) : 1;
}
const DATE_RE =
  /\b(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2}|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2},? \d{4})\b/gi;
const AMOUNT_RE = /\$\s?\d[\d,]*(\.\d{2})?/g;

const rows: string[] = [];
const results: unknown[] = [];
for (const spec of inputs) {
  const src = await sourceImage(spec);
  const name = path.basename(spec);
  const outputs: Record<number, string> = {};
  const timings: Record<number, number> = {};
  for (const size of SIZES) {
    const jpeg = await sharp(src)
      .resize({ width: size, height: size, fit: "inside" })
      .jpeg({ quality: 85 })
      .toBuffer();
    const t0 = Date.now();
    let text = "";
    try {
      text = await ocrPageImage(jpeg, model);
    } catch (e) {
      text = `ERROR: ${e instanceof Error ? e.message : e}`;
    }
    timings[size] = (Date.now() - t0) / 1000;
    outputs[size] = text;
    fs.writeFileSync(
      path.join(outDir, `${name.replace(/[^\w.-]/g, "_")}.${size}.md`),
      text,
    );
    console.log(
      `${name} @${size}px: ${timings[size].toFixed(1)}s, ${text.length} chars`,
    );
  }
  const ref = outputs[SIZES[SIZES.length - 1]];
  for (const size of SIZES) {
    const t = outputs[size];
    const r = {
      file: name,
      size,
      seconds: timings[size],
      chars: t.length,
      dates: (t.match(DATE_RE) || []).length,
      amounts: (t.match(AMOUNT_RE) || []).length,
      illegible: (t.match(/\[illegible/gi) || []).length,
      similarityToLargest: Number(jaccard(t, ref).toFixed(3)),
    };
    results.push(r);
    rows.push(
      `| ${name} | ${size} | ${r.seconds.toFixed(1)} | ${r.chars} | ${r.dates} | ${r.amounts} | ${r.illegible} | ${r.similarityToLargest} |`,
    );
  }
}
const table = [
  "| file | long edge | sec | chars | dates | amounts | [illegible] | sim. to largest |",
  "|---|---|---|---|---|---|---|---|",
  ...rows,
].join("\n");
fs.writeFileSync(path.join(outDir, "results.md"), `${table}\n`);
fs.writeFileSync(
  path.join(outDir, "results.json"),
  JSON.stringify(results, null, 2),
);
console.log(`\n${table}`);
