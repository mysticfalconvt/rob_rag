"use client";

import styles from "./FileFilterBar.module.css";

export type FileGroup = "synced" | "uploaded" | "notes";

interface FileFilterBarProps {
  visible: Record<FileGroup, boolean>;
  counts: Record<FileGroup, number>;
  filteredCount: number;
  totalCount: number;
  onToggle: (group: FileGroup) => void;
}

const GROUPS: { group: FileGroup; label: string; icon: string }[] = [
  { group: "synced", label: "Synced", icon: "fa-sync" },
  { group: "uploaded", label: "Uploaded", icon: "fa-upload" },
  { group: "notes", label: "Notes", icon: "fa-sticky-note" },
];

export default function FileFilterBar({
  visible,
  counts,
  filteredCount,
  totalCount,
  onToggle,
}: FileFilterBarProps) {
  return (
    <div className={styles.filterBar}>
      <div className={styles.filterSection}>
        <span className={styles.filterLabel}>Show:</span>
        <div className={styles.filterToggles}>
          {GROUPS.map(({ group, label, icon }) =>
            // Old uploads only show up until they're migrated
            group === "uploaded" && counts.uploaded === 0 ? null : (
              <button
                key={group}
                className={`${styles.filterToggle} ${visible[group] ? styles.active : ""} ${counts[group] === 0 ? styles.empty : ""}`}
                onClick={() => onToggle(group)}
              >
                <i className={`fas ${icon}`}></i>
                {label}
                <span className={styles.count}>({counts[group]})</span>
              </button>
            ),
          )}
        </div>
      </div>
      <div className={styles.statsSection}>
        <span className={styles.statsText}>
          Showing {filteredCount} of {totalCount} files
        </span>
      </div>
    </div>
  );
}
