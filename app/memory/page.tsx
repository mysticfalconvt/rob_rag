"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchJson, formatDate } from "@/components/documents/types";
import docStyles from "../documents/documents.module.css";
import styles from "./memory.module.css";

interface MemoryItem {
  id: string;
  content: string;
  category: string | null;
  source: string;
  createdAt: string;
  updatedAt: string;
  owner: { id: string; name: string };
  mine: boolean;
}

interface MemoryResponse {
  memories: MemoryItem[];
  isAdmin: boolean;
  useAllMemories: boolean;
}

const CATEGORIES = ["preference", "fact", "person", "project", "other"];
const SOURCE_LABELS: Record<string, string> = {
  auto: "picked up from a chat",
  chat: "asked to remember",
  manual: "added here",
};

export default function MemoryPage() {
  const [data, setData] = useState<MemoryResponse | null>(null);
  const [scope, setScope] = useState<"mine" | "all">("mine");
  const [filter, setFilter] = useState("");
  const [draft, setDraft] = useState("");
  const [draftCategory, setDraftCategory] = useState("");
  const [editing, setEditing] = useState<{
    id: string;
    content: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(
        await fetchJson<MemoryResponse>(`/api/assistant/memory?scope=${scope}`),
      );
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load memories");
    }
  }, [scope]);

  useEffect(() => {
    load();
  }, [load]);

  const send = async (method: string, body?: unknown, query = "") => {
    setError(null);
    try {
      await fetchJson(`/api/assistant/memory${query}`, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      await load();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      return false;
    }
  };

  const add = async () => {
    if (draft.trim().length < 3) return;
    if (
      await send("POST", {
        content: draft.trim(),
        category: draftCategory || null,
      })
    ) {
      setDraft("");
      setDraftCategory("");
    }
  };

  const shown = (data?.memories ?? []).filter(
    (m) =>
      !filter.trim() ||
      m.content.toLowerCase().includes(filter.trim().toLowerCase()) ||
      m.owner.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  return (
    <div className={docStyles.page}>
      <div className={docStyles.header}>
        <h1>
          <i className="fas fa-brain" /> Memory
        </h1>
      </div>
      <p className={docStyles.muted}>
        What the assistant remembers about you from your chats: preferences,
        family, plans. It picks these up automatically, saves one when you say
        &ldquo;remember…&rdquo;, and uses the relevant ones in later chats. Only
        you see your memories. Delete anything that&rsquo;s wrong, or tell it in
        a chat (&ldquo;forget that…&rdquo;).
      </p>

      {error && (
        <div className={`${docStyles.banner} ${docStyles.bannerError}`}>
          {error}
        </div>
      )}

      {data?.isAdmin && (
        <div className={styles.adminBar}>
          <label className={styles.toggle}>
            <input
              type="checkbox"
              checked={data.useAllMemories}
              onChange={(e) =>
                send("PUT", { useAllMemories: e.target.checked })
              }
            />
            Use everyone&rsquo;s memories in my chats (admin)
          </label>
          <div className={styles.scope}>
            <button
              type="button"
              className={`${docStyles.button} ${docStyles.small} ${scope === "mine" ? styles.scopeActive : ""}`}
              onClick={() => setScope("mine")}
            >
              Mine
            </button>
            <button
              type="button"
              className={`${docStyles.button} ${docStyles.small} ${scope === "all" ? styles.scopeActive : ""}`}
              onClick={() => setScope("all")}
            >
              Everyone&rsquo;s
            </button>
          </div>
        </div>
      )}

      <div className={styles.addRow}>
        <input
          className={docStyles.input}
          placeholder="Add something to remember, e.g. “I prefer window seats”"
          value={draft}
          maxLength={400}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") add();
          }}
        />
        <select
          className={docStyles.select}
          value={draftCategory}
          onChange={(e) => setDraftCategory(e.target.value)}
        >
          <option value="">Category…</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={docStyles.buttonPrimary}
          disabled={draft.trim().length < 3}
          onClick={add}
        >
          Add
        </button>
      </div>

      {(data?.memories.length ?? 0) > 8 && (
        <input
          className={`${docStyles.input} ${styles.filter}`}
          placeholder="Filter…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      )}

      {data && shown.length === 0 && (
        <p className={docStyles.empty}>
          {data.memories.length === 0
            ? "Nothing yet. Memories appear here as you chat."
            : "No memories match."}
        </p>
      )}

      <ul className={styles.list}>
        {shown.map((m) => (
          <li key={m.id} className={styles.item}>
            {editing?.id === m.id ? (
              <div className={styles.editRow}>
                <input
                  className={docStyles.input}
                  value={editing.content}
                  maxLength={400}
                  onChange={(e) =>
                    setEditing({ id: m.id, content: e.target.value })
                  }
                  onKeyDown={async (e) => {
                    if (
                      e.key === "Enter" &&
                      editing.content.trim().length >= 3
                    ) {
                      if (
                        await send("PATCH", {
                          id: m.id,
                          content: editing.content.trim(),
                        })
                      )
                        setEditing(null);
                    }
                    if (e.key === "Escape") setEditing(null);
                  }}
                />
                <button
                  type="button"
                  className={`${docStyles.buttonPrimary} ${docStyles.small}`}
                  disabled={editing.content.trim().length < 3}
                  onClick={async () => {
                    if (
                      await send("PATCH", {
                        id: m.id,
                        content: editing.content.trim(),
                      })
                    )
                      setEditing(null);
                  }}
                >
                  Save
                </button>
                <button
                  type="button"
                  className={`${docStyles.buttonGhost} ${docStyles.small}`}
                  onClick={() => setEditing(null)}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <>
                <div className={styles.content}>{m.content}</div>
                <div className={styles.meta}>
                  {scope === "all" && (
                    <span className={docStyles.badge}>{m.owner.name}</span>
                  )}
                  {m.category && (
                    <span className={docStyles.badge}>{m.category}</span>
                  )}
                  <span>
                    {SOURCE_LABELS[m.source] ?? m.source},{" "}
                    {formatDate(m.updatedAt)}
                  </span>
                  <span className={styles.actions}>
                    <button
                      type="button"
                      className={`${docStyles.buttonGhost} ${docStyles.small}`}
                      onClick={() =>
                        setEditing({ id: m.id, content: m.content })
                      }
                      title="Edit"
                    >
                      <i className="fas fa-pen" />
                    </button>
                    <button
                      type="button"
                      className={`${docStyles.buttonGhost} ${docStyles.small}`}
                      onClick={() => send("DELETE", undefined, `?id=${m.id}`)}
                      title="Delete"
                    >
                      <i className="fas fa-trash" />
                    </button>
                  </span>
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
