"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { fetchJson, formatDate } from "@/components/documents/types";
import {
  type TimelineItem,
  type TimelineYear,
  timelineIcon,
} from "@/lib/documents/timeline";
import docStyles from "../../documents/documents.module.css";
import styles from "./timeline.module.css";

interface TimelineResponse {
  person: {
    id: string;
    name: string;
    relationship: string | null;
    hasGoodreads: boolean;
  };
  types: { id: string; name: string; count: number }[];
  counts: { documents: number; books: number; events: number };
  years: TimelineYear[];
}

function Item({ item }: { item: TimelineItem }) {
  const dotClass =
    item.kind === "book"
      ? styles.dotBook
      : item.kind === "event"
        ? styles.dotEvent
        : "";
  const external = item.kind === "event" && item.href?.startsWith("http");
  const title = item.href ? (
    external ? (
      <a
        className={styles.title}
        href={item.href}
        target="_blank"
        rel="noreferrer"
      >
        {item.title}
      </a>
    ) : (
      <Link className={styles.title} href={item.href}>
        {item.title}
      </Link>
    )
  ) : (
    <span className={styles.title}>{item.title}</span>
  );
  return (
    <li className={styles.item}>
      <span className={`${styles.dot} ${dotClass}`} aria-hidden>
        <i className={`fas ${timelineIcon(item)}`} />
      </span>
      <div className={styles.date}>
        {formatDate(item.date)}
        {item.dateApprox ? " (added)" : ""}
        {item.private && (
          <>
            {" "}
            · <i className="fas fa-lock" /> Private
          </>
        )}
      </div>
      {title}
      <div className={styles.sub}>
        {[
          item.kind === "document" ? item.typeName : null,
          item.kind === "book" ? `Read · ${item.subtitle ?? ""}` : null,
          item.kind === "event" ? "Calendar" : null,
          item.kind === "document" ? item.subtitle : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </div>
    </li>
  );
}

export default function PersonTimelinePage() {
  const { id } = useParams<{ id: string }>();
  const [type, setType] = useState("");
  const [books, setBooks] = useState(true);
  const [events, setEvents] = useState(true);
  const [data, setData] = useState<TimelineResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const p = new URLSearchParams();
    if (type) p.set("type", type);
    if (!books) p.set("books", "0");
    if (!events) p.set("events", "0");
    let cancelled = false;
    fetchJson<TimelineResponse>(`/api/library/people/${id}/timeline?${p}`)
      .then((d) => {
        if (!cancelled) {
          setData(d);
          setError(null);
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed");
      });
    return () => {
      cancelled = true;
    };
  }, [id, type, books, events]);

  const chip = (on: boolean) =>
    `${docStyles.tagOption} ${on ? docStyles.tagOptionOn : ""}`;

  return (
    <div className={docStyles.page}>
      <div className={docStyles.header}>
        <div>
          <Link href="/documents/manage" className={docStyles.buttonGhost}>
            <i className="fas fa-arrow-left" /> People
          </Link>
          <h1>{data ? data.person.name : "Timeline"}</h1>
          {data && (
            <div className={docStyles.muted}>
              {[
                data.person.relationship,
                `${data.counts.documents} document${data.counts.documents === 1 ? "" : "s"}`,
                data.counts.books ? `${data.counts.books} books read` : null,
                data.counts.events ? `${data.counts.events} events` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </div>
          )}
        </div>
        <div className={docStyles.headerActions}>
          <Link
            href={`/documents?person=${encodeURIComponent(id)}`}
            className={docStyles.button}
          >
            <i className="fas fa-th" /> In Documents
          </Link>
        </div>
      </div>

      {data && (
        <div className={styles.filters}>
          <button
            type="button"
            className={chip(!type)}
            aria-pressed={!type}
            onClick={() => setType("")}
          >
            All types
          </button>
          {data.types.map((t) => (
            <button
              key={t.id}
              type="button"
              className={chip(type === t.id)}
              aria-pressed={type === t.id}
              onClick={() => setType(type === t.id ? "" : t.id)}
            >
              <i
                className={`fas ${timelineIcon({ kind: "document", typeName: t.name })}`}
              />{" "}
              {t.name} ({t.count})
            </button>
          ))}
          {!type && data.person.hasGoodreads && (
            <button
              type="button"
              className={chip(books)}
              aria-pressed={books}
              onClick={() => setBooks(!books)}
            >
              <i className="fas fa-book" /> Books
            </button>
          )}
          {!type && (
            <button
              type="button"
              className={chip(events)}
              aria-pressed={events}
              onClick={() => setEvents(!events)}
            >
              <i className="fas fa-calendar-day" /> Events
            </button>
          )}
        </div>
      )}

      {error && <div className={docStyles.error}>{error}</div>}
      {!data && !error && <div className={docStyles.muted}>Loading…</div>}
      {data && data.years.length === 0 && (
        <div className={docStyles.empty}>Nothing on the timeline yet.</div>
      )}
      {data?.years.map((y) => (
        <section key={y.year}>
          <h2 className={styles.year}>{y.year}</h2>
          <ol className={styles.line}>
            {y.items.map((item) => (
              <Item key={`${item.kind}:${item.id}`} item={item} />
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
