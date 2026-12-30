"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { fetchJson, formatDate } from "@/components/documents/types";
import type { ChecklistItem, TaxChecklist } from "@/lib/documents/taxChecklist";
import b from "../bills/bills.module.css";
import styles from "../documents.module.css";

const lastYear = () => new Date().getFullYear() - 1;

function ItemLine({ item, badge }: { item: ChecklistItem; badge?: string }) {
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
 * Tax-season checklist: forms received for a tax year vs. the year before
 * (/documents/tax?year=2025).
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
            Compared with the year before by form, sender and person.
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
                <i className="fas fa-question-circle" /> Missing: had it for{" "}
                {data.year - 1} ({data.missing.length})
              </span>
            </h2>
            {data.missing.length === 0 ? (
              <div className={styles.muted}>
                Nothing from {data.year - 1} is missing.
              </div>
            ) : (
              <ul className={b.list}>
                {data.missing.map((item) => (
                  <ItemLine key={item.key} item={item} />
                ))}
              </ul>
            )}
          </section>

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
