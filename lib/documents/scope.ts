import prisma from "../prisma";
import {
  buildDocumentWhere,
  type CollectionFilter,
  defaultTaxYear,
  filterFromSearchParams,
  isEmptyFilter,
  resolveYear,
} from "./collections";
import { documentPath } from "./indexing";
import { visibleDocumentWhere } from "./visibility";

/**
 * "Chat about these documents": a chat limited to the documents matching a
 * Documents-page filter or collection (every tax form for 2025, all receipts,
 * everything tagged "boat"). The scope travels through the same plumbing as
 * single-document chat, as a `document` value of the form
 * `documents?type=…&tag=…` (the Documents list query string).
 */
export const DOCUMENT_SCOPE_PREFIX = "documents?";

/** Most documents whose chunks a scoped search will look through. */
const MAX_SCOPE_DOCUMENTS = 1000;
/** How many of them are listed for the model up front. */
const LISTED = 40;

export function isDocumentScope(value: string | null | undefined): boolean {
  return Boolean(value?.startsWith(DOCUMENT_SCOPE_PREFIX));
}

export function scopeFilter(value: string): CollectionFilter {
  return filterFromSearchParams(
    new URLSearchParams(value.slice(DOCUMENT_SCOPE_PREFIX.length)),
  );
}

/** Plain-language description of a filter ("tax documents for 2025"). */
export async function describeFilter(filter: CollectionFilter) {
  const [types, tags, senders, people] = await Promise.all([
    filter.types?.length
      ? prisma.documentType.findMany({
          where: { id: { in: filter.types } },
          select: { name: true },
        })
      : [],
    filter.tags?.length
      ? prisma.tag.findMany({
          where: { id: { in: filter.tags } },
          select: { name: true },
        })
      : [],
    filter.correspondents?.length
      ? prisma.correspondent.findMany({
          where: { id: { in: filter.correspondents } },
          select: { name: true },
        })
      : [],
    filter.people?.length
      ? prisma.person.findMany({
          where: { id: { in: filter.people } },
          select: { name: true },
        })
      : [],
  ]);
  const names = (rows: { name: string }[], joiner = " or ") =>
    rows.map((r) => r.name).join(joiner);
  const parts: string[] = [];
  if (filter.preset === "tax") parts.push("tax documents");
  else if (types.length) parts.push(names(types));
  else parts.push("documents");
  if (tags.length) parts.push(`tagged ${names(tags, " and ")}`);
  if (senders.length) parts.push(`from ${names(senders)}`);
  if (people.length) parts.push(`for ${names(people)}`);
  if (filter.q) parts.push(`matching "${filter.q}"`);
  const year = resolveYear(filter);
  if (filter.preset === "tax") {
    parts.push(`for tax year ${year ?? defaultTaxYear()}`);
  } else if (year !== null) parts.push(`dated ${year}`);
  if (filter.from && filter.to)
    parts.push(`dated ${filter.from} to ${filter.to}`);
  else if (filter.from) parts.push(`dated from ${filter.from}`);
  else if (filter.to) parts.push(`dated up to ${filter.to}`);
  if (filter.review) parts.push("waiting for review");
  return parts.join(" ");
}

export interface ResolvedScope {
  label: string;
  count: number;
  /** Search paths (document://id) of the documents in scope */
  paths: string[];
  /** Short listing for the model */
  listing: string;
}

/** Resolve a scope for the current viewer (private documents respected). */
export async function resolveDocumentScope(
  value: string,
): Promise<ResolvedScope> {
  const filter = scopeFilter(value);
  if (isEmptyFilter(filter)) {
    throw new Error(
      "This document chat has no filter; pick some documents first.",
    );
  }
  const where = { AND: [buildDocumentWhere(filter), visibleDocumentWhere()] };
  const [count, docs, label] = await Promise.all([
    prisma.document.count({ where }),
    prisma.document.findMany({
      where,
      orderBy: [{ documentDate: "desc" }, { createdAt: "desc" }],
      take: MAX_SCOPE_DOCUMENTS,
      select: {
        id: true,
        title: true,
        documentDate: true,
        correspondent: { select: { name: true } },
        documentType: { select: { name: true } },
      },
    }),
    describeFilter(filter),
  ]);
  const listing = docs
    .slice(0, LISTED)
    .map(
      (d) =>
        `- ${d.documentDate?.toISOString().slice(0, 10) ?? "no date"} | "${d.title}"${d.documentType ? ` | ${d.documentType.name}` : ""}${d.correspondent ? ` | ${d.correspondent.name}` : ""} | id: ${d.id}`,
    )
    .join("\n");
  return {
    label,
    count,
    paths: docs.map((d) => documentPath(d.id)),
    listing:
      count > LISTED ? `${listing}\n… and ${count - LISTED} more` : listing,
  };
}
