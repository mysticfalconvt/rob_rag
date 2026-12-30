"use client";

import { useState } from "react";
import styles from "@/app/documents/documents.module.css";
import { fetchJson, formatBytes } from "./types";

interface Summary {
  count: number;
  totalBytes: number;
}

type SaveFilePicker = (options: {
  suggestedName?: string;
  types?: { description: string; accept: Record<string, string[]> }[];
}) => Promise<{ createWritable: () => Promise<WritableStream> }>;

/**
 * Downloads a streaming zip from `url`. Where the browser can write files
 * directly (showSaveFilePicker, Chromium) the zip is streamed to disk with a
 * progress readout; elsewhere the browser's own download manager takes over.
 * Nothing is buffered in page memory either way. `url + "&summary=1"` must
 * return { count, totalBytes } for the confirmation and progress estimate.
 */
export default function ZipDownloadButton({
  url,
  filename,
  label = "Download zip",
  confirmAbove = 200,
  className,
}: {
  url: string;
  filename: string;
  label?: string;
  /** Ask before downloading more than this many documents */
  confirmAbove?: number;
  className?: string;
}) {
  const [state, setState] = useState<
    | { kind: "idle" }
    | { kind: "working"; written: number; total: number; count: number }
    | { kind: "started"; count: number; total: number }
    | { kind: "done"; written: number }
    | { kind: "error"; message: string }
  >({ kind: "idle" });

  const summaryUrl = `${url}${url.includes("?") ? "&" : "?"}summary=1`;

  const start = async () => {
    const picker = (
      window as unknown as { showSaveFilePicker?: SaveFilePicker }
    ).showSaveFilePicker;
    try {
      // Open the save dialog first, while the click still counts as a user
      // gesture; the summary request runs alongside it
      const summaryPromise = fetchJson<Summary>(summaryUrl);
      summaryPromise.catch(() => {}); // awaited below; avoid unhandled noise
      if (!picker) {
        const summary = await summaryPromise;
        if (summary.count === 0) {
          setState({ kind: "error", message: "No documents to export." });
          return;
        }
        if (
          summary.count > confirmAbove &&
          !window.confirm(
            `Download ${summary.count} documents (about ${formatBytes(summary.totalBytes)})?`,
          )
        ) {
          return;
        }
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setState({
          kind: "started",
          count: summary.count,
          total: summary.totalBytes,
        });
        return;
      }

      let handle: Awaited<ReturnType<SaveFilePicker>>;
      try {
        handle = await picker({
          suggestedName: filename,
          types: [
            {
              description: "Zip archive",
              accept: { "application/zip": [".zip"] },
            },
          ],
        });
      } catch {
        return; // cancelled
      }
      const summary = await summaryPromise;
      setState({
        kind: "working",
        written: 0,
        total: summary.totalBytes,
        count: summary.count,
      });
      const res = await fetch(url);
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || `Export failed (${res.status})`);
      }
      const writable = await handle.createWritable();
      let written = 0;
      let lastPaint = 0;
      const counter = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          written += chunk.byteLength;
          const now = Date.now();
          if (now - lastPaint > 250) {
            lastPaint = now;
            setState({
              kind: "working",
              written,
              total: summary.totalBytes,
              count: summary.count,
            });
          }
          controller.enqueue(chunk);
        },
      });
      await res.body.pipeThrough(counter).pipeTo(writable);
      setState({ kind: "done", written });
    } catch (e) {
      setState({
        kind: "error",
        message: e instanceof Error ? e.message : "Export failed",
      });
    }
  };

  const working = state.kind === "working";
  return (
    <span className={styles.inlineForm}>
      <button
        type="button"
        className={className ?? styles.button}
        onClick={start}
        disabled={working}
      >
        <i
          className={`fas ${working ? "fa-spinner fa-spin" : "fa-file-archive"}`}
        />{" "}
        {label}
      </button>
      {state.kind === "working" && (
        <span className={styles.muted}>
          {state.count} documents · {formatBytes(state.written)}
          {state.total > 0
            ? ` of ~${formatBytes(state.total)} (${Math.min(99, Math.round((state.written / state.total) * 100))}%)`
            : ""}
        </span>
      )}
      {state.kind === "started" && (
        <span className={styles.muted}>
          <i className="fas fa-spinner fa-spin" /> Preparing {state.count}{" "}
          documents (~{formatBytes(state.total)}). The zip is built as it
          downloads; watch your browser’s downloads.
        </span>
      )}
      {state.kind === "done" && (
        <span className={styles.muted}>
          <i className={`fas fa-check ${styles.ok}`} /> Saved (
          {formatBytes(state.written)})
        </span>
      )}
      {state.kind === "error" && (
        <span className={styles.error}>{state.message}</span>
      )}
    </span>
  );
}
