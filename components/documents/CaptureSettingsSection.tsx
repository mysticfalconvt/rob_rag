"use client";

import { useEffect, useState } from "react";
import styles from "@/app/documents/documents.module.css";
import { fetchJson } from "./types";

interface CaptureSettings {
  voiceNotes: boolean;
  matrixDocumentImport: boolean;
  transcriptionBaseUrl: string | null;
  transcriptionModel: string | null;
}

/** Admin: Matrix photo import and voice note transcription. */
export default function CaptureSettingsSection() {
  const [settings, setSettings] = useState<CaptureSettings | null>(null);
  const [matrixImport, setMatrixImport] = useState(true);
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    fetchJson<CaptureSettings>("/api/library/capture")
      .then((s) => {
        setSettings(s);
        setMatrixImport(s.matrixDocumentImport);
        setBaseUrl(s.transcriptionBaseUrl ?? "");
        setModel(s.transcriptionModel ?? "");
      })
      .catch(() => {});
  }, []);

  if (!settings) return null;

  const save = async () => {
    setMessage(null);
    try {
      await fetchJson("/api/library/capture", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          matrixDocumentImport: matrixImport,
          transcriptionBaseUrl: baseUrl.trim() || null,
          transcriptionModel: model.trim() || null,
        }),
      });
      setMessage("Saved");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Failed");
    }
  };

  return (
    <div className={styles.panel}>
      <h2>Capture: chat photos &amp; voice notes</h2>
      <div className={styles.field}>
        <label>
          <input
            type="checkbox"
            checked={matrixImport}
            onChange={(e) => setMatrixImport(e.target.checked)}
          />{" "}
          Add photos and files sent to the Matrix bot to the library
        </label>
        <div className={styles.muted}>
          Only from people whose Matrix account is linked to a user here (or
          listed as an allowed Matrix user). Caption a photo “pages” or
          “#combine” to merge the photos sent in the next 2 minutes into one
          PDF.
        </div>
      </div>
      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <label htmlFor="transcription-url">
            Voice notes: transcription server (OpenAI-compatible)
          </label>
          <input
            id="transcription-url"
            type="url"
            className={styles.input}
            placeholder="http://whisper:8000/v1"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
          />
        </div>
        <div className={styles.field}>
          <label htmlFor="transcription-model">Transcription model</label>
          <input
            id="transcription-model"
            className={styles.input}
            placeholder="whisper-1"
            value={model}
            onChange={(e) => setModel(e.target.value)}
          />
        </div>
      </div>
      <div className={styles.muted} style={{ marginBottom: "0.75rem" }}>
        Uses <code>/v1/audio/transcriptions</code>, e.g. a local whisper server
        (LM Studio doesn't serve audio models). Leave empty to hide voice notes.
        Recordings are sent only to this server.
      </div>
      <div className={styles.inlineForm}>
        <button type="button" className={styles.buttonPrimary} onClick={save}>
          Save
        </button>
        {message && <span className={styles.muted}>{message}</span>}
      </div>
    </div>
  );
}
