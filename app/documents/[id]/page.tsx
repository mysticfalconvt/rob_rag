"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DocumentMoneyPanel from "@/components/documents/DocumentMoneyPanel";
import DocumentRelations, {
  SupersededBanner,
} from "@/components/documents/DocumentRelations";
import {
  DocumentHistory,
  PrivacyPanel,
  PrivateBadge,
} from "@/components/documents/DocumentPrivacy";
import PageTextView, {
  pageAnchorId,
} from "@/components/documents/PageTextView";
import {
  type DocumentDetail,
  fetchJson,
  formatBytes,
  formatDate,
  isBusy,
  type Vocabulary,
} from "@/components/documents/types";
import styles from "../documents.module.css";

interface FormState {
  title: string;
  documentType: string;
  correspondent: string;
  documentDate: string;
  personIds: string[];
  tagIds: string[];
  summary: string;
  notes: string;
}

function toForm(doc: DocumentDetail): FormState {
  return {
    title: doc.title,
    documentType: doc.documentType?.name ?? "",
    correspondent: doc.correspondent?.name ?? "",
    documentDate: doc.documentDate ?? "",
    personIds: doc.people.map((p) => p.id),
    tagIds: doc.tags.map((t) => t.id),
    summary: doc.summary ?? "",
    notes: doc.notes ?? "",
  };
}

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

const CUSTOM_LABELS: Record<string, string> = {
  amount: "Amount",
  currency: "Currency",
  dueDate: "Due date",
  expirationDate: "Expires",
};

export default function DocumentDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [vocab, setVocab] = useState<Vocabulary | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [viewMode, setViewMode] = useState<"original" | "pages" | "text">(
    "original",
  );
  const [showAllTags, setShowAllTags] = useState(false);
  /** Re-OCR form: a page number, "all", or closed. */
  const [reocrTarget, setReocrTarget] = useState<number | "all" | null>(null);
  const [reocrNote, setReocrNote] = useState("");
  const [reocrRetag, setReocrRetag] = useState(false);
  /** Straighten panel: open, with a preview of the straightened page */
  const [straightenOpen, setStraightenOpen] = useState(false);
  const [straightenPreview, setStraightenPreview] = useState<{
    url: string | null;
    error: string | null;
  } | null>(null);
  // Citation deep links: ?page=N (scroll to a page) and ?q= (highlight text)
  const [focus, setFocus] = useState<{
    page: number | null;
    q: string | null;
  }>({ page: null, q: null });
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const page = Number(p.get("page"));
    setFocus({
      page: Number.isInteger(page) && page > 0 ? page : null,
      q: p.get("q")?.trim() || null,
    });
  }, []);

  const load = useCallback(
    async (resetForm = false) => {
      try {
        const d = await fetchJson<DocumentDetail>(
          `/api/library/documents/${id}`,
        );
        setDoc(d);
        setForm((prev) => (prev && !resetForm ? prev : toForm(d)));
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load document");
      }
    },
    [id],
  );

  useEffect(() => {
    load(true);
    fetchJson<Vocabulary>("/api/library/vocabulary")
      .then(setVocab)
      .catch(() => {});
  }, [load]);

  // Poll while the pipeline is working on it, then refresh the form
  const busy = doc ? isBusy(doc.status) : false;
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => load(), 3000);
    return () => clearInterval(timer);
  }, [busy, load]);
  const wasBusy = useRef(false);

  // Full-screen viewer: the browser's fullscreen mode where supported, and a
  // full-window overlay otherwise (iPhone Safari can't fullscreen an element)
  const viewerRef = useRef<HTMLDivElement>(null);
  const [fullScreen, setFullScreen] = useState(false);
  const openFullScreen = () => {
    setFullScreen(true);
    viewerRef.current?.requestFullscreen?.().catch(() => {});
  };
  const closeFullScreen = useCallback(() => {
    setFullScreen(false);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }, []);
  useEffect(() => {
    if (!fullScreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeFullScreen();
    };
    // Leaving browser fullscreen (Esc, back gesture) closes the overlay too
    const onChange = () => {
      if (!document.fullscreenElement) setFullScreen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onChange);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("fullscreenchange", onChange);
    };
  }, [fullScreen, closeFullScreen]);
  useEffect(() => {
    if (wasBusy.current && !busy) {
      load(true);
      fetchJson<Vocabulary>("/api/library/vocabulary")
        .then(setVocab)
        .catch(() => {});
    }
    wasBusy.current = busy;
  }, [busy, load]);

  // Text-only documents have nothing to embed
  useEffect(() => {
    if (!doc) return;
    if (
      !doc.mimeType.startsWith("image/") &&
      doc.mimeType !== "application/pdf"
    ) {
      setViewMode("text");
    }
  }, [doc]);

  // A citation link opens the Text view (to highlight the passage), or the
  // page images when only a page was given
  const hasDoc = Boolean(doc);
  const hasImages = Boolean(doc?.pages.some((p) => p.imageUrl));
  useEffect(() => {
    if (!hasDoc || (!focus.page && !focus.q)) return;
    setViewMode(!focus.q && hasImages ? "pages" : "text");
  }, [hasDoc, hasImages, focus]);
  useEffect(() => {
    if (viewMode !== "pages" || !focus.page) return;
    const el = document.getElementById(pageAnchorId(focus.page));
    el?.scrollIntoView({ block: "start" });
  }, [viewMode, focus.page]);

  const dirty = useMemo(() => {
    if (!doc || !form) return false;
    const base = toForm(doc);
    return (
      base.title !== form.title ||
      base.documentType !== form.documentType ||
      base.correspondent !== form.correspondent ||
      base.documentDate !== form.documentDate ||
      !sameSet(base.personIds, form.personIds) ||
      !sameSet(base.tagIds, form.tagIds) ||
      base.summary !== form.summary ||
      base.notes !== form.notes
    );
  }, [doc, form]);

  const patch = async (body: Record<string, unknown>, message: string) => {
    setSaving(true);
    setError(null);
    try {
      await fetchJson(`/api/library/documents/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      await load(true);
      setNotice(message);
      setTimeout(() => setNotice(null), 3000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const save = async (markReviewed = false) => {
    if (!doc || !form) return;
    const base = toForm(doc);
    const body: Record<string, unknown> = {};
    if (form.title.trim() && form.title !== base.title) body.title = form.title;
    if (form.documentType !== base.documentType) {
      const match = vocab?.types.find(
        (t) => t.name.toLowerCase() === form.documentType.trim().toLowerCase(),
      );
      if (!form.documentType.trim()) body.documentTypeId = null;
      else if (match) body.documentTypeId = match.id;
      else body.documentTypeName = form.documentType.trim();
    }
    if (form.correspondent !== base.correspondent) {
      const name = form.correspondent.trim();
      const match = vocab?.correspondents.find(
        (c) =>
          c.name.toLowerCase() === name.toLowerCase() ||
          c.aliases.some((a) => a.toLowerCase() === name.toLowerCase()),
      );
      if (!name) body.correspondentId = null;
      else if (match) body.correspondentId = match.id;
      else body.correspondentName = name;
    }
    if (form.documentDate !== base.documentDate) {
      body.documentDate = form.documentDate || null;
    }
    if (!sameSet(form.personIds, base.personIds))
      body.personIds = form.personIds;
    if (!sameSet(form.tagIds, base.tagIds)) body.tagIds = form.tagIds;
    if (form.summary !== base.summary) body.summary = form.summary || null;
    if (form.notes !== base.notes) body.notes = form.notes || null;
    if (markReviewed) body.reviewed = true;
    if (Object.keys(body).length === 0) return;
    await patch(body, markReviewed ? "Saved and marked reviewed" : "Saved");
  };

  const reprocess = async (mode: "metadata" | "ocr" | "full") => {
    const confirmText =
      mode === "ocr"
        ? "Re-run OCR on every page with the vision model? This can take a few minutes."
        : null;
    if (confirmText && !window.confirm(confirmText)) return;
    setError(null);
    try {
      await fetchJson(`/api/library/documents/${id}/reprocess`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          metadataOnly: mode === "metadata",
          forceOcr: mode === "ocr",
        }),
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reprocess");
    }
  };

  const openStraighten = async () => {
    setStraightenOpen(true);
    setStraightenPreview(null);
    try {
      const res = await fetch(`/api/library/documents/${id}/straighten`);
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setStraightenPreview({
          url: null,
          error: body?.error ?? "Could not straighten this photo",
        });
        return;
      }
      setStraightenPreview({
        url: URL.createObjectURL(await res.blob()),
        error: null,
      });
    } catch {
      setStraightenPreview({
        url: null,
        error: "Could not straighten this photo",
      });
    }
  };

  const closeStraighten = () => {
    if (straightenPreview?.url) URL.revokeObjectURL(straightenPreview.url);
    setStraightenPreview(null);
    setStraightenOpen(false);
  };

  const chooseStraighten = async (straighten: boolean) => {
    setError(null);
    try {
      await fetchJson(`/api/library/documents/${id}/straighten`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ straighten }),
      });
      closeStraighten();
      setNotice(
        straighten
          ? "Straightening the page and re-reading it…"
          : "Switching back to the photo as taken and re-reading it…",
      );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the page");
    }
  };

  const reocr = async () => {
    if (!doc || reocrTarget === null) return;
    setError(null);
    try {
      await fetchJson(`/api/library/documents/${id}/reocr`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pages:
            reocrTarget === "all"
              ? doc.pages.map((p) => p.pageNumber)
              : [reocrTarget],
          note: reocrNote.trim() || null,
          reextractMetadata: reocrRetag,
        }),
      });
      setReocrTarget(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not re-OCR");
    }
  };

  const remove = async () => {
    if (!doc) return;
    if (!window.confirm(`Delete "${doc.title}" and its file permanently?`)) {
      return;
    }
    try {
      await fetchJson(`/api/library/documents/${id}`, { method: "DELETE" });
      router.push("/documents");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
    }
  };

  const notDuplicate = async () => {
    try {
      await fetchJson(`/api/library/documents/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notDuplicate: true }),
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update");
    }
  };

  if (!doc || !form) {
    return (
      <div className={styles.page}>
        <Link href="/documents" className={styles.buttonGhost}>
          <i className="fas fa-arrow-left" /> Documents
        </Link>
        <div className={styles.empty}>
          {error ?? (
            <>
              <i className="fas fa-spinner fa-spin" /> Loading…
            </>
          )}
        </div>
      </div>
    );
  }

  const fs = doc.fieldStatus ?? {};
  const suggested = (field: string) =>
    fs[field] === "suggested" ? (
      <span className={styles.suggestedDot} title="Suggested by AI">
        AI
      </span>
    ) : null;

  const isPdf = doc.mimeType === "application/pdf";
  const isImage = doc.mimeType.startsWith("image/");
  const hasPageImages = doc.pages.some((p) => p.imageUrl);
  const custom = Object.entries(doc.customFields ?? {}).filter(
    ([key, value]) => key in CUSTOM_LABELS && value != null && value !== "",
  );
  const paperless = (doc.customFields as Record<string, any> | null)?.paperless;

  const canReocr = (isPdf || isImage) && doc.pages.length > 0;
  const reocrForm = (
    <div className={styles.reocrForm}>
      <span>
        Re-read{" "}
        {reocrTarget === "all"
          ? `all ${doc.pages.length} pages`
          : `page ${reocrTarget}`}{" "}
        with the vision model at a higher resolution, ignoring any embedded
        text.
      </span>
      <input
        className={styles.input}
        placeholder='Optional note for the model, e.g. "names are Boskind"'
        value={reocrNote}
        maxLength={500}
        onChange={(e) => setReocrNote(e.target.value)}
      />
      <label>
        <input
          type="checkbox"
          checked={reocrRetag}
          onChange={(e) => setReocrRetag(e.target.checked)}
        />
        Re-run auto-tagging afterwards (confirmed fields are kept)
      </label>
      <div className={styles.inlineForm}>
        <button
          type="button"
          className={`${styles.buttonPrimary} ${styles.small}`}
          disabled={busy}
          onClick={reocr}
        >
          <i className="fas fa-eye" /> Re-OCR
        </button>
        <button
          type="button"
          className={`${styles.buttonGhost} ${styles.small}`}
          onClick={() => setReocrTarget(null)}
        >
          Cancel
        </button>
      </div>
    </div>
  );

  const visibleTags = (vocab?.tags ?? []).filter(
    (t) =>
      form.tagIds.includes(t.id) ||
      (t.status === "approved" && (showAllTags || t.documentCount > 0)),
  );

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <Link href="/documents" className={styles.buttonGhost}>
            <i className="fas fa-arrow-left" /> Documents
          </Link>
          <h1>
            {doc.title} <PrivateBadge visibility={doc.visibility} />
          </h1>
          <div className={styles.muted}>
            {[
              doc.documentType?.name,
              doc.correspondent?.name,
              formatDate(doc.documentDate),
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
        </div>
        <div className={styles.headerActions}>
          <a
            href={`${doc.fileUrl}?download=1`}
            className={styles.button}
            download
          >
            <i className="fas fa-download" /> Download
          </a>
          <a
            href={doc.fileUrl}
            target="_blank"
            rel="noreferrer"
            className={styles.button}
          >
            <i className="fas fa-external-link-alt" /> Open
          </a>
          <Link
            href={`/?document=${encodeURIComponent(`document://${doc.id}`)}`}
            className={styles.button}
            title="Ask questions about this document"
          >
            <i className="fas fa-comments" /> Chat
          </Link>
          <button
            type="button"
            className={styles.button}
            disabled={busy}
            onClick={() => reprocess("metadata")}
            title="Re-run auto-tagging using the existing text. Confirmed fields are kept."
          >
            <i className="fas fa-magic" /> Re-tag
          </button>
          <button
            type="button"
            className={styles.button}
            disabled={busy}
            onClick={() => reprocess("ocr")}
            title="Re-OCR every page with the vision model, then re-tag"
          >
            <i className="fas fa-eye" /> Re-OCR
          </button>
          {isImage && (
            <button
              type="button"
              className={styles.button}
              disabled={busy}
              onClick={straightenOpen ? closeStraighten : openStraighten}
              title="Crop to the page and correct the camera angle and curl. The original photo is kept."
            >
              <i className="fas fa-crop-alt" />{" "}
              {doc.pagesStraightened ? "Straightened" : "Straighten"}
            </button>
          )}
          <button
            type="button"
            className={styles.buttonDanger}
            onClick={remove}
          >
            <i className="fas fa-trash" />
          </button>
        </div>
      </div>

      {busy && (
        <div className={styles.banner}>
          <i className="fas fa-spinner fa-spin" />
          <span>
            {doc.status === "pending" ? "Waiting in queue…" : "Processing…"}
            {doc.statusMessage ? ` ${doc.statusMessage}` : ""}
          </span>
          {doc.job?.progress != null && (
            <div className={styles.progress}>
              <div style={{ width: `${doc.job.progress}%` }} />
            </div>
          )}
        </div>
      )}
      {doc.status === "error" && (
        <div className={`${styles.banner} ${styles.bannerError}`}>
          <i className="fas fa-exclamation-triangle" />
          <span>
            Processing failed:{" "}
            {doc.statusMessage || doc.job?.lastError || "unknown error"}
          </span>
          <button
            type="button"
            className={`${styles.button} ${styles.small}`}
            onClick={() => reprocess("full")}
          >
            Retry
          </button>
        </div>
      )}
      {doc.status === "ready" && doc.statusMessage && (
        <div className={`${styles.banner} ${styles.bannerWarn}`}>
          <i className="fas fa-info-circle" /> {doc.statusMessage}
        </div>
      )}
      {straightenOpen && (
        <div className={styles.reocrForm}>
          <span>
            {doc.pagesStraightened
              ? "The page image is straightened from the photo. "
              : ""}
            Straightening crops to the page and corrects the camera angle and
            gentle curl. Preview and OCR use the straightened page; the original
            photo is always kept.
          </span>
          <div className={styles.straightenCompare}>
            <figure>
              {/* biome-ignore lint/performance/noImgElement: authenticated API image */}
              <img src={doc.fileUrl} alt="Document as taken" />
              <figcaption>As taken</figcaption>
            </figure>
            <figure>
              {straightenPreview?.url ? (
                // biome-ignore lint/performance/noImgElement: blob preview
                <img src={straightenPreview.url} alt="Straightened page" />
              ) : (
                <div className={styles.straightenPlaceholder}>
                  {straightenPreview?.error ?? (
                    <>
                      <i className="fas fa-spinner fa-spin" /> Finding the page…
                    </>
                  )}
                </div>
              )}
              <figcaption>Straightened</figcaption>
            </figure>
          </div>
          <div className={styles.inlineForm}>
            {straightenPreview?.url && (
              <button
                type="button"
                className={`${styles.buttonPrimary} ${styles.small}`}
                disabled={busy}
                onClick={() => chooseStraighten(true)}
              >
                <i className="fas fa-check" /> Use straightened
              </button>
            )}
            {(doc.pagesStraightened || doc.straighten !== false) && (
              <button
                type="button"
                className={`${styles.button} ${styles.small}`}
                disabled={busy}
                onClick={() => chooseStraighten(false)}
                title={
                  doc.pagesStraightened
                    ? "Go back to the photo as taken"
                    : "Never straighten this photo automatically"
                }
              >
                Use photo as taken
              </button>
            )}
            <button
              type="button"
              className={`${styles.buttonGhost} ${styles.small}`}
              onClick={closeStraighten}
            >
              Close
            </button>
          </div>
        </div>
      )}
      {doc.duplicateOf && (
        <div className={`${styles.banner} ${styles.bannerWarn}`}>
          <i className="fas fa-clone" />
          <span>
            This looks like another copy of{" "}
            <Link href={`/documents/${doc.duplicateOf.id}`}>
              {doc.duplicateOf.title}
            </Link>
            .
          </span>
          <button
            type="button"
            className={`${styles.button} ${styles.small}`}
            onClick={notDuplicate}
          >
            Not a duplicate
          </button>
          <button
            type="button"
            className={`${styles.buttonDanger} ${styles.small}`}
            onClick={remove}
          >
            Delete this copy
          </button>
        </div>
      )}
      {doc.duplicates?.length > 0 && (
        <div className={styles.banner}>
          <i className="fas fa-clone" />
          <span>
            Possible {doc.duplicates.length === 1 ? "copy" : "copies"}:{" "}
            {doc.duplicates.map((d, i) => (
              <span key={d.id}>
                {i > 0 && ", "}
                <Link href={`/documents/${d.id}`}>{d.title}</Link>
              </span>
            ))}
          </span>
        </div>
      )}
      <SupersededBanner documentId={doc.id} />
      {doc.status === "ready" && doc.needsReview && (
        <div className={`${styles.banner} ${styles.bannerWarn}`}>
          <i className="fas fa-clipboard-check" />
          <span>
            Fields marked <b>AI</b> were filled in automatically. Check them,
            then confirm.
          </span>
          <button
            type="button"
            className={`${styles.buttonPrimary} ${styles.small}`}
            disabled={saving}
            onClick={() => save(true)}
          >
            <i className="fas fa-check" />{" "}
            {dirty ? "Save & confirm" : "Looks right"}
          </button>
        </div>
      )}
      {error && (
        <div className={`${styles.banner} ${styles.bannerError}`}>{error}</div>
      )}
      {notice && (
        <div className={styles.banner}>
          <i className={`fas fa-check ${styles.ok}`} /> {notice}
        </div>
      )}

      <div className={styles.detail}>
        <div>
          <div className={styles.tabs}>
            {(isPdf || isImage) && (
              <button
                type="button"
                className={`${styles.tab} ${viewMode === "original" ? styles.tabActive : ""}`}
                onClick={() => setViewMode("original")}
              >
                Original
              </button>
            )}
            {hasPageImages && (
              <button
                type="button"
                className={`${styles.tab} ${viewMode === "pages" ? styles.tabActive : ""}`}
                onClick={() => setViewMode("pages")}
              >
                Page images
              </button>
            )}
            <button
              type="button"
              className={`${styles.tab} ${viewMode === "text" ? styles.tabActive : ""}`}
              onClick={() => setViewMode("text")}
            >
              Text
            </button>
            {viewMode !== "text" && (
              <span className={styles.viewerActions}>
                {viewMode === "original" && isPdf && (
                  <a
                    className={styles.tab}
                    href={doc.fileUrl}
                    target="_blank"
                    rel="noopener"
                    title="Open in a new tab"
                  >
                    <i className="fas fa-external-link-alt" />
                    <span className={styles.viewerActionLabel}> Open</span>
                  </a>
                )}
                <button
                  type="button"
                  className={styles.tab}
                  onClick={openFullScreen}
                  title="Full screen"
                >
                  <i className="fas fa-expand" />
                  <span className={styles.viewerActionLabel}> Full screen</span>
                </button>
              </span>
            )}
          </div>

          {viewMode === "original" && (
            <div
              ref={viewerRef}
              className={`${styles.viewer} ${fullScreen ? styles.viewerFullScreen : ""}`}
            >
              {fullScreen && (
                <button
                  type="button"
                  className={styles.fullScreenClose}
                  onClick={closeFullScreen}
                  aria-label="Close full screen"
                >
                  <i className="fas fa-times" />
                </button>
              )}
              {isPdf ? (
                <iframe src={doc.fileUrl} title={doc.title} />
              ) : (
                // biome-ignore lint/performance/noImgElement: authenticated API image
                <img src={doc.fileUrl} alt={doc.title} />
              )}
            </div>
          )}
          {viewMode === "pages" && (
            <div
              ref={viewerRef}
              className={`${styles.viewer} ${styles.pageImages} ${fullScreen ? styles.viewerFullScreen : ""}`}
            >
              {fullScreen && (
                <button
                  type="button"
                  className={styles.fullScreenClose}
                  onClick={closeFullScreen}
                  aria-label="Close full screen"
                >
                  <i className="fas fa-times" />
                </button>
              )}
              {doc.pages
                .filter((p) => p.imageUrl)
                .map((p) => (
                  // biome-ignore lint/performance/noImgElement: authenticated API image
                  <img
                    key={p.pageNumber}
                    id={pageAnchorId(p.pageNumber)}
                    src={p.imageUrl!}
                    alt={`Page ${p.pageNumber}`}
                    loading="lazy"
                  />
                ))}
            </div>
          )}
          {viewMode === "text" && doc.mimeType.startsWith("audio/") && (
            // Voice note: play the recording above its transcript
            // biome-ignore lint/a11y/useMediaCaption: the transcript is shown below
            <audio
              controls
              preload="none"
              src={doc.fileUrl}
              style={{ width: "100%", maxWidth: 480, margin: "0.5rem 0" }}
            />
          )}
          {viewMode === "text" && (
            <PageTextView
              pages={doc.pages}
              focusPage={focus.page}
              query={focus.q}
              openPage={typeof reocrTarget === "number" ? reocrTarget : null}
              header={
                <>
                  {canReocr && doc.pages.length > 1 && (
                    <div className={styles.reocrBar}>
                      <button
                        type="button"
                        className={`${styles.button} ${styles.small}`}
                        disabled={busy}
                        onClick={() => setReocrTarget("all")}
                      >
                        <i className="fas fa-eye" /> Re-OCR all pages
                      </button>
                    </div>
                  )}
                  {reocrTarget === "all" && reocrForm}
                </>
              }
              pageActions={(p) =>
                canReocr ? (
                  <button
                    type="button"
                    className={styles.chipButton}
                    disabled={busy}
                    onClick={(e) => {
                      e.preventDefault();
                      setReocrTarget(p.pageNumber);
                    }}
                  >
                    <i className="fas fa-redo" /> Re-OCR this page
                  </button>
                ) : null
              }
              pageExtra={(p) =>
                reocrTarget === p.pageNumber ? reocrForm : null
              }
            />
          )}
        </div>

        <div>
          <div className={styles.panel}>
            <h2>
              Details
              <button
                type="button"
                className={`${styles.buttonPrimary} ${styles.small}`}
                disabled={!dirty || saving}
                onClick={() => save(false)}
              >
                {saving ? "Saving…" : "Save"}
              </button>
            </h2>

            <div className={styles.field}>
              <label htmlFor="doc-title">Title {suggested("title")}</label>
              <input
                id="doc-title"
                className={styles.input}
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
              />
            </div>

            <div className={styles.fieldRow}>
              <div className={styles.field}>
                <label htmlFor="doc-type">
                  Type {suggested("documentType")}
                </label>
                <input
                  id="doc-type"
                  className={styles.input}
                  list="doc-types"
                  value={form.documentType}
                  onChange={(e) =>
                    setForm({ ...form, documentType: e.target.value })
                  }
                />
                <datalist id="doc-types">
                  {vocab?.types.map((t) => (
                    <option key={t.id} value={t.name} />
                  ))}
                </datalist>
              </div>
              <div className={styles.field}>
                <label htmlFor="doc-date">
                  Document date {suggested("documentDate")}
                  {doc.dateConfidence &&
                    doc.dateConfidence !== "high" &&
                    fs.documentDate !== "confirmed" && (
                      <span>({doc.dateConfidence} confidence)</span>
                    )}
                </label>
                <input
                  id="doc-date"
                  type="date"
                  className={styles.input}
                  value={form.documentDate}
                  onChange={(e) =>
                    setForm({ ...form, documentDate: e.target.value })
                  }
                />
              </div>
            </div>

            <div className={styles.field}>
              <label htmlFor="doc-from">
                From {suggested("correspondent")}
              </label>
              <input
                id="doc-from"
                className={styles.input}
                list="doc-correspondents"
                value={form.correspondent}
                onChange={(e) =>
                  setForm({ ...form, correspondent: e.target.value })
                }
              />
              <datalist id="doc-correspondents">
                {vocab?.correspondents.map((c) => (
                  <option key={c.id} value={c.name} />
                ))}
              </datalist>
            </div>

            <div className={styles.field}>
              <span className={styles.fieldLabel}>
                For {suggested("people")}
              </span>
              <div className={styles.tagPicker}>
                {(vocab?.people ?? []).map((p) => {
                  const on = form.personIds.includes(p.id);
                  return (
                    <button
                      type="button"
                      key={p.id}
                      className={`${styles.tagOption} ${on ? styles.tagOptionOn : ""}`}
                      onClick={() =>
                        setForm({
                          ...form,
                          personIds: on
                            ? form.personIds.filter((x) => x !== p.id)
                            : [...form.personIds, p.id],
                        })
                      }
                    >
                      <i className="fas fa-user" /> {p.name}
                    </button>
                  );
                })}
                {vocab && vocab.people.length === 0 && (
                  <span className={styles.muted}>
                    No household members yet.{" "}
                    <Link href="/documents/manage">Add people</Link>
                  </span>
                )}
              </div>
            </div>

            <div className={styles.field}>
              <span className={styles.fieldLabel}>
                Tags {suggested("tags")}
                <button
                  type="button"
                  className={styles.chipButton}
                  onClick={() => setShowAllTags((v) => !v)}
                >
                  ({showAllTags ? "show used tags" : "show all tags"})
                </button>
              </span>
              <div className={styles.tagPicker}>
                {visibleTags.map((t) => {
                  const on = form.tagIds.includes(t.id);
                  return (
                    <button
                      type="button"
                      key={t.id}
                      className={`${styles.tagOption} ${on ? styles.tagOptionOn : ""}`}
                      title={
                        t.status === "pending"
                          ? "New tag suggested by AI (pending approval)"
                          : (t.description ?? undefined)
                      }
                      onClick={() =>
                        setForm({
                          ...form,
                          tagIds: on
                            ? form.tagIds.filter((x) => x !== t.id)
                            : [...form.tagIds, t.id],
                        })
                      }
                    >
                      {t.name}
                      {t.status === "pending" && (
                        <span className={styles.suggestedDot}>new</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className={styles.field}>
              <label htmlFor="doc-summary">
                Summary {suggested("summary")}
              </label>
              <textarea
                id="doc-summary"
                className={styles.textarea}
                value={form.summary}
                onChange={(e) => setForm({ ...form, summary: e.target.value })}
              />
            </div>

            <div className={styles.field}>
              <label htmlFor="doc-notes">Notes</label>
              <textarea
                id="doc-notes"
                className={styles.textarea}
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
              />
            </div>
          </div>

          <DocumentMoneyPanel doc={doc} onChange={() => load()} />
          <DocumentRelations documentId={doc.id} />

          <div className={styles.panel}>
            <h2>File</h2>
            <dl className={styles.meta}>
              {custom.map(([key, value]) => (
                <div key={key} style={{ display: "contents" }}>
                  <dt>{CUSTOM_LABELS[key]}</dt>
                  <dd>
                    {key.endsWith("Date")
                      ? formatDate(String(value))
                      : String(value)}
                  </dd>
                </div>
              ))}
              <dt>Filename</dt>
              <dd>{doc.originalFilename}</dd>
              <dt>Size</dt>
              <dd>
                {formatBytes(doc.sizeBytes)}
                {doc.pageCount
                  ? ` · ${doc.pageCount} page${doc.pageCount === 1 ? "" : "s"}`
                  : ""}
              </dd>
              <dt>Source</dt>
              <dd>
                {doc.source}
                {doc.uploadedBy?.name ? ` by ${doc.uploadedBy.name}` : ""}
                {paperless?.id ? ` (Paperless #${paperless.id})` : ""}
              </dd>
              {doc.capturedAt && (
                <>
                  <dt>Scanned</dt>
                  <dd>{new Date(doc.capturedAt).toLocaleString()}</dd>
                </>
              )}
              <dt>Added</dt>
              <dd>{new Date(doc.importedAt).toLocaleString()}</dd>
              {doc.processedAt && (
                <>
                  <dt>Processed</dt>
                  <dd>{new Date(doc.processedAt).toLocaleString()}</dd>
                </>
              )}
              {doc.ocrMethod && (
                <>
                  <dt>Text from</dt>
                  <dd>
                    {doc.ocrMethod}
                    {doc.ocrModel ? ` (${doc.ocrModel})` : ""}
                  </dd>
                </>
              )}
              {doc.language && (
                <>
                  <dt>Language</dt>
                  <dd>{doc.language}</dd>
                </>
              )}
              {doc.asn != null && (
                <>
                  <dt>ASN</dt>
                  <dd>{doc.asn}</dd>
                </>
              )}
            </dl>
          </div>

          <div className={styles.panel}>
            <h2>Who can see it</h2>
            <PrivacyPanel
              documentId={doc.id}
              visibility={doc.visibility ?? "household"}
              canChange={Boolean(doc.canChangeVisibility)}
              ownerName={doc.owner?.name ?? null}
              onChanged={() => load()}
            />
          </div>

          <div className={styles.panel}>
            <h2>History</h2>
            <DocumentHistory
              documentId={doc.id}
              refreshKey={`${doc.visibility}|${doc.processedAt}|${doc.needsReview}|${doc.title}`}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
