"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { fetchJson, formatDate } from "@/components/documents/types";
import type { ChecklistItem, TaxChecklist } from "@/lib/documents/taxChecklist";
import b from "../bills/bills.module.css";
import styles from "../documents.module.css";

const lastYear = () => new Date().getFullYear() - 1;

/** "2022–2024" for [2024, 2023, 2022] */
const range = (years: number[]) =>
  years.length > 1 ? `${years.at(-1)}–${years[0]}` : String(years[0] ?? "");

/** "2024" or "2023–2024": the years after `last` and before `year` */
const yearsBetween = (last: number, year: number) =>
  year - last === 2 ? String(last + 1) : `${last + 1}–${year - 1}`;

function ItemLine({
  item,
  badge,
  note,
}: {
  item: ChecklistItem;
  badge?: string;
  note?: string;
}) {
  return (
    <li>
      <span className={b.flag}>{item.kind}</span>
      <span className={b.grow}>
        <b>{item.correspondentName ?? "Unknown sender"}</b>
        {item.people.length > 0 && (
          <span className={b.muted}>
            {" "}
            · {item.people.map((p) => p.name).join(", ")}
          </span>
        )}
        {badge && <span className={styles.badge}>{badge}</span>}
        {note && <div className={b.muted}>{note}</div>}
        <div>
          {item.documents.map((d, i) => (
            <span key={d.id}>
              {i > 0 && ", "}
              <Link href={`/documents/${d.id}`}>{d.title}</Link>
              {d.documentDate && (
                <span className={b.muted}> ({formatDate(d.documentDate)})</span>
              )}
            </span>
          ))}
        </div>
      </span>
    </li>
  );
}

/**
 * Tax-season checklist: forms received for a tax year vs. the few years
 * before, plus gaps in those years (/documents/tax?year=2025).
 */
export default function TaxChecklistPage() {
  const [year, setYear] = useState<number | null>(null);
  const [data, setData] = useState<TaxChecklist | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const raw = Number(new URLSearchParams(window.location.search).get("year"));
    setYear(
      Number.isInteger(raw) && raw >= 1990 && raw <= 2200 ? raw : lastYear(),
    );
  }, []);

  const load = useCallback(async (y: number) => {
    setData(null);
    setError(null);
    try {
      setData(
        await fetchJson<TaxChecklist>(`/api/library/tax-checklist?year=${y}`),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load checklist");
    }
  }, []);

  useEffect(() => {
    if (year === null) return;
    load(year);
    const url = new URL(window.location.href);
    url.searchParams.set("year", String(year));
    window.history.replaceState(null, "", url.toString());
  }, [year, load]);

  const years = Array.from({ length: 8 }, (_, i) => lastYear() + 1 - i);

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <Link href="/documents" className={styles.buttonGhost}>
            <i className="fas fa-arrow-left" /> Documents
          </Link>
          <h1>Tax checklist</h1>
          <div className={styles.muted}>
            Forms for a tax year usually arrive between December and April.
            Compared with the three years before by form, sender and person, so
            something missed last year shows up too.
          </div>
        </div>
        <div className={styles.headerActions}>
          <select
            className={styles.select}
            value={year ?? ""}
            aria-label="Tax year"
            onChange={(e) => setYear(Number(e.target.value))}
          >
            {years.map((y) => (
              <option key={y} value={y}>
                Tax year {y}
              </option>
            ))}
          </select>
          {year !== null && (
            <Link
              className={styles.button}
              href={`/?document=${encodeURIComponent(`documents?preset=tax&year=${year}`)}`}
              title="Ask questions about this year's tax documents"
            >
              <i className="fas fa-comments" /> Chat about these
            </Link>
          )}
        </div>
      </div>

      {error && (
        <div className={`${styles.banner} ${styles.bannerError}`}>{error}</div>
      )}
      {!data && !error && (
        <div className={styles.empty}>
          <i className="fas fa-spinner fa-spin" /> Loading…
        </div>
      )}

      {data && (
        <>
          <section className={`${styles.panel} ${b.section}`}>
            <h2>
              <span>
                <i className="fas fa-question-circle" /> Missing: came in{" "}
                {range(data.comparedYears)} ({data.missing.length})
              </span>
            </h2>
            {data.missing.length === 0 ? (
              <div className={styles.muted}>
                Nothing from {range(data.comparedYears)} is missing.
              </div>
            ) : (
              <ul className={b.list}>
                {data.missing.map((item) => (
                  <ItemLine
                    key={item.key}
                    item={item}
                    badge={`last seen ${item.lastSeenYear}`}
                    note={
                      item.lastSeenYear < data.year - 1
                        ? `Also not seen for ${yearsBetween(item.lastSeenYear, data.year)}: may have ended, or was missed.`
                        : undefined
                    }
                  />
                ))}
              </ul>
            )}
          </section>

          {data.gaps.length > 0 && (
            <section className={`${styles.panel} ${b.section}`}>
              <h2>
                <span>
                  <i className="fas fa-history" /> Possibly missed in earlier
                  years ({data.gaps.length})
                </span>
              </h2>
              <div className={styles.muted}>
                These came in the years before and after, but not that year. The
                documents shown are from the next year it came.
              </div>
              <ul className={b.list}>
                {data.gaps.map((item) => (
                  <ItemLine
                    key={`${item.year}-${item.key}`}
                    item={item}
                    badge={`missing ${item.year}`}
                    note={`Came in ${[...item.seenYears].sort().join(", ")}`}
                  />
                ))}
              </ul>
            </section>
          )}

          <section className={`${styles.panel} ${b.section}`}>
            <h2>
              <span>
                <i className={`fas fa-check-circle ${styles.ok}`} /> Received
                for {data.year} ({data.received.length})
              </span>
            </h2>
            {data.received.length === 0 ? (
              <div className={styles.muted}>
                No tax forms for {data.year} yet.
              </div>
            ) : (
              <ul className={b.list}>
                {data.received.map((item) => (
                  <ItemLine
                    key={item.key}
                    item={item}
                    badge={
                      data.newThisYear.includes(item.key) ? "new" : undefined
                    }
                  />
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
