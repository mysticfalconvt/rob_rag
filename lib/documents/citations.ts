/**
 * Links from chat citations to the document library. Library chunks have
 * filePath "document://<id>" and (since indexing splits per page) a page
 * number. Older saved answers may lack pageNumber; their chunk text still
 * starts with the metadata header written by indexing.ts, which names the
 * page ("Document: … | Page 3"), so the page is recovered from there.
 *
 * Client-safe: no server imports.
 */

const DOCUMENT_PREFIX = "document://";

export function documentIdFromPath(filePath: string | null | undefined) {
  if (!filePath?.startsWith(DOCUMENT_PREFIX)) return null;
  const id = filePath.slice(DOCUMENT_PREFIX.length).split(/[/?#]/)[0];
  return id || null;
}

/** Split a library chunk into its metadata header and body. */
function splitChunk(chunk: string): { header: string | null; body: string } {
  if (!chunk.startsWith("Document: ")) return { header: null, body: chunk };
  const nl = chunk.indexOf("\n");
  if (nl === -1) return { header: chunk, body: "" };
  return { header: chunk.slice(0, nl), body: chunk.slice(nl).trimStart() };
}

/** Page number named in a chunk's metadata header, if any. */
export function pageFromChunk(chunk: string | null | undefined): number | null {
  if (!chunk) return null;
  const { header } = splitChunk(chunk);
  const m = header?.match(/\| Page (\d+)\s*$/);
  return m ? Number(m[1]) : null;
}

const SNIPPET_WORDS = 8;
const SNIPPET_MAX = 80;

/**
 * A short phrase from the chunk body to find and highlight on the document
 * page: its first few words. Null for summary chunks (the summary text is
 * not part of the document's pages).
 */
export function citationSnippet(chunk: string | null | undefined) {
  if (!chunk) return null;
  const { body } = splitChunk(chunk);
  if (!body || body.startsWith("Summary: ")) return null;
  const words = body.split(/\s+/).filter(Boolean);
  let snippet = "";
  for (const word of words.slice(0, SNIPPET_WORDS)) {
    const next = snippet ? `${snippet} ${word}` : word;
    if (next.length > SNIPPET_MAX) break;
    snippet = next;
  }
  if (!snippet && words[0]) snippet = words[0].slice(0, SNIPPET_MAX);
  return snippet || null;
}

/**
 * In-app link for a library citation: /documents/<id>?page=N&q=<snippet>.
 * Null when the source isn't a library document.
 */
export function documentCitationUrl(source: {
  filePath: string;
  chunk?: string | null;
  pageNumber?: number | null;
}): string | null {
  const id = documentIdFromPath(source.filePath);
  if (!id) return null;
  const page =
    typeof source.pageNumber === "number" && source.pageNumber > 0
      ? source.pageNumber
      : pageFromChunk(source.chunk);
  const params = new URLSearchParams();
  if (page) params.set("page", String(page));
  const q = citationSnippet(source.chunk);
  if (q) params.set("q", q);
  const qs = params.toString();
  return `/documents/${encodeURIComponent(id)}${qs ? `?${qs}` : ""}`;
}

/** Strip the indexing header so tooltips show the document text itself. */
export function citationPreview(chunk: string): string {
  const { header, body } = splitChunk(chunk);
  return header ? body.replace(/^Summary: /, "") : chunk;
}

/**
 * A regular expression that finds `query` in page text, tolerating
 * differences in whitespace and line breaks. Tries the whole phrase first,
 * then shorter prefixes, so a snippet that crosses a page-split boundary
 * still lands near the right place.
 */
export function highlightPatterns(query: string): RegExp[] {
  const words = query
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!words.length) return [];
  const lengths = [words.length, 5, 3].filter(
    (n, i, all) => n <= words.length && all.indexOf(n) === i,
  );
  return lengths.map((n) => new RegExp(words.slice(0, n).join("\\s+"), "gi"));
}
