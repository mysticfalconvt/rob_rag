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

/**
 * "Year in books" share card: picks a reader, year and shape, previews the
 * PNG from /api/books/year-card and offers Download and (on phones) Share.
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

  const readerName =
    readers.find((r) => r.id === reader)?.name.split(" ")[0] ?? "reader";
  const src =
    reader && year
      ? `/api/books/year-card?user=${encodeURIComponent(reader)}&year=${year}&format=${format}`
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
          className={`${styles.preview} ${format === "story" ? styles.previewStory : ""}`}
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
        <p className={docStyles.muted}>
          From Goodreads read dates; dates marked as estimates count too.
        </p>
      </div>
    </div>
  );
}
