"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import styles from "@/app/documents/documents.module.css";
import capture from "./capture.module.css";
import SaveUrlForm, { findUrl, saveUrl } from "./SaveUrlForm";
import { takeSharedFiles } from "./sharedFiles";
import VoiceNoteButton, { type CaptureResult } from "./VoiceNoteButton";

const ACCEPT =
  "application/pdf,image/jpeg,image/png,image/webp,image/tiff,.docx,.txt,.md";
// Audio uploads become transcribed voice notes (when transcription is set up)
const ACCEPT_AUDIO = ",audio/*,.m4a,.mp3,.wav,.webm,.ogg";

interface UploadResult {
  filename: string;
  id?: string;
  title?: string;
  duplicate?: boolean;
  error?: string;
}

interface StagedPhoto {
  file: File;
  url: string;
}

export default function UploadPanel({
  onUploaded,
}: {
  onUploaded?: (ids: string[]) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [results, setResults] = useState<UploadResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [staged, setStaged] = useState<StagedPhoto[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  // Clean up camera photos on the server (crop, contrast, sharpen)
  const [enhance, setEnhance] = useState(true);
  // Keep new documents to yourself (hidden from everyone else, admins too)
  const [privateUpload, setPrivateUpload] = useState(false);
  // Voice notes need a transcription server (Manage → Voice notes)
  const [voiceNotes, setVoiceNotes] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);

  const upload = useCallback(
    async (
      files: File[],
      options: {
        source?: "upload" | "camera";
        combine?: boolean;
        enhance?: boolean;
      } = {},
    ) => {
      if (files.length === 0) return;
      setUploading(true);
      setError(null);
      try {
        const form = new FormData();
        for (const f of files) form.append("files", f, f.name);
        form.set("source", options.source ?? "upload");
        if (options.combine) form.set("combine", "1");
        if (options.enhance) form.set("enhance", "1");
        if (privateUpload) form.set("visibility", "private");
        const res = await fetch("/api/library/documents", {
          method: "POST",
          body: form,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok && !data.results) {
          throw new Error(data.error || `Upload failed (${res.status})`);
        }
        const list: UploadResult[] = data.results ?? [];
        setResults((prev) => [...list, ...prev].slice(0, 20));
        const ids = list.filter((r) => r.id && !r.duplicate).map((r) => r.id!);
        onUploaded?.(ids);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Upload failed");
      } finally {
        setUploading(false);
      }
    },
    [onUploaded, privateUpload],
  );

  useEffect(() => {
    fetch("/api/library/capture")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setVoiceNotes(Boolean(d?.voiceNotes)))
      .catch(() => {});
  }, []);

  // Voice notes and saved web pages land in the same results list
  const addCaptured = useCallback(
    (r: CaptureResult) => {
      setResults((prev) => [r, ...prev].slice(0, 20));
      if (r.id && !r.duplicate) onUploaded?.([r.id]);
    },
    [onUploaded],
  );

  // Files shared from another app (Android share sheet → service worker).
  // Runs once; `upload` changes identity whenever the parent re-renders.
  const sharedChecked = useRef(false);
  useEffect(() => {
    if (sharedChecked.current) return;
    sharedChecked.current = true;
    const params = new URLSearchParams(window.location.search);
    const shared = params.get("shared");
    if (shared === "retry") {
      setNotice(
        "The share didn't go through because the app was still setting up. Please share it again.",
      );
    } else if (shared === "error") {
      setNotice("Couldn't read the shared files. Please try again.");
    }
    // A shared link: save the web page
    const sharedUrl =
      params.get("sharedUrl") ?? findUrl(params.get("sharedText"));
    if (sharedUrl) {
      setNotice("Saving the shared web page…");
      saveUrl(sharedUrl).then((r) => {
        setNotice(null);
        addCaptured(r);
      });
    } else if (params.get("sharedText")) {
      setNotice(
        "Only files and links can be added here. Plain text can't be shared to documents.",
      );
    }
    if (shared || sharedUrl) {
      params.delete("shared");
      params.delete("sharedText");
      params.delete("sharedUrl");
      const qs = params.toString();
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${qs ? `?${qs}` : ""}`,
      );
    }
    takeSharedFiles()
      .then((files) => {
        if (files.length) {
          setNotice(
            `Uploading ${files.length} shared file${files.length === 1 ? "" : "s"}…`,
          );
          return upload(files).then(() => setNotice(null));
        }
      })
      .catch(() => setNotice("Couldn't read the shared files."));
  }, [upload, addCaptured]);

  // Paste files/screenshots anywhere on the page
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA)$/.test(target.tagName)) return;
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length) {
        e.preventDefault();
        upload(files);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [upload]);

  // Release preview URLs on unmount
  const stagedRef = useRef(staged);
  stagedRef.current = staged;
  useEffect(
    () => () => {
      for (const s of stagedRef.current) URL.revokeObjectURL(s.url);
    },
    [],
  );

  const addPhotos = (files: FileList | null) => {
    if (!files?.length) return;
    const added = Array.from(files).map((file) => ({
      file,
      url: URL.createObjectURL(file),
    }));
    setStaged((prev) => [...prev, ...added]);
  };

  const removeStaged = (index: number) => {
    setStaged((prev) => {
      URL.revokeObjectURL(prev[index].url);
      return prev.filter((_, i) => i !== index);
    });
  };

  const submitStaged = async (combine: boolean) => {
    const files = staged.map((s) => s.file);
    await upload(files, { source: "camera", combine, enhance });
    for (const s of staged) URL.revokeObjectURL(s.url);
    setStaged([]);
  };

  return (
    <section
      aria-label="Upload documents"
      className={`${styles.dropzone} ${dragging ? styles.dropzoneActive : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        upload(Array.from(e.dataTransfer.files));
      }}
    >
      <div>
        <i className="fas fa-cloud-upload-alt" />{" "}
        {uploading
          ? "Uploading…"
          : "Drop files here, paste, or use the buttons below"}
      </div>
      <div className={styles.muted}>
        PDF, images, Word (.docx) or text
        {voiceNotes ? ", or audio (transcribed)" : ""}. Each document is OCR'd
        and tagged automatically.
      </div>

      <div className={styles.dropzoneButtons}>
        <button
          type="button"
          className={styles.button}
          disabled={uploading}
          onClick={() => fileInput.current?.click()}
        >
          <i className="fas fa-file-upload" /> Choose files
        </button>
        <button
          type="button"
          className={styles.buttonPrimary}
          disabled={uploading}
          onClick={() => cameraInput.current?.click()}
        >
          <i className="fas fa-camera" />{" "}
          {staged.length ? "Add page" : "Take photo"}
        </button>
      </div>
      <label
        className={styles.muted}
        title="Only you will see these documents: hidden from everyone else, admins included"
      >
        <input
          type="checkbox"
          checked={privateUpload}
          onChange={(e) => setPrivateUpload(e.target.checked)}
        />{" "}
        <i className="fas fa-lock" /> Private (only me)
      </label>

      <div className={capture.captureRow}>
        {voiceNotes && (
          <VoiceNoteButton onSaved={addCaptured} disabled={uploading} />
        )}
        <SaveUrlForm onSaved={addCaptured} />
      </div>

      <input
        ref={fileInput}
        className={styles.hiddenInput}
        type="file"
        multiple
        accept={voiceNotes ? ACCEPT + ACCEPT_AUDIO : ACCEPT}
        onChange={(e) => {
          upload(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <input
        ref={cameraInput}
        className={styles.hiddenInput}
        type="file"
        accept="image/*"
        capture="environment"
        multiple
        onChange={(e) => {
          addPhotos(e.target.files);
          e.target.value = "";
        }}
      />

      {staged.length > 0 && (
        <>
          <div className={styles.staged}>
            {staged.map((s, i) => (
              <div key={s.url} className={styles.stagedItem}>
                {/* biome-ignore lint/performance/noImgElement: local blob preview */}
                <img src={s.url} alt={`Page ${i + 1}`} />
                <button
                  type="button"
                  className={styles.stagedRemove}
                  onClick={() => removeStaged(i)}
                  aria-label="Remove page"
                >
                  <i className="fas fa-times" />
                </button>
              </div>
            ))}
          </div>
          <label className={styles.muted}>
            <input
              type="checkbox"
              checked={enhance}
              onChange={(e) => setEnhance(e.target.checked)}
            />{" "}
            Enhance (crop to the page, fix contrast, sharpen)
          </label>
          <div className={styles.dropzoneButtons}>
            <button
              type="button"
              className={styles.buttonPrimary}
              disabled={uploading}
              onClick={() => submitStaged(true)}
            >
              <i className="fas fa-check" />{" "}
              {staged.length > 1
                ? `Save as one document (${staged.length} pages)`
                : "Save"}
            </button>
            {staged.length > 1 && (
              <button
                type="button"
                className={styles.button}
                disabled={uploading}
                onClick={() => submitStaged(false)}
              >
                Save as {staged.length} separate documents
              </button>
            )}
            <button
              type="button"
              className={styles.buttonGhost}
              disabled={uploading}
              onClick={() => {
                for (const s of staged) URL.revokeObjectURL(s.url);
                setStaged([]);
              }}
            >
              Discard
            </button>
          </div>
        </>
      )}

      {notice && <div className={styles.muted}>{notice}</div>}
      {error && <div className={styles.error}>{error}</div>}

      {results.length > 0 && (
        <ul className={styles.uploadList}>
          {results.map((r, i) => (
            <li key={`${r.id ?? r.filename}-${i}`}>
              {r.error ? (
                <>
                  <i className={`fas fa-exclamation-circle ${styles.error}`} />
                  <span>
                    {r.filename}:{" "}
                    <span className={styles.error}>{r.error}</span>
                  </span>
                </>
              ) : (
                <>
                  <i
                    className={`fas ${r.duplicate ? "fa-clone" : "fa-check-circle"} ${styles.ok}`}
                  />
                  <Link href={`/documents/${r.id}`}>
                    {r.title || r.filename}
                  </Link>
                  {r.duplicate && (
                    <span className={styles.muted}>
                      (already in the library)
                    </span>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
