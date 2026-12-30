"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { fetchJson, formatDate } from "@/components/documents/types";
import type { BillSender, BillStats } from "@/lib/documents/bills";
import styles from "../documents.module.css";
import b from "./bills.module.css";

function money(amount: number, currency = "USD", whole = false) {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      maximumFractionDigits: whole ? 0 : 2,
      minimumFractionDigits: whole ? 0 : 2,
    }).format(amount);
  } catch {
    return `${amount.toFixed(whole ? 0 : 2)} ${currency}`;
  }
}

function monthLabel(month: string, withYear = false) {
  const d = new Date(`${month}-15T12:00:00`);
  return d.toLocaleDateString(undefined, {
    month: "short",
    ...(withYear ? { year: "numeric" } : {}),
  });
}

const CADENCE: Record<string, string> = {
  monthly: "Monthly",
  quarterly: "Quarterly",
  yearly: "Yearly",
  irregular: "Irregular",
};

function SenderChart({
  sender,
  months,
}: {
  sender: BillSender;
  months: number;
}) {
  const rows = sender.months.slice(-months);
  const max = Math.max(1, ...rows.map((m) => m.total));
  const showValues = months <= 12;
  return (
    <div className={b.sender}>
      <div className={b.senderHead}>
        <h3>
          <Link
            href={`/documents?correspondent=${encodeURIComponent(sender.correspondentId)}`}
          >
            {sender.name}
          </Link>
        </h3>
        <span className={b.muted}>
          {CADENCE[sender.cadence]} · usual{" "}
          {money(sender.median, sender.currency)} · {sender.count} bill
          {sender.count === 1 ? "" : "s"}
        </span>
      </div>
      <div className={b.chartScroll}>
        <div className={b.chart} aria-hidden="true">
          {rows.map((m) => (
            <div
              key={m.month}
              className={b.barCol}
              title={`${monthLabel(m.month, true)}: ${m.count ? money(m.total, sender.currency) : "no bill"}${m.flagged ? " (unusually high)" : ""}`}
            >
              <span className={b.barValue}>
                {showValues && m.total > 0
                  ? money(m.total, sender.currency, true)
                  : ""}
              </span>
              <div className={b.barTrack}>
                <div
                  className={`${b.bar} ${m.flagged ? b.barFlagged : ""}`}
                  style={{ height: `${(m.total / max) * 100}%` }}
                />
              </div>
              <span className={b.barLabel}>
                {monthLabel(m.month).slice(0, months > 12 ? 1 : 3)}
              </span>
            </div>
          ))}
        </div>
      </div>
      <details className={b.tableView}>
        <summary>Table</summary>
        <table>
          <thead>
            <tr>
              <th>Month</th>
              <th>Amount</th>
            </tr>
          </thead>
          <tbody>
            {rows
              .filter((m) => m.count > 0)
              .map((m) => (
                <tr key={m.month}>
                  <td>
                    {m.documentIds.length === 1 ? (
                      <Link href={`/documents/${m.documentIds[0]}`}>
                        {monthLabel(m.month, true)}
                      </Link>
                    ) : (
                      monthLabel(m.month, true)
                    )}
                  </td>
                  <td>
                    {money(m.total, sender.currency)}
                    {m.flagged ? " ⚠" : ""}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

/**
 * Bills: monthly amounts per sender (utility), recurring senders, anomaly
 * flags and unpaid bills. Statistics come from /api/library/bills.
 */
export default function BillsPage() {
  const [stats, setStats] = useState<BillStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [months, setMonths] = useState(12);

  useEffect(() => {
    fetchJson<BillStats>("/api/library/bills?months=24")
      .then(setStats)
      .catch((e) =>
        setError(e instanceof Error ? e.message : "Failed to load bills"),
      );
  }, []);

  const recurring = stats?.senders.filter((s) => s.recurring) ?? [];
  const charted =
    stats?.senders.filter((s) =>
      s.months.slice(-months).some((m) => m.count > 0),
    ) ?? [];

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <Link href="/documents" className={styles.buttonGhost}>
            <i className="fas fa-arrow-left" /> Documents
          </Link>
          <h1>Bills</h1>
          <div className={styles.muted}>
            Bills, invoices and statements with an amount, by sender.
          </div>
        </div>
      </div>

      {error && (
        <div className={`${styles.banner} ${styles.bannerError}`}>{error}</div>
      )}
      {!stats && !error && (
        <div className={styles.empty}>
          <i className="fas fa-spinner fa-spin" /> Loading…
        </div>
      )}

      {stats && stats.senders.length === 0 && (
        <div className={styles.empty}>
          No bills with amounts yet. Documents typed bill, invoice or statement
          with a sender and an amount show up here.
        </div>
      )}

      {stats && stats.anomalies.length > 0 && (
        <section className={`${styles.panel} ${b.section}`}>
          <h2>
            <span>
              <i className="fas fa-exclamation-triangle" /> Worth a look (
              {stats.anomalies.length})
            </span>
          </h2>
          <ul className={b.list}>
            {stats.anomalies.map((a) =>
              a.kind === "amount" ? (
                <li key={`a-${a.documentId}`}>
                  <span className={b.flag}>
                    +{Math.round((a.ratio - 1) * 100)}%
                  </span>
                  <span className={b.grow}>
                    <Link href={`/documents/${a.documentId}`}>{a.title}</Link>
                    <span className={b.muted}>
                      {" "}
                      · {a.correspondentName} · {formatDate(a.date)}
                    </span>
                  </span>
                  <span>
                    <span className={b.amount}>
                      {money(a.amount, a.currency)}
                    </span>{" "}
                    <span className={b.muted}>
                      vs usual {money(a.median, a.currency)}
                    </span>
                  </span>
                </li>
              ) : (
                <li key={`m-${a.correspondentId}`}>
                  <span className={b.flag}>Missing</span>
                  <span className={b.grow}>
                    No {a.correspondentName} bill yet for{" "}
                    {monthLabel(a.month, true)}
                    <span className={b.muted}>
                      {" "}
                      · usually around day {a.usualDay} · last{" "}
                      <Link href={`/documents/${a.lastDocumentId}`}>
                        {formatDate(a.lastDate)}
                      </Link>
                    </span>
                  </span>
                </li>
              ),
            )}
          </ul>
        </section>
      )}

      {stats && stats.unpaid.length > 0 && (
        <section className={`${styles.panel} ${b.section}`}>
          <h2>
            <span>
              <i className="fas fa-file-invoice-dollar" /> Not marked paid (
              {stats.unpaid.length})
            </span>
          </h2>
          <ul className={b.list}>
            {stats.unpaid.map((u) => (
              <li key={u.documentId}>
                <span className={b.grow}>
                  <Link href={`/documents/${u.documentId}`}>{u.title}</Link>
                  <span className={b.muted}> · {u.correspondentName}</span>
                </span>
                <span className={b.amount}>{money(u.amount, u.currency)}</span>
                <span className={b.muted}>
                  {u.dueDate < stats.today ? "was due" : "due"}{" "}
                  {formatDate(u.dueDate)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {recurring.length > 0 && stats && (
        <section className={`${styles.panel} ${b.section}`}>
          <h2>
            <span>
              <i className="fas fa-redo" /> Recurring ({recurring.length})
            </span>
          </h2>
          <div className={b.tableWrap}>
            <table className={b.recurring}>
              <thead>
                <tr>
                  <th>From</th>
                  <th>How often</th>
                  <th className={b.num}>Usual</th>
                  <th className={b.num}>Last</th>
                  <th>Paid</th>
                </tr>
              </thead>
              <tbody>
                {recurring.map((s) => (
                  <tr key={s.correspondentId}>
                    <td>{s.name}</td>
                    <td>{CADENCE[s.cadence]}</td>
                    <td className={b.num}>{money(s.median, s.currency)}</td>
                    <td className={b.num}>
                      <Link href={`/documents/${s.last.documentId}`}>
                        {money(s.last.amount, s.currency)}
                      </Link>
                      <div className={b.muted}>{formatDate(s.last.date)}</div>
                    </td>
                    <td>
                      {s.last.paidAt ? (
                        <>
                          <i className={`fas fa-check ${styles.ok}`} />{" "}
                          {formatDate(s.last.paidAt)}
                        </>
                      ) : s.last.dueDate ? (
                        <span className={b.muted}>not yet</span>
                      ) : (
                        <span className={b.muted}>—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {charted.length > 0 && (
        <section className={b.section}>
          <div className={b.senderHead}>
            <h2>Amount per month</h2>
            <span className={b.muted}>
              <span className={b.legend}>
                <span className={b.swatch} /> bill
              </span>{" "}
              <span className={b.legend}>
                <span className={`${b.swatch} ${b.swatchFlagged}`} /> &gt;30%
                above usual
              </span>
            </span>
            <fieldset className={b.toggle} aria-label="Months shown">
              {[12, 24].map((n) => (
                <button
                  key={n}
                  type="button"
                  className={months === n ? b.toggleOn : ""}
                  aria-pressed={months === n}
                  onClick={() => setMonths(n)}
                >
                  {n} months
                </button>
              ))}
            </fieldset>
          </div>
          <div className={b.senders}>
            {charted.map((s) => (
              <SenderChart key={s.correspondentId} sender={s} months={months} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
