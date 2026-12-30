"use client";

import { useCallback, useEffect, useState } from "react";
import docStyles from "@/app/documents/documents.module.css";
import { fetchJson } from "@/components/documents/types";
import type { BookSuggestion, SuggestionsResult } from "@/lib/bookSuggestions";
import styles from "./BookSuggestions.module.css";

function SuggestionList({ items }: { items: BookSuggestion[] }) {
  return (
    <ul className={styles.list}>
      {items.map((s) => (
        <li key={`${s.title}|${s.author}`} className={styles.item}>
          <div className={styles.title}>
            {s.title}
            {s.series && <span className={styles.series}>next in series</span>}
          </div>
          {s.author && <div className={styles.author}>{s.author}</div>}
          {s.reason && <div className={styles.reason}>{s.reason}</div>}
        </li>
      ))}
    </ul>
  );
}

/** "What should I read next?" for one reader (local chat model). */
export default function BookSuggestions({
  userId,
  readerName,
}: {
  userId: string;
  readerName: string | null;
}) {
  const [data, setData] = useState<SuggestionsResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (refresh: boolean) => {
      if (!userId) return;
      setLoading(true);
      setError(null);
      try {
        setData(
          await fetchJson<SuggestionsResult>(
            `/api/books/suggestions?user=${encodeURIComponent(userId)}${refresh ? "&refresh=1" : ""}`,
          ),
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed");
      } finally {
        setLoading(false);
      }
    },
    [userId],
  );

  useEffect(() => {
    setData(null);
    load(false);
  }, [load]);

  if (!userId) {
    return (
      <div className={docStyles.empty}>
        Pick a reader above to get suggestions for them.
      </div>
    );
  }
  const first = readerName?.split(" ")[0] ?? "this reader";

  return (
    <div>
      <div className={docStyles.inlineForm}>
        <span className={docStyles.muted}>
          Ideas for {first}, from their best-rated books, authors and shelves.
          Made by the local chat model; nothing leaves the house.
        </span>
        <button
          type="button"
          className={`${docStyles.button} ${docStyles.small}`}
          disabled={loading}
          onClick={() => load(true)}
        >
          <i className={`fas fa-sync ${loading ? "fa-spin" : ""}`} /> New ideas
        </button>
      </div>
      {loading && !data && (
        <div className={docStyles.empty}>
          <i className="fas fa-spinner fa-spin" /> Thinking about what {first}{" "}
          might like… (this can take a minute)
        </div>
      )}
      {error && (
        <div className={`${docStyles.banner} ${docStyles.bannerError}`}>
          {error}
        </div>
      )}
      {data && data.upNext.length > 0 && (
        <>
          <h3 className={styles.heading}>Up next on the Want to read shelf</h3>
          <SuggestionList items={data.upNext} />
        </>
      )}
      {data && (
        <>
          <h3 className={styles.heading}>Suggestions</h3>
          {data.suggestions.length ? (
            <SuggestionList items={data.suggestions} />
          ) : (
            <div className={docStyles.empty}>
              No new suggestions this time. Try “New ideas”.
            </div>
          )}
        </>
      )}
    </div>
  );
}
