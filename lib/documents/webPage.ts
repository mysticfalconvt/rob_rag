import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import prisma from "../prisma";
import { safeFetch, UnsafeUrlError } from "../web/safeFetch";
import { ingestDocument } from "./ingest";

/**
 * "Save a web page": fetch a page server-side (SSRF-guarded), keep the
 * readable article as Markdown with its title, site and fetch date, and file
 * it in the library like any other document. Raw HTML is never stored.
 */

export interface ReadablePage {
  title: string;
  site: string | null;
  byline: string | null;
  published: string | null;
  excerpt: string | null;
  markdown: string;
}

const BLOCK_TAGS = new Set([
  "P",
  "DIV",
  "SECTION",
  "ARTICLE",
  "MAIN",
  "HEADER",
  "FOOTER",
  "ASIDE",
  "FIGURE",
  "FIGCAPTION",
  "TABLE",
  "TR",
  "DL",
  "DT",
  "DD",
]);

/** The few DOM members the converter uses (linkedom nodes). */
interface DomNode {
  nodeType: number;
  tagName?: string;
  textContent: string | null;
  childNodes: ArrayLike<DomNode>;
  children?: ArrayLike<DomNode>;
  getAttribute?(name: string): string | null;
  remove?(): void;
}

const isBlockNode = (n: DomNode) =>
  n.nodeType === 1 &&
  (BLOCK_TAGS.has(n.tagName ?? "") ||
    /^(H[1-6]|UL|OL|PRE|BLOCKQUOTE|HR|TABLE|TBODY|THEAD|TR|TD|TH)$/.test(
      n.tagName ?? "",
    ));

const collapse = (s: string) => s.replace(/\s+/g, " ");

/** Small DOM → Markdown converter for readability output. */
export function htmlNodeToMarkdown(root: DomNode, baseUrl?: string): string {
  const out: string[] = [];

  const inline = (node: DomNode): string => {
    if (node.nodeType === 3) return collapse(node.textContent ?? "");
    if (node.nodeType !== 1) return "";
    const tag = node.tagName as string;
    const kids = () => Array.from(node.childNodes).map(inline).join("");
    switch (tag) {
      case "BR":
        return "  \n";
      case "STRONG":
      case "B": {
        const t = kids().trim();
        return t ? `**${t}**` : "";
      }
      case "EM":
      case "I": {
        const t = kids().trim();
        return t ? `*${t}*` : "";
      }
      case "CODE":
        return `\`${(node.textContent ?? "").replace(/`/g, "'")}\``;
      case "A": {
        const text = kids().trim();
        const href = node.getAttribute?.("href");
        if (!href || !text || href.startsWith("#")) return text;
        let abs = href;
        try {
          abs = new URL(href, baseUrl).toString();
        } catch {
          return text;
        }
        if (!/^https?:/i.test(abs)) return text;
        return `[${text}](${abs})`;
      }
      case "IMG": {
        const alt = (node.getAttribute?.("alt") ?? "").trim();
        return alt ? `[image: ${alt}]` : "";
      }
      case "SCRIPT":
      case "STYLE":
      case "NOSCRIPT":
        return "";
      default:
        return kids();
    }
  };

  const block = (node: DomNode, listDepth = 0): void => {
    if (node.nodeType === 3) {
      const t = collapse(node.textContent ?? "").trim();
      if (t) out.push(t);
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) {
      return;
    }
    const tag = (node.tagName as string | undefined) ?? "";
    const heading = tag.match(/^H([1-6])$/);
    if (heading) {
      const t = inline(node).trim();
      if (t) out.push(`${"#".repeat(Number(heading[1]))} ${t}`);
      return;
    }
    switch (tag) {
      case "SCRIPT":
      case "STYLE":
      case "NOSCRIPT":
      case "IFRAME":
      case "FORM":
      case "BUTTON":
        return;
      case "P": {
        const t = inline(node).trim();
        if (t) out.push(t);
        return;
      }
      case "PRE": {
        const t = (node.textContent ?? "").replace(/\n+$/, "");
        if (t.trim()) out.push(`\`\`\`\n${t.replace(/```/g, "'''")}\n\`\`\``);
        return;
      }
      case "BLOCKQUOTE": {
        const start = out.length;
        for (const child of Array.from(node.childNodes))
          block(child, listDepth);
        const quoted = out
          .splice(start)
          .join("\n\n")
          .split("\n")
          .map((l) => `> ${l}`)
          .join("\n");
        if (quoted.trim() !== ">") out.push(quoted);
        return;
      }
      case "UL":
      case "OL": {
        const items: string[] = [];
        let n = 1;
        for (const li of Array.from(node.children ?? [])) {
          if (li.tagName !== "LI") continue;
          const marker = tag === "OL" ? `${n++}.` : "-";
          const pad = "  ".repeat(listDepth);
          // Nested lists render below the item text
          const nested: string[] = [];
          const textParts: string[] = [];
          for (const c of Array.from(li.childNodes)) {
            if (
              c.nodeType === 1 &&
              (c.tagName === "UL" || c.tagName === "OL")
            ) {
              const start = out.length;
              block(c, listDepth + 1);
              nested.push(...out.splice(start));
            } else {
              textParts.push(inline(c));
            }
          }
          const text = collapse(textParts.join("")).trim();
          if (text) items.push(`${pad}${marker} ${text}`);
          items.push(...nested);
        }
        if (items.length) out.push(items.join("\n"));
        return;
      }
      case "TD":
      case "TH": {
        const t = inline(node).trim();
        if (t) out.push(t);
        return;
      }
      case "HR":
        out.push("---");
        return;
      default: {
        // Containers: blocks inside, or a run of inline content
        const children = Array.from(node.childNodes);
        const hasBlock = children.some((c) => isBlockNode(c));
        if (!hasBlock) {
          const t = inline(node).trim();
          if (t) out.push(t);
          return;
        }
        let run = "";
        for (const c of children) {
          if (isBlockNode(c)) {
            if (run.trim()) out.push(collapse(run).trim());
            run = "";
            block(c, listDepth);
          } else {
            run += inline(c);
          }
        }
        if (run.trim()) out.push(collapse(run).trim());
      }
    }
  };

  block(root);
  return out
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Pull the readable article out of a page. */
export function extractReadable(html: string, url: string): ReadablePage {
  const { document } = parseHTML(html);
  const meta = (name: string) =>
    document
      .querySelector(`meta[property="${name}"], meta[name="${name}"]`)
      ?.getAttribute("content")
      ?.trim() || null;
  const host = (() => {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return null;
    }
  })();
  const pageTitle = document.querySelector("title")?.textContent?.trim();

  let article: ReturnType<Readability<string>["parse"]> = null;
  try {
    article = new Readability(document as unknown as Document, {
      charThreshold: 200,
    }).parse();
  } catch {
    article = null;
  }

  let markdown = "";
  if (article?.content) {
    const { document: fragment } = parseHTML(
      `<!doctype html><html><body>${article.content}</body></html>`,
    );
    markdown = htmlNodeToMarkdown(fragment.body as unknown as DomNode, url);
  }
  if (!markdown) {
    // Readability gave up (very short page): fall back to the body text
    const { document: fresh } = parseHTML(html);
    for (const el of Array.from(
      fresh.querySelectorAll("script, style, noscript, nav, header, footer"),
    ) as unknown as DomNode[]) {
      el.remove?.();
    }
    markdown = htmlNodeToMarkdown(
      (fresh.body ?? fresh) as unknown as DomNode,
      url,
    );
  }

  return {
    title:
      article?.title?.trim() ||
      meta("og:title") ||
      pageTitle ||
      host ||
      "Saved web page",
    site: article?.siteName?.trim() || meta("og:site_name") || host,
    byline: article?.byline?.trim() || meta("author"),
    published: article?.publishedTime?.trim() || meta("article:published_time"),
    excerpt: article?.excerpt?.trim() || meta("description"),
    markdown: markdown.slice(0, 2_000_000),
  };
}

/** The stored "original": Markdown with a small header. */
export function renderSavedPage(
  page: ReadablePage,
  url: string,
  fetchedAt: Date,
): string {
  const lines = [
    `# ${page.title.replace(/\s+/g, " ")}`,
    "",
    `- Source: ${url}`,
    page.site ? `- Site: ${page.site}` : null,
    page.byline ? `- Author: ${page.byline}` : null,
    page.published ? `- Published: ${page.published}` : null,
    `- Saved: ${fetchedAt.toISOString().slice(0, 10)}`,
    "",
    "---",
    "",
    page.markdown,
    "",
  ].filter((l) => l !== null);
  return lines.join("\n");
}

/** Normalize a URL for sourceRef (drop the fragment). */
export function canonicalUrl(raw: string): string {
  const url = new URL(raw.trim());
  url.hash = "";
  return url.toString();
}

function filenameFor(title: string): string {
  const base = title
    .replace(/[^\p{L}\p{N} _-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return `${base || "web page"}.md`;
}

export class WebPageError extends Error {}

export interface SaveWebPageResult {
  id: string;
  title: string;
  duplicate: boolean;
  url: string;
}

export async function saveWebPage(
  rawUrl: string,
  options: {
    uploadedById: string | null;
    fetcher?: typeof safeFetch;
  },
): Promise<SaveWebPageResult> {
  let url: string;
  try {
    url = canonicalUrl(rawUrl);
  } catch {
    throw new WebPageError("That doesn't look like a valid URL");
  }
  const existing = await prisma.document.findFirst({
    where: { source: "web", sourceRef: url },
    select: { id: true, title: true },
  });
  if (existing) return { ...existing, duplicate: true, url };

  const fetcher = options.fetcher ?? safeFetch;
  let res: Awaited<ReturnType<typeof safeFetch>>;
  try {
    res = await fetcher(url);
  } catch (error) {
    if (error instanceof UnsafeUrlError) throw new WebPageError(error.message);
    throw new WebPageError(
      `Couldn't fetch the page: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (res.status >= 400) {
    throw new WebPageError(`The site answered with HTTP ${res.status}`);
  }
  const type = res.contentType.toLowerCase();
  const charset = type.match(/charset=([\w-]+)/)?.[1] ?? "utf-8";
  let text: string;
  try {
    text = new TextDecoder(charset).decode(res.body);
  } catch {
    text = res.body.toString("utf8");
  }
  const fetchedAt = new Date();
  let page: ReadablePage;
  if (type.includes("html") || (!type && /<html|<body/i.test(text))) {
    page = extractReadable(text, res.url);
  } else if (type.startsWith("text/plain") || type.includes("markdown")) {
    const host = new URL(res.url).hostname.replace(/^www\./, "");
    page = {
      title:
        text.split("\n")[0]?.replace(/^#\s*/, "").trim().slice(0, 150) || host,
      site: host,
      byline: null,
      published: null,
      excerpt: null,
      markdown: text.trim(),
    };
  } else {
    throw new WebPageError(
      `That link is not a web page (${type.split(";")[0] || "unknown type"}). Download the file and upload it instead.`,
    );
  }
  if (!page.markdown.trim()) {
    throw new WebPageError("Couldn't find any readable text on that page");
  }

  const body = renderSavedPage(page, url, fetchedAt);
  const { document, duplicate } = await ingestDocument({
    buffer: Buffer.from(body, "utf8"),
    filename: filenameFor(page.title),
    declaredMime: "text/markdown",
    source: "web",
    sourceRef: url,
    title: page.title.slice(0, 200),
    capturedAt: fetchedAt,
    uploadedById: options.uploadedById,
    hints: {
      "saved from": `web page ${url}${page.site ? ` (${page.site})` : ""}`,
    },
  });
  return { id: document.id, title: document.title, duplicate, url };
}
