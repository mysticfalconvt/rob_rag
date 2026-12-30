"use client";

import Link from "next/link";
import { useState } from "react";
import styles from "./StatisticsCard.module.css";

interface FailedJob {
  type: string;
  lastError: string | null;
  updatedAt: string;
}

interface FailedFile {
  filePath: string;
  source: string;
  lastIndexed: string | null;
}

/** Problems worth a look: failed background jobs and files that won't index. */
export default function AttentionCard({
  queue,
  failedFiles,
  isAdmin,
  onRetryFiles,
  retrying,
}: {
  queue: { queued: number; running: number; failedRecently: FailedJob[] };
  failedFiles: FailedFile[];
  isAdmin: boolean;
  onRetryFiles: () => void;
  retrying: boolean;
}) {
  const [showFiles, setShowFiles] = useState(false);
  const busy = queue.queued + queue.running;
  const nothing =
    busy === 0 && queue.failedRecently.length === 0 && failedFiles.length === 0;
  const name = (p: string) => p.split("/").filter(Boolean).pop() ?? p;

  return (
    <div className={styles.card}>
      <h2>Needs attention</h2>
      {nothing && (
        <p className={styles.label}>
          <i className="fas fa-check-circle" /> Nothing right now.
        </p>
      )}
      <div className={styles.sourceStats}>
        {busy > 0 && (
          <div className={styles.sourceStat}>
            <i className="fas fa-spinner fa-spin" />
            <div className={styles.sourceLabel}>
              <Link href="/documents/manage">Processing queue</Link>
            </div>
            <span className={styles.sourceValue}>
              {queue.running} running, {queue.queued} queued
            </span>
          </div>
        )}
        {queue.failedRecently.map((j) => (
          <div key={`${j.type}-${j.updatedAt}`} className={styles.sourceStat}>
            <i className="fas fa-exclamation-triangle" />
            <div className={styles.sourceLabel}>
              Job failed: {j.type}
              {j.lastError && (
                <div className={styles.sourceNotes}>
                  {j.lastError.slice(0, 200)}
                </div>
              )}
            </div>
            <span className={styles.sourceValue}>
              {new Date(j.updatedAt).toLocaleDateString()}
            </span>
          </div>
        ))}
        {failedFiles.length > 0 && (
          <div className={styles.sourceStat}>
            <i className="fas fa-file-excel" />
            <div className={styles.sourceLabel}>
              {failedFiles.length} file{failedFiles.length === 1 ? "" : "s"}{" "}
              failed to index{" "}
              <button
                type="button"
                className={styles.linkButton}
                onClick={() => setShowFiles((v) => !v)}
              >
                {showFiles ? "hide" : "show"}
              </button>
              {showFiles && (
                <ul className={styles.fileList}>
                  {failedFiles.map((f) => (
                    <li key={f.filePath} title={f.filePath}>
                      {name(f.filePath)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {isAdmin && (
              <button
                type="button"
                className={styles.smallButton}
                disabled={retrying}
                onClick={onRetryFiles}
              >
                <i className={`fas fa-redo ${retrying ? "fa-spin" : ""}`} />{" "}
                Retry
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
