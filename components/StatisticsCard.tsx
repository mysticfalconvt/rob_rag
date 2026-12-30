"use client";

import Link from "next/link";
import styles from "./StatisticsCard.module.css";

export interface IndexSource {
  key: string;
  label: string;
  href: string | null;
  items: number;
  itemLabel: string;
  chunks: number;
  notes: string[];
}

const ICONS: Record<string, string> = {
  document: "fa-folder-open",
  files: "fa-sticky-note",
  paperless: "fa-file-archive",
  goodreads: "fa-book",
  "google-calendar": "fa-calendar-alt",
};

/** What chat can search, by source. */
export default function StatisticsCard({
  index,
  totalChunks,
}: {
  index: IndexSource[];
  totalChunks: number;
}) {
  const items = (n: number) => n.toLocaleString();
  return (
    <div className={styles.card}>
      <h2>Search index</h2>
      <div className={styles.statsGrid}>
        <div className={styles.stat}>
          <span className={styles.value}>{items(totalChunks)}</span>
          <span className={styles.label}>Searchable chunks</span>
        </div>
        <div className={styles.stat}>
          <span className={styles.value}>
            {index.filter((s) => s.chunks > 0).length}
          </span>
          <span className={styles.label}>Sources</span>
        </div>
      </div>
      <div className={styles.sourceStats}>
        {index.map((s) => {
          const label = s.href ? <Link href={s.href}>{s.label}</Link> : s.label;
          return (
            <div key={s.key} className={styles.sourceStat}>
              <i className={`fas ${ICONS[s.key] ?? "fa-database"}`} />
              <div className={styles.sourceLabel}>
                {label}
                {s.notes.length > 0 && (
                  <div className={styles.sourceNotes}>
                    {s.notes.join(" · ")}
                  </div>
                )}
              </div>
              <span className={styles.sourceValue}>
                {items(s.items)} {s.itemLabel}
                <span className={styles.sourceChunks}>
                  {items(s.chunks)} chunks
                </span>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
