"use client";

import Link from "next/link";
import { type ReactNode, useId, useMemo, useState } from "react";
import {
  citationPreview,
  documentCitationUrl,
  documentIdFromPath,
  pageFromChunk,
} from "@/lib/documents/citations";
import {
  getSourceDisplayName,
  getSourceIcon,
  type Source,
} from "@/types/source";
import styles from "./SourceCitation.module.css";

/**
 * Where an internal source opens: library documents on their page, Goodreads
 * books on the Books page with the book open (goodreads://<userId>/<bookId>),
 * everything else in the file viewer.
 */
export function internalSourceHref(source: Source): string {
  const path = source.filePath;
  if (path.startsWith("document://")) {
    return `/documents/${path.slice("document://".length)}`;
  }
  if (path.startsWith("goodreads://")) {
    const bookId = path.slice("goodreads://".length).split("/")[1];
    if (bookId) return `/books?book=${encodeURIComponent(bookId)}`;
  }
  return `/files/${encodeURIComponent(path)}?chunk=${encodeURIComponent(source.chunk)}`;
}

/** One row in the list: duplicates (same page or chunk) merged. */
interface Item {
  key: string;
  href: string;
  external: boolean;
  title: string;
  /** Site for web pages, page number / match for documents */
  meta: string;
  snippet: string;
  /** The page was opened and read, not just seen in search results */
  read: boolean;
  /** Linked in the answer, or judged relevant to it */
  used: boolean;
  /** Letter or emoji for the badge */
  mark: string;
  hue: number;
  kind: string;
}

function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    const s = u.toString();
    return s.endsWith("/") ? s.slice(0, -1) : s;
  } catch {
    return url;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** Stable colour per site, so the same site looks the same everywhere. */
function hueOf(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h % 360;
}

/** URLs the answer links to (markdown links and bare URLs). */
function linkedUrls(answer: string): Set<string> {
  const out = new Set<string>();
  for (const m of answer.matchAll(/https?:\/\/[^\s)<>\]"']+/g)) {
    out.add(normalizeUrl(m[0].replace(/[.,;:!?]+$/, "")));
  }
  return out;
}

function buildItems(sources: Source[], answer: string): Item[] {
  const linked = linkedUrls(answer);
  const byKey = new Map<string, Item>();
  for (const source of sources) {
    const external = /^https?:\/\//i.test(source.filePath);
    if (external) {
      const key = normalizeUrl(source.filePath);
      const host = hostOf(source.filePath);
      const existing = byKey.get(key);
      const read = source.source === "web_page";
      if (existing) {
        existing.read ||= read;
        if (!existing.snippet && source.chunk) existing.snippet = source.chunk;
        if (existing.title === host && source.fileName)
          existing.title = source.fileName;
        continue;
      }
      byKey.set(key, {
        key,
        href: source.filePath,
        external: true,
        title: source.fileName || host,
        meta: host,
        snippet: source.chunk ?? "",
        read,
        used: linked.has(key),
        mark: (host[0] ?? "?").toUpperCase(),
        hue: hueOf(host),
        kind: getSourceDisplayName(source.source),
      });
      continue;
    }

    const isLibrary = Boolean(documentIdFromPath(source.filePath));
    const page = isLibrary
      ? (source.pageNumber ?? pageFromChunk(source.chunk))
      : null;
    const title =
      isLibrary &&
      (!source.fileName || source.fileName.startsWith("document://"))
        ? "Document"
        : source.fileName;
    const key = `${source.filePath}#${page ?? source.chunk.slice(0, 40)}`;
    if (byKey.has(key)) continue;
    byKey.set(key, {
      key,
      href: isLibrary
        ? (documentCitationUrl(source) ?? internalSourceHref(source))
        : internalSourceHref(source),
      external: false,
      title,
      meta: [
        getSourceDisplayName(source.source),
        page ? `p. ${page}` : "",
        source.score ? `${Math.round(source.score * 100)}% match` : "",
      ]
        .filter(Boolean)
        .join(" · "),
      snippet: isLibrary ? citationPreview(source.chunk) : source.chunk,
      read: false,
      used: source.isReferenced !== false,
      mark: getSourceIcon(source.source),
      hue: 220,
      kind: getSourceDisplayName(source.source),
    });
  }
  const items = [...byKey.values()];
  // Web pages the answer didn't link: count opened pages as used, unless the
  // answer linked some (then those are the real citations)
  const anyLinked = items.some((i) => i.external && i.used);
  if (!anyLinked)
    for (const i of items) if (i.external && i.read) i.used = true;
  return items;
}

function Row({ item }: { item: Item }) {
  const body = (
    <>
      <span
        className={styles.mark}
        style={
          item.external
            ? { backgroundColor: `hsl(${item.hue} 45% 42%)` }
            : undefined
        }
        aria-hidden
      >
        {item.mark}
      </span>
      <span className={styles.rowText}>
        <span className={styles.rowTitle}>
          {item.title}
          {item.read && (
            <span className={styles.readTag} title="Page was opened and read">
              read
            </span>
          )}
        </span>
        <span className={styles.rowMeta}>{item.meta}</span>
        {item.snippet && (
          <span className={styles.rowSnippet}>
            {item.snippet.length > 220
              ? `${item.snippet.slice(0, 220)}…`
              : item.snippet}
          </span>
        )}
      </span>
    </>
  );
  return (
    <li>
      {item.external ? (
        <a
          href={item.href}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.row}
        >
          {body}
        </a>
      ) : (
        <Link href={item.href} className={styles.row}>
          {body}
        </Link>
      )}
    </li>
  );
}

interface SourceCitationProps {
  sources: Source[];
  /** The answer text: links in it mark which sources were cited */
  answer?: string;
  /** Shown first on the footer line (the "answered from" chip) */
  badge?: ReactNode;
}

export default function SourceCitation({
  sources,
  answer = "",
  badge,
}: SourceCitationProps) {
  const [open, setOpen] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const listId = useId();
  const items = useMemo(
    () => buildItems(sources ?? [], answer),
    [sources, answer],
  );

  if (items.length === 0) {
    return badge ? (
      <div className={`${styles.footer} ${styles.footerOnly}`}>{badge}</div>
    ) : null;
  }

  const used = items.filter((i) => i.used);
  const others = items.filter((i) => !i.used);
  // Without a split there's nothing to hide behind "Also looked at"
  const primary = used.length > 0 ? used : others;
  const secondary = used.length > 0 ? others : [];
  const preview = [...primary, ...secondary];

  // Distinct sites / kinds for the summary
  const names: string[] = [];
  for (const i of preview) {
    const name = i.external ? i.meta : i.kind;
    if (!names.includes(name)) names.push(name);
  }
  const shown = names.slice(0, 3);
  const marks: Item[] = [];
  for (const i of preview) {
    if (marks.length >= 4) break;
    if (!marks.some((m) => m.mark === i.mark && m.hue === i.hue)) marks.push(i);
  }

  return (
    <div className={styles.container}>
      <div className={styles.footer}>
        {badge}
        <button
          type="button"
          className={styles.summary}
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls={listId}
        >
          <span className={styles.stack} aria-hidden>
            {marks.map((m) => (
              <span
                key={m.key}
                className={styles.mark}
                style={
                  m.external
                    ? { backgroundColor: `hsl(${m.hue} 45% 42%)` }
                    : undefined
                }
              >
                {m.mark}
              </span>
            ))}
          </span>
          <span className={styles.summaryCount}>
            {items.length} {items.length === 1 ? "source" : "sources"}
          </span>
          <span className={styles.summaryNames}>
            {shown.join(", ")}
            {names.length > shown.length
              ? ` +${names.length - shown.length}`
              : ""}
          </span>
          <i
            className={`fas fa-chevron-${open ? "up" : "down"} ${styles.chevron}`}
            aria-hidden
          />
        </button>
      </div>
      {open && (
        <div id={listId} className={styles.panel}>
          {secondary.length > 0 && (
            <div className={styles.groupLabel}>Used in the answer</div>
          )}
          <ul className={styles.list}>
            {primary.map((item) => (
              <Row key={item.key} item={item} />
            ))}
          </ul>
          {secondary.length > 0 && (
            <>
              <button
                type="button"
                className={styles.moreButton}
                onClick={() => setShowMore((v) => !v)}
                aria-expanded={showMore}
              >
                <i
                  className={`fas fa-chevron-${showMore ? "down" : "right"}`}
                  aria-hidden
                />{" "}
                Also looked at ({secondary.length})
              </button>
              {showMore && (
                <ul className={styles.list}>
                  {secondary.map((item) => (
                    <Row key={item.key} item={item} />
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
