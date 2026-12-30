"use client";

import Link from "next/link";
import styles from "./FilesHeader.module.css";

interface FilesHeaderProps {
  isScanning: boolean;
  onUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  searchQuery: string;
  onSearchChange: (query: string) => void;
}

export default function FilesHeader({
  isScanning,
  onUpload,
  searchQuery,
  onSearchChange,
}: FilesHeaderProps) {
  return (
    <div className={styles.header}>
      <h1>Notes &amp; Indexed Files</h1>
      <div className={styles.headerActions}>
        <div className={styles.searchContainer}>
          <i className="fas fa-search"></i>
          <input
            type="text"
            placeholder="Search files..."
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            className={styles.searchInput}
          />
          {searchQuery && (
            <button
              className={styles.clearButton}
              onClick={() => onSearchChange("")}
              title="Clear search"
            >
              <i className="fas fa-times"></i>
            </button>
          )}
        </div>
        <Link
          href="/documents"
          className={styles.uploadButton}
          title="Documents (PDFs, scans, photos) now live in the Documents library"
        >
          <i className="fas fa-file-invoice"></i>
          Add documents
        </Link>
      </div>
    </div>
  );
}
