-- Goodreads books and calendar events used to get a placeholder IndexedFile
-- row each (~9,600) just to remember when they were last embedded. Their
-- search chunks never referenced those rows. Goodreads now tracks this on the
-- book itself (lastEmbedded); calendar events already did.

-- Carry the last-indexed time over so the next sync doesn't re-embed every book
UPDATE "GoodreadsBook" b
SET "lastEmbedded" = f."lastIndexed"
FROM "IndexedFile" f
WHERE f."filePath" = 'goodreads://' || b."userId" || '/' || b.id
  AND f."lastIndexed" IS NOT NULL;

DELETE FROM "IndexedFile" WHERE source IN ('goodreads', 'google-calendar');

-- Duplicate Goodreads chunks (same book indexed twice): keep the newest
DELETE FROM "DocumentChunk" c
USING "DocumentChunk" newer
WHERE c.source = 'goodreads'
  AND newer.source = 'goodreads'
  AND c."bookId" = newer."bookId"
  AND (c."createdAt", c.id) < (newer."createdAt", newer.id);
