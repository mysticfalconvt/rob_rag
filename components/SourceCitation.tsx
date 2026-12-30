"use client";

import Link from "next/link";
import { useState } from "react";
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

interface SourceCitationProps {
  sources: Source[];
}

export default function SourceCitation({ sources }: SourceCitationProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [showAllSources, setShowAllSources] = useState(false);

  if (!sources || sources.length === 0) return null;

  // Separate referenced and non-referenced sources
  const referencedSources = sources.filter((s) => s.isReferenced);
  const nonReferencedSources = sources.filter((s) => !s.isReferenced);

  // Determine which sources to display
  const displaySources = showAllSources ? sources : referencedSources;

  // If no sources have relevance analysis, show all sources by default
  const hasRelevanceData = sources.some(
    (s) => s.relevanceScore !== undefined && s.isReferenced !== undefined,
  );
  const sourcesToShow = hasRelevanceData ? displaySources : sources;

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div className={styles.label}>
          Sources:
          {hasRelevanceData && referencedSources.length > 0 && (
            <span className={styles.count}>
              {showAllSources
                ? `${referencedSources.length} referenced, ${nonReferencedSources.length} additional`
                : `${referencedSources.length} referenced`}
            </span>
          )}
        </div>
        {hasRelevanceData &&
          referencedSources.length > 0 &&
          nonReferencedSources.length > 0 && (
            <button
              className={styles.toggleButton}
              onClick={() => setShowAllSources(!showAllSources)}
            >
              {showAllSources
                ? "Show Referenced Only"
                : `Show All (${sources.length})`}
            </button>
          )}
      </div>
      <div className={styles.sources}>
        {sourcesToShow.map((source, index) => {
          // Web results have an http(s) URL as their path — link out to the
          // actual page in a new tab. Everything else is an internal document,
          // linked to the in-app file viewer.
          const isExternal = /^https?:\/\//i.test(source.filePath);
          let host = "";
          if (isExternal) {
            try {
              host = new URL(source.filePath).hostname.replace(/^www\./, "");
            } catch {
              host = "";
            }
          }

          // Library documents: link to the cited page, show the title
          const isLibrary = Boolean(documentIdFromPath(source.filePath));
          const libraryUrl = isLibrary ? documentCitationUrl(source) : null;
          const page = isLibrary
            ? (source.pageNumber ?? pageFromChunk(source.chunk))
            : null;
          const title =
            isLibrary &&
            (!source.fileName || source.fileName.startsWith("document://"))
              ? "Document"
              : source.fileName;
          const preview = isLibrary
            ? citationPreview(source.chunk)
            : source.chunk;

          const inner = (
            <>
              <span className={styles.icon}>
                {getSourceIcon(source.source)}
              </span>
              <span className={styles.fileName}>
                {title}
                {page ? ` · p. ${page}` : ""}
              </span>
              <span className={styles.score}>
                {isExternal ? host : `${(source.score * 100).toFixed(0)}%`}
              </span>
            </>
          );

          return (
            <div
              key={index}
              className={styles.sourceWrapper}
              onMouseEnter={() => setHoveredIndex(index)}
              onMouseLeave={() => setHoveredIndex(null)}
            >
              {isExternal ? (
                <a
                  href={source.filePath}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={styles.sourceLink}
                >
                  {inner}
                </a>
              ) : (
                <Link
                  href={
                    libraryUrl ??
                    `/files/${encodeURIComponent(source.filePath)}?chunk=${encodeURIComponent(source.chunk)}`
                  }
                  className={styles.sourceLink}
                >
                  {inner}
                </Link>
              )}

              {hoveredIndex === index && (
                <div className={styles.tooltip}>
                  <div className={styles.tooltipHeader}>
                    <span className={styles.tooltipFileName}>
                      {title}
                      {page ? ` · page ${page}` : ""}
                    </span>
                    <span className={styles.tooltipScore}>
                      {getSourceDisplayName(source.source)} &middot;{" "}
                      {(source.score * 100).toFixed(1)}%
                    </span>
                  </div>
                  <div className={styles.tooltipContent}>
                    {preview.length > 300
                      ? `${preview.substring(0, 300)}...`
                      : preview}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
