"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import BookSuggestions from "@/components/books/BookSuggestions";
import ReadingStats from "@/components/books/ReadingStats";
import YearCardDialog from "@/components/books/YearCardDialog";
import { fetchJson, formatDate } from "@/components/documents/types";
import { useAuth } from "@/hooks/useAuth";
import docStyles from "../documents/documents.module.css";
import styles from "./books.module.css";

interface Book {
  id: string;
  goodreadsBookId: string | null;
  title: string;
  author: string;
  additionalAuthors: string | null;
  userRating: number | null;
  averageRating: number | null;
  dateRead: string | null;
  /** dateRead is the day the daily sync saw it move to "read" */
  dateReadInferred: boolean;
  dateAdded: string | null;
  readDates: string[];
  readCount: number;
  shelves: string[];
  reviewText: string | null;
  pages: number | null;
  yearPublished: number | null;
  imageUrl: string | null;
  user: { id: string; name: string };
}

interface BooksResponse {
  total: number;
  page: number;
  limit: number;
  books: Book[];
  facets: {
    users: { id: string; name: string; count: number }[];
    shelves: { name: string; count: number }[];
    years: { year: number; count: number }[];
  };
}

const PAGE_SIZE = 48;

const SHELF_LABELS: Record<string, string> = {
  read: "Read",
  "currently-reading": "Reading",
  "to-read": "Want to read",
  "did-not-finish": "Did not finish",
};
const shelfLabel = (s: string) =>
  SHELF_LABELS[s] ??
  s.replace(/-/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const MAIN_SHELVES = ["read", "currently-reading", "to-read", "did-not-finish"];

/** Stable color per title for placeholder covers. */
function coverColor(title: string): string {
  let h = 0;
  for (let i = 0; i < title.length; i++)
    h = (h * 31 + title.charCodeAt(i)) % 360;
  return `linear-gradient(160deg, hsl(${h} 45% 42%), hsl(${(h + 40) % 360} 50% 28%))`;
}

function Stars({ rating }: { rating: number | null }) {
  if (!rating) return null;
  return (
    <span className={styles.stars} title={`${rating} of 5 stars`}>
      {"★".repeat(rating)}
      <span className={styles.starsEmpty}>{"★".repeat(5 - rating)}</span>
    </span>
  );
}

function Cover({ book }: { book: Book }) {
  const [failed, setFailed] = useState(false);
  const exclusive = book.shelves.find(
    (s) => s !== "read" && MAIN_SHELVES.includes(s),
  );
  return (
    <div
      className={styles.cover}
      style={{ background: coverColor(book.title) }}
    >
      <span className={styles.placeholderTitle}>{book.title}</span>
      {book.imageUrl && !failed && (
        // biome-ignore lint/performance/noImgElement: external Goodreads cover
        <img
          src={book.imageUrl}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      )}
      {exclusive && (
        <span className={styles.shelfBadge}>{shelfLabel(exclusive)}</span>
      )}
    </div>
  );
}

function BookDialog({ book, onClose }: { book: Book; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const latest = book.dateRead ? new Date(book.dateRead).getTime() : null;
  const reads = book.readDates.length
    ? book.readDates
        .map((d) =>
          book.dateReadInferred && new Date(d).getTime() === latest
            ? `~${formatDate(d)}`
            : formatDate(d),
        )
        .join(", ")
    : book.dateRead
      ? `${book.dateReadInferred ? "~" : ""}${formatDate(book.dateRead)}`
      : null;

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: backdrop click closes; Escape handled above
    <div className={styles.backdrop} onClick={onClose}>
      <div
        className={styles.dialog}
        role="dialog"
        aria-label={book.title}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === "Escape" && onClose()}
      >
        <Cover book={book} />
        <div>
          <h2>{book.title}</h2>
          <div className={docStyles.muted}>
            by {book.author}
            {book.additionalAuthors ? `, ${book.additionalAuthors}` : ""}
          </div>
          <div style={{ margin: "0.5rem 0" }}>
            <Stars rating={book.userRating} />{" "}
            {book.averageRating ? (
              <span className={docStyles.muted}>
                (avg {book.averageRating.toFixed(2)})
              </span>
            ) : null}
          </div>
          <dl className={docStyles.meta}>
            <dt>Reader</dt>
            <dd>{book.user.name}</dd>
            {reads && (
              <>
                <dt>{book.readDates.length > 1 ? "Read on" : "Read"}</dt>
                <dd>
                  {reads}
                  {book.readCount > 1 ? ` (${book.readCount} times)` : ""}
                  {book.dateReadInferred && (
                    <div className={docStyles.muted}>
                      ~ the day the daily sync saw it move to Read
                    </div>
                  )}
                </dd>
              </>
            )}
            {book.dateAdded && (
              <>
                <dt>Added</dt>
                <dd>{formatDate(book.dateAdded)}</dd>
              </>
            )}
            {book.shelves.length > 0 && (
              <>
                <dt>Shelves</dt>
                <dd>{book.shelves.map(shelfLabel).join(", ")}</dd>
              </>
            )}
            {(book.pages || book.yearPublished) && (
              <>
                <dt>Book</dt>
                <dd>
                  {[
                    book.pages ? `${book.pages} pages` : null,
                    book.yearPublished
                      ? `published ${book.yearPublished}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                </dd>
              </>
            )}
          </dl>
          {book.reviewText && (
            <div className={styles.review}>{book.reviewText}</div>
          )}
          <div className={docStyles.inlineForm} style={{ marginTop: "1rem" }}>
            {book.goodreadsBookId && (
              <a
                className={docStyles.button}
                href={`https://www.goodreads.com/book/show/${book.goodreadsBookId}`}
                target="_blank"
                rel="noreferrer"
              >
                <i className="fas fa-external-link-alt" /> Goodreads
              </a>
            )}
            <button
              type="button"
              className={docStyles.buttonGhost}
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface MeResponse {
  goodreadsUser: { id: string; name: string } | null;
}

export default function BooksPage() {
  const { isAdmin } = useAuth();
  const [user, setUser] = useState("");
  /** The signed-in person's own Goodreads profile, when linked */
  const [myReaderId, setMyReaderId] = useState<string | null>(null);
  /** Initial reader chosen (from ?user= or the signed-in person) */
  const [ready, setReady] = useState(false);
  const [view, setView] = useState<"books" | "stats" | "next">("books");
  const [shelf, setShelf] = useState("read");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [minRating, setMinRating] = useState("");
  const [year, setYear] = useState("");
  const [sort, setSort] = useState("read");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<BooksResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Book | null>(null);
  const [yearCardOpen, setYearCardOpen] = useState(false);

  // Open on the signed-in person's own shelves; ?user= (or "all"), ?view=stats
  // and ?book=<id> (chat citations) override
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get("user");
    if (params.get("view") === "stats") setView("stats");
    if (params.get("view") === "next") setView("next");
    const bookId = params.get("book");
    if (bookId) {
      fetchJson<BooksResponse>(
        `/api/books?id=${encodeURIComponent(bookId)}&limit=1`,
      )
        .then((r) => r.books[0] && setSelected(r.books[0]))
        .catch(() => {});
    }
    fetchJson<MeResponse>("/api/me")
      .then((me) => {
        const mine = me.goodreadsUser?.id ?? null;
        setMyReaderId(mine);
        if (fromUrl === null && mine) setUser(mine);
      })
      .catch(() => {})
      .finally(() => {
        if (fromUrl && fromUrl !== "all") setUser(fromUrl);
        setReady(true);
      });
  }, []);

  const chooseUser = (id: string) => {
    setUser(id);
    const params = new URLSearchParams(window.location.search);
    params.delete("book");
    // "Everyone" is saved explicitly so it isn't replaced by "me" on reload
    params.set("user", id || "all");
    if (view !== "books") params.set("view", view);
    else params.delete("view");
    window.history.replaceState(null, "", `/books?${params.toString()}`);
  };

  const chooseView = (next: "books" | "stats" | "next") => {
    setView(next);
    const params = new URLSearchParams(window.location.search);
    if (next !== "books") params.set("view", next);
    else params.delete("view");
    const qs = params.toString();
    window.history.replaceState(null, "", qs ? `/books?${qs}` : "/books");
  };

  const openBook = useCallback((id: string) => {
    fetchJson<BooksResponse>(`/api/books?id=${encodeURIComponent(id)}&limit=1`)
      .then((r) => r.books[0] && setSelected(r.books[0]))
      .catch(() => {});
  }, []);

  const closeBook = useCallback(() => {
    setSelected(null);
    const params = new URLSearchParams(window.location.search);
    if (params.has("book")) {
      params.delete("book");
      const qs = params.toString();
      window.history.replaceState(null, "", qs ? `/books?${qs}` : "/books");
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on filter change
  useEffect(() => {
    setPage(1);
  }, [user, shelf, debouncedQ, minRating, year, sort]);

  const query = useMemo(() => {
    const p = new URLSearchParams();
    if (user) p.set("user", user);
    if (shelf) p.set("shelf", shelf);
    if (debouncedQ) p.set("q", debouncedQ);
    if (minRating) p.set("minRating", minRating);
    if (year) p.set("year", year);
    p.set("sort", sort);
    p.set("order", sort === "title" ? "asc" : "desc");
    p.set("page", String(page));
    p.set("limit", String(PAGE_SIZE));
    return p.toString();
  }, [user, shelf, debouncedQ, minRating, year, sort, page]);

  const load = useCallback(async () => {
    if (!ready) return;
    try {
      setData(await fetchJson<BooksResponse>(`/api/books?${query}`));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load books");
    }
  }, [query, ready]);

  useEffect(() => {
    load();
  }, [load]);

  const facets = data?.facets;
  const shelfCount = (name: string) =>
    facets?.shelves.find((s) => s.name === name)?.count ?? 0;
  const otherShelves =
    facets?.shelves.filter((s) => !MAIN_SHELVES.includes(s.name)) ?? [];
  const thisYear = new Date().getFullYear();
  const readThisYear =
    facets?.years.find((y) => y.year === thisYear)?.count ?? 0;
  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <div className={docStyles.page}>
      <div className={docStyles.header}>
        <h1>Books</h1>
        <div className={docStyles.headerActions}>
          {facets && facets.users.length > 0 && (
            <button
              type="button"
              className={docStyles.button}
              onClick={() => setYearCardOpen(true)}
              title="Make a shareable image of a year of reading"
            >
              <i className="fas fa-images" /> Year in books
            </button>
          )}
          {isAdmin && (
            <a
              href="/config?tab=integrations"
              className={docStyles.button}
              title="Goodreads sync and CSV import"
            >
              <i className="fas fa-sync" /> Goodreads settings
            </a>
          )}
        </div>
      </div>

      {facets && (
        <div className={styles.stats}>
          <div className={styles.stat}>
            <b>{shelfCount("read")}</b>
            <span className={docStyles.muted}>read</span>
          </div>
          <div className={styles.stat}>
            <b>{readThisYear}</b>
            <span className={docStyles.muted}>read in {thisYear}</span>
          </div>
          <div className={styles.stat}>
            <b>{shelfCount("currently-reading")}</b>
            <span className={docStyles.muted}>reading</span>
          </div>
          <div className={styles.stat}>
            <b>{shelfCount("to-read")}</b>
            <span className={docStyles.muted}>want to read</span>
          </div>
        </div>
      )}

      <div className={docStyles.filters}>
        <button
          type="button"
          className={`${docStyles.tagOption} ${user === "" ? docStyles.tagOptionOn : ""}`}
          aria-pressed={user === ""}
          onClick={() => chooseUser("")}
        >
          Everyone
        </button>
        {facets?.users.map((u) => (
          <button
            type="button"
            key={u.id}
            className={`${docStyles.tagOption} ${user === u.id ? docStyles.tagOptionOn : ""}`}
            aria-pressed={user === u.id}
            onClick={() => chooseUser(u.id)}
          >
            <i className="fas fa-user" /> {u.name.split(" ")[0]}
            {u.id === myReaderId ? " (you)" : ""}{" "}
            <span className={docStyles.muted}>{u.count}</span>
          </button>
        ))}
      </div>

      <div className={docStyles.tabs} role="tablist" aria-label="Books view">
        <button
          type="button"
          role="tab"
          aria-selected={view === "books"}
          className={`${docStyles.tab} ${view === "books" ? docStyles.tabActive : ""}`}
          onClick={() => chooseView("books")}
        >
          <i className="fas fa-book" /> Shelves
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "stats"}
          className={`${docStyles.tab} ${view === "stats" ? docStyles.tabActive : ""}`}
          onClick={() => chooseView("stats")}
        >
          <i className="fas fa-chart-bar" /> Stats
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "next"}
          className={`${docStyles.tab} ${view === "next" ? docStyles.tabActive : ""}`}
          onClick={() => chooseView("next")}
        >
          <i className="fas fa-lightbulb" /> What next?
        </button>
      </div>

      {view === "next" ? (
        ready && (
          <BookSuggestions
            userId={user}
            readerName={facets?.users.find((u) => u.id === user)?.name ?? null}
          />
        )
      ) : view === "stats" ? (
        ready && (
          <ReadingStats
            userId={user}
            readerName={
              user
                ? (facets?.users.find((u) => u.id === user)?.name ?? null)
                : "everyone"
            }
            onOpenBook={openBook}
          />
        )
      ) : (
        <>
          <div className={docStyles.tabs}>
            {MAIN_SHELVES.map((s) => (
              <button
                type="button"
                key={s}
                className={`${docStyles.tab} ${shelf === s ? docStyles.tabActive : ""}`}
                onClick={() => setShelf(s)}
              >
                {shelfLabel(s)}{" "}
                <span className={docStyles.muted}>{shelfCount(s)}</span>
              </button>
            ))}
            <button
              type="button"
              className={`${docStyles.tab} ${shelf === "" ? docStyles.tabActive : ""}`}
              onClick={() => setShelf("")}
            >
              All
            </button>
          </div>

          <div className={docStyles.filters}>
            <input
              className={`${docStyles.input} ${docStyles.search}`}
              placeholder="Search title, author, review…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            {otherShelves.length > 0 && (
              <select
                className={docStyles.select}
                value={
                  MAIN_SHELVES.includes(shelf) || shelf === "" ? "" : shelf
                }
                onChange={(e) => setShelf(e.target.value || "read")}
              >
                <option value="">Other shelves…</option>
                {otherShelves.map((s) => (
                  <option key={s.name} value={s.name}>
                    {shelfLabel(s.name)} ({s.count})
                  </option>
                ))}
              </select>
            )}
            <select
              className={docStyles.select}
              value={year}
              onChange={(e) => setYear(e.target.value)}
            >
              <option value="">Any year read</option>
              {facets?.years.map((y) => (
                <option key={y.year} value={y.year}>
                  {y.year} ({y.count})
                </option>
              ))}
            </select>
            <select
              className={docStyles.select}
              value={minRating}
              onChange={(e) => setMinRating(e.target.value)}
            >
              <option value="">Any rating</option>
              <option value="5">★★★★★</option>
              <option value="4">★★★★ and up</option>
              <option value="3">★★★ and up</option>
            </select>
            <select
              className={docStyles.select}
              value={sort}
              onChange={(e) => setSort(e.target.value)}
            >
              <option value="read">Recently read</option>
              <option value="added">Recently added</option>
              <option value="rating">Highest rated</option>
              <option value="title">Title A–Z</option>
            </select>
          </div>

          {error && (
            <div className={`${docStyles.banner} ${docStyles.bannerError}`}>
              {error}
            </div>
          )}

          {!data ? (
            <div className={docStyles.empty}>
              <i className="fas fa-spinner fa-spin" /> Loading…
            </div>
          ) : data.books.length === 0 ? (
            <div className={docStyles.empty}>No books match.</div>
          ) : (
            <div className={styles.grid}>
              {data.books.map((b) => (
                <button
                  type="button"
                  key={b.id}
                  className={styles.book}
                  onClick={() => setSelected(b)}
                >
                  <Cover book={b} />
                  <div className={styles.body}>
                    <div className={styles.title}>{b.title}</div>
                    <div className={docStyles.muted}>{b.author}</div>
                    <Stars rating={b.userRating} />
                    <div className={docStyles.muted}>
                      {[
                        user ? null : b.user.name.split(" ")[0],
                        b.dateRead
                          ? `${b.dateReadInferred ? "~" : ""}${formatDate(b.dateRead)}`
                          : null,
                        b.readCount > 1 ? `×${b.readCount}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}

          {data && totalPages > 1 && (
            <div className={docStyles.pager}>
              <button
                type="button"
                className={docStyles.button}
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
              >
                <i className="fas fa-chevron-left" /> Prev
              </button>
              <span className={docStyles.muted}>
                Page {page} of {totalPages} · {data.total} books
              </span>
              <button
                type="button"
                className={docStyles.button}
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Next <i className="fas fa-chevron-right" />
              </button>
            </div>
          )}
        </>
      )}

      {selected && <BookDialog book={selected} onClose={closeBook} />}
      {yearCardOpen && facets && (
        <YearCardDialog
          readers={facets.users}
          initialReader={user || myReaderId}
          onClose={() => setYearCardOpen(false)}
        />
      )}
    </div>
  );
}
