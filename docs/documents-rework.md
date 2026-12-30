# Documents rework plan

Goal: keep every real document in this app (stored, OCR'd, tagged, searchable) and
migrate fully off Paperless-ngx. Agreed with Rob on 2026-12-30.

## Decisions

- **Bytes in RustFS, everything else in Postgres.** Originals, page images and
  thumbnails go to the S3-compatible RustFS bucket `robrag`
  (API `http://10.0.0.50:5800`, console on 5801). Metadata, extracted text,
  per-page text, tags, people, embeddings and jobs stay in Postgres. Not storing
  files in Postgres because `docker-entrypoint.sh` dumps the whole database on
  every start (5 copies kept), Prisma buffers whole values in memory, and RustFS
  gives streaming, presigned URLs and its own backup and versioning.
- **Non-document data stays in the DB only.** Goodreads books and calendar events
  keep their own tables. Their ~9,600 `IndexedFile` rows (pseudo-files) are removed.
- **The Obsidian vault is left alone.** Notes and attachments stay in the vault and
  stay indexed in place as "Notes". No import, no OCR changes to the vault.
- **Documents are shared across the household** (Rob and his wife).
- **People** = app accounts plus household members without a login.
- **The Paperless import re-runs all OCR** through the new pipeline. Paperless text
  is kept only as a fallback.

## Current state (findings)

- `IndexedFile.filePath` is the identity. A rename, move or force reindex deletes
  the record and its tags. A force reindex permanently drops uploaded OCR docs
  (`Custom_Docs` is excluded from the scan).
- Uploads overwrite on the same name, and nothing dedupes by content. Originals are
  spread over `File Uploads/`, `Custom_Docs/originals/<paperlessId>.pdf` (always
  named `.pdf`, whatever the type) and the vault.
- Paperless docs are not stored, only their text is indexed. Document types,
  custom fields, notes, ASN, the added date and original filenames are never
  fetched. Custom OCR already overwrote some Paperless tags with LLM tags.
- OCR runs inside the upload request, one page at a time, at 120 DPI squeezed into
  1000x1000 (aspect ratio distorted) as JPEG at 60% quality. Every PDF is
  vision-OCR'd, even ones with a text layer. Metadata is regex-parsed from free
  text, and dates are ambiguous.
- Only 23 of ~10,200 entries have any metadata. Uploads never get tags.
- The OCR queue is in memory (lost on restart). There is no file watcher.
- The Files page downloads all ~10,200 rows (8,476 calendar events, 1,160 books)
  and filters in the browser. There is no preview of the original, upload is
  single-file, and there is no drag-drop or camera.

### Inventory to migrate

| What | Count | Plan |
|---|---|---|
| OCR'd uploads / Paperless re-OCR (`Custom_Docs/originals`) | 23 | Initial migration to RustFS, re-run the pipeline |
| Uploaded md/txt (`File Uploads/`) | 4 | Migrate as text documents |
| Paperless documents | 122 | Paperless importer (originals, full re-OCR) |
| Obsidian notes, attachments, AI notes, exports | ~430 | Stay in place as Notes |
| Email attachments | n/a | Later, as a pipeline source |

## Target design

### Document model (Postgres)

- File: original filename, mime type, size, sha256 (unique, for dedupe), storage
  key, page count, thumbnail key.
- Content: full text, a `DocumentPage` per page (text plus image key, so answers can
  cite pages), and which OCR engine and model produced it.
- Dates: `documentDate` (on the document, with confidence), `capturedAt` (photo
  EXIF or device time, or the scan time), `importedAt`.
- Who: `from` → Correspondent, `for` → one or more People.
- Classification: DocumentType (exactly one), Tags (topics only), title, summary,
  custom fields as JSON (amount, due date, ...).
- Provenance: source (upload / camera / paperless / email) plus `sourceRef`
  (e.g. the Paperless id, for idempotent re-imports and old links).
- Review: each AI-filled field is `suggested` or `confirmed`.

### Storage (RustFS)

`originals/<sha[0:2]>/<sha>.<ext>`, `pages/<documentId>/<n>.jpg`,
`thumbs/<documentId>.jpg`. Downloads use streaming or presigned URLs.
Env: `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`,
`S3_REGION`, `S3_FORCE_PATH_STYLE=true`.

### Jobs

A Postgres job table (`FOR UPDATE SKIP LOCKED`) with an in-process worker started
from `instrumentation.ts`. Jobs survive restarts and need no extra container.
This replaces `ocrQueue.ts`.

### Pipeline

1. **Extract text.** Use the PDF text layer when it is good enough, otherwise
   vision OCR per page (2 pages at a time). Photos are auto-rotated from EXIF.
2. **Render.** 200 DPI, aspect ratio kept, long edge capped (start around 2000 px,
   configurable), JPEG at 85%. Page images are stored for preview and re-OCR.
   Phone photos are downscaled to the same cap.
3. **Extract metadata.** The vision model gets page 1 plus the text and returns
   zod-validated JSON (no regex), choosing from the existing types,
   correspondents, people and tags. ISO dates with a US-order hint.
4. **Index.** Chunks carry document metadata (type, date, from, for, tags) so
   search can filter on them. Add Postgres full-text search alongside pgvector.

### OCR resolution benchmark

A script runs ~10 real docs (receipt, form, handwriting, phone photo) at long
edges of 1000, 1600, 2000 and 2400 px through the vision model (currently
`google/gemma-4-26b-a4b`) and compares text accuracy, date and field extraction,
and seconds per page. The default is picked from the results; vision models
downscale or tile internally, so bigger is not automatically better.

### People

A name, **aliases** (how the name appears on documents), relationship, optional
linked `AuthUser`, and notes. Plus a household address. Used for "who it's for"
matching and in chat prompts, alongside or replacing the free-text `userBio`.

### Tagging (keep the list small)

1. Types, correspondents, people, dates and amounts are fields, not tags. Tags are
   only cross-cutting topics (taxes-2025, house, car, insurance, medical, school).
2. The LLM picks 0–4 tags from the existing list (each tag has a description).
3. A new tag may only be proposed when nothing fits, and is checked by embedding
   similarity against existing tags (a near-match is used instead).
4. New tags are pending, and are not used for search until approved. A pending tag
   that reaches 3 or more docs is surfaced for approval.
5. A weekly cleanup job proposes merges, drops tags used on only 1–2 docs, and
   converts tags that are really types, correspondents or people. One-click
   approval.
6. Paperless tags go through the same mapping, with a preview, on import.
7. User corrections become few-shot examples for later extraction.

## Phases

0. **Fixes.** Auth on `GET /api/files/[...path]` and conversation export, admin
   check on `ocr/revert`, escaped `sourceFilter` SQL, awaited OCR status, the
   Paperless date tool's parameters, and stop accepting `.webp` (it 500s).
1. **Foundation.** RustFS client, the Document / DocumentPage / People /
   Correspondent / DocumentType models, the job queue, the pipeline, the
   resolution benchmark, migration of the 23 + 4 existing docs, and a single
   `documents` chat tool replacing the files and Paperless tools.
2. **Paperless importer.** Bulk-fetch tags, correspondents, types, custom fields
   and notes; download originals (`?original=true`, real mime type); dry-run
   report and tag-mapping preview; idempotent re-runs; full OCR; then cut over and
   remove the Paperless code.
3. **Getting documents in.** An Inbox with drag-drop, paste and multi-file upload
   with live progress; a camera button (`capture="environment"`, multiple photos
   become one document); a PWA manifest (home-screen icon, Android share target);
   review cards to accept or edit suggestions.
4. **Documents page.** Replaces Files: thumbnails, server-side search and facets,
   and a detail view with a preview of the original, the text, editable metadata,
   re-OCR and "chat about this". Notes tab for the vault, a small Books page for
   Goodreads, calendar removed from the file list, pseudo-file rows deleted.
5. **Later.** Learning from corrections, email-attachment ingest, export (zip with
   JSON sidecars), RustFS backup, near-duplicate detection.

Not now: a custom in-browser camera with edge detection, a separate worker
container, an external search engine.

## Status (end of 2026-12-30)

Built on branch `documents-library`:

- **Phases 0–3 done**, plus most of 4. Data model, RustFS storage, the durable job
  queue, the OCR/tagging pipeline, the library API, legacy migration, the
  Paperless importer, the `search_documents` / `get_document` chat tools, and the
  UI: `/documents` (upload, camera, review queue), `/documents/[id]` (viewer and
  editor) and `/documents/manage` (people, settings, imports, queue, correspondents,
  tag clean-up). Also an installable PWA manifest.
- **Files page** is now "Notes & Indexed Files". Goodreads and calendar entries are
  hidden from the list (the API filters them unless `?all=1`). Their `IndexedFile`
  rows are **not deleted yet**. Do that once nothing reads them.
- **Tag hygiene.** Tags that repeat a type, sender or person, plus junk tokens, are
  never offered to or accepted from the tagger. `/api/library/tag-suggestions`
  plus the Manage panel cover approve, merge and delete. This is on demand, not a
  weekly job.
- **Interactive jobs** (uploads, re-tag, edits) go ahead of bulk imports. Jobs left
  running by a restart are requeued at startup.

### OCR resolution benchmark results

`scripts/ocr-benchmark.mts` was run on 6 real docs × 4 sizes with gemma-4-26b-a4b:

- Time per page barely changes with size (about 5–12 s; a dense W-2 takes 28–50 s).
  The model resizes internally.
- Text was 90–97 % similar across sizes for normal docs. No size was clearly best.
- The real problem was **repetition loops** (empty table rows or `|||`) until
  max_tokens: about 104 s and ~10 k chars of garbage. They hit 5 of 24 runs, at
  every size. Fix: OCR output is streamed, a loop detector aborts early, and one
  retry runs with a repetition penalty. On the worst page this took 104 s down to
  13 s with complete text.
- The default stays at **2000 px** (configurable in Manage).

### Not done yet

- Delete the Goodreads/calendar pseudo `IndexedFile` rows, and add a Books page.
- Remove the old Paperless indexing, OCR and upload code once the import is done.
- "Chat about this document" from the detail page.
- Android share target. It needs a service worker, because a share POST may not
  carry the SameSite=Lax session cookie.
- Postgres full-text search alongside pgvector.
- Learning from corrections, email ingest, export, near-duplicate detection.
