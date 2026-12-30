/** DocumentChunk.source for library documents. */
export const DOCUMENT_SOURCE = "document";

/** Job type names for the document library (kept dependency-free). */
export const PROCESS_JOB = "document.process";
/** Re-embed a document's search chunks (after a metadata edit). */
export const INDEX_JOB = "document.index";
/** Re-OCR selected pages of a document with the vision model. */
export const REOCR_PAGES_JOB = "document.reocr_pages";
