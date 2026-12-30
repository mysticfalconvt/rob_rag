"use client";

import Link from "next/link";
import styles from "./FileViewerHeader.module.css";

interface FileViewerHeaderProps {
  fileName: string;
  filePath: string;
  source: string;
}

export default function FileViewerHeader({
  fileName,
  filePath,
  source,
}: FileViewerHeaderProps) {
  const isGoodreads = source === "goodreads";

  const chatAboutDocHref = `/?document=${encodeURIComponent(filePath)}`;

  return (
    <div className={styles.header}>
      <div className={styles.titleSection}>
        <i
          className={`fas ${isGoodreads ? "fa-book" : "fa-sync"} ${styles.icon}`}
        ></i>
        <h1>{fileName}</h1>
        <span
          className={`${styles.sourceBadge} ${isGoodreads ? styles.goodreads : styles.synced}`}
        >
          {isGoodreads ? (
            <>
              <i className="fas fa-book"></i> Goodreads Book
            </>
          ) : (
            <>
              <i className="fas fa-sync"></i> Synced File
            </>
          )}
        </span>
      </div>

      <div className={styles.actions}>
        <Link
          href={chatAboutDocHref}
          className={styles.chatAboutDoc}
          title="Start a chat using only this document as context"
        >
          <i className="fas fa-comments"></i> Chat about this doc
        </Link>
      </div>
    </div>
  );
}
