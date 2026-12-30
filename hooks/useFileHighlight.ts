"use client";

import { useMemo } from "react";

/** File types the viewer renders as markdown (through react-markdown). */
export function isMarkdownFileType(fileType: string): boolean {
  return (
    fileType === "md" ||
    fileType === "markdown" ||
    fileType === "goodreads" ||
    fileType === "google-calendar"
  );
}

export interface HighlightSegments {
  before: string;
  chunk: string;
  after: string;
}

/**
 * Split `content` around the first occurrence of `chunkText`. The pieces are
 * plain strings: render them as React text nodes, never as HTML.
 */
export function splitHighlight(
  content: string,
  chunkText: string | null,
): HighlightSegments | null {
  if (!content || !chunkText) return null;
  const chunkIndex = content.indexOf(chunkText);
  if (chunkIndex === -1) return null;
  return {
    before: content.substring(0, chunkIndex),
    chunk: content.substring(chunkIndex, chunkIndex + chunkText.length),
    after: content.substring(chunkIndex + chunkText.length),
  };
}

/**
 * Highlighting for the file viewer.
 *
 * - Markdown: returns the source with ⟪HIGHLIGHT_START⟫/⟪HIGHLIGHT_END⟫ text
 *   markers (react-markdown escapes raw HTML; the page swaps the markers for a
 *   <mark> after rendering).
 * - Plain text: returns the split segments so the page can render
 *   `before<mark>chunk</mark>after` as React nodes.
 */
export function useFileHighlight(
  content: string,
  fileType: string,
  chunkText: string | null,
): { markdown: string; segments: HighlightSegments | null } {
  return useMemo(() => {
    const segments = splitHighlight(content, chunkText);
    if (!segments) return { markdown: "", segments: null };
    if (isMarkdownFileType(fileType)) {
      return {
        markdown: `${segments.before}⟪HIGHLIGHT_START⟫${segments.chunk}⟪HIGHLIGHT_END⟫${segments.after}`,
        segments: null,
      };
    }
    return { markdown: "", segments };
  }, [content, fileType, chunkText]);
}
