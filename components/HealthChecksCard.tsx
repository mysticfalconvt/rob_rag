"use client";

import { useCallback, useEffect, useState } from "react";
import Card from "./Card";

interface HealthCheck {
  key: string;
  label: string;
  status: "ok" | "warn" | "fail";
  message: string;
}

const ICON = { ok: "✅", warn: "⚠️", fail: "❌" } as const;

/** Status page card listing the app health checks, problems first. */
export default function HealthChecksCard() {
  const [checks, setChecks] = useState<HealthCheck[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/health/checks");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setChecks(data.checks);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to run checks");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const order = { fail: 0, warn: 1, ok: 2 };
  const sorted = [...(checks ?? [])].sort(
    (a, b) => order[a.status] - order[b.status],
  );
  const problems = sorted.filter((c) => c.status !== "ok").length;

  return (
    <Card
      title="Health checks"
      subtitle={
        checks
          ? problems
            ? `${problems} problem${problems === 1 ? "" : "s"}`
            : "Everything looks fine"
          : undefined
      }
      action={
        <button type="button" onClick={load} disabled={loading}>
          {loading ? "Checking…" : "Re-check"}
        </button>
      }
    >
      {error && <p style={{ color: "#dc2626" }}>{error}</p>}
      {!checks && !error && <p>Running checks…</p>}
      <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
        {sorted.map((c) => (
          <li
            key={c.key}
            style={{
              display: "flex",
              gap: "0.5rem",
              padding: "0.4rem 0",
              borderBottom: "1px solid rgba(128,128,128,0.15)",
              fontSize: "0.9rem",
            }}
          >
            <span>{ICON[c.status]}</span>
            <span>
              <strong>{c.label}</strong>: {c.message}
            </span>
          </li>
        ))}
      </ul>
      <p style={{ fontSize: "0.8rem", opacity: 0.7, marginTop: "0.75rem" }}>
        Get these in Matrix: Scheduled Tasks → New → "App health check".
      </p>
    </Card>
  );
}
