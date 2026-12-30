"use client";

import { useEffect, useState } from "react";
import styles from "./DocumentPrivacy.module.css";
import { fetchJson } from "./types";

/** Small lock badge for private documents in lists and headers. */
export function PrivateBadge({ visibility }: { visibility?: string | null }) {
  if (visibility !== "private") return null;
  return (
    <span
      className={styles.lock}
      title="Private: only you can see this document"
    >
      <i className="fas fa-lock" aria-hidden /> Private
    </span>
  );
}

/**
 * "Who can see this" control on the document page. Only the owner (or anyone,
 * for a document nobody owns yet) can change it.
 */
export function PrivacyPanel({
  documentId,
  visibility,
  canChange,
  ownerName,
  onChanged,
}: {
  documentId: string;
  visibility: string;
  canChange: boolean;
  ownerName: string | null;
  onChanged: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isPrivate = visibility === "private";

  const set = async (next: "household" | "private") => {
    if (next === visibility || saving) return;
    setSaving(true);
    setError(null);
    try {
      await fetchJson(`/api/library/documents/${documentId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visibility: next }),
      });
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not change visibility");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className={styles.row}>
        <span>
          <i className={`fas ${isPrivate ? "fa-lock" : "fa-users"}`} />{" "}
          {isPrivate ? "Only the owner" : "Everyone in the household"}
        </span>
        {canChange && (
          <div className={styles.switch}>
            <button
              type="button"
              aria-pressed={!isPrivate}
              disabled={saving}
              onClick={() => set("household")}
            >
              Household
            </button>
            <button
              type="button"
              aria-pressed={isPrivate}
              disabled={saving}
              onClick={() => set("private")}
            >
              <i className="fas fa-lock" /> Private
            </button>
          </div>
        )}
      </div>
      <p className={styles.explain}>
        {ownerName ? `Owner: ${ownerName}. ` : ""}
        {isPrivate
          ? "Hidden from everyone else (admins too): lists, search, chat, exports, reminders and digests."
          : canChange
            ? "Make it private to hide it from everyone else, admins included."
            : "Only the owner can make it private."}
      </p>
      {error && <p className={styles.explain}>{error}</p>}
    </div>
  );
}

interface HistoryEntry {
  id: string;
  at: string;
  action: string;
  summary: string;
  userName: string | null;
}

/** The document's activity-log entries. `refreshKey` reloads them. */
export function DocumentHistory({
  documentId,
  refreshKey,
}: {
  documentId: string;
  refreshKey?: unknown;
}) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    // refreshKey: reload after the document changes
    void refreshKey;
    fetchJson<{ entries: HistoryEntry[] }>(
      `/api/library/documents/${documentId}/history`,
    )
      .then((d) => {
        if (!cancelled) setEntries(d.entries);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed");
      });
    return () => {
      cancelled = true;
    };
  }, [documentId, refreshKey]);

  if (error) return <p className={styles.explain}>{error}</p>;
  if (!entries) return <p className={styles.explain}>Loading…</p>;
  if (entries.length === 0) {
    return <p className={styles.explain}>No recorded activity yet.</p>;
  }
  return (
    <ul className={styles.history}>
      {entries.map((e) => (
        <li key={e.id}>
          <span>{e.summary}</span>
          <span className={styles.historyMeta}>
            {new Date(e.at).toLocaleString()} · {e.userName ?? "System"}
          </span>
        </li>
      ))}
    </ul>
  );
}
