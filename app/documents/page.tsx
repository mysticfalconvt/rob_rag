"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CollectionsBar, {
  type DocumentCollectionItem,
} from "@/components/documents/CollectionsBar";
import DuplicatesView from "@/components/documents/DuplicatesView";
import {
  ActiveFilterChips,
  type ActiveFilters,
  SmartFilterButton,
} from "@/components/documents/SmartFilter";
import TextPreview from "@/components/documents/TextPreview";
import {
  fetchJson,
  formatDate,
  isBusy,
  type LibraryDocument,
  type Vocabulary,
} from "@/components/documents/types";
import UpcomingPanel from "@/components/documents/UpcomingPanel";
import UploadPanel from "@/components/documents/UploadPanel";
import ZipDownloadButton from "@/components/documents/ZipDownloadButton";
import { InstallShareHint } from "@/components/InstallAppButton";
import {
  type CollectionFilter,
  filterToSearchParams,
  isEmptyFilter,
} from "@/lib/documents/collections";
import type { NlFilterResult } from "@/lib/documents/nlFilter";
import styles from "./documents.module.css";

type View = "all" | "review" | "duplicates";

interface ListResponse {
  total: number;
  page: number;
  limit: number;
  documents: LibraryDocument[];
}

const PAGE_SIZE = 48;

function DocumentCard({ doc }: { doc: LibraryDocument }) {
  return (
    <Link href={`/documents/${doc.id}`} className={styles.card}>
      <div className={styles.thumb}>
        {doc.thumbnailUrl ? (
          // biome-ignore lint/performance/noImgElement: authenticated API image
          <img src={doc.thumbnailUrl} alt="" loading="lazy" />
        ) : doc.excerpt ? (
          <TextPreview
            title={doc.title}
            excerpt={doc.excerpt}
            mimeType={doc.mimeType}
            filename={doc.originalFilename}
          />
        ) : (
          <i
            className={`fas ${doc.mimeType.startsWith("image/") ? "fa-file-image" : "fa-file-alt"}`}
          />
        )}
        {isBusy(doc.status) && (
          <div className={styles.thumbStatus}>
            <i className="fas fa-spinner fa-spin" />{" "}
            {doc.status === "pending" ? "Queued" : "Processing"}
          </div>
        )}
        {doc.status === "error" && (
          <div className={styles.thumbStatus}>
            <i className="fas fa-exclamation-triangle" /> Failed
          </div>
        )}
      </div>
      <div className={styles.cardBody}>
        <div className={styles.cardTitle}>
          {doc.visibility === "private" && (
            <i className="fas fa-lock" title="Private: only you can see it" />
          )}{" "}
          {doc.title}
        </div>
        <div className={styles.muted}>
          {[doc.correspondent?.name, formatDate(doc.documentDate)]
            .filter(Boolean)
            .join(" · ")}
        </div>
        <div className={styles.chips}>
          {doc.documentType && (
            <span className={`${styles.chip} ${styles.chipType}`}>
              {doc.documentType.name}
            </span>
          )}
          {doc.people.map((p) => (
            <span key={p.id} className={styles.chip}>
              <i className="fas fa-user" /> {p.name}
            </span>
          ))}
          {doc.tags.slice(0, 3).map((t) => (
            <span key={t.id} className={styles.chip}>
              {t.name}
            </span>
          ))}
          {doc.needsReview && doc.status === "ready" && (
            <span className={styles.badge}>review</span>
          )}
        </div>
      </div>
    </Link>
  );
}

function ReviewItem({
  doc,
  onDone,
}: {
  doc: LibraryDocument;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      await fetchJson(`/api/library/documents/${doc.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reviewed: true }),
      });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
      setBusy(false);
    }
  };

  return (
    <div className={styles.reviewItem}>
      <Link href={`/documents/${doc.id}`} className={styles.thumb}>
        {doc.thumbnailUrl ? (
          // biome-ignore lint/performance/noImgElement: authenticated API image
          <img src={doc.thumbnailUrl} alt="" loading="lazy" />
        ) : doc.excerpt ? (
          <TextPreview
            title={doc.title}
            excerpt={doc.excerpt}
            mimeType={doc.mimeType}
            filename={doc.originalFilename}
          />
        ) : (
          <i className="fas fa-file-alt" />
        )}
      </Link>
      <div>
        <Link href={`/documents/${doc.id}`} className={styles.cardTitle}>
          {doc.visibility === "private" && (
            <i className="fas fa-lock" title="Private" />
          )}{" "}
          {doc.title}
        </Link>
        {doc.summary && <div className={styles.muted}>{doc.summary}</div>}
        <dl className={styles.reviewFields}>
          <dt>Type</dt>
          <dd>{doc.documentType?.name ?? "—"}</dd>
          <dt>From</dt>
          <dd>{doc.correspondent?.name ?? "—"}</dd>
          <dt>For</dt>
          <dd>{doc.people.map((p) => p.name).join(", ") || "—"}</dd>
          <dt>Date</dt>
          <dd>
            {formatDate(doc.documentDate) || "—"}
            {doc.dateConfidence && doc.dateConfidence !== "high" && (
              <span className={styles.muted}> ({doc.dateConfidence})</span>
            )}
          </dd>
          <dt>Tags</dt>
          <dd>
            <div className={styles.chips}>
              {doc.tags.length
                ? doc.tags.map((t) => (
                    <span
                      key={t.id}
                      className={`${styles.chip} ${t.status === "pending" ? styles.chipSuggested : ""}`}
                      title={
                        t.status === "pending" ? "New tag (pending)" : undefined
                      }
                    >
                      {t.name}
                    </span>
                  ))
                : "—"}
            </div>
          </dd>
        </dl>
        <div className={styles.inlineForm}>
          <button
            type="button"
            className={`${styles.buttonPrimary} ${styles.small}`}
            onClick={accept}
            disabled={busy}
          >
            <i className="fas fa-check" /> Looks right
          </button>
          <Link
            href={`/documents/${doc.id}`}
            className={`${styles.button} ${styles.small}`}
          >
            <i className="fas fa-pen" /> Edit
          </Link>
          {error && <span className={styles.error}>{error}</span>}
        </div>
      </div>
    </div>
  );
}

export default function DocumentsPage() {
  const [view, setView] = useState<View>("all");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [type, setType] = useState("");
  const [correspondent, setCorrespondent] = useState("");
  const [person, setPerson] = useState("");
  const [mine, setMine] = useState(false);
  const [hideSuperseded, setHideSuperseded] = useState(false);
  const [me, setMe] = useState<{ person: { name: string } | null } | null>(
    null,
  );
  const [tag, setTag] = useState("");
  // Document date range (set by the smart filter or ?from=&to=)
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [smartNote, setSmartNote] = useState<string | null>(null);
  const [collection, setCollection] = useState<Pick<
    DocumentCollectionItem,
    "id" | "name" | "filter"
  > | null>(null);
  const [sort, setSort] = useState("date");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ListResponse | null>(null);
  const [reviewCount, setReviewCount] = useState(0);
  const [duplicateCount, setDuplicateCount] = useState(0);
  const [vocab, setVocab] = useState<Vocabulary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Allow deep links like /documents?correspondent=<id>
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (p.get("type")) setType(p.get("type") as string);
    if (p.get("correspondent"))
      setCorrespondent(p.get("correspondent") as string);
    if (p.get("person")) setPerson(p.get("person") as string);
    if (p.get("tag")) setTag(p.get("tag") as string);
    if (p.get("q")) setQ(p.get("q") as string);
    if (p.get("from")) setFrom(p.get("from") as string);
    if (p.get("to")) setTo(p.get("to") as string);
    if (p.get("collection")) {
      setCollection({
        id: p.get("collection") as string,
        name: "Collection",
        filter: {},
      });
    }
    if (p.get("review") === "1") setView("review");
    if (p.get("duplicates") === "1") setView("duplicates");
    if (p.get("mine") === "1") setMine(true);
    if (p.get("hideSuperseded") === "1") setHideSuperseded(true);
    fetchJson<{ person: { name: string } | null }>("/api/me")
      .then(setMe)
      .catch(() => {});
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  // Reset to the first page whenever the filters change
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on filter change
  useEffect(() => {
    setPage(1);
  }, [
    view,
    debouncedQ,
    type,
    correspondent,
    person,
    mine,
    tag,
    from,
    to,
    collection?.id,
    sort,
    hideSuperseded,
  ]);

  // The filters alone (shared by the list, zip export and collections)
  const filterQuery = useMemo(() => {
    const p = new URLSearchParams();
    if (debouncedQ) p.set("q", debouncedQ);
    if (type) p.set("type", type);
    if (correspondent) p.set("correspondent", correspondent);
    if (person) p.set("person", person);
    if (mine) p.set("mine", "1");
    if (tag) p.append("tag", tag);
    if (from) p.set("from", from);
    if (to) p.set("to", to);
    if (collection) p.set("collection", collection.id);
    return p.toString();
  }, [
    debouncedQ,
    type,
    correspondent,
    person,
    mine,
    tag,
    from,
    to,
    collection,
  ]);

  // "Save as collection": the active collection's filter refined by the
  // dropdowns and search
  const currentFilter = useMemo<CollectionFilter>(() => {
    const base = collection?.filter ?? {};
    return {
      ...base,
      ...(debouncedQ ? { q: debouncedQ } : {}),
      ...(type ? { types: [type] } : {}),
      ...(correspondent ? { correspondents: [correspondent] } : {}),
      ...(person ? { people: [person] } : {}),
      ...(tag ? { tags: [...new Set([...(base.tags ?? []), tag])] } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    };
  }, [collection, debouncedQ, type, correspondent, person, tag, from, to]);

  const query = useMemo(() => {
    const p = new URLSearchParams(filterQuery);
    if (view === "review") {
      p.set("review", "1");
      p.set("status", "ready");
    }
    p.set("sort", sort === "title" ? "title" : sort);
    p.set("order", sort === "title" ? "asc" : "desc");
    p.set("page", String(page));
    p.set("limit", String(PAGE_SIZE));
    if (hideSuperseded) p.set("hideSuperseded", "1");
    return p.toString();
  }, [filterQuery, view, sort, page, hideSuperseded]);

  const load = useCallback(async () => {
    try {
      const [list, review, duplicates] = await Promise.all([
        fetchJson<ListResponse>(`/api/library/documents?${query}`),
        fetchJson<ListResponse>(
          `/api/library/documents?review=1&status=ready&limit=1${mine ? "&mine=1" : ""}`,
        ),
        fetchJson<{ count: number }>("/api/library/duplicates?count=1").catch(
          () => ({ count: 0 }),
        ),
      ]);
      setData(list);
      setReviewCount(review.total);
      setDuplicateCount(duplicates.count);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load documents");
    } finally {
      setLoading(false);
    }
  }, [query, mine]);

  const loadVocab = useCallback(() => {
    fetchJson<Vocabulary>("/api/library/vocabulary")
      .then(setVocab)
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    loadVocab();
  }, [loadVocab]);

  // Poll while anything on screen is still being processed
  const anyBusy = data?.documents.some((d) => isBusy(d.status)) ?? false;
  useEffect(() => {
    if (!anyBusy) return;
    const timer = setInterval(() => {
      load();
    }, 4000);
    return () => clearInterval(timer);
  }, [anyBusy, load]);

  // When processing finishes the vocabulary may have grown
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !anyBusy) loadVocab();
    wasBusy.current = anyBusy;
  }, [anyBusy, loadVocab]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  const hasFilters = Boolean(
    q ||
      type ||
      correspondent ||
      person ||
      mine ||
      tag ||
      from ||
      to ||
      collection,
  );

  const activeFilters: ActiveFilters = {
    q,
    type,
    correspondent,
    person,
    tag,
    from,
    to,
  };
  const setActiveFilters = (patch: Partial<ActiveFilters>) => {
    if (patch.q !== undefined) setQ(patch.q);
    if (patch.type !== undefined) setType(patch.type);
    if (patch.correspondent !== undefined) {
      setCorrespondent(patch.correspondent);
    }
    if (patch.person !== undefined) setPerson(patch.person);
    if (patch.tag !== undefined) setTag(patch.tag);
    if (patch.from !== undefined) setFrom(patch.from);
    if (patch.to !== undefined) setTo(patch.to);
  };
  // Smart filter: replace the filters with what was understood
  const applySmart = (r: NlFilterResult) => {
    const f = r.filters;
    setActiveFilters({
      q: f.q ?? "",
      type: f.type ?? "",
      correspondent: f.correspondent ?? "",
      person: f.person ?? "",
      tag: f.tags[0] ?? "",
      from: f.from ?? "",
      to: f.to ?? "",
    });
    const understood = Boolean(
      f.type || f.correspondent || f.person || f.tags.length || f.from || f.to,
    );
    setSmartNote(
      understood
        ? r.method === "fallback"
          ? "✨ Filters (quick match; the model was unavailable):"
          : "✨ Filters:"
        : "✨ No filters recognized; searching the text instead.",
    );
  };
  const noPerson = me !== null && !me.person;

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <h1>Documents</h1>
        <div className={styles.headerActions}>
          <Link href="/documents/bills" className={styles.button}>
            <i className="fas fa-file-invoice-dollar" /> Bills
          </Link>
          <Link href="/documents/tax" className={styles.button}>
            <i className="fas fa-clipboard-list" /> Tax checklist
          </Link>
          <Link href="/documents/manage" className={styles.button}>
            <i className="fas fa-sliders-h" /> Manage
          </Link>
        </div>
      </div>

      <InstallShareHint />
      <UploadPanel onUploaded={() => load()} />

      <UpcomingPanel />

      <div className={styles.tabs}>
        <button
          type="button"
          className={`${styles.tab} ${view === "all" ? styles.tabActive : ""}`}
          onClick={() => setView("all")}
        >
          All documents
          {data && view === "all" && (
            <span className={styles.muted}> ({data.total})</span>
          )}
        </button>
        <button
          type="button"
          className={`${styles.tab} ${view === "review" ? styles.tabActive : ""}`}
          onClick={() => setView("review")}
        >
          Needs review
          {reviewCount > 0 && (
            <span className={styles.badge}>{reviewCount}</span>
          )}
        </button>
        {(duplicateCount > 0 || view === "duplicates") && (
          <button
            type="button"
            className={`${styles.tab} ${view === "duplicates" ? styles.tabActive : ""}`}
            onClick={() => setView("duplicates")}
          >
            Possible duplicates
            {duplicateCount > 0 && (
              <span className={styles.badge}>{duplicateCount}</span>
            )}
          </button>
        )}
      </div>

      <CollectionsBar
        activeId={collection?.id ?? null}
        onSelect={(c) => setCollection(c)}
        currentFilter={currentFilter}
        canSave={Boolean(
          debouncedQ || type || correspondent || person || tag || from || to,
        )}
        refreshKey={data?.total}
      />

      {collection?.filter?.preset === "tax" && (
        <div className={styles.banner}>
          <i className="fas fa-clipboard-list" />
          <span>
            Which forms are still missing compared with last year?{" "}
            <Link
              href={`/documents/tax?year=${collection.filter.year ?? new Date().getFullYear() + (collection.filter.relativeYear ?? -1)}`}
            >
              Open the tax checklist
            </Link>
          </span>
        </div>
      )}

      <div className={styles.filters}>
        <button
          type="button"
          className={`${styles.tagOption} ${mine ? styles.tagOptionOn : ""}`}
          aria-pressed={mine}
          onClick={() => setMine((m) => !m)}
          title={
            noPerson
              ? "Your account isn't linked to a household person yet (an admin can link it under Users or Documents → Manage)"
              : `Documents for ${me?.person?.name ?? "you"}`
          }
        >
          <i className="fas fa-user" /> Mine
        </button>
        <button
          type="button"
          className={`${styles.tagOption} ${hideSuperseded ? styles.tagOptionOn : ""}`}
          aria-pressed={hideSuperseded}
          onClick={() => setHideSuperseded((h) => !h)}
          title="Hide older versions that a renewal or newer document replaces"
        >
          <i className="fas fa-history" /> Hide superseded
        </button>
        <input
          className={`${styles.input} ${styles.search}`}
          placeholder="Search title, text, sender…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <SmartFilterButton query={q} onApply={applySmart} />
        <select
          className={styles.select}
          value={type}
          onChange={(e) => setType(e.target.value)}
        >
          <option value="">All types</option>
          {vocab?.types
            .filter((t) => t.documentCount > 0)
            .map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.documentCount})
              </option>
            ))}
        </select>
        <select
          className={styles.select}
          value={correspondent}
          onChange={(e) => setCorrespondent(e.target.value)}
        >
          <option value="">Anyone (from)</option>
          {vocab?.correspondents
            .filter((c) => c.documentCount > 0)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.documentCount})
              </option>
            ))}
        </select>
        <select
          className={styles.select}
          value={person}
          onChange={(e) => setPerson(e.target.value)}
        >
          <option value="">Anyone (for)</option>
          {vocab?.people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {person && (
          <Link
            href={`/people/${person}`}
            className={styles.buttonGhost}
            title="Their documents on a timeline"
          >
            <i className="fas fa-stream" /> Timeline
          </Link>
        )}
        <select
          className={styles.select}
          value={tag}
          onChange={(e) => setTag(e.target.value)}
        >
          <option value="">All tags</option>
          {vocab?.tags
            .filter((t) => t.documentCount > 0)
            .map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.documentCount})
              </option>
            ))}
        </select>
        <select
          className={styles.select}
          value={sort}
          onChange={(e) => setSort(e.target.value)}
        >
          <option value="date">Newest document date</option>
          <option value="imported">Recently added</option>
          <option value="title">Title A–Z</option>
        </select>
        {hasFilters && (
          <button
            type="button"
            className={styles.buttonGhost}
            onClick={() => {
              setQ("");
              setType("");
              setCorrespondent("");
              setPerson("");
              setMine(false);
              setTag("");
              setFrom("");
              setTo("");
              setSmartNote(null);
              setCollection(null);
            }}
          >
            Clear
          </button>
        )}
        {view === "all" &&
          data &&
          data.total > 0 &&
          !isEmptyFilter(currentFilter) && (
            <Link
              className={styles.button}
              href={`/?document=${encodeURIComponent(`documents?${filterToSearchParams(currentFilter)}`)}`}
              title="Ask questions about just these documents"
            >
              <i className="fas fa-comments"></i> Chat about these ({data.total}
              )
            </Link>
          )}
        {view === "all" && data && data.total > 0 && (
          <ZipDownloadButton
            url={`/api/library/documents/export?${filterQuery}`}
            filename={`${collection?.name ?? "Documents"} ${new Date().toISOString().slice(0, 10)}.zip`}
            label={`Download zip (${data.total})`}
          />
        )}
      </div>

      <ActiveFilterChips
        filters={activeFilters}
        vocab={vocab}
        onChange={setActiveFilters}
        note={smartNote}
      />

      {error && (
        <div className={`${styles.banner} ${styles.bannerError}`}>{error}</div>
      )}

      {view === "duplicates" ? (
        <DuplicatesView onChanged={load} />
      ) : loading && !data ? (
        <div className={styles.empty}>
          <i className="fas fa-spinner fa-spin" /> Loading…
        </div>
      ) : data && data.documents.length === 0 ? (
        <div className={styles.empty}>
          {mine && noPerson
            ? "Your account isn't linked to a household person yet, so nothing is marked as yours. An admin can link it under Users or Documents → Manage."
            : view === "review"
              ? mine
                ? "Nothing of yours to review. Nice."
                : "Nothing to review. Nice."
              : hasFilters
                ? "No documents match these filters."
                : "No documents yet. Upload something or take a photo to get started."}
        </div>
      ) : view === "review" ? (
        <div>
          {data?.documents.map((d) => (
            <ReviewItem key={d.id} doc={d} onDone={load} />
          ))}
        </div>
      ) : (
        <div className={styles.grid}>
          {data?.documents.map((d) => (
            <DocumentCard key={d.id} doc={d} />
          ))}
        </div>
      )}

      {view !== "duplicates" && data && totalPages > 1 && (
        <div className={styles.pager}>
          <button
            type="button"
            className={styles.button}
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
          >
            <i className="fas fa-chevron-left" /> Prev
          </button>
          <span className={styles.muted}>
            Page {page} of {totalPages}
          </span>
          <button
            type="button"
            className={styles.button}
            disabled={page >= totalPages}
            onClick={() => setPage((p) => p + 1)}
          >
            Next <i className="fas fa-chevron-right" />
          </button>
        </div>
      )}
    </div>
  );
}
