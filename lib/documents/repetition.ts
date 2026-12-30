/**
 * Detection and cleanup of degenerate repetition in model output. Vision OCR
 * models occasionally fall into loops (empty Markdown table rows, a line or a
 * single character repeated until max_tokens), which wastes minutes per page
 * and pollutes search.
 */

const MIN_LINE_REPEATS = 12;
const MIN_EMPTY_ROW_REPEATS = 8;
const MIN_UNIT_REPEATS = 12;
/** A periodic tail must also be this long (dot leaders are legitimate). */
const MIN_PERIODIC_SPAN = 240;
const MAX_UNIT = 60;

/** A line with no real content, e.g. "| | | |" or "|---|---|". */
const isEmptyRow = (line: string) => /^[\s|:\-*_]*$/.test(line);

/**
 * If the text ends in a repetition loop, return the index where the loop
 * starts (after keeping one copy of the repeated content); otherwise -1.
 */
export function findRepetitionStart(text: string): number {
  // 1. The same line (or contentless table rows) over and over
  const lines = text.split("\n");
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  if (lines.length >= MIN_EMPTY_ROW_REPEATS) {
    const last = lines[lines.length - 1].trim();
    const needed = isEmptyRow(last) ? MIN_EMPTY_ROW_REPEATS : MIN_LINE_REPEATS;
    const same = (l: string) =>
      l.trim() === last ||
      (isEmptyRow(last) && isEmptyRow(l) && l.trim() !== "");
    let run = 0;
    for (let i = lines.length - 1; i >= 0 && same(lines[i]); i--) run++;
    // A partial last line may still be streaming; also check the one before
    if (run < needed && lines.length > needed) {
      const prev = lines[lines.length - 2].trim();
      if (prev.startsWith(last) || last.startsWith(prev)) {
        let run2 = 0;
        for (let i = lines.length - 2; i >= 0; i--) {
          const l = lines[i].trim();
          if (l === prev || (isEmptyRow(prev) && isEmptyRow(l) && l !== "")) {
            run2++;
          } else break;
        }
        if (run2 >= needed) run = run2 + 1;
      }
    }
    if (run >= needed) {
      const keep = isEmptyRow(last) ? 0 : 1;
      const startLine = lines.length - run + keep;
      return lines.slice(0, startLine).join("\n").length;
    }
  }

  // 2. A short unit repeated back to back ("||||", "ab ab ab ", "0.00 0.00")
  const tail = text.slice(-MAX_UNIT * MIN_UNIT_REPEATS);
  for (let unit = 1; unit <= MAX_UNIT; unit++) {
    const span = Math.max(unit * MIN_UNIT_REPEATS, MIN_PERIODIC_SPAN);
    if (span > tail.length) break;
    const window = tail.slice(-span);
    let periodic = true;
    for (let i = unit; i < window.length; i++) {
      if (window[i] !== window[i - unit]) {
        periodic = false;
        break;
      }
    }
    if (!periodic) continue;
    // Whitespace-only periods are legitimate (indentation, blank space)
    if (window.slice(0, unit).trim() === "") continue;
    let start = text.length - span;
    while (start - unit >= 0 && text[start - 1] === text[start - 1 + unit]) {
      start--;
    }
    return Math.min(text.length, start + unit);
  }
  return -1;
}

/**
 * Clean finished OCR text: drop contentless table rows beyond a table's
 * header separator and collapse any line repeated more than three times.
 */
export function cleanOcrText(text: string): string {
  const cut = findRepetitionStart(text);
  const base = cut >= 0 ? text.slice(0, cut) : text;
  const out: string[] = [];
  let prev = "";
  let repeats = 0;
  const lines = base.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    // "| | |" rows carry nothing, unless they are a table's (blank) header
    const next = lines[i + 1]?.trim() ?? "";
    const isHeader = /^\|?\s*:?-{3,}/.test(next);
    if (/^\|[\s|]*\|$/.test(trimmed) && !isHeader) continue;
    if (trimmed && trimmed === prev) {
      repeats++;
      if (repeats >= 3) continue;
    } else {
      repeats = 0;
    }
    prev = trimmed;
    out.push(line);
  }
  return out
    .join("\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
}
