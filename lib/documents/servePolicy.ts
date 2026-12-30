/**
 * How a stored original may be sent to the browser.
 *
 * Only PDFs and common raster images are ever shown inline. Text-like
 * originals (Markdown, plain text, CSV, JSON, HTML, email bodies) are sent as
 * text/plain so the browser never renders them as markup. Everything else
 * (SVG, DOCX, TIFF, unknown) is a download with a neutral type.
 */

const INLINE_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
]);

const TEXT_LIKE_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/html",
  "application/json",
  "message/rfc822",
]);

export interface ServePolicy {
  contentType: string;
  disposition: "inline" | "attachment";
  /** Extra security headers for the response. */
  headers: Record<string, string>;
}

export function servePolicyFor(
  storedMime: string | null | undefined,
  options: { download?: boolean } = {},
): ServePolicy {
  const mime = (storedMime || "").split(";")[0].trim().toLowerCase();
  const headers: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  };

  if (mime === "application/pdf") {
    // No CSP sandbox here: browsers refuse to run their built-in PDF viewer
    // in a sandboxed document, which would break the same-origin iframe.
    return {
      contentType: "application/pdf",
      disposition: options.download ? "attachment" : "inline",
      headers,
    };
  }

  headers["Content-Security-Policy"] =
    "sandbox; default-src 'none'; frame-ancestors 'self'";

  if (INLINE_IMAGE_TYPES.has(mime)) {
    return {
      contentType: mime,
      disposition: options.download ? "attachment" : "inline",
      headers,
    };
  }

  if (TEXT_LIKE_TYPES.has(mime) || mime.startsWith("text/")) {
    return {
      contentType: "text/plain; charset=utf-8",
      disposition: options.download ? "attachment" : "inline",
      headers,
    };
  }

  return {
    contentType: "application/octet-stream",
    disposition: "attachment",
    headers,
  };
}
