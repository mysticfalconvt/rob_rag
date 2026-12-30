"use client";

import { useEffect, useState } from "react";
import { fetchJson } from "@/components/documents/types";
import type { ReadingStats as Stats, YearStats } from "@/lib/readingStats";
import styles from "./ReadingStats.module.css";

const shelfLabel = (s: string) =>
  s.replace(/-/g, " ").replace(/^\w/, (c) => c.toUpperCase());

const fmt = (n: number) => n.toLocaleString();

function YearChart({
  years,
  metric,
}: {
  years: YearStats[];
  metric: "books" | "pages";
}) {
  const max = Math.max(1, ...years.map((y) => y[metric]));
  const unit = metric === "books" ? "books" : "pages";
  return (
    <div className={styles.chartScroll}>
      <div className={styles.chart} aria-hidden="true">
        {years.map((y) => {
          const value = y[metric];
          const approx = y.approximate > 0;
          const label = `${y.year}: ${fmt(value)} ${unit}${approx ? ` (${y.approximate} with approximate dates)` : ""}`;
          return (
            <div key={y.year} className={styles.barCol} title={label}>
              <span className={styles.barValue}>
                {value > 0 ? `${approx ? "~" : ""}${fmt(value)}` : ""}
              </span>
              <div className={styles.barTrack}>
                <div
                  className={styles.bar}
                  style={{ height: `${(value / max) * 100}%` }}
                />
              </div>
              <span className={styles.barYear}>
                {`'${String(y.year).slice(2)}`}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Compare({
  label,
  now,
  then,
}: {
  label: string;
  now: number;
  then: number;
}) {
  const diff = now - then;
  return (
    <div className={styles.tile}>
      <b>{fmt(now)}</b>
      <span className={styles.muted}>{label}</span>
      <span className={styles.muted}>
        {diff === 0
          ? "same as last year by now"
          : `${diff > 0 ? "+" : "−"}${fmt(Math.abs(diff))} vs ${fmt(then)} last year by now`}
      </span>
    </div>
  );
}

export default function ReadingStats({
  userId,
  readerName,
  onOpenBook,
}: {
  userId: string;
  readerName: string | null;
  onOpenBook: (id: string) => void;
}) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [metric, setMetric] = useState<"books" | "pages">("books");

  useEffect(() => {
    setStats(null);
    setError(null);
    const q = userId ? `?user=${encodeURIComponent(userId)}` : "";
    fetchJson<Stats>(`/api/books/stats${q}`)
      .then(setStats)
      .catch((e) =>
        setError(e instanceof Error ? e.message : "Failed to load stats"),
      );
  }, [userId]);

  if (error) return <div className={styles.error}>{error}</div>;
  if (!stats) {
    return (
      <div className={styles.muted}>
        <i className="fas fa-spinner fa-spin" /> Loading stats…
      </div>
    );
  }
  const { totals } = stats;
  if (totals.booksRead === 0) {
    return <div className={styles.muted}>No books read yet.</div>;
  }
  const anyApprox = totals.approximateReads > 0;

  return (
    <section
      className={styles.stats}
      aria-label={`Reading stats${readerName ? ` for ${readerName}` : ""}`}
    >
      <div className={styles.tiles}>
        <Compare
          label={`books in ${stats.thisYear.year}${stats.thisYear.approximate ? " (some ~)" : ""}`}
          now={stats.thisYear.books}
          then={stats.lastYearToDate.books}
        />
        <Compare
          label={`pages in ${stats.thisYear.year}`}
          now={stats.thisYear.pages}
          then={stats.lastYearToDate.pages}
        />
        <div className={styles.tile}>
          <b>{fmt(totals.booksRead)}</b>
          <span className={styles.muted}>books read</span>
          <span className={styles.muted}>
            {totals.rereads > 0
              ? `${fmt(totals.reads)} reads incl. ${fmt(totals.rereads)} re-reads`
              : `${fmt(stats.lastYear.books)} in ${stats.lastYear.year}`}
          </span>
        </div>
        <div className={styles.tile}>
          <b>
            {totals.averageRating !== null
              ? `${totals.averageRating.toFixed(2)} ★`
              : "—"}
          </b>
          <span className={styles.muted}>average rating</span>
          <span className={styles.muted}>
            {fmt(totals.ratedBooks)} rated books
          </span>
        </div>
        <div className={styles.tile}>
          <b>{fmt(totals.pagesRead)}</b>
          <span className={styles.muted}>pages read</span>
          <span className={styles.muted}>where page counts are known</span>
        </div>
      </div>

      {stats.years.length > 0 && (
        <div className={styles.panel}>
          <div className={styles.panelHeader}>
            <h3>{metric === "books" ? "Books" : "Pages"} per year</h3>
            <fieldset className={styles.toggle}>
              <legend className={styles.srOnly}>Chart metric</legend>
              {(["books", "pages"] as const).map((m) => (
                <button
                  type="button"
                  key={m}
                  aria-pressed={metric === m}
                  className={metric === m ? styles.toggleOn : ""}
                  onClick={() => setMetric(m)}
                >
                  {m === "books" ? "Books" : "Pages"}
                </button>
              ))}
            </fieldset>
          </div>
          <YearChart years={stats.years} metric={metric} />
          {(anyApprox || totals.undatedReads > 0) && (
            <p className={styles.note}>
              {anyApprox &&
                `~ ${fmt(totals.approximateReads)} read ${totals.approximateReads === 1 ? "date is" : "dates are"} approximate (the day the daily sync saw the book move to Read). `}
              {totals.undatedReads > 0 &&
                `${fmt(totals.undatedReads)} ${totals.undatedReads === 1 ? "read has" : "reads have"} no date and ${totals.undatedReads === 1 ? "isn't" : "aren't"} shown by year.`}
            </p>
          )}
          <details className={styles.tableView}>
            <summary>Show as table</summary>
            <table>
              <caption className={styles.srOnly}>Reading by year</caption>
              <thead>
                <tr>
                  <th scope="col">Year</th>
                  <th scope="col">Books</th>
                  <th scope="col">Pages</th>
                  <th scope="col">Approximate dates</th>
                </tr>
              </thead>
              <tbody>
                {[...stats.years].reverse().map((y) => (
                  <tr key={y.year}>
                    <th scope="row">{y.year}</th>
                    <td>{fmt(y.books)}</td>
                    <td>{fmt(y.pages)}</td>
                    <td>{y.approximate ? fmt(y.approximate) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </div>
      )}

      <div className={styles.lists}>
        {stats.topAuthors.length > 0 && (
          <div className={styles.panel}>
            <h3>Top authors</h3>
            <ol className={styles.rankList}>
              {stats.topAuthors.map((a) => (
                <li key={a.name}>
                  <span>{a.name}</span>
                  <span className={styles.muted}>
                    {a.books} {a.books === 1 ? "book" : "books"}
                    {a.averageRating !== null
                      ? ` · ${a.averageRating.toFixed(1)} ★`
                      : ""}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}
        {stats.topShelves.length > 0 && (
          <div className={styles.panel}>
            <h3>Top shelves</h3>
            <ol className={styles.rankList}>
              {stats.topShelves.map((s) => (
                <li key={s.name}>
                  <span>{shelfLabel(s.name)}</span>
                  <span className={styles.muted}>{s.count}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
        {stats.longest.length > 0 && (
          <div className={styles.panel}>
            <h3>Longest and shortest</h3>
            <h4 className={styles.subhead}>Longest</h4>
            <ul className={styles.rankList}>
              {stats.longest.map((b) => (
                <li key={`l-${b.id}`}>
                  <button
                    type="button"
                    className={styles.linkButton}
                    onClick={() => onOpenBook(b.id)}
                  >
                    {b.title}
                  </button>
                  <span className={styles.muted}>{fmt(b.pages)} pages</span>
                </li>
              ))}
            </ul>
            <h4 className={styles.subhead}>Shortest</h4>
            <ul className={styles.rankList}>
              {stats.shortest.map((b) => (
                <li key={`s-${b.id}`}>
                  <button
                    type="button"
                    className={styles.linkButton}
                    onClick={() => onOpenBook(b.id)}
                  >
                    {b.title}
                  </button>
                  <span className={styles.muted}>{fmt(b.pages)} pages</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
