import { Readable } from "node:stream";
import type { DocumentCollection, Prisma } from "@prisma/client";
import prisma from "../prisma";
import { getObjectStream } from "../storage";
import {
  buildDocumentWhere,
  type CollectionFilter,
  normalizeFilter,
  resolveYear,
} from "./collections";

/** Stored filters are validated on write; tolerate old/odd JSON on read. */
export function storedFilter(collection: {
  filter: unknown;
}): CollectionFilter {
  try {
    return normalizeFilter(collection.filter);
  } catch {
    return {};
  }
}

export function serializeCollection(
  collection: DocumentCollection,
  documentCount?: number,
) {
  const filter = storedFilter(collection);
  return {
    id: collection.id,
    name: collection.name,
    filter,
    /** The year a relative/tax filter currently resolves to */
    resolvedYear: resolveYear(filter),
    documentCount: documentCount ?? null,
    createdById: collection.createdById,
    createdAt: collection.createdAt,
    updatedAt: collection.updatedAt,
  };
}

/** The where clause for a collection id, or null when it doesn't exist. */
export async function collectionWhere(
  id: string,
): Promise<{ where: Prisma.DocumentWhereInput; name: string } | null> {
  const collection = await prisma.documentCollection.findUnique({
    where: { id },
  });
  if (!collection) return null;
  return {
    where: buildDocumentWhere(storedFilter(collection)),
    name: collection.name,
  };
}

/** Open an original in object storage as a Node stream (for zip exports). */
export async function openStorageObject(key: string): Promise<Readable> {
  const { body } = await getObjectStream(key);
  return Readable.fromWeb(body as import("node:stream/web").ReadableStream);
}

const PAGE = 50;

/**
 * metadata.json, generated a page of documents at a time so page texts for
 * a large library never sit in memory together.
 */
export function libraryMetadataJson(
  files: Map<string, string>,
  /** Which documents to include (the export applies private-document rules) */
  where: Prisma.DocumentWhereInput = {},
): Readable {
  async function* generate() {
    const [types, correspondents, people, tags, collections] =
      await Promise.all([
        prisma.documentType.findMany({ orderBy: { name: "asc" } }),
        prisma.correspondent.findMany({ orderBy: { name: "asc" } }),
        prisma.person.findMany({ orderBy: { name: "asc" } }),
        prisma.tag.findMany({ orderBy: { name: "asc" } }),
        prisma.documentCollection.findMany({ orderBy: { name: "asc" } }),
      ]);
    yield `{\n"exportedAt": ${JSON.stringify(new Date().toISOString())},\n`;
    yield `"documentTypes": ${JSON.stringify(types)},\n`;
    yield `"correspondents": ${JSON.stringify(correspondents)},\n`;
    yield `"people": ${JSON.stringify(people)},\n`;
    yield `"tags": ${JSON.stringify(tags)},\n`;
    yield `"collections": ${JSON.stringify(collections)},\n`;
    yield `"documents": [\n`;
    let cursor: string | undefined;
    let first = true;
    for (;;) {
      const batch = await prisma.document.findMany({
        where,
        take: PAGE,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        orderBy: { id: "asc" },
        include: {
          documentType: { select: { id: true, name: true } },
          correspondent: { select: { id: true, name: true } },
          people: {
            select: {
              status: true,
              person: { select: { id: true, name: true } },
            },
          },
          tags: {
            select: { status: true, tag: { select: { id: true, name: true } } },
          },
          pages: {
            orderBy: { pageNumber: "asc" },
            select: { pageNumber: true, text: true, ocrMethod: true },
          },
        },
      });
      for (const doc of batch) {
        const { content: _content, ...rest } = doc;
        yield `${first ? "" : ",\n"}${JSON.stringify({
          ...rest,
          file: files.get(doc.id) ?? null,
          people: doc.people.map((x) => ({ ...x.person, status: x.status })),
          tags: doc.tags.map((x) => ({ ...x.tag, status: x.status })),
        })}`;
        first = false;
      }
      if (batch.length < PAGE) break;
      cursor = batch[batch.length - 1].id;
    }
    yield "\n]\n}\n";
  }
  return Readable.from(generate());
}
