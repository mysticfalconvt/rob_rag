import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { parseHTML } from "linkedom";

/**
 * Fetch a web page and pull out its readable text (title, headings,
 * paragraphs, lists, tables), for the read_webpage tool.
 *
 * Safety:
 *  - only http(s), and never a private, loopback or link-local address
 *    (checked again on every redirect), so a page can't steer the assistant
 *    at the home network;
 *  - size and time limits;
 *  - callers decide WHICH urls may be read (see lib/tools/webReaderTool.ts).
 */

const TIMEOUT_MS = 15_000;
const MAX_BYTES = 3_000_000;
const MAX_REDIRECTS = 4;
export const DEFAULT_MAX_CHARS = 24_000;

export interface ReadPage {
  url: string;
  title: string;
  text: string;
  truncated: boolean;
}

function isPrivateIPv4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT / Tailscale
    a >= 224 // multicast, reserved
  );
}

export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) return isPrivateIPv4(ip);
  const v6 = ip.toLowerCase();
  if (v6 === "::1" || v6 === "::") return true;
  const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIPv4(mapped[1]);
  return (
    v6.startsWith("fc") ||
    v6.startsWith("fd") || // unique local
    v6.startsWith("fe8") ||
    v6.startsWith("fe9") ||
    v6.startsWith("fea") ||
    v6.startsWith("feb") // link-local
  );
}

async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("That isn't a valid web address");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only http and https pages can be read");
  }
  if (url.username || url.password) {
    throw new Error("Addresses with credentials can't be read");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".lan") ||
    host.endsWith(".home")
  ) {
    throw new Error("Pages on the home network can't be read");
  }
  const addresses = isIP(host)
    ? [{ address: host }]
    : await lookup(host, { all: true }).catch(() => {
        throw new Error(`Couldn't find ${host}`);
      });
  if (
    addresses.length === 0 ||
    addresses.some((a) => isPrivateAddress(a.address))
  ) {
    throw new Error("Pages on the home network can't be read");
  }
  return url;
}

async function readBody(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
  }
  const buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  const charset =
    res.headers.get("content-type")?.match(/charset=([\w-]+)/i)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(buf);
  } catch {
    return buf.toString("utf8");
  }
}

/** Fetch following redirects by hand, checking every hop is a public address. */
async function fetchPublic(
  raw: string,
): Promise<{ res: Response; url: string }> {
  let current = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const url = await assertPublicUrl(current);
    const res = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; PageReader/1.0)",
        Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
        "Accept-Language": "en-US,en;q=0.8",
      },
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location)
        throw new Error(`Redirect without a location (${res.status})`);
      current = new URL(location, url).toString();
      continue;
    }
    return { res, url: url.toString() };
  }
  throw new Error("Too many redirects");
}

const DROP =
  "script,style,noscript,template,svg,canvas,iframe,form,button,input,select,nav,footer,aside,header [role=navigation],[aria-hidden=true],.cookie,.cookies,#cookie-banner,.advert,.ads,.ad,.newsletter,.subscribe,.share,.social,.related,.comments,#comments";

/** Readable text from HTML: the main article when there is one, else the body. */
export function extractReadableText(html: string): {
  title: string;
  text: string;
} {
  const { document } = parseHTML(html);
  const title =
    document
      .querySelector("meta[property='og:title']")
      ?.getAttribute("content") ||
    document.querySelector("title")?.textContent ||
    document.querySelector("h1")?.textContent ||
    "";
  for (const el of [...document.querySelectorAll(DROP)]) el.remove();
  // Site chrome inside <header> (logo, menus) but keep an article's own header
  for (const el of [
    ...document.querySelectorAll("body > header, body > div > header"),
  ])
    el.remove();

  // Menus, language pickers, tag clouds: blocks that are mostly links
  for (const el of [
    ...document.querySelectorAll("ul, ol, div, section, table"),
  ]) {
    const all = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!all || all.length > 3000) continue;
    const links = [...el.querySelectorAll("a")];
    // A few links (an infobox cell) or headlines (a news index) are content
    if (links.length < 4 || el.querySelector("h1, h2, h3, h4")) continue;
    const linked = links
      .map((a) => (a.textContent ?? "").replace(/\s+/g, " ").trim())
      .join(" ");
    if (linked.length / all.length > 0.65) el.remove();
  }

  const candidates = [
    ...document.querySelectorAll(
      "article, main, [role=main], #content, .content, .post, .entry-content, .article-body",
    ),
  ];
  const textLen = (el: Element) =>
    (el.textContent ?? "").replace(/\s+/g, " ").length;
  let root: Element | null = null;
  for (const c of candidates) if (!root || textLen(c) > textLen(root)) root = c;
  const body = document.body ?? document.documentElement;
  if (!root || (body && textLen(root) < textLen(body) * 0.25)) root = body;

  const lines: string[] = [];
  const walk = (el: Element) => {
    for (const child of [...el.children]) {
      const tag = child.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) {
        const t = clean(child.textContent);
        if (t) lines.push(`\n${"#".repeat(Number(tag[1]))} ${t}`);
      } else if (
        tag === "p" ||
        tag === "blockquote" ||
        tag === "pre" ||
        tag === "figcaption" ||
        tag === "dt" ||
        tag === "dd"
      ) {
        const t = clean(child.textContent);
        if (t) lines.push(tag === "blockquote" ? `> ${t}` : t);
      } else if (tag === "li") {
        const t = clean(child.textContent);
        if (t) lines.push(`- ${t}`);
      } else if (tag === "tr") {
        const cells = [...child.querySelectorAll("th,td")].map((c) =>
          clean(c.textContent),
        );
        if (cells.some(Boolean)) lines.push(`| ${cells.join(" | ")} |`);
      } else if (tag === "br") {
        // ignore
      } else if (child.children.length > 0) {
        walk(child);
      } else {
        const t = clean(child.textContent);
        if (t && t.length > 40) lines.push(t);
      }
    }
  };
  if (root) walk(root);
  let text = lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  // Pages built from bare text nodes (no tags around text): fall back
  if (text.length < 200 && root) text = clean(root.textContent);
  return { title: clean(title), text };
}

function clean(s: string | null | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim();
}

export async function readWebPage(
  raw: string,
  maxChars = DEFAULT_MAX_CHARS,
): Promise<ReadPage> {
  const { res, url } = await fetchPublic(raw);
  if (!res.ok) throw new Error(`The page returned HTTP ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  if (type.includes("application/pdf")) {
    throw new Error("That's a PDF; only web pages can be read");
  }
  const body = await readBody(res);
  let title = "";
  let text: string;
  if (type.includes("html") || /^\s*<(!doctype|html)/i.test(body)) {
    ({ title, text } = extractReadableText(body));
  } else if (
    type.startsWith("text/") ||
    type.includes("json") ||
    type.includes("xml")
  ) {
    text = body.trim();
  } else {
    throw new Error(`Can't read this kind of content (${type || "unknown"})`);
  }
  const truncated = text.length > maxChars;
  return {
    url,
    title,
    text: truncated ? text.slice(0, maxChars) : text,
    truncated,
  };
}
