"use client";

import { useEffect, useRef, useState } from "react";
import styles from "@/app/documents/documents.module.css";
import capture from "./capture.module.css";

export interface CaptureResult {
  filename: string;
  id?: string;
  title?: string;
  duplicate?: boolean;
  error?: string;
}

const MAX_SECONDS = 15 * 60;

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  for (const type of [
    "audio/webm;codecs=opus",
    "audio/ogg;codecs=opus",
    "audio/mp4",
    "audio/webm",
  ]) {
    if (MediaRecorder.isTypeSupported?.(type)) return type;
  }
  return undefined;
}

const extFor = (mime: string) =>
  mime.includes("ogg") ? "ogg" : mime.includes("mp4") ? "m4a" : "webm";

/** Record a voice note in the browser; it is transcribed into a note. */
export default function VoiceNoteButton({
  onSaved,
  disabled,
}: {
  onSaved: (result: CaptureResult) => void;
  disabled?: boolean;
}) {
  const [state, setState] = useState<"idle" | "recording" | "uploading">(
    "idle",
  );
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const discard = useRef(false);
  const startedAt = useRef<Date | null>(null);

  // Tick the timer and stop at the limit
  useEffect(() => {
    if (state !== "recording") return;
    const timer = setInterval(() => {
      const s = Math.round(
        (Date.now() - (startedAt.current?.getTime() ?? Date.now())) / 1000,
      );
      setSeconds(s);
      if (s >= MAX_SECONDS) recorder.current?.stop();
    }, 500);
    return () => clearInterval(timer);
  }, [state]);

  // Release the microphone if the page goes away mid-recording
  useEffect(
    () => () => {
      discard.current = true;
      if (recorder.current?.state === "recording") recorder.current.stop();
    },
    [],
  );

  const upload = async (blob: Blob) => {
    setState("uploading");
    const filename = `Voice note.${extFor(blob.type)}`;
    try {
      const form = new FormData();
      form.append("audio", blob, filename);
      if (startedAt.current) {
        form.set("recordedAt", startedAt.current.toISOString());
      }
      const res = await fetch("/api/library/voice", {
        method: "POST",
        body: form,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error(data.error || `Upload failed (${res.status})`);
      onSaved({ filename, ...data });
    } catch (e) {
      onSaved({
        filename,
        error: e instanceof Error ? e.message : "Upload failed",
      });
    } finally {
      setState("idle");
      setSeconds(0);
    }
  };

  const start = async () => {
    setError(null);
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setError("This browser can't record audio");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError("Microphone access was blocked");
      return;
    }
    const mimeType = pickMimeType();
    const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    chunks.current = [];
    discard.current = false;
    rec.ondataavailable = (e) => {
      if (e.data.size) chunks.current.push(e.data);
    };
    rec.onstop = () => {
      for (const track of stream.getTracks()) track.stop();
      const blob = new Blob(chunks.current, {
        type: rec.mimeType || mimeType || "audio/webm",
      });
      chunks.current = [];
      if (discard.current || blob.size === 0) {
        setState("idle");
        setSeconds(0);
        return;
      }
      upload(blob);
    };
    recorder.current = rec;
    startedAt.current = new Date();
    setSeconds(0);
    rec.start(1000);
    setState("recording");
  };

  const stop = (keep: boolean) => {
    discard.current = !keep;
    recorder.current?.stop();
  };

  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  if (state === "recording") {
    return (
      <>
        <span className={capture.recording} aria-live="polite">
          <span className={capture.recDot} /> Recording {clock}
        </span>
        <button
          type="button"
          className={styles.buttonPrimary}
          onClick={() => stop(true)}
        >
          <i className="fas fa-stop" /> Save note
        </button>
        <button
          type="button"
          className={styles.buttonGhost}
          onClick={() => stop(false)}
        >
          Discard
        </button>
      </>
    );
  }
  return (
    <>
      <button
        type="button"
        className={styles.button}
        onClick={start}
        disabled={disabled || state === "uploading"}
        title="Record a voice note; it's transcribed and filed as a note"
      >
        <i
          className={`fas ${state === "uploading" ? "fa-spinner fa-spin" : "fa-microphone"}`}
        />{" "}
        {state === "uploading" ? "Saving…" : "Voice note"}
      </button>
      {error && <span className={styles.error}>{error}</span>}
    </>
  );
}
