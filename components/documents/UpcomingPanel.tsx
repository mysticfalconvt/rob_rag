"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import styles from "@/app/documents/documents.module.css";
import { fetchJson, formatDate } from "./types";
import up from "./UpcomingPanel.module.css";

interface UpcomingItem {
  documentId: string;
  kind: "due" | "expires" | "warranty";
  date: string;
  daysUntil: number;
  state: "overdue" | "today" | "upcoming";
  title: string;
  correspondent: string | null;
  amount: number | null;
  currency: string | null;
  product?: string | null;
}

const COLLAPSED_COUNT = 5;

const keyOf = (i: UpcomingItem) => `${i.documentId}|${i.kind}|${i.date}`;

function formatAmount(amount: number | null, currency: string | null) {
  if (amount === null) return "";
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: (currency || "USD").toUpperCase(),
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency ?? ""}`.trim();
  }
}

function whenLabel(i: UpcomingItem) {
  if (i.daysUntil === 0) return "today";
  if (i.daysUntil === 1) return "tomorrow";
  if (i.daysUntil > 1) return `in ${i.daysUntil} days`;
  if (i.daysUntil === -1) return "yesterday";
  return `${-i.daysUntil} days ago`;
}

function KindBadge({ item }: { item: UpcomingItem }) {
  if (item.state === "overdue") {
    return (
      <span className={`${up.kind} ${up.kindOverdue}`}>
        {item.kind === "due" ? "Overdue" : "Expired"}
      </span>
    );
  }
  if (item.kind === "warranty") {
    return <span className={`${up.kind} ${up.kindExpires}`}>Warranty</span>;
  }
  return item.kind === "due" ? (
    <span className={`${up.kind} ${up.kindDue}`}>Due</span>
  ) : (
    <span className={`${up.kind} ${up.kindExpires}`}>Expires</span>
  );
}

/**
 * Due dates and expirations in the next 60 days (plus recently passed ones)
 * on the Documents page. Hidden when there is nothing coming up.
 */
export default function UpcomingPanel() {
  const [items, setItems] = useState<UpcomingItem[] | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastAction, setLastAction] = useState<{
    item: UpcomingItem;
    status: "done" | "dismissed" | "paid";
  } | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await fetchJson<{ items: UpcomingItem[] }>(
        "/api/library/upcoming",
      );
      setItems(data.items);
    } catch {
      // Not critical to the page: stay hidden
      setItems((prev) => prev ?? []);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const setStatus = async (
    item: UpcomingItem,
    status: "done" | "dismissed" | "active",
  ) => {
    setBusyKey(keyOf(item));
    setError(null);
    try {
      await fetchJson("/api/library/upcoming", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          documentId: item.documentId,
          kind: item.kind,
          date: item.date,
          status,
        }),
      });
      if (status === "active") {
        setLastAction(null);
        await load();
      } else {
        setItems(
          (prev) => prev?.filter((i) => keyOf(i) !== keyOf(item)) ?? prev,
        );
        setLastAction({ item, status });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusyKey(null);
    }
  };

  /** Bills: record the payment on the document (also stops reminders) */
  const setPaid = async (item: UpcomingItem, paid: boolean) => {
    setBusyKey(keyOf(item));
    setError(null);
    try {
      await fetchJson(`/api/library/documents/${item.documentId}/fields`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paid }),
      });
      if (paid) {
        setItems(
          (prev) => prev?.filter((i) => keyOf(i) !== keyOf(item)) ?? prev,
        );
        setLastAction({ item, status: "paid" });
      } else {
        setLastAction(null);
        await load();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusyKey(null);
    }
  };

  if (!items || (items.length === 0 && !lastAction)) return null;

  const shown = expanded ? items : items.slice(0, COLLAPSED_COUNT);
  const overdue = items.filter((i) => i.state === "overdue").length;

  return (
    <section
      className={styles.panel}
      aria-label="Upcoming due dates and expirations"
    >
      <h2>
        <span>
          <i className="fas fa-calendar-alt" /> Upcoming
          {items.length > 0 && (
            <span className={styles.muted}> ({items.length})</span>
          )}
          {overdue > 0 && (
            <span className={styles.badge}>{overdue} overdue</span>
          )}
        </span>
      </h2>

      {items.length === 0 ? (
        <div className={styles.muted}>Nothing due or expiring soon.</div>
      ) : (
        <ul className={up.list}>
          {shown.map((item) => {
            const amount = formatAmount(item.amount, item.currency);
            const busy = busyKey === keyOf(item);
            return (
              <li key={keyOf(item)} className={up.row}>
                <KindBadge item={item} />
                <div className={up.main}>
                  <Link
                    href={`/documents/${item.documentId}`}
                    className={up.title}
                  >
                    {item.title}
                  </Link>
                  <div className={up.meta}>
                    {item.kind === "warranty" && item.product && (
                      <>{item.product} · </>
                    )}
                    {item.correspondent && <>{item.correspondent} · </>}
                    {amount && (
                      <>
                        <span className={up.amount}>{amount}</span> ·{" "}
                      </>
                    )}
                    {formatDate(item.date)} ({whenLabel(item)})
                  </div>
                </div>
                <div className={up.actions}>
                  {item.kind === "due" && (
                    <button
                      type="button"
                      className={`${styles.button} ${styles.small}`}
                      onClick={() => setPaid(item, true)}
                      disabled={busy}
                      title="Record the payment (today) and stop reminders"
                    >
                      <i className="fas fa-check" /> Mark paid
                    </button>
                  )}
                  <button
                    type="button"
                    className={`${styles.button} ${styles.small}`}
                    onClick={() => setStatus(item, "done")}
                    disabled={busy}
                    title={
                      item.kind === "due"
                        ? "Handled (without recording a payment)"
                        : "Renewed / handled"
                    }
                  >
                    {item.kind === "due" ? (
                      "Done"
                    ) : (
                      <>
                        <i className="fas fa-check" /> Done
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    className={`${styles.buttonGhost} ${styles.small}`}
                    onClick={() => setStatus(item, "dismissed")}
                    disabled={busy}
                    title="Stop reminding me about this"
                  >
                    Dismiss
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {(items.length > COLLAPSED_COUNT || lastAction || error) && (
        <div className={up.footer}>
          {items.length > COLLAPSED_COUNT && (
            <button
              type="button"
              className={up.linkButton}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded
                ? "Show fewer"
                : `Show ${items.length - COLLAPSED_COUNT} more`}
            </button>
          )}
          {lastAction && (
            <span className={styles.muted}>
              {lastAction.status === "paid"
                ? "Marked paid"
                : lastAction.status === "done"
                  ? "Marked done"
                  : "Dismissed"}
              : {lastAction.item.title}.{" "}
              <button
                type="button"
                className={up.linkButton}
                onClick={() =>
                  lastAction.status === "paid"
                    ? setPaid(lastAction.item, false)
                    : setStatus(lastAction.item, "active")
                }
              >
                Undo
              </button>
            </span>
          )}
          {error && <span className={styles.error}>{error}</span>}
        </div>
      )}
    </section>
  );
}
