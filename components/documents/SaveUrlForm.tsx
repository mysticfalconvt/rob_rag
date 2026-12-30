"use client";

import { useState } from "react";
import styles from "@/app/documents/documents.module.css";
import capture from "./capture.module.css";
import type { CaptureResult } from "./VoiceNoteButton";

/** Save a web page (fetched and cleaned up on the server) to the library. */
export async function saveUrl(url: string): Promise<CaptureResult> {
  try {
    const res = await fetch("/api/library/web", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Failed (${res.status})`);
    return {
      filename: url,
      id: data.id,
      title: data.title,
      duplicate: data.duplicate,
    };
  } catch (e) {
    return {
      filename: url,
      error: e instanceof Error ? e.message : "Couldn't save the page",
    };
  }
}

/** First http(s) link in shared text. */
export function findUrl(text: string | null | undefined): string | null {
  const m = text?.match(/https?:\/\/[^\s<>"']+/i);
  return m ? m[0].replace(/[).,;!?]+$/, "") : null;
}

export default function SaveUrlForm({
  onSaved,
}: {
  onSaved: (result: CaptureResult) => void;
}) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = url.trim();
    if (!value) return;
    setBusy(true);
    const result = await saveUrl(
      /^https?:\/\//i.test(value) ? value : `https://${value}`,
    );
    setBusy(false);
    if (!result.error) setUrl("");
    onSaved(result);
  };

  return (
    <form className={capture.urlForm} onSubmit={submit}>
      <input
        type="url"
        inputMode="url"
        className={styles.input}
        placeholder="Save a web page: paste a link"
        aria-label="Web page link to save"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
      />
      <button
        type="submit"
        className={styles.button}
        disabled={busy || !url.trim()}
      >
        <i className={`fas ${busy ? "fa-spinner fa-spin" : "fa-link"}`} /> Save
      </button>
    </form>
  );
}
