"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import styles from "@/app/documents/documents.module.css";
import { fetchJson } from "./types";

/**
 * Library settings for automatic intake: the watch folder and "email in".
 * Shown on the Manage library page (admin).
 */

const json = (body: unknown, method = "POST"): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString() : "never";

interface WatchFolderResult {
  at: string;
  folder: string;
  imported: number;
  duplicates: number;
  alreadyImported: number;
  moved: number;
  skippedFresh: number;
  skippedTemp: number;
  unsupported: number;
  errors: string[];
  files: {
    path: string;
    status: string;
    documentId?: string;
    error?: string;
  }[];
}

interface WatchFolderSettings {
  enabled: boolean;
  path: string | null;
  resolved: string;
  insideVault: boolean;
  moveImported: boolean;
  lastRun: string | null;
  lastResult: WatchFolderResult | { skipped: string } | null;
}

export function WatchFolderSection() {
  const [s, setS] = useState<WatchFolderSettings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [folder, setFolder] = useState("");
  const [move, setMove] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);

  const load = useCallback(async () => {
    const data = await fetchJson<{ watchFolder: WatchFolderSettings }>(
      "/api/library/settings",
    );
    setS(data.watchFolder);
    return data.watchFolder;
  }, []);

  useEffect(() => {
    load()
      .then((w) => {
        setEnabled(w.enabled);
        setFolder(w.path ?? "");
        setMove(w.moveImported);
      })
      .catch(() => {});
  }, [load]);

  const save = async () => {
    setMessage(null);
    try {
      await fetchJson(
        "/api/library/settings",
        json(
          {
            watchFolderEnabled: enabled,
            watchFolderPath: folder.trim() || null,
            watchFolderMoveImported: move,
          },
          "PATCH",
        ),
      );
      setMessage("Saved");
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Failed");
    }
  };

  const scanNow = async () => {
    setMessage(null);
    const before = s?.lastRun ?? null;
    try {
      await fetchJson("/api/library/watch-folder", json({}));
      setWaiting(true);
      // The scan runs in the job queue; poll until it reports back
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const w = await load();
        if (w.lastRun && w.lastRun !== before) break;
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Failed");
    } finally {
      setWaiting(false);
    }
  };

  if (!s) return null;
  const r = s.lastResult && "folder" in s.lastResult ? s.lastResult : null;
  return (
    <div className={styles.panel}>
      <h2>Watch folder</h2>
      <p className={styles.muted}>
        New files in this folder (e.g. from a scanner app syncing to the server)
        are added to the library every 10 minutes and during the daily sync.
        Files still being written (changed in the last minute) and Syncthing
        temp files are skipped. The notes indexer ignores this folder.
      </p>
      <div className={styles.field}>
        <label>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />{" "}
          Import files from the watch folder
        </label>
      </div>
      <div className={styles.field}>
        <label htmlFor="watch-folder">
          Folder (relative to the notes folder, or an absolute path)
        </label>
        <input
          id="watch-folder"
          className={styles.input}
          placeholder="Scans Inbox"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
        />
        <span className={styles.muted} style={{ overflowWrap: "anywhere" }}>
          {s.resolved}
        </span>
      </div>
      {s.insideVault && (
        <div
          className={`${styles.banner} ${styles.bannerWarn}`}
          style={{ marginBottom: "0.75rem" }}
        >
          <i className="fas fa-exclamation-triangle" /> This folder is inside an
          Obsidian vault. Files dropped here are imported and moved, and the
          notes indexer skips it.
        </div>
      )}
      <div className={styles.field}>
        <label>
          <input
            type="checkbox"
            checked={move}
            onChange={(e) => setMove(e.target.checked)}
          />{" "}
          Move imported files into an "Imported" subfolder (otherwise leave
          them; already-imported files are recognized by content)
        </label>
      </div>
      <div className={styles.inlineForm}>
        <button type="button" className={styles.buttonPrimary} onClick={save}>
          Save
        </button>
        <button
          type="button"
          className={styles.button}
          onClick={scanNow}
          disabled={waiting}
        >
          <i className={`fas fa-sync ${waiting ? "fa-spin" : ""}`} /> Scan now
        </button>
        {message && <span className={styles.muted}>{message}</span>}
      </div>
      <p className={styles.muted}>
        Last scan: {when(s.lastRun)}
        {s.lastResult && "skipped" in s.lastResult
          ? ` (${s.lastResult.skipped})`
          : ""}
        {r &&
          ` — ${r.imported} imported, ${r.duplicates} already in the library, ${r.moved} moved, ${r.skippedFresh} still syncing, ${r.unsupported} unsupported`}
      </p>
      {r && r.errors.length > 0 && (
        <div className={styles.error}>{r.errors.slice(0, 5).join("; ")}</div>
      )}
      {r && r.files.length > 0 && (
        <ul className={styles.uploadList}>
          {r.files.slice(-10).map((f) => (
            <li key={`${f.path}-${f.status}`}>
              <span style={{ overflowWrap: "anywhere" }}>
                {f.documentId ? (
                  <Link href={`/documents/${f.documentId}`}>{f.path}</Link>
                ) : (
                  f.path
                )}{" "}
                <span className={f.error ? styles.error : styles.muted}>
                  {f.error ?? f.status}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface ImportResult {
  messages: number;
  skipped: number;
  imported: number;
  duplicates: number;
  marked: number;
  errors: string[];
}

interface EmailImportAccount {
  id: string;
  provider: string;
  email: string;
  label: string | null;
  enabled: boolean;
  libraryImportEnabled: boolean;
  libraryImportFolder: string | null;
  libraryImportAlias: string | null;
  libraryImportBody: boolean;
  libraryImportMark: boolean;
  libraryImportMarkFolder: string | null;
  libraryImportLastRun: string | null;
  libraryImportLastResult: ImportResult | null;
  user: { name: string | null } | null;
  importRecords: {
    id: string;
    subject: string | null;
    sender: string | null;
    status: string;
    error: string | null;
    documentIds: string[];
    updatedAt: string;
  }[];
}

function EmailAccountImport({
  account,
  onChange,
}: {
  account: EmailImportAccount;
  onChange: () => Promise<unknown>;
}) {
  const [enabled, setEnabled] = useState(account.libraryImportEnabled);
  const [folder, setFolder] = useState(account.libraryImportFolder ?? "");
  const [alias, setAlias] = useState(account.libraryImportAlias ?? "");
  const [body, setBody] = useState(account.libraryImportBody);
  const [mark, setMark] = useState(account.libraryImportMark);
  const [markFolder, setMarkFolder] = useState(
    account.libraryImportMarkFolder ?? "RobRAG/Imported",
  );
  const [message, setMessage] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const isGmail = account.provider === "gmail";

  const save = async () => {
    setMessage(null);
    try {
      await fetchJson(
        "/api/library/email-import",
        json(
          {
            accountId: account.id,
            libraryImportEnabled: enabled,
            libraryImportFolder: folder,
            libraryImportAlias: alias,
            libraryImportBody: body,
            libraryImportMark: mark,
            libraryImportMarkFolder: markFolder,
          },
          "PATCH",
        ),
      );
      setMessage("Saved");
      await onChange();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Failed");
    }
  };

  const checkNow = async () => {
    setMessage(null);
    const before = account.libraryImportLastRun;
    try {
      await fetchJson(
        "/api/library/email-import",
        json({ accountId: account.id }),
      );
      setWaiting(true);
      for (let i = 0; i < 45; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const list = (await onChange()) as EmailImportAccount[] | undefined;
        const now = list?.find((a) => a.id === account.id);
        if (now?.libraryImportLastRun && now.libraryImportLastRun !== before) {
          break;
        }
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Failed");
    } finally {
      setWaiting(false);
    }
  };

  const r = account.libraryImportLastResult;
  const id = (name: string) => `email-import-${account.id}-${name}`;
  return (
    <div style={{ borderTop: "1px solid var(--doc-border)", paddingTop: 12 }}>
      <h3 style={{ margin: "0 0 0.5rem", overflowWrap: "anywhere" }}>
        {account.label || account.email}{" "}
        <span className={styles.muted}>
          ({isGmail ? "Gmail" : "IMAP"}
          {account.user?.name ? `, ${account.user.name}` : ""}
          {account.enabled ? "" : ", disabled"})
        </span>
      </h3>
      <div className={styles.field}>
        <label>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />{" "}
          Add attachments from this account to the library
        </label>
      </div>
      <div className={styles.field}>
        <label htmlFor={id("folder")}>
          {isGmail ? "Gmail label" : "IMAP folder"} to import from
        </label>
        <input
          id={id("folder")}
          className={styles.input}
          placeholder="RobRAG"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
        />
      </div>
      <div className={styles.field}>
        <label htmlFor={id("alias")}>
          …and/or mail sent to this plus-address
        </label>
        <input
          id={id("alias")}
          className={styles.input}
          placeholder={account.email.replace("@", "+docs@")}
          value={alias}
          onChange={(e) => setAlias(e.target.value)}
        />
      </div>
      <div className={styles.field}>
        <label>
          <input
            type="checkbox"
            checked={body}
            onChange={(e) => setBody(e.target.checked)}
          />{" "}
          Import the email text when a message has no attachments
        </label>
      </div>
      <div className={styles.field}>
        <label>
          <input
            type="checkbox"
            checked={mark}
            onChange={(e) => setMark(e.target.checked)}
          />{" "}
          {isGmail
            ? "Label processed messages (and remove the import label)"
            : "Move processed messages to a folder"}
        </label>
        {mark && (
          <input
            aria-label="Label or folder for processed messages"
            className={styles.input}
            value={markFolder}
            onChange={(e) => setMarkFolder(e.target.value)}
          />
        )}
      </div>
      <div className={styles.inlineForm}>
        <button type="button" className={styles.buttonPrimary} onClick={save}>
          Save
        </button>
        <button
          type="button"
          className={styles.button}
          onClick={checkNow}
          disabled={waiting || !account.libraryImportEnabled}
          title={
            account.libraryImportEnabled ? undefined : "Turn on and save first"
          }
        >
          <i className={`fas fa-envelope ${waiting ? "fa-spin" : ""}`} /> Check
          email now
        </button>
        {message && <span className={styles.muted}>{message}</span>}
      </div>
      <p className={styles.muted}>
        Last check: {when(account.libraryImportLastRun)}
        {r &&
          ` — ${r.messages} new message${r.messages === 1 ? "" : "s"}, ${r.imported} document${r.imported === 1 ? "" : "s"} added, ${r.duplicates} already in the library${r.marked ? `, ${r.marked} labeled/moved` : ""}`}
      </p>
      {r && r.errors.length > 0 && (
        <div className={styles.error}>{r.errors.slice(0, 5).join("; ")}</div>
      )}
      {account.importRecords.length > 0 && (
        <ul className={styles.uploadList}>
          {account.importRecords.map((m) => (
            <li key={m.id}>
              <span style={{ overflowWrap: "anywhere" }}>
                {m.documentIds[0] ? (
                  <Link href={`/documents/${m.documentIds[0]}`}>
                    {m.subject || "(no subject)"}
                  </Link>
                ) : (
                  m.subject || "(no subject)"
                )}{" "}
                <span className={m.error ? styles.error : styles.muted}>
                  {m.error ??
                    (m.status === "skipped"
                      ? "nothing to import"
                      : `${m.documentIds.length} document${m.documentIds.length === 1 ? "" : "s"}`)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function EmailImportSection() {
  const [accounts, setAccounts] = useState<EmailImportAccount[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await fetchJson<{ accounts: EmailImportAccount[] }>(
        "/api/library/email-import",
      );
      setAccounts(data.accounts);
      return data.accounts;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className={styles.panel}>
      <h2>Email in</h2>
      <p className={styles.muted}>
        Forward or file mail into a label/folder (or send it to a plus-address)
        and its attachments become documents, checked during the daily sync.
        Each message is imported once. The subject and sender help the tagger.
      </p>
      {error && <div className={styles.error}>{error}</div>}
      {accounts?.length === 0 && (
        <p className={styles.muted}>
          No email accounts yet. Add one under{" "}
          <Link href="/config">Config → Email</Link>.
        </p>
      )}
      <div style={{ display: "grid", gap: 12 }}>
        {accounts?.map((a) => (
          <EmailAccountImport key={a.id} account={a} onChange={load} />
        ))}
      </div>
    </div>
  );
}
