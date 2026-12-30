import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

/**
 * Content-Security-Policy for every page and API response.
 *
 * - Scripts: Next.js app-router pages ship inline bootstrap scripts, so
 *   'unsafe-inline' is needed without a nonce setup ('unsafe-eval' only in dev
 *   for React Refresh). The value is in blocking third-party script origins,
 *   plugins (object-src), <base> hijacking and framing by other sites.
 * - Styles: React renders style="" attributes, so 'unsafe-inline'. Font
 *   Awesome and Geist fonts are bundled and self-hosted.
 * - Images: own API (thumbnails, page images, originals), data:/blob: (camera
 *   previews) and https: for Goodreads covers (served from several CDNs).
 * - Frames: the document viewer iframes same-origin PDFs.
 */
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
  "media-src 'self' blob:",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  {
    key: "Permissions-Policy",
    value: "camera=(self), microphone=(), geolocation=()",
  },
];

const nextConfig: NextConfig = {
  /* config options here */
  reactCompiler: true,
  async headers() {
    return [
      {
        // Everything except stored originals: Next.js won't let a route
        // override a header set here, and the file route sends its own
        // per-type CSP (sandbox for anything that isn't a PDF).
        source: "/:path((?!api/library/documents/[^/]+/file$).*)",
        headers: securityHeaders,
      },
      {
        // Always revalidate the service worker so updates roll out promptly
        source: "/sw.js",
        headers: [
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
  serverExternalPackages: [
    "imapflow",
    "mailparser",
    "pdf-parse",
    "pdfjs-dist",
    "@napi-rs/canvas",
    "sharp",
  ],
};

export default nextConfig;
