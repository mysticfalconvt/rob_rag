"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import styles from "@/app/documents/documents.module.css";
import x from "./DocumentExtras.module.css";
import { fetchJson, formatDate, type LibraryDocument } from "./types";

interface RelationView {
  id: string;
  kind: string;
  direction: "out" | "in";
  label: string;
  document: {
    id: string;
    title: string;
    documentDate: string | null;
    type: string | null;
  };
}

interface Suggestion {
  id: string;
  title: string;
  documentDate: string;
  reason: string;
}

interface RelationsResponse {
  relations: RelationView[];
  supersededBy: RelationView | null;
  suggestions: Suggestion[];
}

/** Picker choices: kind plus which side is `from` */
const LINK_OPTIONS = [
  { value: "renews:out", label: "This renews…" },
  { value: "supersedes:out", label: "This replaces…" },
  { value: "manual:in", label: "Manual for this is…" },
  { value: "manual:out", label: "This is the manual for…" },
  { value: "related:out", label: "Related to…" },
] as const;

function useRelations(documentId: string, suggest: boolean) {
  const [data, setData] = useState<RelationsResponse | null>(null);
  const load = useCallback(async () => {
    try {
      setData(
        await fetchJson<RelationsResponse>(
          `/api/library/documents/${documentId}/relations${suggest ? "" : "?suggest=0"}`,
        ),
      );
    } catch {
      setData(
        (prev) =>
          prev ?? { relations: [], supersededBy: null, suggestions: [] },
      );
    }
  }, [documentId, suggest]);
  useEffect(() => {
    load();
  }, [load]);
  return { data, load };
}

/** "Superseded by X" banner for older versions (renewed or replaced) */
export function SupersededBanner({ documentId }: { documentId: string }) {
  const { data } = useRelations(documentId, false);
  const s = data?.supersededBy;
  if (!s) return null;
  return (
    <div className={`${styles.banner} ${styles.bannerWarn}`}>
      <i className="fas fa-history" />
      <span>
        {s.kind === "renews" ? "Renewed by" : "Superseded by"}{" "}
        <Link href={`/documents/${s.document.id}`}>{s.document.title}</Link>
        {s.document.documentDate
          ? ` (${formatDate(s.document.documentDate)})`
          : ""}
        . This is an older version.
      </span>
    </div>
  );
}

/**
 * Linked documents on the document page: links both ways, renewal
 * suggestions ("looks like a renewal of …? Link"), and a search picker to
 * link another document.
 */
export default function DocumentRelations({
  documentId,
}: {
  documentId: string;
}) {
  const { data, load } = useRelations(documentId, true);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<LibraryDocument[]>([]);
  const [linkAs, setLinkAs] = useState<string>(LINK_OPTIONS[0].value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string[]>([]);

  useEffect(() => {
    if (!open || q.trim().length < 2) {
      setResults([]);
      return;
    }
    const t = setTimeout(() => {
      fetchJson<{ documents: LibraryDocument[] }>(
        `/api/library/documents?q=${encodeURIComponent(q.trim())}&limit=8&sort=date&order=desc`,
      )
        .then((r) => setResults(r.documents.filter((d) => d.id !== documentId)))
        .catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q, open, documentId]);

  const link = async (otherId: string, value: string) => {
    const [kind, direction] = value.split(":");
    setBusy(true);
    setError(null);
    try {
      await fetchJson(`/api/library/documents/${documentId}/relations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ otherId, kind, direction }),
      });
      setQ("");
      setResults([]);
      setOpen(false);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not link");
    } finally {
      setBusy(false);
    }
  };

  const unlink = async (relationId: string) => {
    setBusy(true);
    setError(null);
    try {
      await fetchJson(
        `/api/library/documents/${documentId}/relations?relationId=${encodeURIComponent(relationId)}`,
        { method: "DELETE" },
      );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not unlink");
    } finally {
      setBusy(false);
    }
  };

  if (!data) return null;
  const suggestions = data.suggestions.filter((s) => !dismissed.includes(s.id));

  return (
    <div className={styles.panel}>
      <h2>
        <span>
          <i className="fas fa-link" /> Linked documents
        </span>
        {!open && (
          <button
            type="button"
            className={`${styles.button} ${styles.small}`}
            onClick={() => setOpen(true)}
          >
            <i className="fas fa-plus" /> Link
          </button>
        )}
      </h2>

      {suggestions.map((s) => (
        <div key={s.id} className={styles.banner}>
          <i className="fas fa-lightbulb" />
          <span className={x.suggestionText}>
            Looks like a renewal of{" "}
            <Link href={`/documents/${s.id}`}>{s.title}</Link> (
            {formatDate(s.documentDate)}; {s.reason.toLowerCase()})?
          </span>
          <button
            type="button"
            className={`${styles.buttonPrimary} ${styles.small}`}
            disabled={busy}
            onClick={() => link(s.id, "renews:out")}
          >
            Link
          </button>
          <button
            type="button"
            className={`${styles.buttonGhost} ${styles.small}`}
            onClick={() => setDismissed((d) => [...d, s.id])}
          >
            No
          </button>
        </div>
      ))}

      {data.relations.length === 0 && suggestions.length === 0 && !open && (
        <div className={styles.muted}>
          Link renewals, newer versions, manuals or related paperwork.
        </div>
      )}

      {data.relations.length > 0 && (
        <dl className={styles.meta}>
          {data.relations.map((r) => (
            <div key={r.id} style={{ display: "contents" }}>
              <dt>{r.label}</dt>
              <dd>
                <Link href={`/documents/${r.document.id}`}>
                  {r.document.title}
                </Link>
                {r.document.documentDate && (
                  <span className={styles.muted}>
                    {" "}
                    · {formatDate(r.document.documentDate)}
                  </span>
                )}{" "}
                <button
                  type="button"
                  className={x.unlink}
                  disabled={busy}
                  onClick={() => unlink(r.id)}
                  title="Remove this link"
                  aria-label={`Remove link to ${r.document.title}`}
                >
                  <i className="fas fa-times" />
                </button>
              </dd>
            </div>
          ))}
        </dl>
      )}

      {open && (
        <div className={`${styles.field} ${x.picker}`}>
          <div className={styles.inlineForm}>
            <select
              className={styles.select}
              value={linkAs}
              onChange={(e) => setLinkAs(e.target.value)}
              aria-label="Link type"
            >
              {LINK_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={`${styles.buttonGhost} ${styles.small}`}
              onClick={() => {
                setOpen(false);
                setQ("");
              }}
            >
              Cancel
            </button>
          </div>
          <input
            className={styles.input}
            placeholder="Search documents to link…"
            value={q}
            // biome-ignore lint/a11y/noAutofocus: opened on request
            autoFocus
            onChange={(e) => setQ(e.target.value)}
          />
          {results.length > 0 && (
            <ul className={x.results}>
              {results.map((d) => (
                <li key={d.id}>
                  <button
                    type="button"
                    className={x.result}
                    disabled={busy}
                    onClick={() => link(d.id, linkAs)}
                  >
                    <i className="fas fa-link" /> {d.title}
                    <span className={styles.muted}>
                      {[d.correspondent?.name, formatDate(d.documentDate)]
                        .filter(Boolean)
                        .map((x) => ` · ${x}`)
                        .join("")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {q.trim().length >= 2 && results.length === 0 && (
            <span className={styles.muted}>No matches yet.</span>
          )}
        </div>
      )}
      {error && <div className={styles.error}>{error}</div>}
    </div>
  );
}
