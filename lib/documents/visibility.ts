import type { Prisma } from "@prisma/client";
import { currentViewerId } from "../viewer";

/**
 * Private documents: `visibility = "private"` documents are seen only by
 * `ownerUserId`. Admins are not exempt. Every read path filters with these
 * helpers; background jobs (processing, indexing) read documents directly.
 */
export const VISIBILITY_HOUSEHOLD = "household";
export const VISIBILITY_PRIVATE = "private";
export type Visibility =
  | typeof VISIBILITY_HOUSEHOLD
  | typeof VISIBILITY_PRIVATE;

export function parseVisibility(value: unknown): Visibility | null {
  return value === VISIBILITY_PRIVATE || value === VISIBILITY_HOUSEHOLD
    ? value
    : null;
}

/**
 * Prisma filter for documents `viewerId` may see. Pass `undefined` to use the
 * request's viewer (lib/viewer.ts); null means household documents only.
 */
export function visibleDocumentWhere(
  viewerId: string | null | undefined = undefined,
): Prisma.DocumentWhereInput {
  const viewer = viewerId === undefined ? currentViewerId() : viewerId;
  return viewer
    ? {
        OR: [{ visibility: VISIBILITY_HOUSEHOLD }, { ownerUserId: viewer }],
      }
    : { visibility: VISIBILITY_HOUSEHOLD };
}

export function canSeeDocument(
  doc: { visibility?: string | null; ownerUserId?: string | null },
  viewerId: string | null | undefined = undefined,
): boolean {
  if (doc.visibility !== VISIBILITY_PRIVATE) return true;
  const viewer = viewerId === undefined ? currentViewerId() : viewerId;
  return !!viewer && doc.ownerUserId === viewer;
}

/**
 * SQL condition on "DocumentChunk" rows hiding chunks of private documents
 * the viewer does not own (other sources are unaffected). `chunkAlias` is how
 * the chunk table is referenced in the query.
 */
export function privateChunkFilterSql(
  viewerId: string | null | undefined = undefined,
  chunkAlias = `"DocumentChunk"`,
): string {
  const viewer = viewerId === undefined ? currentViewerId() : viewerId;
  const ownerCheck = viewer
    ? ` AND pdoc."ownerUserId" IS DISTINCT FROM '${viewer.replace(/'/g, "''")}'`
    : "";
  return `NOT EXISTS (SELECT 1 FROM "Document" pdoc WHERE pdoc.id = ${chunkAlias}."documentId" AND pdoc.visibility = '${VISIBILITY_PRIVATE}'${ownerCheck})`;
}

/** Whether a document's events may be announced in a shared place (rooms, digests for everyone). */
export function isPrivate(doc: { visibility?: string | null }): boolean {
  return doc.visibility === VISIBILITY_PRIVATE;
}
