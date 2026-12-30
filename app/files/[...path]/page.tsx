"use client";

import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef } from "react";
import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import FileViewerHeader from "@/components/FileViewerHeader";
import FileMetadata from "@/components/FileMetadata";
import DocumentTags from "@/components/DocumentTags";
import {
  isMarkdownFileType,
  useFileHighlight,
} from "@/hooks/useFileHighlight";
import styles from "./page.module.css";

interface Tag {
  id: string;
  name: string;
  status: string;
  color?: string;
}

interface FileData {
  fileId: string;
  fileName: string;
  filePath: string;
  fileType: string;
  content: string;
  source?: string;
  goodreadsBookId?: string;
  tags?: Tag[];
  metadata: {
    size?: number;
    lastModified?: string;
    chunkCount: number;
    lastIndexed: string;
    author?: string;
    rating?: number | null;
    dateRead?: string | null;
    dateAdded?: string | null;
    shelves?: string[];
    userName?: string;
  };
}

function FileViewerPageContent() {
  const params = useParams();
  const searchParams = useSearchParams();
  const contentRef = useRef<HTMLDivElement>(null);
  const [fileData, setFileData] = useState<FileData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const chunkText = searchParams.get("chunk");
  const highlight = useFileHighlight(
    fileData?.content || "",
    fileData?.fileType || "",
    chunkText,
  );

  useEffect(() => {
    const fetchFile = async () => {
      try {
        const pathArray = Array.isArray(params.path)
          ? params.path
          : [params.path];
        const response = await fetch(`/api/files/${pathArray.join("/")}`);

        if (!response.ok) {
          const body = await response.json().catch(() => null);
          throw new Error(body?.error || "Failed to fetch file");
        }

        const data = await response.json();
        setFileData(data);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Unknown error");
      } finally {
        setIsLoading(false);
      }
    };

    fetchFile();
  }, [params.path]);

  // Replace markers with actual mark tags after rendering (for markdown)
  useEffect(() => {
    if (!chunkText || !contentRef.current || !fileData) return;

    if (isMarkdownFileType(fileData.fileType)) {
      const timer = setTimeout(() => {
        const contentElement = contentRef.current;
        if (!contentElement) return;
        // Swap the text markers for a <mark> using DOM text nodes only (no
        // innerHTML), so document content can never become markup.
        if (markHighlightMarkers(contentElement)) {
          setTimeout(() => {
            const mark = document.getElementById("highlighted-chunk");
            if (mark) {
              mark.scrollIntoView({ behavior: "smooth", block: "center" });
            }
          }, 100);
        }
      }, 300);

      return () => clearTimeout(timer);
    } else {
      // For plain text, scroll to the mark tag
      const timer = setTimeout(() => {
        const highlightedElement = document.getElementById("highlighted-chunk");
        if (highlightedElement) {
          highlightedElement.scrollIntoView({
            behavior: "smooth",
            block: "center",
          });
        }
      }, 200);

      return () => clearTimeout(timer);
    }
  }, [fileData, chunkText]);

  if (isLoading) {
    return (
      <div className={styles.container}>
        <div className={styles.loading}>
          <i className="fas fa-spinner fa-spin fa-2x"></i>
          <p>Loading file...</p>
        </div>
      </div>
    );
  }

  if (error || !fileData) {
    return (
      <div className={styles.container}>
        <div className={styles.error}>
          <i className="fas fa-exclamation-triangle fa-2x"></i>
          <p>{error || "File not found"}</p>
        </div>
      </div>
    );
  }

  const isMarkdown = isMarkdownFileType(fileData.fileType);

  return (
    <div className={styles.container}>
      <FileViewerHeader
        fileName={fileData.fileName}
        filePath={fileData.filePath}
        source={fileData.source || ""}
      />

      <FileMetadata
        source={fileData.source || ""}
        fileType={fileData.fileType}
        metadata={fileData.metadata}
      />

      {fileData.fileId && (
        <DocumentTags
          fileId={fileData.fileId}
          initialTags={fileData.tags || []}
        />
      )}

      <div className={styles.content} ref={contentRef}>
        {isMarkdown ? (
          <div className={styles.markdown}>
            <ReactMarkdown remarkPlugins={[remarkGfm]}>
              {highlight.markdown || fileData.content}
            </ReactMarkdown>
          </div>
        ) : (
          <pre className={styles.plainText}>
            {highlight.segments ? (
              <>
                {highlight.segments.before}
                <mark id="highlighted-chunk">{highlight.segments.chunk}</mark>
                {highlight.segments.after}
              </>
            ) : (
              fileData.content
            )}
          </pre>
        )}
      </div>
    </div>
  );
}

const HIGHLIGHT_START = "⟪HIGHLIGHT_START⟫";
const HIGHLIGHT_END = "⟪HIGHLIGHT_END⟫";

/**
 * Replace the highlight markers in rendered markdown with a <mark>. Works on
 * text nodes only. When both markers are in the same text node the chunk is
 * wrapped; otherwise an empty <mark> anchor is placed at the start.
 */
function markHighlightMarkers(root: HTMLElement): boolean {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let startNode: Text | null = null;
  let endNode: Text | null = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n as Text;
    if (!startNode && text.data.includes(HIGHLIGHT_START)) startNode = text;
    if (startNode && text.data.includes(HIGHLIGHT_END)) {
      endNode = text;
      break;
    }
  }
  if (!startNode) return false;

  const mark = document.createElement("mark");
  mark.id = "highlighted-chunk";
  const startIdx = startNode.data.indexOf(HIGHLIGHT_START);
  if (endNode === startNode) {
    const endIdx = startNode.data.indexOf(HIGHLIGHT_END);
    const before = startNode.data.slice(0, startIdx);
    const chunk = startNode.data.slice(
      startIdx + HIGHLIGHT_START.length,
      endIdx,
    );
    const after = startNode.data.slice(endIdx + HIGHLIGHT_END.length);
    mark.textContent = chunk;
    startNode.data = before;
    startNode.after(mark, document.createTextNode(after));
    return true;
  }
  const before = startNode.data.slice(0, startIdx);
  const rest = startNode.data.slice(startIdx + HIGHLIGHT_START.length);
  startNode.data = before;
  startNode.after(mark, document.createTextNode(rest));
  if (endNode) endNode.data = endNode.data.replace(HIGHLIGHT_END, "");
  return true;
}

export default function FileViewerPage() {
  return (
    <Suspense
      fallback={
        <div className={styles.container}>
          <div className={styles.loading}>
            <i className="fas fa-spinner fa-spin fa-2x"></i>
            <p>Loading...</p>
          </div>
        </div>
      }
    >
      <FileViewerPageContent />
    </Suspense>
  );
}
