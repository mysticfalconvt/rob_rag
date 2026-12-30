"use client";

import { type ReactNode, useEffect, useMemo, useRef } from "react";
import styles from "@/app/documents/documents.module.css";
import { highlightPatterns } from "@/lib/documents/citations";
import extra from "./PageTextView.module.css";
import type { DocumentPage } from "./types";

/** Element id of a page in the Text and Page images views. */
export const pageAnchorId = (pageNumber: number) => `doc-page-${pageNumber}`;

/** Split text into plain runs and <mark>ed matches of the pattern. */
function highlight(text: string, pattern: RegExp | null): ReactNode {
  if (!pattern) return text;
  const out: ReactNode[] = [];
  let last = 0;
  pattern.lastIndex = 0;
  for (const m of text.matchAll(pattern)) {
    const start = m.index ?? 0;
    if (start > last) out.push(text.slice(last, start));
    out.push(
      <mark key={start} className={extra.mark}>
        {m[0]}
      </mark>,
    );
    last = start + m[0].length;
  }
  if (out.length === 0) return text;
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/**
 * The Text view of a document: one collapsible block per page. With
 * `focusPage` that page is opened and scrolled to; with `query` matching
 * text is highlighted and the first match (on the focus page if it has one)
 * is scrolled into view. Used by citation links from chat.
 */
export default function PageTextView({
  pages,
  focusPage,
  query,
  header,
  openPage,
  pageActions,
  pageExtra,
}: {
  pages: DocumentPage[];
  focusPage?: number | null;
  query?: string | null;
  /** Shown above the pages (e.g. "Re-OCR all pages") */
  header?: ReactNode;
  /** A page to keep open (e.g. while its re-OCR form is showing) */
  openPage?: number | null;
  /** Buttons shown in each page's summary line */
  pageActions?: (page: DocumentPage) => ReactNode;
  /** Content shown above each page's text (e.g. a re-OCR form) */
  pageExtra?: (page: DocumentPage) => ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const scrolledFor = useRef<string | null>(null);

  // The longest form of the query that appears anywhere in the document
  const pattern = useMemo(() => {
    if (!query) return null;
    for (const re of highlightPatterns(query)) {
      if (pages.some((p) => new RegExp(re.source, "i").test(p.text))) {
        return re;
      }
    }
    return null;
  }, [pages, query]);

  const matchingPages = useMemo(() => {
    if (!pattern) return new Set<number>();
    const test = new RegExp(pattern.source, "i");
    return new Set(
      pages.filter((p) => test.test(p.text)).map((p) => p.pageNumber),
    );
  }, [pages, pattern]);

  useEffect(() => {
    const key = `${focusPage ?? ""}|${query ?? ""}`;
    if (!container.current || pages.length === 0) return;
    if (!focusPage && !query) return;
    if (scrolledFor.current === key) return;
    scrolledFor.current = key;
    const root = container.current;
    const focusEl = focusPage
      ? root.querySelector<HTMLElement>(`#${pageAnchorId(focusPage)}`)
      : null;
    const mark =
      focusEl?.querySelector<HTMLElement>("mark") ??
      root.querySelector<HTMLElement>("mark");
    const target = mark ?? focusEl;
    // Wait a frame so newly opened <details> have laid out
    requestAnimationFrame(() =>
      target?.scrollIntoView({ block: "center", behavior: "smooth" }),
    );
  }, [focusPage, query, pages.length]);

  if (pages.length === 0) {
    return <div className={styles.empty}>No text extracted yet.</div>;
  }

  return (
    <div ref={container}>
      {header}
      {query && !pattern && (
        <div className={`${styles.muted} ${extra.note}`}>
          The cited passage wasn’t found word for word
          {focusPage ? `; showing page ${focusPage}` : ""}.
        </div>
      )}
      {pages.map((p) => {
        const focused = p.pageNumber === focusPage;
        return (
          <details
            key={p.pageNumber}
            id={pageAnchorId(p.pageNumber)}
            open={
              pages.length <= 3 ||
              focused ||
              p.pageNumber === openPage ||
              matchingPages.has(p.pageNumber)
            }
            className={focused ? extra.focused : undefined}
          >
            <summary className={styles.muted}>
              <span className={styles.pageSummary}>
                Page {p.pageNumber}
                {p.ocrMethod ? ` · ${p.ocrMethod}` : ""}
                {focused ? " · cited" : ""}
                {pageActions?.(p)}
              </span>
            </summary>
            {pageExtra?.(p)}
            <pre className={styles.pageText}>
              {p.text ? highlight(p.text, pattern) : "(no text)"}
            </pre>
          </details>
        );
      })}
    </div>
  );
}
