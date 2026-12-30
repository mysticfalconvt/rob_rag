"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { fetchJson } from "@/components/documents/types";
import { useAuth } from "@/hooks/useAuth";
import docStyles from "../../documents/documents.module.css";
import styles from "./page.module.css";

interface Entry {
  id: string;
  at: string;
  userId: string | null;
  userName: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  summary: string;
  metadata: Record<string, unknown> | null;
  ip: string | null;
}

interface LogResponse {
  total: number;
  page: number;
  limit: number;
  entries: Entry[];
  users: { id: string; name: string | null; email: string }[];
  actions: string[];
}

const LIMIT = 50;

/** Link to what an entry is about, when there is a page for it. */
function targetHref(e: Entry): string | null {
  if (!e.targetId) return null;
  if (e.targetType === "document" && e.action !== "document.delete") {
    return `/documents/${e.targetId}`;
  }
  if (e.targetType === "person" && e.action !== "person.delete") {
    return `/people/${e.targetId}`;
  }
  return null;
}

export default function ActivityLogPage() {
  const { isLoading, isAdmin } = useAuth();
  const router = useRouter();
  const [user, setUser] = useState("");
  const [action, setAction] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<LogResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!isLoading && !isAdmin) router.push("/");
  }, [isLoading, isAdmin, router]);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
    if (user) p.set("user", user);
    if (action) p.set("action", action);
    if (from) p.set("from", from);
    if (to) p.set("to", to);
    if (q.trim()) p.set("q", q.trim());
    try {
      setData(await fetchJson<LogResponse>(`/api/admin/activity-log?${p}`));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    }
  }, [page, user, action, from, to, q]);

  useEffect(() => {
    if (!isAdmin) return;
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [isAdmin, load]);

  // Any filter change starts again at page 1
  const filter =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setPage(1);
    };

  if (!isAdmin) return null;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;
  const prefixes = [
    ...new Set((data?.actions ?? []).map((a) => `${a.split(".")[0]}.`)),
  ];

  return (
    <div className={docStyles.page}>
      <div className={docStyles.header}>
        <h1>Activity log</h1>
        <span className={docStyles.muted}>
          {data ? `${data.total} entries · kept for a year` : ""}
        </span>
      </div>

      <div className={docStyles.filters}>
        <select
          className={docStyles.select}
          value={user}
          onChange={(e) => filter(setUser)(e.target.value)}
          aria-label="User"
        >
          <option value="">Everyone</option>
          <option value="system">System (background jobs)</option>
          {data?.users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name || u.email}
            </option>
          ))}
        </select>
        <select
          className={docStyles.select}
          value={action}
          onChange={(e) => filter(setAction)(e.target.value)}
          aria-label="Action"
        >
          <option value="">All actions</option>
          {prefixes.map((prefix) => (
            <optgroup key={prefix} label={prefix.slice(0, -1)}>
              <option value={prefix}>All {prefix.slice(0, -1)} actions</option>
              {data?.actions
                .filter((a) => a.startsWith(prefix))
                .map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
        <input
          className={docStyles.input}
          type="date"
          value={from}
          onChange={(e) => filter(setFrom)(e.target.value)}
          aria-label="From"
        />
        <input
          className={docStyles.input}
          type="date"
          value={to}
          onChange={(e) => filter(setTo)(e.target.value)}
          aria-label="To"
        />
        <input
          className={`${docStyles.input} ${docStyles.search}`}
          placeholder="Search summaries…"
          value={q}
          onChange={(e) => filter(setQ)(e.target.value)}
        />
      </div>

      {error && <div className={docStyles.error}>{error}</div>}
      {data && data.entries.length === 0 && (
        <div className={docStyles.empty}>No activity matches.</div>
      )}
      {data && data.entries.length > 0 && (
        <ul className={styles.list}>
          {data.entries.map((e) => {
            const href = targetHref(e);
            const hasDetails =
              (e.metadata && Object.keys(e.metadata).length > 0) || e.ip;
            return (
              <li key={e.id} className={styles.entry}>
                <span className={styles.when}>
                  {new Date(e.at).toLocaleString()}
                </span>
                <span className={styles.who}>{e.userName ?? "System"}</span>
                <span className={styles.what}>
                  <span className={styles.action}>{e.action}</span>
                  {href ? <Link href={href}>{e.summary}</Link> : e.summary}
                  {hasDetails && (
                    <button
                      type="button"
                      className={`${docStyles.buttonGhost} ${docStyles.small}`}
                      onClick={() => setOpen(open === e.id ? null : e.id)}
                      aria-expanded={open === e.id}
                      title="Details"
                    >
                      <i className="fas fa-info-circle" />
                    </button>
                  )}
                  {open === e.id && (
                    <div className={styles.details}>
                      {e.ip ? `IP ${e.ip} ` : ""}
                      {e.metadata ? JSON.stringify(e.metadata) : ""}
                    </div>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {data && pages > 1 && (
        <div className={docStyles.pager}>
          <button
            type="button"
            className={docStyles.button}
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            <i className="fas fa-chevron-left" /> Newer
          </button>
          <span className={docStyles.muted}>
            Page {page} of {pages}
          </span>
          <button
            type="button"
            className={docStyles.button}
            disabled={page >= pages}
            onClick={() => setPage(page + 1)}
          >
            Older <i className="fas fa-chevron-right" />
          </button>
        </div>
      )}
    </div>
  );
}
