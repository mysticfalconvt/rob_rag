"use client";

import styles from "@/app/documents/documents.module.css";
import ZipDownloadButton from "./ZipDownloadButton";

/** Documents → Manage: download the whole library (admin only). */
export default function ExportLibrarySection() {
  const today = new Date().toISOString().slice(0, 10);
  return (
    <div className={styles.panel}>
      <h2>Export library</h2>
      <p className={styles.muted}>
        A zip of every original file (in <code>documents/</code>) plus{" "}
        <code>metadata.csv</code> and <code>metadata.json</code> with all
        metadata: page texts, notes, people, tags, custom fields and review
        status. The zip is built while it downloads, so a large library can take
        a while; keep this tab open until it finishes.
      </p>
      <ZipDownloadButton
        url="/api/library/export"
        filename={`RobRAG library ${today}.zip`}
        label="Export library"
        confirmAbove={0}
      />
    </div>
  );
}
