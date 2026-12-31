"use client";

import { useEffect, useState } from "react";
import { fetchJson } from "@/components/documents/types";
import docStyles from "../../app/documents/documents.module.css";
import styles from "./YearCardDialog.module.css";

interface Reader {
  id: string;
  name: string;
}

type Format = "square" | "story";

interface YearBook {
  id: string | null;
  title: string;
  author: string;
  imageUrl: string | null;
  date: string;
  reread: boolean;
  rereadSource: "dates" | "marked" | null;
}

interface YearList {
  books: YearBook[];
  rereads: number;
  total: number;
  maxCovers: Record<Format, number>;
}

/**
 * "Year in books" share card: picks a reader, year and shape, previews the
 * PNG from /api/books/year-card and offers Download and (on phones) Share.
 * "Edit books" chooses which covers appear and marks re-reads the dates
 * can't show (a re-read marked here also counts in chat answers).
 */
export default function YearCardDialog({
  readers,
  initialReader,
  onClose,
}: {
  readers: Reader[];
  initialReader: string | null;
  onClose: () => void;
}) {
  const [reader, setReader] = useState(
    initialReader && readers.some((r) => r.id === initialReader)
      ? initialReader
      : (readers[0]?.id ?? ""),
  );
  const [years, setYears] = useState<number[] | null>(null);
  const [year, setYear] = useState<number | null>(null);
  const [format, setFormat] = useState<Format>("square");
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [canShare, setCanShare] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [list, setList] = useState<YearList | null>(null);
  /** Covers picked by hand, in order (null: the automatic choice) */
  const [picks, setPicks] = useState<string[] | null>(null);
  /** Bumped after an edit so the preview is made again */
  const [version, setVersion] = useState(() => Date.now());
  const [editError, setEditError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    const probe = new File([new Uint8Array(1)], "probe.png", {
      type: "image/png",
    });
    setCanShare(
      typeof navigator.canShare === "function" &&
        navigator.canShare({ files: [probe] }),
    );
  }, []);

  useEffect(() => {
    if (!reader) return;
    setYears(null);
    fetchJson<{ years: number[] }>(
      `/api/books/year-card?user=${encodeURIComponent(reader)}&years=1`,
    )
      .then((r) => {
        setYears(r.years);
        setYear((current) =>
          current && r.years.includes(current) ? current : (r.years[0] ?? null),
        );
      })
      .catch(() => setYears([]));
  }, [reader]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: picks belong to one reader and year
  useEffect(() => {
    setPicks(null);
  }, [reader, year]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch after edits too
  useEffect(() => {
    if (!reader || !year || !editing) return;
    fetchJson<YearList>(
      `/api/books/year-card?user=${encodeURIComponent(reader)}&year=${year}&list=1`,
    )
      .then(setList)
      .catch(() => setList(null));
  }, [reader, year, editing, version]);

  const maxCovers = list?.maxCovers[format] ?? (format === "story" ? 18 : 14);
  const autoPicks = (list?.books ?? [])
    .slice(0, maxCovers)
    .flatMap((b) => (b.id ? [b.id] : []));
  const shown = new Set((picks ?? autoPicks).slice(0, maxCovers));

  const togglePick = (id: string) => {
    const current = picks ?? autoPicks;
    setPicks(
      current.includes(id) ? current.filter((p) => p !== id) : [...current, id],
    );
  };

  const toggleReread = async (book: YearBook) => {
    if (!book.id) return;
    setEditError(null);
    try {
      const res = await fetch(`/api/books/${encodeURIComponent(book.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ readBeforeDates: !book.reread }),
      });
      if (!res.ok) {
        throw new Error(
          res.status === 403
            ? "Only this reader (or an admin) can mark re-reads"
            : "Couldn't save",
        );
      }
      setVersion((v) => v + 1);
    } catch (e) {
      setEditError(e instanceof Error ? e.message : "Couldn't save");
    }
  };

  const readerName =
    readers.find((r) => r.id === reader)?.name.split(" ")[0] ?? "reader";
  const src =
    reader && year
      ? `/api/books/year-card?user=${encodeURIComponent(reader)}&year=${year}&format=${format}${
          picks ? `&books=${picks.slice(0, maxCovers).join(",")}` : ""
        }&v=${version}`
      : null;
  const fileName = `${readerName.toLowerCase()}-${year}-year-in-books${format === "story" ? "-story" : ""}.png`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload on new image
  useEffect(() => {
    setStatus("loading");
    setShareError(null);
  }, [src]);

  const share = async () => {
    if (!src) return;
    setSharing(true);
    setShareError(null);
    try {
      const res = await fetch(src);
      if (!res.ok) throw new Error("Could not load the image");
      const file = new File([await res.blob()], fileName, {
        type: "image/png",
      });
      await navigator.share({
        files: [file],
        title: `${readerName}'s ${year} in books`,
      });
    } catch (e) {
      // Closing the share sheet is not an error
      if (!(e instanceof DOMException && e.name === "AbortError")) {
        setShareError(e instanceof Error ? e.message : "Sharing failed");
      }
    } finally {
      setSharing(false);
    }
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: backdrop click closes; Escape handled above
    <div className={styles.backdrop} onClick={onClose}>
      <div
        className={styles.dialog}
        role="dialog"
        aria-label="Year in books"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === "Escape" && onClose()}
      >
        <div className={styles.head}>
          <h2>
            <i className="fas fa-images" /> Year in books
          </h2>
          <button
            type="button"
            className={docStyles.buttonGhost}
            onClick={onClose}
            aria-label="Close"
          >
            <i className="fas fa-times" />
          </button>
        </div>

        <div className={styles.controls}>
          {readers.length > 1 && (
            <div className={styles.group}>
              {readers.map((r) => (
                <button
                  type="button"
                  key={r.id}
                  className={`${docStyles.tagOption} ${reader === r.id ? docStyles.tagOptionOn : ""}`}
                  aria-pressed={reader === r.id}
                  onClick={() => setReader(r.id)}
                >
                  {r.name.split(" ")[0]}
                </button>
              ))}
            </div>
          )}
          <select
            className={styles.select}
            value={year ?? ""}
            onChange={(e) => setYear(Number(e.target.value))}
            disabled={!years?.length}
            aria-label="Year"
          >
            {years?.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
          <div className={styles.group}>
            {(["square", "story"] as const).map((f) => (
              <button
                type="button"
                key={f}
                className={`${docStyles.tagOption} ${format === f ? docStyles.tagOptionOn : ""}`}
                aria-pressed={format === f}
                onClick={() => setFormat(f)}
                title={
                  f === "square"
                    ? "1080×1080, for feeds"
                    : "1080×1920, for stories"
                }
              >
                <i
                  className={`fas ${f === "square" ? "fa-square" : "fa-mobile-alt"}`}
                />{" "}
                {f === "square" ? "Square" : "Story"}
              </button>
            ))}
          </div>
        </div>

        <div
          className={`${styles.preview} ${format === "story" ? styles.previewStory : ""} ${editing ? styles.previewEditing : ""}`}
        >
          {years && years.length === 0 && (
            <p className={docStyles.muted}>
              No books with a read date yet for {readerName}.
            </p>
          )}
          {src && (
            // biome-ignore lint/performance/noImgElement: generated PNG, shown as-is
            <img
              key={src}
              src={src}
              alt={`${readerName}'s ${year} in books`}
              className={status === "ready" ? "" : styles.hidden}
              onLoad={() => setStatus("ready")}
              onError={() => setStatus("error")}
            />
          )}
          {src && status === "loading" && (
            <p className={docStyles.muted}>
              <i className="fas fa-spinner fa-spin" /> Making the image…
            </p>
          )}
          {src && status === "error" && (
            <p className={docStyles.error}>
              Couldn't make the image. Try again in a moment.
            </p>
          )}
        </div>

        <div className={styles.actions}>
          {src && status === "ready" && (
            <a
              className={docStyles.buttonPrimary}
              href={src}
              download={fileName}
            >
              <i className="fas fa-download" /> Download
            </a>
          )}
          {src && status === "ready" && canShare && (
            <button
              type="button"
              className={docStyles.button}
              onClick={share}
              disabled={sharing}
            >
              <i className="fas fa-share-alt" /> Share
            </button>
          )}
          {shareError && <span className={docStyles.error}>{shareError}</span>}
        </div>
        {src && (
          <button
            type="button"
            className={docStyles.buttonGhost}
            onClick={() => setEditing((e) => !e)}
            aria-expanded={editing}
          >
            <i className={`fas fa-chevron-${editing ? "up" : "down"}`} /> Edit
            books
          </button>
        )}
        {editing && (
          <div className={styles.editor}>
            <p className={docStyles.muted}>
              Tap a book to put it on the card or take it off ({shown.size} of{" "}
              {maxCovers} spots used
              {picks ? ", in the order you picked them" : ""}). Re-reads:{" "}
              {list?.rereads ?? "…"}. Mark one when Goodreads lost the earlier
              read.
            </p>
            {picks && (
              <button
                type="button"
                className={`${docStyles.button} ${docStyles.small}`}
                onClick={() => setPicks(null)}
              >
                <i className="fas fa-undo" /> Back to automatic picks
              </button>
            )}
            {editError && <p className={docStyles.error}>{editError}</p>}
            {!list && (
              <p className={docStyles.muted}>
                <i className="fas fa-spinner fa-spin" /> Loading books…
              </p>
            )}
            <div className={styles.bookGrid}>
              {list?.books.map((book) => {
                const on = !!book.id && shown.has(book.id);
                return (
                  <div
                    key={`${book.id}|${book.title}`}
                    className={`${styles.book} ${on ? styles.bookOn : ""}`}
                  >
                    <button
                      type="button"
                      className={styles.bookCover}
                      onClick={() => book.id && togglePick(book.id)}
                      aria-pressed={on}
                      title={on ? "On the card" : "Not on the card"}
                    >
                      {book.imageUrl ? (
                        // biome-ignore lint/performance/noImgElement: external Goodreads cover
                        <img
                          src={book.imageUrl}
                          alt=""
                          loading="lazy"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <span>{book.title}</span>
                      )}
                      {on && (
                        <i className={`fas fa-check-circle ${styles.check}`} />
                      )}
                    </button>
                    <div className={styles.bookTitle} title={book.title}>
                      {book.title}
                    </div>
                    <button
                      type="button"
                      className={`${docStyles.tagOption} ${book.reread ? docStyles.tagOptionOn : ""}`}
                      aria-pressed={book.reread}
                      disabled={book.rereadSource === "dates"}
                      onClick={() => toggleReread(book)}
                      title={
                        book.rereadSource === "dates"
                          ? "Goodreads has an earlier read of this book"
                          : book.reread
                            ? "Marked as a re-read: tap to undo"
                            : "Mark as a re-read"
                      }
                    >
                      <i className="fas fa-redo" /> Re-read
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        <p className={docStyles.muted}>
          From Goodreads read dates; dates marked as estimates count too.
        </p>
      </div>
    </div>
  );
}
