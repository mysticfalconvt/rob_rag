"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import styles from "@/app/documents/documents.module.css";
import TextPreview from "./TextPreview";
import {
  fetchJson,
  formatBytes,
  formatDate,
  type LibraryDocument,
} from "./types";
import dup from "./DuplicatesView.module.css";

interface Pair {
  score: number | null;
  document: LibraryDocument;
  original: LibraryDocument;
}

interface DuplicatesResponse {
  pairs: Pair[];
}

const SOURCE_LABELS: Record<string, string> = {
  paperless: "Paperless import",
  upload: "Upload",
  camera: "Camera",
  email: "Email",
  matrix: "Matrix",
  watch: "Watch folder",
  web: "Web page",
  voice: "Voice note",
};

function Thumb({ doc }: { doc: LibraryDocument }) {
  if (doc.thumbnailUrl) {
    // biome-ignore lint/performance/noImgElement: authenticated API image
    return <img src={doc.thumbnailUrl} alt="" loading="lazy" />;
  }
  if (doc.excerpt) {
    return (
      <TextPreview
        title={doc.title}
        excerpt={doc.excerpt}
        mimeType={doc.mimeType}
        filename={doc.originalFilename}
      />
    );
  }
  return <i className="fas fa-file-alt" />;
}

/** How many of the main details are filled in */
function detailCount(d: LibraryDocument): number {
  return [
    d.documentDate,
    d.documentType,
    d.correspondent,
    d.people.length > 0,
    d.tags.length > 0,
    d.summary,
  ].filter(Boolean).length;
}

/**
 * When both are in the same review state, a reason this one looks like the
 * better copy to keep (more pages, more details, a bigger, likely sharper
 * file), or null when there is nothing to choose between them.
 */
function keepReason(
  doc: LibraryDocument,
  other: LibraryDocument,
): string | null {
  if (doc.needsReview !== other.needsReview) return null;
  const pages = doc.pageCount ?? 1;
  const otherPages = other.pageCount ?? 1;
  if (pages !== otherPages) {
    return pages > otherPages ? `${pages} pages vs ${otherPages}` : null;
  }
  const details = detailCount(doc);
  const otherDetails = detailCount(other);
  if (details !== otherDetails) {
    return details > otherDetails ? "more details filled in" : null;
  }
  // Only a clear size difference says anything about scan quality
  if (doc.sizeBytes > other.sizeBytes * 1.5)
    return "bigger, likely sharper file";
  return null;
}

/**
 * Approved or not. When only one of the pair has been approved, the other is
 * most likely the copy to delete (the approved one is the one you fixed up).
 * When both are in the same state, the more complete one is pointed out.
 */
function ReviewBadge({
  doc,
  other,
}: {
  doc: LibraryDocument;
  other: LibraryDocument;
}) {
  const deleteHint = doc.needsReview && !other.needsReview;
  const keep = keepReason(doc, other);
  return (
    <span className={dup.badges}>
      {doc.needsReview ? (
        <span className={`${dup.badge} ${dup.badgePending}`}>
          <i className="fas fa-hourglass-half" /> Not reviewed
        </span>
      ) : (
        <span className={`${dup.badge} ${dup.badgeOk}`}>
          <i className="fas fa-check" /> Approved
        </span>
      )}
      {deleteHint && (
        <span className={`${dup.badge} ${dup.badgeHint}`}>
          Likely the one to delete
        </span>
      )}
      {keep && (
        <span className={`${dup.badge} ${dup.badgeKeep}`}>
          More complete: {keep}
        </span>
      )}
    </span>
  );
}

/** The rows compared side by side; differing values are highlighted. */
const ROWS: Array<{ label: string; value: (d: LibraryDocument) => string }> = [
  { label: "Date", value: (d) => formatDate(d.documentDate) || "—" },
  { label: "Type", value: (d) => d.documentType?.name ?? "—" },
  { label: "From", value: (d) => d.correspondent?.name ?? "—" },
  {
    label: "For",
    value: (d) => d.people.map((p) => p.name).join(", ") || "—",
  },
  {
    label: "Tags",
    value: (d) =>
      d.tags
        .map((t) => t.name)
        .sort()
        .join(", ") || "—",
  },
  { label: "Pages", value: (d) => String(d.pageCount ?? "—") },
  { label: "File", value: (d) => d.originalFilename || "—" },
  {
    label: "Size",
    value: (d) => `${formatBytes(d.sizeBytes)} · ${d.mimeType}`,
  },
  {
    label: "Source",
    value: (d) => SOURCE_LABELS[d.source] ?? d.source,
  },
  { label: "Added", value: (d) => formatDate(d.importedAt) || "—" },
];

function PageImage({ doc, page }: { doc: LibraryDocument; page: number }) {
  const [failed, setFailed] = useState(false);
  if (page > (doc.pageCount ?? 1)) {
    return <div className={dup.noPage}>No page {page}</div>;
  }
  if (failed) {
    // Text documents (email, web pages) have no page images
    return doc.excerpt ? (
      <pre className={dup.excerpt}>{doc.excerpt}</pre>
    ) : (
      <div className={dup.noPage}>No preview</div>
    );
  }
  return (
    <a
      href={`/api/library/documents/${doc.id}/pages/${page}`}
      target="_blank"
      rel="noreferrer"
      title="Open this page full size"
    >
      {/* biome-ignore lint/performance/noImgElement: authenticated API image */}
      <img
        src={`/api/library/documents/${doc.id}/pages/${page}`}
        alt={`Page ${page} of ${doc.title}`}
        loading="lazy"
        onError={() => setFailed(true)}
      />
    </a>
  );
}

function Compare({
  pair,
  index,
  total,
  busy,
  onBack,
  onPrev,
  onNext,
  onKeepBoth,
  onDelete,
  onDeleteBoth,
}: {
  pair: Pair;
  index: number;
  total: number;
  busy: boolean;
  onBack: () => void;
  onPrev: () => void;
  onNext: () => void;
  onKeepBoth: () => void;
  onDelete: (doc: LibraryDocument) => void;
  onDeleteBoth: () => void;
}) {
  // Older (original) on the left, the suspected copy on the right
  const sides = [
    { doc: pair.original, other: pair.document, label: "Original" },
    { doc: pair.document, other: pair.original, label: "Possible copy" },
  ];
  const pages = Math.max(
    pair.original.pageCount ?? 1,
    pair.document.pageCount ?? 1,
  );
  // Long documents: show the first few pages, the rest on request
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? pages : Math.min(pages, 3);

  return (
    <div>
      <div className={dup.compareNav}>
        <button
          type="button"
          className={`${styles.button} ${styles.small}`}
          onClick={onBack}
        >
          <i className="fas fa-arrow-left" /> All pairs
        </button>
        <span className={styles.muted}>
          Pair {index + 1} of {total}
          {pair.score !== null &&
            ` · ${Math.round(pair.score * 100)}% similar text`}
        </span>
        <span className={dup.navSpacer} />
        <button
          type="button"
          className={`${styles.button} ${styles.small}`}
          onClick={onPrev}
          disabled={index === 0}
        >
          <i className="fas fa-chevron-left" /> Prev
        </button>
        <button
          type="button"
          className={`${styles.button} ${styles.small}`}
          onClick={onNext}
          disabled={index >= total - 1}
        >
          Next <i className="fas fa-chevron-right" />
        </button>
      </div>

      <div className={dup.compare}>
        {sides.map(({ doc, other, label }) => (
          <div key={doc.id} className={dup.sideHeader}>
            <span className={dup.sideLabel}>{label}</span>
            <ReviewBadge doc={doc} other={other} />
            <Link href={`/documents/${doc.id}`} className={styles.cardTitle}>
              {doc.title}
            </Link>
            {doc.summary && (
              <div className={`${styles.muted} ${dup.summary}`}>
                {doc.summary}
              </div>
            )}
          </div>
        ))}

        {ROWS.map((row) => {
          const a = row.value(pair.original);
          const b = row.value(pair.document);
          const differs = a !== b;
          return [pair.original, pair.document].map((doc, i) => (
            <div
              key={`${row.label}-${doc.id}`}
              className={`${dup.field} ${differs ? dup.fieldDiffers : ""}`}
            >
              <span className={dup.fieldLabel}>{row.label}</span>
              <span>{i === 0 ? a : b}</span>
            </div>
          ));
        })}

        {sides.map(({ doc }) => (
          <div key={`act-${doc.id}`} className={dup.sideActions}>
            <button
              type="button"
              className={`${styles.buttonDanger} ${styles.small}`}
              onClick={() => onDelete(doc)}
              disabled={busy}
            >
              <i className="fas fa-trash" /> Delete this one
            </button>
            <a
              href={doc.fileUrl}
              target="_blank"
              rel="noreferrer"
              className={`${styles.button} ${styles.small}`}
            >
              <i className="fas fa-external-link-alt" /> Open file
            </a>
          </div>
        ))}

        {Array.from({ length: shown }, (_, i) => i + 1).map((page) =>
          sides.map(({ doc }) => (
            <div key={`p${page}-${doc.id}`} className={dup.page}>
              {pages > 1 && <span className={dup.pageNumber}>Page {page}</span>}
              <PageImage doc={doc} page={page} />
            </div>
          )),
        )}
      </div>

      {shown < pages && (
        <button
          type="button"
          className={`${styles.button} ${dup.morePages}`}
          onClick={() => setShowAll(true)}
        >
          Show all {pages} pages
        </button>
      )}

      <div className={dup.keepBoth}>
        <button
          type="button"
          className={styles.button}
          onClick={onKeepBoth}
          disabled={busy}
        >
          <i className="fas fa-clone" /> Not duplicates, keep both
        </button>
        <button
          type="button"
          className={styles.buttonDanger}
          onClick={onDeleteBoth}
          disabled={busy}
        >
          <i className="fas fa-trash" /> Delete both
        </button>
      </div>
    </div>
  );
}

/**
 * "Possible duplicates" tab: every suspected pair, and a side-by-side view
 * (details with differences highlighted, then the pages) to decide which to
 * keep.
 */
export default function DuplicatesView({
  onChanged,
}: {
  onChanged: () => void;
}) {
  const [pairs, setPairs] = useState<Pair[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await fetchJson<DuplicatesResponse>(
        "/api/library/duplicates",
      );
      setPairs(data.pairs);
      setError(null);
      return data.pairs;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load duplicates");
      return null;
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // After deciding, stay on the same position (which now shows the next pair)
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      const next = await load();
      onChanged();
      if (next && selected !== null) {
        setSelected(next.length ? Math.min(selected, next.length - 1) : null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };

  const keepBoth = (pair: Pair) =>
    act(() =>
      fetchJson(`/api/library/documents/${pair.document.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notDuplicate: true }),
      }),
    );

  const remove = (doc: LibraryDocument) => {
    if (!window.confirm(`Delete "${doc.title}" and its file permanently?`)) {
      return;
    }
    act(() =>
      fetchJson(`/api/library/documents/${doc.id}`, { method: "DELETE" }),
    );
  };

  const removeBoth = (pair: Pair) => {
    if (
      !window.confirm(
        `Delete both "${pair.original.title}" and "${pair.document.title}" and their files permanently?`,
      )
    ) {
      return;
    }
    act(async () => {
      for (const doc of [pair.document, pair.original]) {
        await fetchJson(`/api/library/documents/${doc.id}`, {
          method: "DELETE",
        });
      }
    });
  };

  if (error && !pairs) {
    return (
      <div className={`${styles.banner} ${styles.bannerError}`}>{error}</div>
    );
  }
  if (!pairs) {
    return (
      <div className={styles.empty}>
        <i className="fas fa-spinner fa-spin" /> Loading…
      </div>
    );
  }
  if (pairs.length === 0) {
    return (
      <div className={styles.empty}>
        No possible duplicates. New documents are checked as they're processed;
        Manage → Possible duplicates can scan the whole library.
      </div>
    );
  }

  if (selected !== null && pairs[selected]) {
    return (
      <>
        {error && (
          <div className={`${styles.banner} ${styles.bannerError}`}>
            {error}
          </div>
        )}
        <Compare
          key={pairs[selected].document.id}
          pair={pairs[selected]}
          index={selected}
          total={pairs.length}
          busy={busy}
          onBack={() => setSelected(null)}
          onPrev={() => setSelected((i) => Math.max(0, (i ?? 0) - 1))}
          onNext={() =>
            setSelected((i) => Math.min(pairs.length - 1, (i ?? 0) + 1))
          }
          onKeepBoth={() => keepBoth(pairs[selected])}
          onDelete={remove}
          onDeleteBoth={() => removeBoth(pairs[selected])}
        />
      </>
    );
  }

  return (
    <div>
      {error && (
        <div className={`${styles.banner} ${styles.bannerError}`}>{error}</div>
      )}
      <p className={styles.muted}>
        Click a pair to compare the two side by side.
      </p>
      {pairs.map((pair, i) => (
        <button
          key={pair.document.id}
          type="button"
          className={dup.pairRow}
          onClick={() => setSelected(i)}
        >
          {[
            [pair.original, pair.document],
            [pair.document, pair.original],
          ].map(([doc, other]) => (
            <span key={doc.id} className={dup.pairSide}>
              <span className={`${styles.thumb} ${dup.pairThumb}`}>
                <Thumb doc={doc} />
              </span>
              <span className={dup.pairText}>
                <span className={dup.pairTitle}>{doc.title}</span>
                <ReviewBadge doc={doc} other={other} />
                <span className={styles.muted}>
                  {[
                    formatDate(doc.documentDate),
                    doc.pageCount
                      ? `${doc.pageCount} page${doc.pageCount === 1 ? "" : "s"}`
                      : null,
                    SOURCE_LABELS[doc.source] ?? doc.source,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
            </span>
          ))}
          <span className={dup.pairScore}>
            {pair.score !== null ? `${Math.round(pair.score * 100)}%` : ""}
            <i className="fas fa-chevron-right" />
          </span>
        </button>
      ))}
    </div>
  );
}
