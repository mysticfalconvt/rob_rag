"use client";

import styles from "./ReindexCard.module.css";

interface ReindexCardProps {
  documents?: number;
  files?: number;
  paperlessDocuments?: number;
  paperlessEnabled?: boolean;
  goodreadsBooks?: number;
  calendarEvents?: number;
  isReindexing: string | null;
  onReindexSource: (source: string, label: string) => void;
}

/** Full regeneration of every embedding for one source. */
export default function ReindexCard({
  documents,
  files,
  paperlessDocuments,
  paperlessEnabled,
  goodreadsBooks,
  calendarEvents,
  isReindexing,
  onReindexSource,
}: ReindexCardProps) {
  const count = (n?: number) => (n !== undefined ? ` (${n})` : "");
  const button = (source: string, label: string, icon: string, n?: number) => (
    <button
      type="button"
      onClick={() => onReindexSource(source, label)}
      disabled={isReindexing !== null}
      className={styles.reindexButton}
    >
      <i
        className={`fas ${icon} ${isReindexing === source ? "fa-spin" : ""}`}
      />
      {isReindexing === source ? "Reindexing..." : `${label}${count(n)}`}
    </button>
  );

  return (
    <div className={styles.card}>
      <h2>Reindex by Source (Full Regeneration)</h2>
      <p className={styles.description}>
        Regenerates every embedding for one source, e.g. after changing the
        embedding model. Library documents are re-embedded in the background
        queue. Calendar also removes all events and re-syncs them from Google.
      </p>
      <div className={styles.reindexButtons}>
        {button("document", "Document library", "fa-folder-open", documents)}
        {button("synced", "Notes & files", "fa-sticky-note", files)}
        {paperlessEnabled &&
          button(
            "paperless",
            "Paperless, not yet imported",
            "fa-file-archive",
            paperlessDocuments,
          )}
        {goodreadsBooks !== undefined &&
          goodreadsBooks > 0 &&
          button("goodreads", "Goodreads", "fa-book", goodreadsBooks)}
        {calendarEvents !== undefined &&
          calendarEvents > 0 &&
          button(
            "google-calendar",
            "Google Calendar",
            "fa-calendar-alt",
            calendarEvents,
          )}
      </div>
    </div>
  );
}
