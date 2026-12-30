"use client";

import { useState } from "react";
import styles from "@/app/documents/documents.module.css";
import type { NlFilterResult } from "@/lib/documents/nlFilter";
import capture from "./capture.module.css";
import { fetchJson, type Vocabulary } from "./types";

/**
 * "✨" next to the Documents search: turns what was typed ("VEC bills 2025",
 * "Gemma's school stuff last year") into the normal filters.
 */
export function SmartFilterButton({
  query,
  onApply,
}: {
  query: string;
  onApply: (result: NlFilterResult) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    if (!query.trim()) {
      setError("Type what you're looking for first");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await fetchJson<NlFilterResult>("/api/library/nl-filter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query }),
      });
      onApply(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't read that");
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className={styles.button}
      onClick={run}
      disabled={busy}
      title={
        error ??
        "Turn the search into filters, e.g. “VEC bills 2025” or “Gemma's school stuff last year”"
      }
      aria-label="Turn the search into filters"
    >
      {busy ? <i className="fas fa-spinner fa-spin" /> : "✨"}
      <span className={capture.smartLabel}>Smart filter</span>
    </button>
  );
}

export interface ActiveFilters {
  q: string;
  type: string;
  correspondent: string;
  person: string;
  tag: string;
  from: string;
  to: string;
}

/** The active filters as removable chips; dates are editable in place. */
export function ActiveFilterChips({
  filters,
  vocab,
  onChange,
  note,
}: {
  filters: ActiveFilters;
  vocab: Vocabulary | null;
  onChange: (patch: Partial<ActiveFilters>) => void;
  note?: string | null;
}) {
  const name = (list: { id: string; name: string }[] | undefined, id: string) =>
    list?.find((x) => x.id === id)?.name ?? "…";
  const chips: { key: keyof ActiveFilters; icon: string; label: string }[] = [];
  if (filters.type) {
    chips.push({
      key: "type",
      icon: "fa-file-alt",
      label: name(vocab?.types, filters.type),
    });
  }
  if (filters.correspondent) {
    chips.push({
      key: "correspondent",
      icon: "fa-building",
      label: `from ${name(vocab?.correspondents, filters.correspondent)}`,
    });
  }
  if (filters.person) {
    chips.push({
      key: "person",
      icon: "fa-user",
      label: `for ${name(vocab?.people, filters.person)}`,
    });
  }
  if (filters.tag) {
    chips.push({
      key: "tag",
      icon: "fa-tag",
      label: name(vocab?.tags, filters.tag),
    });
  }
  if (filters.q) {
    chips.push({ key: "q", icon: "fa-search", label: `“${filters.q}”` });
  }
  const hasDates = Boolean(filters.from || filters.to);
  if (!chips.length && !hasDates && !note) return null;

  return (
    <div className={capture.chipRow}>
      {note && <span className={styles.muted}>{note}</span>}
      {chips.map((c) => (
        <span key={c.key} className={styles.chip}>
          <i className={`fas ${c.icon}`} /> {c.label}
          <button
            type="button"
            className={styles.chipButton}
            aria-label={`Remove ${c.label}`}
            onClick={() => onChange({ [c.key]: "" })}
          >
            <i className="fas fa-times" />
          </button>
        </span>
      ))}
      {hasDates && (
        <span className={`${styles.chip} ${capture.dateChip}`}>
          <i className="fas fa-calendar" />
          <input
            type="date"
            className={capture.dateInput}
            value={filters.from}
            aria-label="Document date from"
            onChange={(e) => onChange({ from: e.target.value })}
          />
          –
          <input
            type="date"
            className={capture.dateInput}
            value={filters.to}
            aria-label="Document date to"
            onChange={(e) => onChange({ to: e.target.value })}
          />
          <button
            type="button"
            className={styles.chipButton}
            aria-label="Remove date range"
            onClick={() => onChange({ from: "", to: "" })}
          >
            <i className="fas fa-times" />
          </button>
        </span>
      )}
    </div>
  );
}
