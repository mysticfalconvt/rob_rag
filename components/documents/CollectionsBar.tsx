"use client";

import { useCallback, useEffect, useState } from "react";
import styles from "@/app/documents/documents.module.css";
import type { CollectionFilter } from "@/lib/documents/collections";
import bar from "./CollectionsBar.module.css";
import { fetchJson } from "./types";

export interface DocumentCollectionItem {
  id: string;
  name: string;
  filter: CollectionFilter;
  resolvedYear: number | null;
  documentCount: number | null;
}

interface ListResponse {
  collections: DocumentCollectionItem[];
  defaultTaxYear: number;
}

type Mode = "none" | "save" | "tax" | "manage";

/**
 * Smart collections on the Documents page: chips that apply a saved filter,
 * "Save as collection" for the current filters, a "New tax collection"
 * template, and rename/delete.
 */
export default function CollectionsBar({
  activeId,
  onSelect,
  currentFilter,
  canSave,
  refreshKey,
}: {
  activeId: string | null;
  onSelect: (collection: DocumentCollectionItem | null) => void;
  /** The page's filters, saved by "Save as collection" */
  currentFilter: CollectionFilter;
  canSave: boolean;
  /** Change to reload counts (e.g. after uploads) */
  refreshKey?: unknown;
}) {
  const [data, setData] = useState<ListResponse | null>(null);
  const [mode, setMode] = useState<Mode>("none");
  const [name, setName] = useState("");
  const [year, setYear] = useState<number | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await fetchJson<ListResponse>("/api/library/collections"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load collections");
    }
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload on refreshKey
  useEffect(() => {
    load();
  }, [load, refreshKey]);

  // A deep link (?collection=<id>) only knows the id: hand the page the
  // full collection once it's loaded
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when data loads
  useEffect(() => {
    const match = data?.collections.find((c) => c.id === activeId);
    if (match) onSelect(match);
  }, [data]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };

  const post = (body: unknown) =>
    fetchJson<DocumentCollectionItem>("/api/library/collections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const save = () =>
    run(async () => {
      const created = await post({ name: name.trim(), filter: currentFilter });
      setMode("none");
      setName("");
      await load();
      onSelect(created);
    });

  const taxYear = year ?? data?.defaultTaxYear ?? new Date().getFullYear() - 1;
  const createTax = () =>
    run(async () => {
      const created = await post({ template: "tax", year: taxYear });
      setMode("none");
      await load();
      onSelect(created);
    });

  const rename = (id: string, newName: string) =>
    run(async () => {
      await fetchJson(`/api/library/collections/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newName.trim() }),
      });
      setRenaming(null);
      await load();
    });

  const remove = (c: DocumentCollectionItem) => {
    if (!window.confirm(`Delete the collection "${c.name}"? Documents stay.`)) {
      return;
    }
    run(async () => {
      await fetchJson(`/api/library/collections/${c.id}`, { method: "DELETE" });
      if (activeId === c.id) onSelect(null);
      await load();
    });
  };

  const collections = data?.collections ?? [];
  const thisYear = new Date().getFullYear();
  const years = Array.from({ length: 8 }, (_, i) => thisYear - i);

  return (
    <div className={bar.bar}>
      <div className={bar.row}>
        <span className={`${styles.muted} ${bar.label}`}>
          <i className="fas fa-layer-group" /> Collections
        </span>
        {collections.map((c) =>
          mode === "manage" ? (
            <span key={c.id} className={bar.manageItem}>
              {renaming?.id === c.id ? (
                <form
                  className={bar.inline}
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (renaming.name.trim()) rename(c.id, renaming.name);
                  }}
                >
                  <input
                    className={`${styles.input} ${bar.nameInput}`}
                    value={renaming.name}
                    onChange={(e) =>
                      setRenaming({ id: c.id, name: e.target.value })
                    }
                    maxLength={100}
                    aria-label="Collection name"
                  />
                  <button
                    type="submit"
                    className={`${styles.buttonPrimary} ${styles.small}`}
                    disabled={busy || !renaming.name.trim()}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    className={`${styles.buttonGhost} ${styles.small}`}
                    onClick={() => setRenaming(null)}
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  <span>{c.name}</span>
                  <button
                    type="button"
                    className={bar.iconButton}
                    title="Rename"
                    aria-label={`Rename ${c.name}`}
                    onClick={() => setRenaming({ id: c.id, name: c.name })}
                  >
                    <i className="fas fa-pen" />
                  </button>
                  <button
                    type="button"
                    className={bar.iconButton}
                    title="Delete"
                    aria-label={`Delete ${c.name}`}
                    onClick={() => remove(c)}
                  >
                    <i className="fas fa-trash" />
                  </button>
                </>
              )}
            </span>
          ) : (
            <button
              key={c.id}
              type="button"
              className={`${bar.chip} ${activeId === c.id ? bar.chipActive : ""}`}
              onClick={() => onSelect(activeId === c.id ? null : c)}
              aria-pressed={activeId === c.id}
            >
              {c.filter.preset === "tax" && <i className="fas fa-receipt" />}
              {c.name}
              {c.documentCount !== null && (
                <span className={bar.count}>{c.documentCount}</span>
              )}
            </button>
          ),
        )}
        {data && collections.length === 0 && mode === "none" && (
          <span className={styles.muted}>
            None yet: filter the list and save it, or start a tax collection.
          </span>
        )}
        <span className={bar.actions}>
          {canSave && (
            <button
              type="button"
              className={`${styles.buttonGhost} ${styles.small}`}
              onClick={() => setMode(mode === "save" ? "none" : "save")}
            >
              <i className="fas fa-plus" /> Save as collection
            </button>
          )}
          <button
            type="button"
            className={`${styles.buttonGhost} ${styles.small}`}
            onClick={() => setMode(mode === "tax" ? "none" : "tax")}
          >
            <i className="fas fa-receipt" /> New tax collection
          </button>
          {collections.length > 0 && (
            <button
              type="button"
              className={`${styles.buttonGhost} ${styles.small}`}
              onClick={() => {
                setRenaming(null);
                setMode(mode === "manage" ? "none" : "manage");
              }}
            >
              <i className="fas fa-cog" /> {mode === "manage" ? "Done" : "Edit"}
            </button>
          )}
        </span>
      </div>

      {mode === "save" && (
        <form
          className={bar.inline}
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) save();
          }}
        >
          <input
            className={`${styles.input} ${bar.nameInput}`}
            placeholder="Collection name, e.g. Luna's school"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={100}
            // biome-ignore lint/a11y/noAutofocus: opened by an explicit click
            autoFocus
          />
          <button
            type="submit"
            className={`${styles.buttonPrimary} ${styles.small}`}
            disabled={busy || !name.trim()}
          >
            Save
          </button>
          <span className={styles.muted}>Saves the current filters.</span>
        </form>
      )}

      {mode === "tax" && (
        <form
          className={bar.inline}
          onSubmit={(e) => {
            e.preventDefault();
            createTax();
          }}
        >
          <label className={styles.muted} htmlFor="tax-year">
            Tax year
          </label>
          <select
            id="tax-year"
            className={styles.select}
            value={taxYear}
            onChange={(e) => setYear(Number(e.target.value))}
          >
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className={`${styles.buttonPrimary} ${styles.small}`}
            disabled={busy}
          >
            Create “Tax {taxYear}”
          </button>
          <span className={styles.muted}>
            Tax forms (W-2, 1099, 1098, returns), property tax and donation
            receipts for that year, including forms that arrive early the next
            year.
          </span>
        </form>
      )}

      {error && <div className={styles.error}>{error}</div>}
    </div>
  );
}
