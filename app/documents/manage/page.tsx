"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import CaptureSettingsSection from "@/components/documents/CaptureSettingsSection";
import ExportLibrarySection from "@/components/documents/ExportLibrarySection";
import {
  EmailImportSection,
  WatchFolderSection,
} from "@/components/documents/LibraryIngestSettings";
import OcrCompareSection from "@/components/documents/OcrCompareSection";
import {
  fetchJson,
  type LibraryDocument,
  type Vocabulary,
} from "@/components/documents/types";
import { useAuth } from "@/hooks/useAuth";
import styles from "../documents.module.css";

/** Wrap a polling callback so it skips ticks while the tab is hidden. */
const whenVisible = (fn: () => void) => () => {
  if (document.visibilityState === "visible") fn();
};

type Person = Vocabulary["people"][number];
type Correspondent = Vocabulary["correspondents"][number];

interface LibrarySettings {
  householdAddress: string | null;
  ocrImageMaxEdge: number;
  ocrAlwaysVision: boolean;
  visionModel: string | null;
  storage: { configured: boolean; ok: boolean; error?: string };
}

interface JobRow {
  id: string;
  type: string;
  status: string;
  progress: number | null;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
  finishedAt: string | null;
}

interface JobsResponse {
  counts: { type: string; status: string; count: number }[];
  jobs: JobRow[];
}

interface LastRun {
  status: string;
  progress: number | null;
  result: Record<string, unknown> | null;
  lastError: string | null;
  createdAt: string;
}

interface PaperlessPlan {
  total: number;
  alreadyImported: number;
  toImport: number;
  tags: {
    name: string;
    variants?: string[];
    documentCount: number;
    suggestion: "keep" | "skip";
    reason: string;
  }[];
  lastRun: LastRun | null;
}

interface LegacyPlan {
  items: {
    filePath: string;
    title: string;
    source: string;
    diskPath: string | null;
    kind: string;
  }[];
  /** Old files already queued in the pipeline, waiting to be processed. */
  processing: number;
  lastRun: LastRun | null;
}

interface AppUser {
  id: string;
  name: string | null;
  email: string;
}

const json = (body: unknown, method = "POST"): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

function RunStatus({ run }: { run: LastRun | null }) {
  if (!run) return null;
  const result = run.result ?? {};
  return (
    <div className={styles.banner}>
      {run.status === "running" || run.status === "queued" ? (
        <i className="fas fa-spinner fa-spin" />
      ) : run.status === "done" ? (
        <i className={`fas fa-check ${styles.ok}`} />
      ) : (
        <i className={`fas fa-exclamation-triangle ${styles.error}`} />
      )}
      <span>
        Last run
        {run.createdAt ? ` ${new Date(run.createdAt).toLocaleString()}` : ""}:{" "}
        {run.status}
        {run.lastError ? ` — ${run.lastError}` : ""}
      </span>
      {(run.status === "running" || run.status === "queued") &&
        run.progress != null && (
          <div className={styles.progress}>
            <div style={{ width: `${run.progress}%` }} />
          </div>
        )}
      {Object.keys(result).length > 0 && (
        <span className={styles.muted}>
          {Object.entries(result)
            .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.length : String(v)}`)
            .join(" · ")}
        </span>
      )}
    </div>
  );
}

function PeopleSection({
  people,
  users,
  onChange,
}: {
  people: Person[];
  users: AppUser[] | null;
  onChange: () => void;
}) {
  const empty = {
    name: "",
    aliases: "",
    relationship: "",
    notes: "",
    userId: "",
  };
  const [form, setForm] = useState(empty);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    const body = {
      name: form.name.trim(),
      aliases: form.aliases
        .split(",")
        .map((a) => a.trim())
        .filter(Boolean),
      relationship: form.relationship.trim() || null,
      notes: form.notes.trim() || null,
      ...(users ? { userId: form.userId || null } : {}),
    };
    if (!body.name) return;
    try {
      if (editing) {
        await fetchJson(`/api/library/people/${editing}`, json(body, "PATCH"));
      } else {
        await fetchJson("/api/library/people", json(body));
      }
      setForm(empty);
      setEditing(null);
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    }
  };

  const edit = (p: Person) => {
    setEditing(p.id);
    setForm({
      name: p.name,
      aliases: p.aliases.join(", "),
      relationship: p.relationship ?? "",
      notes: p.notes ?? "",
      userId: p.userId ?? "",
    });
  };

  const remove = async (p: Person) => {
    if (
      !window.confirm(`Remove ${p.name}? Documents stay, but lose this person.`)
    ) {
      return;
    }
    await fetchJson(`/api/library/people/${p.id}`, { method: "DELETE" }).catch(
      (e) => setError(e.message),
    );
    onChange();
  };

  return (
    <div className={styles.panel}>
      <h2>Household people</h2>
      <p className={styles.muted}>
        Who documents are <i>for</i>. Aliases help the tagger match names as
        they appear on mail (e.g. "Robert", "R. Smith"). Linking an account lets
        chat know which person "me" is.
      </p>
      {people.length > 0 && (
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Name</th>
              <th>Aliases</th>
              <th>Relationship</th>
              <th>Account</th>
              <th>Docs</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {people.map((p) => (
              <tr key={p.id}>
                <td>
                  <Link href={`/people/${p.id}`} title="Timeline">
                    {p.name}
                  </Link>
                </td>
                <td>{p.aliases.join(", ")}</td>
                <td>{p.relationship}</td>
                <td>{p.user ? p.user.name || p.user.email : ""}</td>
                <td>{p.documentCount}</td>
                <td>
                  <button
                    type="button"
                    className={`${styles.buttonGhost} ${styles.small}`}
                    onClick={() => edit(p)}
                  >
                    <i className="fas fa-pen" />
                  </button>
                  <button
                    type="button"
                    className={`${styles.buttonGhost} ${styles.small}`}
                    onClick={() => remove(p)}
                  >
                    <i className="fas fa-trash" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className={styles.inlineForm} style={{ marginTop: "0.75rem" }}>
        <input
          className={styles.input}
          placeholder="Name"
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
        <input
          className={styles.input}
          placeholder="Aliases (comma separated)"
          value={form.aliases}
          onChange={(e) => setForm({ ...form, aliases: e.target.value })}
        />
        <input
          className={styles.input}
          placeholder="Relationship (e.g. spouse, child)"
          value={form.relationship}
          onChange={(e) => setForm({ ...form, relationship: e.target.value })}
        />
        {users && (
          <select
            className={styles.select}
            value={form.userId}
            onChange={(e) => setForm({ ...form, userId: e.target.value })}
          >
            <option value="">No account</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name || u.email}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          className={styles.buttonPrimary}
          onClick={submit}
          disabled={!form.name.trim()}
        >
          {editing ? "Save" : "Add person"}
        </button>
        {editing && (
          <button
            type="button"
            className={styles.buttonGhost}
            onClick={() => {
              setEditing(null);
              setForm(empty);
            }}
          >
            Cancel
          </button>
        )}
      </div>
      {error && <div className={styles.error}>{error}</div>}
    </div>
  );
}

function SettingsSection({
  settings,
  onChange,
}: {
  settings: LibrarySettings;
  onChange: () => void;
}) {
  const [address, setAddress] = useState(settings.householdAddress ?? "");
  const [maxEdge, setMaxEdge] = useState(settings.ocrImageMaxEdge);
  const [alwaysVision, setAlwaysVision] = useState(settings.ocrAlwaysVision);
  const [message, setMessage] = useState<string | null>(null);

  const save = async () => {
    try {
      await fetchJson(
        "/api/library/settings",
        json(
          {
            householdAddress: address.trim() || null,
            ocrImageMaxEdge: maxEdge,
            ocrAlwaysVision: alwaysVision,
          },
          "PATCH",
        ),
      );
      setMessage("Saved");
      onChange();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Failed");
    }
  };

  const s = settings.storage;
  return (
    <div className={styles.panel}>
      <h2>Storage &amp; OCR</h2>
      <div
        className={`${styles.banner} ${s.ok ? "" : styles.bannerError}`}
        style={{ marginBottom: "0.75rem" }}
      >
        {s.ok ? (
          <>
            <i className={`fas fa-check-circle ${styles.ok}`} /> Object storage
            connected
          </>
        ) : !s.configured ? (
          <>
            <i className="fas fa-exclamation-triangle" /> Object storage is not
            configured. Set S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID and
            S3_SECRET_ACCESS_KEY.
          </>
        ) : (
          <>
            <i className="fas fa-exclamation-triangle" /> Object storage error:{" "}
            {s.error}
          </>
        )}
      </div>
      <div className={styles.field}>
        <label htmlFor="household-address">
          Household address (helps tell mail addressed to you from the sender)
        </label>
        <textarea
          id="household-address"
          className={styles.textarea}
          style={{ minHeight: 60 }}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
      </div>
      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <label htmlFor="ocr-edge">
            OCR image size (long edge, px) — vision model:{" "}
            {settings.visionModel ?? "default"}
          </label>
          <input
            id="ocr-edge"
            type="number"
            min={768}
            max={4096}
            step={100}
            className={styles.input}
            value={maxEdge}
            onChange={(e) => setMaxEdge(Number(e.target.value))}
          />
        </div>
        <div className={styles.field}>
          <label htmlFor="ocr-always">Text layer</label>
          <label>
            <input
              id="ocr-always"
              type="checkbox"
              checked={alwaysVision}
              onChange={(e) => setAlwaysVision(e.target.checked)}
            />{" "}
            Always OCR with the vision model (ignore embedded PDF text)
          </label>
        </div>
      </div>
      <div className={styles.inlineForm}>
        <button type="button" className={styles.buttonPrimary} onClick={save}>
          Save settings
        </button>
        {message && <span className={styles.muted}>{message}</span>}
      </div>
    </div>
  );
}

function PaperlessSection() {
  const [plan, setPlan] = useState<PaperlessPlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState("");
  const [started, setStarted] = useState(false);

  const load = useCallback(async (resetTags: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const p = await fetchJson<PaperlessPlan>("/api/library/paperless-import");
      setPlan(p);
      if (resetTags) {
        setKeep(
          new Set(
            p.tags.filter((t) => t.suggestion === "keep").map((t) => t.name),
          ),
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reach Paperless");
    } finally {
      setLoading(false);
    }
  }, []);

  const running =
    plan?.lastRun?.status === "running" || plan?.lastRun?.status === "queued";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(
      whenVisible(() => load(false)),
      5000,
    );
    return () => clearInterval(t);
  }, [running, load]);

  const start = async () => {
    if (!plan) return;
    const n = limit ? Number(limit) : plan.toImport;
    if (
      !window.confirm(
        `Import ${Math.min(n, plan.toImport)} documents from Paperless? Every page is re-OCR'd, so this can take hours. Paperless itself is not changed.`,
      )
    ) {
      return;
    }
    try {
      await fetchJson(
        "/api/library/paperless-import",
        json({
          keepTags: Array.from(keep),
          ...(limit ? { limit: Number(limit) } : {}),
        }),
      );
      setStarted(true);
      await load(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to start import");
    }
  };

  return (
    <div className={styles.panel}>
      <h2>Import from Paperless</h2>
      <p className={styles.muted}>
        Copies each original into the library and re-runs OCR and tagging.
        Paperless titles, correspondents, types and notes are passed to the
        tagger as hints. Already-imported documents are skipped, so this can be
        run again to pick up new ones.
      </p>
      {!plan && (
        <button
          type="button"
          className={styles.button}
          onClick={() => load(true)}
          disabled={loading}
        >
          {loading ? (
            <>
              <i className="fas fa-spinner fa-spin" /> Reading Paperless…
            </>
          ) : (
            "Check Paperless"
          )}
        </button>
      )}
      {error && <div className={styles.error}>{error}</div>}
      {plan && (
        <>
          <p>
            {plan.total} documents in Paperless · {plan.alreadyImported} already
            imported · <b>{plan.toImport} to import</b>
          </p>
          <RunStatus run={plan.lastRun} />
          <div className={styles.field}>
            <span className={styles.fieldLabel}>
              Paperless tags to keep as library tags ({keep.size} selected).
              Types, senders, people and years are captured as fields instead.
            </span>
            <div className={styles.tagPicker}>
              {plan.tags.map((t) => {
                const on = keep.has(t.name);
                return (
                  <button
                    type="button"
                    key={t.name}
                    className={`${styles.tagOption} ${on ? styles.tagOptionOn : ""}`}
                    title={`${t.reason}${t.variants?.length ? ` (also: ${t.variants.join(", ")})` : ""}`}
                    onClick={() => {
                      const next = new Set(keep);
                      if (on) next.delete(t.name);
                      else next.add(t.name);
                      setKeep(next);
                    }}
                  >
                    {t.name}{" "}
                    <span className={styles.muted}>{t.documentCount}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className={styles.inlineForm}>
            <input
              className={styles.input}
              type="number"
              min={1}
              placeholder="Limit (optional)"
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
              style={{ width: 150 }}
            />
            <button
              type="button"
              className={styles.buttonPrimary}
              disabled={running || plan.toImport === 0}
              onClick={start}
            >
              <i className="fas fa-file-import" /> Start import
            </button>
            <button
              type="button"
              className={styles.buttonGhost}
              onClick={() => load(false)}
            >
              Refresh
            </button>
            {started && (
              <span className={styles.muted}>
                Queued. Documents appear in the library as they are copied.
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function LegacySection() {
  const [plan, setPlan] = useState<LegacyPlan | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetchJson<LegacyPlan>("/api/library/migrate-legacy")
      .then(setPlan)
      .catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const running =
    plan?.lastRun?.status === "running" || plan?.lastRun?.status === "queued";
  const busy = running || (plan?.processing ?? 0) > 0;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(whenVisible(load), 5000);
    return () => clearInterval(t);
  }, [busy, load]);

  const start = async () => {
    if (
      !window.confirm(
        "Move the old uploaded and OCR'd files into the library? Their old index entries are replaced once each document is processed.",
      )
    ) {
      return;
    }
    try {
      await fetchJson("/api/library/migrate-legacy", { method: "POST" });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    }
  };

  if (!plan && !error) return null;
  const missing = plan?.items.filter((i) => !i.diskPath).length ?? 0;
  return (
    <div className={styles.panel}>
      <h2>Migrate old uploads</h2>
      {error && <div className={styles.error}>{error}</div>}
      {plan && (
        <>
          <p className={styles.muted}>
            Files from the old "File Uploads" folder and the old Paperless OCR
            feature.{" "}
            {plan.items.length > 0
              ? `${plan.items.length} still to migrate${missing ? ` (${missing} missing on disk)` : ""}.`
              : plan.processing > 0
                ? "All handed to the library."
                : "Nothing left to migrate."}
          </p>
          {plan.processing > 0 && (
            <div className={styles.banner}>
              <i className="fas fa-spinner fa-spin" />
              {plan.processing} migrated file
              {plan.processing === 1 ? " is" : "s are"} waiting to be OCR'd and
              tagged. Their old index entries are removed as each one finishes.
            </div>
          )}
          <RunStatus run={plan.lastRun} />
          {plan.items.length > 0 && (
            <button
              type="button"
              className={styles.button}
              disabled={running}
              onClick={start}
            >
              <i className="fas fa-truck-moving" /> Migrate {plan.items.length}{" "}
              files
            </button>
          )}
        </>
      )}
    </div>
  );
}

interface DuplicatesResponse {
  pairs: {
    score: number | null;
    document: LibraryDocument;
    original: LibraryDocument;
  }[];
  lastScan: LastRun | null;
}

function docLine(d: LibraryDocument) {
  return [d.documentDate, d.correspondent?.name, d.source]
    .filter(Boolean)
    .join(" · ");
}

function DuplicatesSection() {
  const [data, setData] = useState<DuplicatesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetchJson<DuplicatesResponse>("/api/library/duplicates")
      .then(setData)
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const scanning =
    data?.lastScan?.status === "running" || data?.lastScan?.status === "queued";
  useEffect(() => {
    if (!scanning) return;
    const t = setInterval(whenVisible(load), 3000);
    return () => clearInterval(t);
  }, [scanning, load]);

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    }
  };
  const dismiss = (id: string) =>
    act(() =>
      fetchJson(
        `/api/library/documents/${id}`,
        json({ notDuplicate: true }, "PATCH"),
      ),
    );
  const remove = (d: LibraryDocument) => {
    if (!window.confirm(`Delete "${d.title}" and its file permanently?`))
      return;
    act(() =>
      fetchJson(`/api/library/documents/${d.id}`, { method: "DELETE" }),
    );
  };

  return (
    <div className={styles.panel}>
      <h2>Possible duplicates{data ? ` (${data.pairs.length})` : ""}</h2>
      {error && <div className={styles.error}>{error}</div>}
      <p className={styles.muted}>
        Different files of the same document, e.g. a page scanned twice or
        imported from Paperless and uploaded again. New documents are checked as
        they are processed; scan to check the whole library.
      </p>
      <RunStatus run={data?.lastScan ?? null} />
      <button
        type="button"
        className={styles.button}
        disabled={scanning}
        onClick={() =>
          act(() => fetchJson("/api/library/duplicates", { method: "POST" }))
        }
      >
        <i className="fas fa-clone" /> Scan library
      </button>
      {data && data.pairs.length === 0 && (
        <p className={styles.muted}>No suspected duplicates.</p>
      )}
      {data?.pairs.map(({ document: d, original: o }) => (
        <div key={d.id} className={styles.banner}>
          <span>
            <Link href={`/documents/${d.id}`}>{d.title}</Link>{" "}
            <span className={styles.muted}>({docLine(d)})</span>
            <br />
            looks like a copy of{" "}
            <Link href={`/documents/${o.id}`}>{o.title}</Link>{" "}
            <span className={styles.muted}>({docLine(o)})</span>
          </span>
          <button
            type="button"
            className={`${styles.button} ${styles.small}`}
            onClick={() => dismiss(d.id)}
          >
            Not a duplicate
          </button>
          <button
            type="button"
            className={`${styles.buttonDanger} ${styles.small}`}
            onClick={() => remove(d)}
          >
            Delete copy
          </button>
        </div>
      ))}
    </div>
  );
}

function LearningSection() {
  const [stats, setStats] = useState<{
    corrections: number;
    reviewed: number;
    inReview: number;
  } | null>(null);
  const [result, setResult] = useState<{
    examined: number;
    changed: number;
    correspondents: number;
    documentTypes: number;
    peopleAdded: number;
    tagsAdded: number;
  } | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetchJson<typeof stats>("/api/library/learning")
      .then(setStats)
      .catch(() => {});
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const run = async () => {
    setRunning(true);
    setError(null);
    try {
      setResult(
        await fetchJson<NonNullable<typeof result>>(
          "/api/library/learning",
          json({}),
        ),
      );
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className={styles.panel}>
      <h2>Learn from corrections</h2>
      {error && <div className={styles.error}>{error}</div>}
      <p className={styles.muted}>
        When you confirm or correct documents, new documents from the same
        sender get the usual type, people and tags, and a corrected sender name
        maps to the right one next time. This applies what was learned to the
        documents still waiting for review; confirmed fields are never changed.
      </p>
      {stats && (
        <p className={styles.muted}>
          {stats.reviewed} reviewed document{stats.reviewed === 1 ? "" : "s"}{" "}
          with a sender · {stats.corrections} sender correction
          {stats.corrections === 1 ? "" : "s"} · {stats.inReview} in review
        </p>
      )}
      <button
        type="button"
        className={styles.button}
        disabled={running}
        onClick={run}
      >
        <i className={`fas ${running ? "fa-spinner fa-spin" : "fa-magic"}`} />{" "}
        Apply to documents in review
      </button>
      {result && (
        <div className={styles.banner}>
          <i className={`fas fa-check ${styles.ok}`} />
          <span>
            Checked {result.examined}, updated {result.changed}
            {result.changed > 0 &&
              `: ${[
                result.correspondents && `${result.correspondents} sender`,
                result.documentTypes && `${result.documentTypes} type`,
                result.peopleAdded && `${result.peopleAdded} people`,
                result.tagsAdded && `${result.tagsAdded} tags`,
              ]
                .filter(Boolean)
                .join(", ")}`}
            .
          </span>
        </div>
      )}
    </div>
  );
}

function JobsSection({ isAdmin }: { isAdmin: boolean }) {
  const [data, setData] = useState<JobsResponse | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetchJson<JobsResponse>("/api/library/jobs")
      .then(setData)
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(whenVisible(load), 5000);
    return () => clearInterval(t);
  }, [load]);

  const act = async (id: string, action: "retry" | "dismiss") => {
    setBusy(`${id}:${action}`);
    setError(null);
    try {
      await fetchJson(`/api/library/jobs/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  if (!data) return null;
  const active = data.jobs.filter(
    (j) => j.status === "running" || j.status === "queued",
  );
  const failed = data.jobs.filter((j) => j.status === "failed");
  const count = (status: string) =>
    data.counts
      .filter((c) => c.status === status)
      .reduce((n, c) => n + c.count, 0);

  return (
    <div className={styles.panel}>
      <h2>Processing queue</h2>
      <p className={styles.muted}>
        {count("running")} running · {count("queued")} queued ·{" "}
        {count("failed")} failed · {count("done")} done recently
      </p>
      {isAdmin && failed.length > 0 && (
        <div
          style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 8 }}
        >
          <button
            type="button"
            className={styles.button}
            disabled={busy !== null}
            onClick={() => act("all-failed", "retry")}
          >
            <i className="fas fa-redo" /> Retry all failed
          </button>
          <button
            type="button"
            className={styles.buttonGhost}
            disabled={busy !== null}
            onClick={() => act("all-failed", "dismiss")}
          >
            Dismiss all failed
          </button>
        </div>
      )}
      {error && <div className={styles.error}>{error}</div>}
      {[...active, ...failed].length > 0 && (
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Job</th>
              <th>Status</th>
              <th>Document</th>
              <th>Error</th>
              {isAdmin && <th />}
            </tr>
          </thead>
          <tbody>
            {[...active, ...failed].slice(0, 30).map((j) => {
              const docId = j.payload?.documentId as string | undefined;
              return (
                <tr key={j.id}>
                  <td>{j.type}</td>
                  <td>
                    {j.status}
                    {j.status === "running" && j.progress != null
                      ? ` ${j.progress}%`
                      : ""}
                    {j.attempts > 1
                      ? ` (try ${j.attempts}/${j.maxAttempts})`
                      : ""}
                  </td>
                  <td>
                    {docId ? (
                      <Link href={`/documents/${docId}`}>open</Link>
                    ) : (
                      ""
                    )}
                  </td>
                  <td className={styles.error}>{j.lastError ?? ""}</td>
                  {isAdmin && (
                    <td style={{ whiteSpace: "nowrap" }}>
                      {j.status === "failed" && (
                        <>
                          <button
                            type="button"
                            className={styles.buttonGhost}
                            disabled={busy !== null}
                            onClick={() => act(j.id, "retry")}
                          >
                            Retry
                          </button>{" "}
                          <button
                            type="button"
                            className={styles.buttonGhost}
                            disabled={busy !== null}
                            onClick={() => act(j.id, "dismiss")}
                          >
                            Dismiss
                          </button>
                        </>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

interface TagRef {
  id: string;
  name: string;
  status: string;
  libraryCount: number;
  fileCount: number;
}

interface TagSuggestions {
  redundant: TagRef[];
  approve: TagRef[];
  merge: { from: TagRef; into: TagRef; similarity: number }[];
  unused: TagRef[];
}

function TagCleanupSection() {
  const [data, setData] = useState<TagSuggestions | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await fetchJson<TagSuggestions>("/api/library/tag-suggestions"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setLoading(false);
    }
  }, []);

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    }
  };
  const remove = (t: TagRef) =>
    act(() => fetchJson(`/api/tags/${t.id}`, { method: "DELETE" }));
  const approve = (t: TagRef) =>
    act(() =>
      fetchJson(`/api/tags/${t.id}`, json({ status: "approved" }, "PATCH")),
    );
  const merge = (from: TagRef, into: TagRef) =>
    act(() =>
      fetchJson(`/api/tags/${from.id}/merge`, json({ targetTagId: into.id })),
    );

  const usage = (t: TagRef) => (
    <span className={styles.muted}>
      {t.libraryCount} docs{t.fileCount ? ` · ${t.fileCount} files/notes` : ""}
    </span>
  );
  const empty =
    data &&
    !data.redundant.length &&
    !data.approve.length &&
    !data.merge.length &&
    !data.unused.length;

  return (
    <div className={styles.panel}>
      <h2>
        Tag clean-up
        <button
          type="button"
          className={`${styles.button} ${styles.small}`}
          onClick={load}
          disabled={loading}
        >
          {loading ? (
            <i className="fas fa-spinner fa-spin" />
          ) : data ? (
            "Refresh"
          ) : (
            "Find suggestions"
          )}
        </button>
      </h2>
      <p className={styles.muted}>
        Keeps the tag list small. Types, senders and people are fields, so tags
        that repeat them are redundant. Nothing changes until you click.
      </p>
      {error && <div className={styles.error}>{error}</div>}
      {empty && <p>Nothing to clean up.</p>}
      {data && data.approve.length > 0 && (
        <>
          <h3 className={styles.fieldLabel}>
            Approve (suggested by the tagger on several documents)
          </h3>
          <table className={styles.table}>
            <tbody>
              {data.approve.map((t) => (
                <tr key={t.id}>
                  <td>{t.name}</td>
                  <td>{usage(t)}</td>
                  <td>
                    <button
                      type="button"
                      className={`${styles.button} ${styles.small}`}
                      onClick={() => approve(t)}
                    >
                      Approve
                    </button>{" "}
                    <button
                      type="button"
                      className={`${styles.buttonGhost} ${styles.small}`}
                      onClick={() => remove(t)}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {data && data.merge.length > 0 && (
        <>
          <h3 className={styles.fieldLabel}>Merge near-duplicates</h3>
          <table className={styles.table}>
            <tbody>
              {data.merge.map((m) => (
                <tr key={m.from.id}>
                  <td>
                    {m.from.name} → <b>{m.into.name}</b>
                  </td>
                  <td>
                    {usage(m.from)}{" "}
                    <span className={styles.muted}>({m.similarity})</span>
                  </td>
                  <td>
                    <button
                      type="button"
                      className={`${styles.button} ${styles.small}`}
                      onClick={() => merge(m.from, m.into)}
                    >
                      Merge
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {data && data.redundant.length > 0 && (
        <>
          <h3 className={styles.fieldLabel}>
            Redundant (repeat a type, sender or person)
          </h3>
          <table className={styles.table}>
            <tbody>
              {data.redundant.map((t) => (
                <tr key={t.id}>
                  <td>{t.name}</td>
                  <td>{usage(t)}</td>
                  <td>
                    <button
                      type="button"
                      className={`${styles.buttonGhost} ${styles.small}`}
                      onClick={() => remove(t)}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {data && data.unused.length > 0 && (
        <>
          <h3 className={styles.fieldLabel}>Unused</h3>
          <div className={styles.chips}>
            {data.unused.map((t) => (
              <span key={t.id} className={styles.chip}>
                {t.name}
                <button
                  type="button"
                  className={styles.chipButton}
                  onClick={() => remove(t)}
                  aria-label={`Delete ${t.name}`}
                >
                  <i className="fas fa-times" />
                </button>
              </span>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function CorrespondentsSection({
  correspondents,
  onChange,
}: {
  correspondents: Correspondent[];
  onChange: () => void;
}) {
  const [filter, setFilter] = useState("");
  const [mergeFrom, setMergeFrom] = useState<Correspondent | null>(null);
  const [mergeTarget, setMergeTarget] = useState("");
  const [error, setError] = useState<string | null>(null);

  const rename = async (c: Correspondent) => {
    const name = window.prompt("Rename correspondent", c.name);
    if (!name || name === c.name) return;
    await fetchJson(
      `/api/library/correspondents/${c.id}`,
      json({ name }, "PATCH"),
    )
      .then(onChange)
      .catch((e) => setError(e.message));
  };

  const merge = async () => {
    if (!mergeFrom || !mergeTarget) return;
    await fetchJson(
      `/api/library/correspondents/${mergeFrom.id}`,
      json({ mergeInto: mergeTarget }, "PATCH"),
    )
      .then(() => {
        setMergeFrom(null);
        setMergeTarget("");
        onChange();
      })
      .catch((e) => setError(e.message));
  };

  const remove = async (c: Correspondent) => {
    if (!window.confirm(`Delete ${c.name}? Its documents keep no sender.`)) {
      return;
    }
    await fetchJson(`/api/library/correspondents/${c.id}`, { method: "DELETE" })
      .then(onChange)
      .catch((e) => setError(e.message));
  };

  const shown = correspondents.filter((c) =>
    c.name.toLowerCase().includes(filter.toLowerCase()),
  );

  return (
    <div className={styles.panel}>
      <h2>Correspondents ({correspondents.length})</h2>
      <p className={styles.muted}>
        Senders found by the tagger. Merge duplicates so the old name becomes an
        alias and future documents match the right one.
      </p>
      <input
        className={styles.input}
        placeholder="Filter"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        style={{ marginBottom: "0.5rem" }}
      />
      {mergeFrom && (
        <div className={styles.banner}>
          Merge <b>{mergeFrom.name}</b> into
          <select
            className={styles.select}
            value={mergeTarget}
            onChange={(e) => setMergeTarget(e.target.value)}
          >
            <option value="">Choose…</option>
            {correspondents
              .filter((c) => c.id !== mergeFrom.id)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
          <button
            type="button"
            className={`${styles.buttonPrimary} ${styles.small}`}
            disabled={!mergeTarget}
            onClick={merge}
          >
            Merge
          </button>
          <button
            type="button"
            className={`${styles.buttonGhost} ${styles.small}`}
            onClick={() => setMergeFrom(null)}
          >
            Cancel
          </button>
        </div>
      )}
      {error && <div className={styles.error}>{error}</div>}
      <div style={{ maxHeight: 400, overflowY: "auto" }}>
        <table className={styles.table}>
          <tbody>
            {shown.map((c) => (
              <tr key={c.id}>
                <td>
                  {c.name}
                  {c.aliases.length > 0 && (
                    <div className={styles.muted}>
                      aka {c.aliases.join(", ")}
                    </div>
                  )}
                </td>
                <td>
                  <Link href={`/documents?correspondent=${c.id}`}>
                    {c.documentCount} docs
                  </Link>
                </td>
                <td style={{ whiteSpace: "nowrap" }}>
                  <button
                    type="button"
                    className={`${styles.buttonGhost} ${styles.small}`}
                    onClick={() => rename(c)}
                    title="Rename"
                  >
                    <i className="fas fa-pen" />
                  </button>
                  <button
                    type="button"
                    className={`${styles.buttonGhost} ${styles.small}`}
                    onClick={() => setMergeFrom(c)}
                    title="Merge into another"
                  >
                    <i className="fas fa-compress-alt" />
                  </button>
                  <button
                    type="button"
                    className={`${styles.buttonGhost} ${styles.small}`}
                    onClick={() => remove(c)}
                    title="Delete"
                  >
                    <i className="fas fa-trash" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function ManageDocumentsPage() {
  const { isAdmin } = useAuth();
  const [vocab, setVocab] = useState<Vocabulary | null>(null);
  const [settings, setSettings] = useState<LibrarySettings | null>(null);
  const [users, setUsers] = useState<AppUser[] | null>(null);

  const loadVocab = useCallback(() => {
    fetchJson<Vocabulary>("/api/library/vocabulary")
      .then(setVocab)
      .catch(() => {});
  }, []);
  const loadSettings = useCallback(() => {
    fetchJson<LibrarySettings>("/api/library/settings")
      .then(setSettings)
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadVocab();
    loadSettings();
  }, [loadVocab, loadSettings]);

  useEffect(() => {
    if (!isAdmin) return;
    fetchJson<AppUser[]>("/api/auth/users")
      .then((list) =>
        setUsers(list.map((u) => ({ id: u.id, name: u.name, email: u.email }))),
      )
      .catch(() => {});
  }, [isAdmin]);

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <Link href="/documents" className={styles.buttonGhost}>
            <i className="fas fa-arrow-left" /> Documents
          </Link>
          <h1>Manage library</h1>
        </div>
        <Link href="/tags" className={styles.button}>
          <i className="fas fa-tags" /> Tags
        </Link>
      </div>

      {vocab && (
        <PeopleSection
          people={vocab.people}
          users={users}
          onChange={loadVocab}
        />
      )}
      {isAdmin && settings && (
        <SettingsSection settings={settings} onChange={loadSettings} />
      )}
      {isAdmin && <CaptureSettingsSection />}
      {isAdmin && <WatchFolderSection />}
      {isAdmin && <EmailImportSection />}
      {isAdmin && <PaperlessSection />}
      {isAdmin && <LegacySection />}
      {isAdmin && <ExportLibrarySection />}
      <TagCleanupSection />
      <DuplicatesSection />
      {isAdmin && <LearningSection />}
      {isAdmin && <OcrCompareSection />}
      <ProblemsSection />
      <JobsSection isAdmin={isAdmin} />
      {vocab && (
        <CorrespondentsSection
          correspondents={vocab.correspondents}
          onChange={loadVocab}
        />
      )}
    </div>
  );
}

interface ProblemDoc {
  id: string;
  title: string;
  status: string;
  statusMessage: string | null;
  updatedAt: string;
}

/**
 * Documents that need another go: processing failed, or it worked but the
 * automatic tagging didn't (those used to be invisible unless you opened
 * the document).
 */
function ProblemsSection() {
  const [data, setData] = useState<{
    failed: ProblemDoc[];
    metadataFailed: ProblemDoc[];
  } | null>(null);
  const [queued, setQueued] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetchJson<{ failed: ProblemDoc[]; metadataFailed: ProblemDoc[] }>(
      "/api/library/problems",
    )
      .then(setData)
      .catch(() => {});
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const retry = async (docs: ProblemDoc[], metadataOnly: boolean) => {
    setError(null);
    for (const d of docs) {
      try {
        await fetchJson(`/api/library/documents/${d.id}/reprocess`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ metadataOnly }),
        });
        setQueued((prev) => new Set(prev).add(d.id));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        break;
      }
    }
  };

  if (!data || (data.failed.length === 0 && data.metadataFailed.length === 0)) {
    return null;
  }

  const list = (docs: ProblemDoc[], metadataOnly: boolean) => (
    <table className={styles.table}>
      <tbody>
        {docs.map((d) => (
          <tr key={d.id}>
            <td>
              <Link href={`/documents/${d.id}`}>{d.title}</Link>
            </td>
            <td className={styles.error}>{d.statusMessage ?? ""}</td>
            <td style={{ whiteSpace: "nowrap" }}>
              {queued.has(d.id) ? (
                <span className={styles.muted}>Queued</span>
              ) : (
                <button
                  type="button"
                  className={styles.buttonGhost}
                  onClick={() => retry([d], metadataOnly)}
                >
                  Retry
                </button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <div className={styles.panel}>
      <h2>
        <i className="fas fa-exclamation-triangle" /> Problems
      </h2>
      {error && <div className={styles.error}>{error}</div>}
      {data.failed.length > 0 && (
        <>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
              alignItems: "center",
              margin: "8px 0",
            }}
          >
            <strong>
              {data.failed.length} document
              {data.failed.length === 1 ? "" : "s"} failed to process
            </strong>
            <button
              type="button"
              className={styles.button}
              onClick={() =>
                retry(
                  data.failed.filter((d) => !queued.has(d.id)),
                  false,
                )
              }
            >
              <i className="fas fa-redo" /> Retry all
            </button>
          </div>
          {list(data.failed, false)}
        </>
      )}
      {data.metadataFailed.length > 0 && (
        <>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
              alignItems: "center",
              margin: "8px 0",
            }}
          >
            <strong>
              {data.metadataFailed.length} document
              {data.metadataFailed.length === 1 ? "" : "s"} couldn&apos;t be
              tagged automatically (text is still searchable)
            </strong>
            <button
              type="button"
              className={styles.button}
              onClick={() =>
                retry(
                  data.metadataFailed.filter((d) => !queued.has(d.id)),
                  true,
                )
              }
            >
              <i className="fas fa-redo" /> Retry tagging
            </button>
          </div>
          {list(data.metadataFailed, true)}
        </>
      )}
    </div>
  );
}
