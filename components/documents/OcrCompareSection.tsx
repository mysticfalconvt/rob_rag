"use client";

import { useCallback, useEffect, useState } from "react";
import styles from "@/app/documents/documents.module.css";
import type { CompareResult, ModelSummary } from "@/lib/documents/ocrCompare";
import { fetchJson } from "./types";

interface CompareJob {
  id: string;
  status: "queued" | "running" | "done" | "failed";
  progress: number;
  lastError: string | null;
  result: CompareResult | null;
  createdAt: string;
}

interface CompareState {
  job: CompareJob | null;
  eligible: number;
  visionModel: string | null;
}

// Same heuristic as the Config page's vision model list
const looksLikeVision = (model: string) => {
  const m = model.toLowerCase();
  return ["vision", "-vl", "llava", "pixtral", "qwen2-vl", "ocr", "gemma"].some(
    (k) => m.includes(k),
  );
};

const pct = (n: number) => `${Math.round(n * 100)}%`;

/** Admin: compare vision models on reviewed documents (dry run). */
export default function OcrCompareSection() {
  const [state, setState] = useState<CompareState | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [sampleSize, setSampleSize] = useState(10);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(() => {
    fetchJson<CompareState>("/api/library/ocr-compare")
      .then(setState)
      .catch((e) => setError(e instanceof Error ? e.message : "Failed"));
  }, []);

  useEffect(() => {
    load();
    fetchJson<{ models: string[] }>("/api/models")
      .then((d) => setModels(d.models ?? []))
      .catch(() => {});
  }, [load]);

  const running =
    state?.job?.status === "queued" || state?.job?.status === "running";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [running, load]);

  const toggle = (m: string) =>
    setPicked((p) =>
      p.includes(m) ? p.filter((x) => x !== m) : p.length >= 4 ? p : [...p, m],
    );

  const start = async () => {
    setError(null);
    setMessage(null);
    try {
      await fetchJson("/api/library/ocr-compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ models: picked, sampleSize }),
      });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    }
  };

  const applyModel = async (model: string) => {
    setError(null);
    try {
      await fetchJson("/api/library/ocr-compare", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visionModel: model }),
      });
      setMessage(`Vision model set to ${model}`);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    }
  };

  const listed = showAll ? models : models.filter(looksLikeVision);
  const result = state?.job?.result ?? null;
  const summary: ModelSummary[] = result?.summary ?? [];
  const best = summary.length
    ? summary.reduce((a, b) => (b.overall > a.overall ? b : a))
    : null;

  return (
    <div className={styles.panel}>
      <h2>Compare OCR models</h2>
      <p className={styles.muted}>
        Re-reads a sample of documents you've reviewed with each model (page OCR
        plus filing) and scores the answers against what you confirmed. It's a
        dry run: nothing is saved to the documents. Each model must be available
        in LM Studio; this can take a while.
      </p>
      {state && (
        <p className={styles.muted}>
          {state.eligible >= 50 ? "50+" : state.eligible} reviewed PDF/photo
          documents available. Current vision model:{" "}
          <b>{state.visionModel ?? "none"}</b>
        </p>
      )}

      <div className={styles.tagPicker}>
        {listed.map((m) => (
          <button
            type="button"
            key={m}
            className={`${styles.tagOption} ${picked.includes(m) ? styles.tagOptionOn : ""}`}
            aria-pressed={picked.includes(m)}
            onClick={() => toggle(m)}
          >
            {m}
          </button>
        ))}
        {models.length === 0 && (
          <span className={styles.muted}>No models listed by LM Studio.</span>
        )}
      </div>
      <div className={styles.inlineForm}>
        <label className={styles.muted}>
          <input
            type="checkbox"
            checked={showAll}
            onChange={(e) => setShowAll(e.target.checked)}
          />{" "}
          Show all models
        </label>
        <label className={styles.muted} htmlFor="compare-sample">
          Documents
        </label>
        <input
          id="compare-sample"
          type="number"
          min={1}
          max={50}
          className={styles.input}
          style={{ width: "5rem" }}
          value={sampleSize}
          onChange={(e) => setSampleSize(Number(e.target.value) || 10)}
        />
        <button
          type="button"
          className={styles.buttonPrimary}
          disabled={running || picked.length < 2}
          onClick={start}
          title={picked.length < 2 ? "Pick 2–4 models" : undefined}
        >
          <i className="fas fa-flask" /> Compare {picked.length || ""} models
        </button>
        {error && <span className={styles.error}>{error}</span>}
        {message && <span className={styles.ok}>{message}</span>}
      </div>

      {state?.job && running && (
        <div className={styles.inlineForm}>
          <span className={styles.muted}>
            {state.job.status === "queued" ? "Queued…" : "Comparing…"}{" "}
            {state.job.progress}%
          </span>
          <div className={styles.progress}>
            <div style={{ width: `${state.job.progress}%` }} />
          </div>
        </div>
      )}
      {state?.job?.status === "failed" && (
        <div className={`${styles.banner} ${styles.bannerError}`}>
          {state.job.lastError ?? "The comparison failed"}
        </div>
      )}

      {summary.length > 0 && (
        <div style={{ overflowX: "auto", marginTop: "0.75rem" }}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Model</th>
                <th>Score</th>
                <th>Title</th>
                <th>Type</th>
                <th>From</th>
                <th>Date</th>
                <th>Amount</th>
                <th>People</th>
                <th title="Similarity to the current page text (weak signal)">
                  Text
                </th>
                <th>Avg time</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {summary.map((s) => (
                <tr key={s.model}>
                  <td>
                    {s.model}
                    {s === best && summary.length > 1 && " 🏆"}
                    {s.errors > 0 && (
                      <div className={styles.error}>
                        {s.errors} of {s.documents} failed
                      </div>
                    )}
                  </td>
                  <td>
                    <b>{pct(s.overall)}</b>
                  </td>
                  <td>{pct(s.title)}</td>
                  <td>{pct(s.type)}</td>
                  <td>{pct(s.correspondent)}</td>
                  <td>{pct(s.date)}</td>
                  <td>{pct(s.amount)}</td>
                  <td>{pct(s.people)}</td>
                  <td>{pct(s.text)}</td>
                  <td>{(s.avgMs / 1000).toFixed(1)}s</td>
                  <td>
                    {state?.visionModel === s.model ? (
                      <span className={styles.muted}>current</span>
                    ) : (
                      <button
                        type="button"
                        className={`${styles.button} ${styles.small}`}
                        disabled={running}
                        onClick={() => applyModel(s.model)}
                      >
                        Use this
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {result && (
            <p className={styles.muted}>
              {result.documents.length} documents
              {result.done ? "" : " (partial results)"}. Field scores are exact
              matches with the values you confirmed; the score weights sender
              20%, title/type/date/people 15% each, amount and text 10%.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
