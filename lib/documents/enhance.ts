import exifReader from "exif-reader";
import sharp from "sharp";
import { findPageOutline, planWarp, renderWarp } from "./pageWarp";

/**
 * Server-side cleanup of phone photos of documents, before PDF combine and OCR.
 *
 * What it does:
 *  - auto-orients by EXIF
 *  - straightens the page (straightenPhoto: finds its four corners, undoes
 *    the camera angle and gentle curl, crops to it); when no page outline is
 *    convincing, falls back to an axis-aligned crop of a straight bright page
 *    on a darker background, then to trimming uniform borders
 *  - stretches contrast/brightness (1st–99th percentile), light sharpen
 *  - caps the long edge and re-encodes as JPEG
 *
 * What it does not do: flatten creases or curl in the middle of a page that
 * its edges don't show (that needs a learned dewarping model).
 *
 * Never throws: on any failure the original bytes come back.
 */

export const ENHANCE_MAX_EDGE = 3000;
const ANALYSIS_EDGE = 400;
/** Size of the copy the page outline is searched on */
const OUTLINE_EDGE = 500;
/** Trim this fraction off each side after straightening (edge slivers) */
const STRAIGHTEN_INSET = 0.006;

export interface StraightenResult {
  /** JPEG: the straightened page, or the oriented photo when not applied */
  buffer: Buffer;
  applied: boolean;
  /** Why it was not applied */
  reason?: string;
  /** How much the page's edges bowed (fraction of its size) */
  curl?: number;
  width: number;
  height: number;
}

/**
 * Find the page in a photo and warp it to a flat rectangle: corrects the
 * camera angle (keystone), rotation, and curl the page's edges show; crops
 * the background away. Takes about half a second for a 12-megapixel photo.
 * Leaves the photo alone (applied: false) when the outline isn't convincing.
 */
export async function straightenPhoto(
  input: Buffer,
  options: { maxEdge?: number; tidy?: boolean } = {},
): Promise<StraightenResult> {
  const maxEdge = options.maxEdge ?? ENHANCE_MAX_EDGE;
  const { data, info } = await sharp(input, { failOn: "none" })
    .rotate()
    .flatten({ background: "#ffffff" })
    .resize({
      width: maxEdge,
      height: maxEdge,
      fit: "inside",
      withoutEnlargement: true,
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const raw = { width: info.width, height: info.height, channels: 3 as const };
  const asIs = async (reason: string): Promise<StraightenResult> => ({
    buffer: await sharp(data, { raw }).jpeg({ quality: 88 }).toBuffer(),
    applied: false,
    reason,
    width: info.width,
    height: info.height,
  });

  const small = await sharp(data, { raw })
    .resize({ width: OUTLINE_EDGE, height: OUTLINE_EDGE, fit: "inside" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const found = findPageOutline(
    new Uint8Array(small.data),
    small.info.width,
    small.info.height,
  );
  if ("reason" in found) return asIs(found.reason);

  const plan = planWarp(found.outline, info.width / small.info.width);
  if (plan.width < 200 || plan.height < 200) return asIs("page too small");
  const warped = renderWarp(
    new Uint8Array(data),
    info.width,
    info.height,
    plan,
  );
  const dx = Math.round(plan.width * STRAIGHTEN_INSET);
  const dy = Math.round(plan.height * STRAIGHTEN_INSET);
  let out = sharp(Buffer.from(warped), {
    raw: { width: plan.width, height: plan.height, channels: 3 },
  }).extract({
    left: dx,
    top: dy,
    width: plan.width - 2 * dx,
    height: plan.height - 2 * dy,
  });
  if (options.tidy !== false) {
    out = out.normalise({ lower: 1, upper: 99 }).sharpen({ sigma: 0.6 });
  }
  return {
    buffer: await out.jpeg({ quality: 88, mozjpeg: true }).toBuffer(),
    applied: true,
    curl: plan.curl,
    width: plan.width - 2 * dx,
    height: plan.height - 2 * dy,
  };
}

/** Sources whose images are photos taken to capture a document */
const PHOTO_SOURCES = new Set(["camera", "matrix"]);

/**
 * Should a stored image document's page image be straightened?
 * `setting` is Document.straighten: true/false decide; null means
 * automatically, for photos (camera/Matrix sources, or EXIF from a camera).
 */
export async function shouldStraighten(
  setting: boolean | null,
  source: string,
  original: Buffer,
): Promise<boolean> {
  if (setting !== null) return setting;
  return PHOTO_SOURCES.has(source) || (await isCameraPhoto(original));
}

/**
 * Does the image carry a camera's EXIF make or model? Phone photos do;
 * screenshots, scans and exported images usually don't. Used to decide which
 * images get straightened automatically.
 */
export async function isCameraPhoto(image: Buffer): Promise<boolean> {
  try {
    const meta = await sharp(image).metadata();
    if (!meta.exif) return false;
    const exif = exifReader(meta.exif);
    return Boolean(exif.Image?.Make || exif.Image?.Model);
  } catch {
    return false;
  }
}

export interface EnhanceResult {
  buffer: Buffer;
  enhanced: boolean;
  steps: string[];
  error?: string;
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Otsu's threshold for an 8-bit grayscale histogram. */
function otsu(gray: Uint8Array): number {
  const hist = new Array<number>(256).fill(0);
  for (const v of gray) hist[v]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let threshold = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

/**
 * Find the page in a small grayscale image: the largest 4-connected region
 * brighter than the Otsu threshold. Returns its bounding box when it looks
 * like a straight page on a darker background, else null.
 */
export function findPageBox(
  gray: Uint8Array,
  width: number,
  height: number,
): Box | null {
  const t = otsu(gray);
  // Need real separation between page and background
  let fg = 0;
  let fgSum = 0;
  let bgSum = 0;
  for (const v of gray) {
    if (v > t) {
      fg++;
      fgSum += v;
    } else bgSum += v;
  }
  const bg = gray.length - fg;
  if (fg === 0 || bg === 0) return null;
  if (fgSum / fg - bgSum / bg < 40) return null;

  const labels = new Int32Array(gray.length);
  const stack = new Int32Array(gray.length);
  let bestArea = 0;
  let bestLabel = 0;
  let bestBox: Box | null = null;
  let label = 0;
  for (let start = 0; start < gray.length; start++) {
    if (labels[start] || gray[start] <= t) continue;
    label++;
    let sp = 0;
    stack[sp++] = start;
    labels[start] = label;
    let area = 0;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    while (sp > 0) {
      const p = stack[--sp];
      area++;
      const x = p % width;
      const y = (p - x) / width;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x > 0 && !labels[p - 1] && gray[p - 1] > t) {
        labels[p - 1] = label;
        stack[sp++] = p - 1;
      }
      if (x < width - 1 && !labels[p + 1] && gray[p + 1] > t) {
        labels[p + 1] = label;
        stack[sp++] = p + 1;
      }
      if (y > 0 && !labels[p - width] && gray[p - width] > t) {
        labels[p - width] = label;
        stack[sp++] = p - width;
      }
      if (y < height - 1 && !labels[p + width] && gray[p + width] > t) {
        labels[p + width] = label;
        stack[sp++] = p + width;
      }
    }
    if (area > bestArea) {
      bestArea = area;
      bestLabel = label;
      bestBox = {
        left: minX,
        top: minY,
        width: maxX - minX + 1,
        height: maxY - minY + 1,
      };
    }
  }
  if (!bestBox) return null;
  const imageArea = width * height;
  const boxArea = bestBox.width * bestBox.height;
  // Page must be a big part of the photo, but not all of it
  if (boxArea < imageArea * 0.2 || boxArea > imageArea * 0.95) return null;
  // Shape check: fill each row between the region's leftmost and rightmost
  // pixel (so text and shadows inside the page don't count as holes). A
  // straight page fills its bounding box; a tilted page (a diamond in its
  // box) or an irregular blob does not.
  let filled = 0;
  for (let y = bestBox.top; y < bestBox.top + bestBox.height; y++) {
    let lo = -1;
    let hi = -1;
    const row = y * width;
    for (let x = bestBox.left; x < bestBox.left + bestBox.width; x++) {
      if (labels[row + x] === bestLabel) {
        if (lo < 0) lo = x;
        hi = x;
      }
    }
    if (lo >= 0) filled += hi - lo + 1;
  }
  if (filled / boxArea < 0.92) return null;
  return bestBox;
}

/** Clean up one photo of a document. */
export async function enhanceDocumentPhoto(
  input: Buffer,
): Promise<EnhanceResult> {
  const steps: string[] = [];
  try {
    // 1. Straighten the page when its outline is clear
    const straight = await straightenPhoto(input, { tidy: false });
    if (straight.applied) {
      steps.push("oriented", "straightened page");
      const buffer = await sharp(straight.buffer)
        .normalise({ lower: 1, upper: 99 })
        .sharpen({ sigma: 0.8 })
        .jpeg({ quality: 85, mozjpeg: true })
        .toBuffer();
      steps.push("normalized", "sharpened");
      return { buffer, enhanced: true, steps };
    }

    // Otherwise: orient and cap size
    const oriented = await sharp(input, { failOn: "none" })
      .rotate()
      .flatten({ background: "#ffffff" })
      .resize({
        width: ENHANCE_MAX_EDGE,
        height: ENHANCE_MAX_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .toBuffer({ resolveWithObject: true });
    steps.push("oriented");
    const { width, height } = oriented.info;

    // 2. Find the page on a small grayscale copy
    let crop: Box | null = null;
    const small = await sharp(oriented.data)
      .greyscale()
      .resize({
        width: ANALYSIS_EDGE,
        height: ANALYSIS_EDGE,
        fit: "inside",
      })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const box = findPageBox(
      new Uint8Array(small.data),
      small.info.width,
      small.info.height,
    );
    if (box) {
      const sx = width / small.info.width;
      const sy = height / small.info.height;
      // Shrink slightly so no background sliver remains at the edges
      const inset = 1;
      const left = Math.max(0, Math.round((box.left + inset) * sx));
      const top = Math.max(0, Math.round((box.top + inset) * sy));
      const right = Math.min(
        width,
        Math.round((box.left + box.width - inset) * sx),
      );
      const bottom = Math.min(
        height,
        Math.round((box.top + box.height - inset) * sy),
      );
      if (right - left > 100 && bottom - top > 100) {
        crop = { left, top, width: right - left, height: bottom - top };
      }
    }

    let pipeline = sharp(oriented.data);
    if (crop) {
      pipeline = pipeline.extract(crop);
      steps.push("cropped to page");
    } else {
      // Uniform borders (e.g. scanner margins); keep only a modest trim
      const trimmed = await sharp(oriented.data)
        .trim({ threshold: 20 })
        .toBuffer({ resolveWithObject: true })
        .catch(() => null);
      if (
        trimmed &&
        trimmed.info.width * trimmed.info.height < width * height * 0.98 &&
        trimmed.info.width * trimmed.info.height > width * height * 0.3
      ) {
        pipeline = sharp(trimmed.data);
        steps.push("trimmed borders");
      }
    }

    // 3. Contrast/brightness, light sharpen, encode
    const buffer = await pipeline
      .normalise({ lower: 1, upper: 99 })
      .sharpen({ sigma: 0.8 })
      .jpeg({ quality: 85, mozjpeg: true })
      .toBuffer();
    steps.push("normalized", "sharpened");
    return { buffer, enhanced: true, steps };
  } catch (error) {
    return {
      buffer: input,
      enhanced: false,
      steps,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
