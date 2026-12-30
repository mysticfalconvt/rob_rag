"use client";

import React from "react";
import Link from "next/link";
import styles from "./FileTableRow.module.css";

interface IndexedFile {
  id: string;
  filePath: string;
  chunkCount: number;
  lastIndexed: string;
  status: string;
  needsReindexing?: boolean;
  fileMissing?: boolean;
  source: string;
  tags?: string[];
}

interface FileTableRowProps {
  file: IndexedFile;
  isScanning: boolean;
  onReindex: (filePath: string) => void;
  onDelete: (filePath: string) => void;
  // Forwarded by the virtualizer for dynamic row measurement.
  "data-index"?: number;
}

const FileTableRow = React.forwardRef<HTMLTableRowElement, FileTableRowProps>(
  function FileTableRow(
    { file, isScanning, onReindex, onDelete, "data-index": dataIndex },
    ref,
  ) {
    const isUploaded = file.source === "uploaded";
    const isNote = file.source === "user_note";
    const displayName = file.filePath.split("/").pop();

    return (
      <tr ref={ref} data-index={dataIndex}>
        <td>
          <span
            className={`${styles.sourceBadge} ${
              isUploaded ? styles.uploaded : styles.synced
            }`}
          >
            {isUploaded ? "📤 Uploaded" : isNote ? "📝 Note" : "🔄 Synced"}
          </span>
        </td>
        <td className={styles.pathCell}>
          <div>
            <Link href={`/files${file.filePath}`} className={styles.fileLink}>
              {displayName}
            </Link>
            <span className={styles.fullPath}>{file.filePath}</span>
            {file.tags && file.tags.length > 0 && (
              <div className={styles.globalTags}>
                {file.tags.map((tag, idx) => (
                  <span key={idx} className={styles.globalTag}>
                    {tag}
                  </span>
                ))}
              </div>
            )}
            {file.fileMissing && (
              <span
                className={styles.missingBadge}
                title="File not found on disk"
              >
                Missing
              </span>
            )}
          </div>
        </td>
        <td>{file.chunkCount}</td>
        <td>
          <div className={styles.statusContainer}>
            <span className={`${styles.status} ${styles[file.status]}`}>
              {file.status}
            </span>
            {file.needsReindexing && !file.fileMissing && (
              <span
                className={styles.updateBadge}
                title="File has changed since last index"
              >
                Needs Update
              </span>
            )}
          </div>
        </td>
        <td>{new Date(file.lastIndexed).toLocaleString()}</td>
        <td>
          <div className={styles.actionsCell}>
            {file.needsReindexing && !file.fileMissing && (
              <button
                onClick={() => onReindex(file.filePath)}
                className={styles.reindexButton}
                title="Re-index File"
                disabled={isScanning}
              >
                <i className={`fas fa-sync ${isScanning ? "fa-spin" : ""}`}></i>
              </button>
            )}
            <button
              onClick={() => onDelete(file.filePath)}
              className={styles.deleteButton}
              title="Delete file"
            >
              <i className="fas fa-trash"></i>
            </button>
          </div>
        </td>
      </tr>
    );
  },
);

export default React.memo(FileTableRow);
