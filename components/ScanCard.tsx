"use client";

import styles from "./ScanCard.module.css";

interface ScanCardProps {
  files?: number;
  paperlessDocuments?: number;
  paperlessEnabled?: boolean;
  goodreadsBooks?: number;
  isScanning: string | null;
  onScanSource: (source: string, label: string) => void;
  onScanAll: () => void;
  onForceReindexAll: () => void;
}

/** Incremental scans: pick up new and changed items only. */
export default function ScanCard({
  files,
  paperlessDocuments,
  paperlessEnabled,
  goodreadsBooks,
  isScanning,
  onScanSource,
  onScanAll,
  onForceReindexAll,
}: ScanCardProps) {
  const button = (
    source: string,
    label: string,
    icon: string,
    text: string,
  ) => (
    <button
      type="button"
      onClick={() => onScanSource(source, label)}
      disabled={isScanning !== null}
      className={styles.scanButton}
    >
      <i className={`fas ${icon} ${isScanning === source ? "fa-spin" : ""}`} />
      {isScanning === source ? "Scanning..." : text}
    </button>
  );

  return (
    <div className={styles.card}>
      <h2>Scan &amp; Index (Incremental)</h2>
      <p className={styles.description}>
        Picks up new and changed notes, files and books and indexes only what
        changed. Library documents are indexed automatically when processed.
      </p>

      <div className={styles.section}>
        <h3>Scan All Sources</h3>
        <div className={styles.scanButtons}>
          <button
            type="button"
            onClick={onScanAll}
            disabled={isScanning !== null}
            className={styles.scanButton}
          >
            <i
              className={`fas fa-sync ${isScanning === "all" ? "fa-spin" : ""}`}
            />
            {isScanning === "all" ? "Scanning..." : "Scan All Now"}
          </button>
        </div>
      </div>

      <div className={styles.section}>
        <h3>Scan by Source</h3>
        <div className={styles.scanButtons}>
          {button(
            "local",
            "Notes & files",
            "fa-sticky-note",
            `Notes & files${files !== undefined ? ` (${files})` : ""}`,
          )}
          {paperlessEnabled &&
            button(
              "paperless",
              "Paperless",
              "fa-file-archive",
              `Paperless, not yet imported${paperlessDocuments !== undefined ? ` (${paperlessDocuments})` : ""}`,
            )}
          {goodreadsBooks !== undefined &&
            goodreadsBooks > 0 &&
            button(
              "goodreads",
              "Goodreads",
              "fa-book",
              `Goodreads (${goodreadsBooks})`,
            )}
        </div>
      </div>

      <div className={styles.section}>
        <h3>Rebuild</h3>
        <p className={styles.description}>
          Clears and rebuilds the notes, files, Paperless and Goodreads index.
          Library documents and calendar events are kept (use Reindex by Source
          for those).
        </p>
        <div className={styles.scanButtons}>
          <button
            type="button"
            onClick={onForceReindexAll}
            disabled={isScanning !== null}
            className={`${styles.scanButton} ${styles.dangerButton}`}
          >
            <i
              className={`fas fa-exclamation-triangle ${isScanning === "reindex" ? "fa-spin" : ""}`}
            />
            {isScanning === "reindex" ? "Rebuilding..." : "Rebuild index"}
          </button>
        </div>
      </div>
    </div>
  );
}
