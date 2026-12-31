/**
 * Find a document page in a photo and straighten it.
 *
 * 1. Segment "paper" pixels: bright and colourless (the darkest of R, G, B is
 *    high), so a white page separates from carpet, wood, keyboards and hands
 *    even when they're light. Otsu picks the threshold; a small erosion cuts
 *    thin bridges to other light things before taking the largest region.
 * 2. Trace the region's outline and pick its four corners from the convex
 *    hull (the quadrilateral of hull points with the largest area).
 * 3. Warp to a rectangle: a perspective (homography) fit to the corners fixes
 *    the camera angle ("keystone"); then the page's real edges, which bow when
 *    paper is curled or folded, drive a Coons-patch correction so they come
 *    out straight too.
 *
 * Pure TypeScript on raw pixels from sharp; no native image libraries.
 */

export interface Point {
  x: number;
  y: number;
}

export interface PageOutline {
  /** Corners in order: top-left, top-right, bottom-right, bottom-left */
  corners: [Point, Point, Point, Point];
  /** Outline points between corners: top, right, bottom, left edges */
  edges: [Point[], Point[], Point[], Point[]];
  /** How much of the photo the page covers (0–1) */
  coverage: number;
}

/** Otsu's threshold for 8-bit values. */
export function otsuThreshold(values: Uint8Array): number {
  const hist = new Array<number>(256).fill(0);
  for (const v of values) hist[v]++;
  const total = values.length;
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
    const between = wB * wF * (sumB / wB - (sum - sumB) / wF) ** 2;
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

function erode(
  mask: Uint8Array,
  w: number,
  h: number,
  r: number,
  outsideIsSet = false,
) {
  // Separable min filter (square structuring element)
  const tmp = new Uint8Array(mask.length);
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 1;
      for (let k = -r; k <= r && v; k++) {
        const xx = x + k;
        if (xx < 0 || xx >= w) {
          if (!outsideIsSet) v = 0;
        } else if (!mask[y * w + xx]) v = 0;
      }
      tmp[y * w + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 1;
      for (let k = -r; k <= r && v; k++) {
        const yy = y + k;
        if (yy < 0 || yy >= h) {
          if (!outsideIsSet) v = 0;
        } else if (!tmp[yy * w + x]) v = 0;
      }
      out[y * w + x] = v;
    }
  }
  return out;
}

function dilate(mask: Uint8Array, w: number, h: number, r: number) {
  const inv = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) inv[i] = mask[i] ? 0 : 1;
  const e = erode(inv, w, h, r, true);
  for (let i = 0; i < e.length; i++) e[i] = e[i] ? 0 : 1;
  return e;
}

/** Largest 4-connected region of a mask, as a new mask, plus its area. */
function largestRegion(mask: Uint8Array, w: number) {
  const labels = new Int32Array(mask.length);
  const stack = new Int32Array(mask.length);
  let label = 0;
  let bestLabel = 0;
  let bestArea = 0;
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || labels[s]) continue;
    label++;
    let sp = 0;
    let area = 0;
    stack[sp++] = s;
    labels[s] = label;
    while (sp) {
      const p = stack[--sp];
      area++;
      const x = p % w;
      const nbrs = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w];
      for (const q of nbrs) {
        if (q >= 0 && q < mask.length && mask[q] && !labels[q]) {
          labels[q] = label;
          stack[sp++] = q;
        }
      }
    }
    if (area > bestArea) {
      bestArea = area;
      bestLabel = label;
    }
  }
  const out = new Uint8Array(mask.length);
  if (bestLabel) {
    for (let i = 0; i < mask.length; i++) {
      if (labels[i] === bestLabel) out[i] = 1;
    }
  }
  return { mask: out, area: bestArea };
}

/** Fill holes (text, shadows inside the page): background not reachable from the border. */
function fillHoles(mask: Uint8Array, w: number, h: number) {
  const outside = new Uint8Array(mask.length);
  const stack: number[] = [];
  const push = (p: number) => {
    if (!mask[p] && !outside[p]) {
      outside[p] = 1;
      stack.push(p);
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  while (stack.length) {
    const p = stack.pop() as number;
    const x = p % w;
    if (x > 0) push(p - 1);
    if (x < w - 1) push(p + 1);
    if (p >= w) push(p - w);
    if (p < mask.length - w) push(p + w);
  }
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) out[i] = outside[i] ? 0 : 1;
  return out;
}

/** Boundary pixels of a filled region, in order around it (Moore tracing). */
function traceBoundary(mask: Uint8Array, w: number, h: number): Point[] {
  let start = -1;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) {
      start = i;
      break;
    }
  }
  if (start < 0) return [];
  const at = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === 1;
  // 8 directions clockwise starting west
  const dx = [-1, -1, 0, 1, 1, 1, 0, -1];
  const dy = [0, -1, -1, -1, 0, 1, 1, 1];
  const sx = start % w;
  const sy = (start - sx) / w;
  const out: Point[] = [{ x: sx, y: sy }];
  let cx = sx;
  let cy = sy;
  // "Arrived moving east", so the backtrack pixel is to the west (empty)
  let dir = 4;
  for (let steps = 0; steps < mask.length; steps++) {
    let found = false;
    for (let k = 0; k < 8; k++) {
      const d = (dir + 5 + k) % 8; // clockwise from just past the backtrack
      const nx = cx + dx[d];
      const ny = cy + dy[d];
      if (at(nx, ny)) {
        cx = nx;
        cy = ny;
        dir = d;
        found = true;
        break;
      }
    }
    if (!found) break;
    if (cx === sx && cy === sy) break;
    out.push({ x: cx, y: cy });
  }
  return out;
}

function cross(o: Point, a: Point, b: Point) {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function convexHull(points: Point[]): Point[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const lower: Point[] = [];
  for (const p of pts) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0
    )
      lower.pop();
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0
    )
      upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * Largest-area quadrilateral with vertices on the hull. The hull is first
 * thinned to ~40 points (corners survive thinning), then searched exhaustively
 * with the standard "best opposite point" shortcut.
 */
function maxAreaQuad(hull: Point[]): Point[] {
  let pts = hull;
  if (pts.length > 40) {
    const step = pts.length / 40;
    const keep = new Set<number>();
    for (let i = 0; i < 40; i++) keep.add(Math.floor(i * step));
    // Always keep the extreme points (likely corners)
    const ext = [
      (p: Point) => p.x + p.y,
      (p: Point) => p.x - p.y,
      (p: Point) => -p.x + p.y,
      (p: Point) => -p.x - p.y,
    ];
    for (const f of ext) {
      let bi = 0;
      for (let i = 1; i < pts.length; i++) if (f(pts[i]) > f(pts[bi])) bi = i;
      keep.add(bi);
    }
    pts = [...keep].sort((a, b) => a - b).map((i) => hull[i]);
  }
  const n = pts.length;
  if (n < 4) return pts;
  const tri = (a: Point, b: Point, c: Point) => Math.abs(cross(a, b, c)) / 2;
  let best = -1;
  let bestQuad: Point[] = pts.slice(0, 4);
  for (let i = 0; i < n; i++) {
    for (let k = i + 2; k < n; k++) {
      // Best j between i and k, best l between k and i (wrapping)
      let bj = -1;
      let aj = -1;
      for (let j = i + 1; j < k; j++) {
        const a = tri(pts[i], pts[j], pts[k]);
        if (a > aj) {
          aj = a;
          bj = j;
        }
      }
      let bl = -1;
      let al = -1;
      for (let l = k + 1; l < n + i; l++) {
        const a = tri(pts[k], pts[l % n], pts[i]);
        if (a > al) {
          al = a;
          bl = l % n;
        }
      }
      if (bj < 0 || bl < 0) continue;
      if (aj + al > best) {
        best = aj + al;
        bestQuad = [pts[i], pts[bj], pts[k], pts[bl]];
      }
    }
  }
  return bestQuad;
}

/** Order four points TL, TR, BR, BL. */
function orderCorners(q: Point[]): [Point, Point, Point, Point] {
  const c = {
    x: q.reduce((s, p) => s + p.x, 0) / 4,
    y: q.reduce((s, p) => s + p.y, 0) / 4,
  };
  const sorted = [...q].sort(
    (a, b) =>
      Math.atan2(a.y - c.y, a.x - c.x) - Math.atan2(b.y - c.y, b.x - c.x),
  );
  // atan2 order from -π: TL-ish first after rotation; pick TL as min x+y
  let start = 0;
  for (let i = 1; i < 4; i++) {
    if (sorted[i].x + sorted[i].y < sorted[start].x + sorted[start].y)
      start = i;
  }
  const o = [0, 1, 2, 3].map((i) => sorted[(start + i) % 4]);
  return [o[0], o[1], o[2], o[3]];
}

function insideConvex(q: Point[], x: number, y: number) {
  let sign = 0;
  for (let i = 0; i < q.length; i++) {
    const c = cross(q[i], q[(i + 1) % q.length], { x, y });
    if (c === 0) continue;
    const sg = c > 0 ? 1 : -1;
    if (sign && sg !== sign) return false;
    sign = sg;
  }
  return true;
}

/**
 * Corners of a page mask, scored by how well the quadrilateral matches the
 * mask (intersection over union; 1 = a perfect quadrilateral).
 */
function quadFromMask(
  mask: Uint8Array,
  w: number,
  h: number,
):
  | { why: string }
  | {
      score: number;
      corners: [Point, Point, Point, Point];
      boundary: Point[];
      coverage: number;
    } {
  let area = 0;
  for (const v of mask) area += v;
  const coverage = area / (w * h);
  if (coverage < 0.15 || coverage > 0.97)
    return { why: `coverage ${coverage.toFixed(2)}` };
  const boundary = traceBoundary(mask, w, h);
  if (boundary.length < 20) return { why: "short boundary" };
  const quad = maxAreaQuad(convexHull(boundary));
  if (quad.length !== 4) return { why: "no quad" };
  const corners = orderCorners(quad);
  // Not a sliver: each side reasonably long
  const side = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const sides = [0, 1, 2, 3].map((i) => side(corners[i], corners[(i + 1) % 4]));
  if (Math.min(...sides) < Math.min(w, h) * 0.2) return { why: "short side" };
  let inter = 0;
  let union = 0;
  const minX = Math.max(0, Math.floor(Math.min(...corners.map((c) => c.x))));
  const maxX = Math.min(w - 1, Math.ceil(Math.max(...corners.map((c) => c.x))));
  const minY = Math.max(0, Math.floor(Math.min(...corners.map((c) => c.y))));
  const maxY = Math.min(h - 1, Math.ceil(Math.max(...corners.map((c) => c.y))));
  let quadPixels = 0;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (!insideConvex(corners, x, y)) continue;
      quadPixels++;
      if (mask[y * w + x]) inter++;
    }
  }
  union = area + quadPixels - inter;
  return { score: union ? inter / union : 0, corners, boundary, coverage };
}

/** How much colour counts against a pixel being paper. */
const COLOUR_PENALTY = 1.5;
/** Shape score (IoU with its quadrilateral) a page outline needs. */
const GOOD_SHAPE = 0.9;

/**
 * Best shape wins, except that a clearly larger outline that is still a clean
 * quadrilateral beats a smaller one: dark bands across a page (a table
 * header, a shadow) can cut off a tidy-looking part of it.
 */
function betterOutline(
  a: { score: number; coverage: number },
  b: { score: number; coverage: number },
): boolean {
  const aGood = a.score >= GOOD_SHAPE;
  const bGood = b.score >= GOOD_SHAPE;
  if (aGood && bGood) {
    if (a.coverage > b.coverage * 1.25) return true;
    if (b.coverage > a.coverage * 1.25) return false;
  }
  return a.score > b.score;
}

type Quad = {
  score: number;
  corners: [Point, Point, Point, Point];
  boundary: Point[];
  coverage: number;
};

/** The page quadrilateral from one way of telling paper from background. */
function bestQuad(
  rgb: Uint8Array,
  w: number,
  h: number,
  colourPenalty: number,
): Quad | { reason: string } {
  const fail = (reason: string) => ({ reason });
  const n = w * h;
  // How paper-like each pixel is: bright, and with colourPenalty also grey
  const white = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = rgb[i * 3];
    const g = rgb[i * 3 + 1];
    const b = rgb[i * 3 + 2];
    const lo = Math.min(r, g, b);
    const hi = Math.max(r, g, b);
    white[i] = Math.max(0, Math.round(lo - colourPenalty * (hi - lo)));
  }
  const t = otsuThreshold(white);
  let fgSum = 0;
  let fg = 0;
  let bgSum = 0;
  for (const v of white) {
    if (v > t) {
      fg++;
      fgSum += v;
    } else bgSum += v;
  }
  if (!fg || fg === n) return fail("no foreground");
  if (fgSum / fg - bgSum / (n - fg) < 35) return fail("low contrast");

  const raw = new Uint8Array(n);
  for (let i = 0; i < n; i++) raw[i] = white[i] > t ? 1 : 0;

  // Paper photos go wrong in different ways: text and table rules can split
  // a page into pieces, while filling or closing gaps can glue it to a light
  // floor or patterned carpet. Try a few cleanups and keep the one whose
  // shape is most like a clean quadrilateral.
  const r = Math.max(1, Math.round(Math.min(w, h) / 120));
  const finish = (m: Uint8Array, rr: number) => {
    const region = largestRegion(erode(m, w, h, rr), w);
    return fillHoles(dilate(region.mask, w, h, rr), w, h);
  };
  const candidates = [
    () => finish(raw, r),
    () => finish(raw, r * 2),
    () => finish(fillHoles(raw, w, h), r),
    () => finish(erode(dilate(raw, w, h, r), w, h, r, true), r),
  ];
  let best: Quad | null = null;
  let lastWhy = "no page";
  for (const make of candidates) {
    const mask = make();
    const found = quadFromMask(mask, w, h);
    if ("why" in found) {
      lastWhy = found.why;
      continue;
    }
    if (!best || betterOutline(found, best)) best = found;
  }
  if (!best) return fail(lastWhy);
  if (best.score < GOOD_SHAPE)
    return fail(`shape score ${best.score.toFixed(2)}`);
  return best;
}

/**
 * Find the page outline in a small RGB image (3 channels, row-major).
 * Gives a reason instead when there's no convincing page (then leave the
 * photo alone).
 */
export function findPageOutline(
  rgb: Uint8Array,
  w: number,
  h: number,
): { outline: PageOutline } | { reason: string } {
  let found = bestQuad(rgb, w, h, 0);
  // Brightness alone can't tell the shadowed end of a page from a light
  // wooden desk, so when it gives a ragged shape, try again counting colour
  // against paper (not first: that hurts coloured cards and certificates)
  if ("reason" in found && found.reason.startsWith("shape score")) {
    const retry = bestQuad(rgb, w, h, COLOUR_PENALTY);
    if (!("reason" in retry)) found = retry;
  }
  if ("reason" in found) return { reason: found.reason };
  const { corners, boundary, coverage } = found;

  // Split the traced outline into the four edges between corners
  const nearest = (c: Point) => {
    let bi = 0;
    let bd = Number.POSITIVE_INFINITY;
    for (let i = 0; i < boundary.length; i++) {
      const d = (boundary[i].x - c.x) ** 2 + (boundary[i].y - c.y) ** 2;
      if (d < bd) {
        bd = d;
        bi = i;
      }
    }
    return bi;
  };
  const idx = corners.map(nearest);
  const segment = (a: number, b: number) => {
    const out: Point[] = [];
    const len = boundary.length;
    // Walk forward from a to b
    for (let i = a; ; i = (i + 1) % len) {
      out.push(boundary[i]);
      if (i === b || out.length > len) break;
    }
    return out;
  };
  // The trace may run either way round; make edges go TL→TR→BR→BL
  let edges = [0, 1, 2, 3].map((i) => segment(idx[i], idx[(i + 1) % 4]));
  const total = edges.reduce((s, e) => s + e.length, 0);
  if (total > boundary.length * 1.05) {
    // Wrong direction: walk backwards instead
    edges = [0, 1, 2, 3].map((i) =>
      segment(idx[(i + 1) % 4], idx[i]).reverse(),
    );
  }
  return {
    outline: {
      corners,
      edges: [edges[0], edges[1], edges[2], edges[3]],
      coverage,
    },
  };
}

/** 3×3 homography mapping unit-square-ish dst rect corners → src corners. */
function homography(src: Point[], dst: Point[]): number[] {
  // Solve 8 unknowns: h11..h32 with h33 = 1
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = dst[i];
    const { x: u, y: v } = src[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  // Gaussian elimination
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++)
      if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  const hm = b.map((v, i) => v / A[i][i]);
  return [...hm, 1];
}

function applyH(H: number[], x: number, y: number): Point {
  const d = H[6] * x + H[7] * y + H[8];
  return {
    x: (H[0] * x + H[1] * y + H[2]) / d,
    y: (H[3] * x + H[4] * y + H[5]) / d,
  };
}

function invertH(H: number[]): number[] {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    A / det,
    -(b * i - c * h) / det,
    (b * f - c * e) / det,
    B / det,
    (a * i - c * g) / det,
    -(a * f - c * d) / det,
    C / det,
    -(a * h - b * g) / det,
    (a * e - b * d) / det,
  ];
}

/**
 * Fit an edge's bow: offset d(s) from the straight side, s∈[0,1] along it,
 * as d = s(1−s)(a + b·s), which is zero at both corners and can express a
 * single bow or a gentle S. Points far from the fit are dropped and the fit
 * repeated, so a thumb or a cable touching the edge doesn't bend the page.
 */
export function fitEdgeOffset(
  samples: { s: number; d: number }[],
  size: number,
): (s: number) => number {
  let pts = samples.filter((p) => p.s > 0.03 && p.s < 0.97);
  let a = 0;
  let b = 0;
  for (let iter = 0; iter < 5 && pts.length >= 6; iter++) {
    let s11 = 0;
    let s12 = 0;
    let s22 = 0;
    let r1 = 0;
    let r2 = 0;
    for (const { s, d } of pts) {
      const f1 = s * (1 - s);
      const f2 = f1 * s;
      s11 += f1 * f1;
      s12 += f1 * f2;
      s22 += f2 * f2;
      r1 += f1 * d;
      r2 += f2 * d;
    }
    const det = s11 * s22 - s12 * s12;
    if (Math.abs(det) < 1e-12) break;
    a = (r1 * s22 - r2 * s12) / det;
    b = (s11 * r2 - s12 * r1) / det;
    const res = pts.map(({ s, d }) => Math.abs(d - s * (1 - s) * (a + b * s)));
    const sorted = [...res].sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)];
    const limit = Math.max(size * 0.004, median * 2.5);
    const kept = pts.filter((_, i) => res[i] <= limit);
    if (kept.length === pts.length) break;
    pts = kept;
  }
  return (s) => s * (1 - s) * (a + b * s);
}

export interface WarpPlan {
  width: number;
  height: number;
  /** Output pixel (x, y) → source pixel position */
  map: (x: number, y: number) => Point;
  /** Largest distance (as a fraction of page size) an edge bowed from straight */
  curl: number;
}

/**
 * Build the output-to-source mapping for an outline found at `scale` times
 * smaller than the full image.
 */
export function planWarp(outline: PageOutline, scale: number): WarpPlan {
  const C = outline.corners.map((p) => ({ x: p.x * scale, y: p.y * scale }));
  const side = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const width = Math.round(Math.max(side(C[0], C[1]), side(C[3], C[2])));
  const height = Math.round(Math.max(side(C[0], C[3]), side(C[1], C[2])));
  const rect = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
  // rect → photo
  const H = homography(C, rect);
  const Hinv = invertH(H);

  // Edges in rectified coordinates: where would the page's real outline land
  // after the perspective fix? Straight sides would land on the rectangle.
  const toRect = (pts: Point[]) =>
    pts.map((p) => applyH(Hinv, p.x * scale, p.y * scale));
  const [topE, rightE, bottomE, leftE] = outline.edges.map(toRect);
  const top = fitEdgeOffset(
    topE.map((p) => ({ s: p.x / width, d: p.y })),
    height,
  );
  const bottom = fitEdgeOffset(
    bottomE.map((p) => ({ s: p.x / width, d: p.y - height })),
    height,
  );
  const left = fitEdgeOffset(
    leftE.map((p) => ({ s: p.y / height, d: p.x })),
    width,
  );
  const right = fitEdgeOffset(
    rightE.map((p) => ({ s: p.y / height, d: p.x - width })),
    width,
  );
  // How far the fitted edges bow, as a fraction of the page
  let curl = 0;
  for (let i = 1; i < 20; i++) {
    const s = i / 20;
    curl = Math.max(
      curl,
      Math.abs(top(s)) / height,
      Math.abs(bottom(s)) / height,
      Math.abs(left(s)) / width,
      Math.abs(right(s)) / width,
    );
  }

  // Only bother with the curl correction when edges clearly bow, and never
  // when they bow wildly (then the outline is probably wrong).
  const useCoons = curl > 0.006 && curl < 0.1;
  if (!useCoons) {
    return { width, height, map: (x, y) => applyH(H, x, y), curl };
  }
  // Coons patch over the four fitted edges (in rectified coordinates):
  // the blend of the two ruled surfaces minus the bilinear corner surface.
  const coons = (u: number, v: number): Point => {
    const t = { x: u * width, y: top(u) };
    const bo = { x: u * width, y: height + bottom(u) };
    const l = { x: left(v), y: v * height };
    const r = { x: width + right(v), y: v * height };
    return {
      x: (1 - v) * t.x + v * bo.x + (1 - u) * l.x + u * r.x - u * width,
      y: (1 - v) * t.y + v * bo.y + (1 - u) * l.y + u * r.y - v * height,
    };
  };
  // The mapping must not fold over itself (that mirrors text); check that
  // it keeps increasing across a grid, else settle for the perspective fix.
  const N = 24;
  for (let j = 0; j <= N; j++) {
    for (let i = 0; i < N; i++) {
      const a = coons(i / N, j / N);
      const b = coons((i + 1) / N, j / N);
      const c = coons(j / N, i / N);
      const d = coons(j / N, (i + 1) / N);
      if (b.x <= a.x || d.y <= c.y) {
        return { width, height, map: (x, y) => applyH(H, x, y), curl };
      }
    }
  }
  return {
    width,
    height,
    curl,
    map: (x, y) => {
      const p = coons(x / width, y / height);
      return applyH(H, p.x, p.y);
    },
  };
}

/**
 * Render the warp: bilinear sampling of an RGB source. The mapping is
 * evaluated on a coarse grid and interpolated, which keeps a 12-megapixel
 * page to well under a second.
 */
export function renderWarp(
  src: Uint8Array,
  sw: number,
  sh: number,
  plan: WarpPlan,
  channels = 3,
): Uint8Array {
  const { width: W, height: Hh } = plan;
  const out = new Uint8Array(W * Hh * channels);
  const G = 16; // grid cell size in output pixels
  const gw = Math.ceil(W / G) + 1;
  const gh = Math.ceil(Hh / G) + 1;
  const gx = new Float64Array(gw * gh);
  const gy = new Float64Array(gw * gh);
  for (let j = 0; j < gh; j++) {
    for (let i = 0; i < gw; i++) {
      const p = plan.map(Math.min(i * G, W), Math.min(j * G, Hh));
      gx[j * gw + i] = p.x;
      gy[j * gw + i] = p.y;
    }
  }
  for (let y = 0; y < Hh; y++) {
    const j = Math.min(Math.floor(y / G), gh - 2);
    const fy = (y - j * G) / G;
    for (let x = 0; x < W; x++) {
      const i = Math.min(Math.floor(x / G), gw - 2);
      const fx = (x - i * G) / G;
      const a = j * gw + i;
      const sx =
        (1 - fy) * ((1 - fx) * gx[a] + fx * gx[a + 1]) +
        fy * ((1 - fx) * gx[a + gw] + fx * gx[a + gw + 1]);
      const sy =
        (1 - fy) * ((1 - fx) * gy[a] + fx * gy[a + 1]) +
        fy * ((1 - fx) * gy[a + gw] + fx * gy[a + gw + 1]);
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const o = (y * W + x) * channels;
      if (x0 < 0 || y0 < 0 || x0 >= sw - 1 || y0 >= sh - 1) {
        for (let c = 0; c < channels; c++) out[o + c] = 255;
        continue;
      }
      const ax = sx - x0;
      const ay = sy - y0;
      const p00 = (y0 * sw + x0) * channels;
      const p10 = p00 + channels;
      const p01 = p00 + sw * channels;
      const p11 = p01 + channels;
      for (let c = 0; c < channels; c++) {
        out[o + c] =
          (1 - ay) * ((1 - ax) * src[p00 + c] + ax * src[p10 + c]) +
          ay * ((1 - ax) * src[p01 + c] + ax * src[p11 + c]);
      }
    }
  }
  return out;
}
