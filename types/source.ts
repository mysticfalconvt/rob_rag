export interface Source {
  fileName: string;
  filePath: string;
  chunk: string;
  score: number;
  source: string;
  /** Page of a library document the chunk came from, when known */
  pageNumber?: number | null;
  relevanceScore?: number;
  isReferenced?: boolean;
}

/** Human-readable display names and icons for source types */
const SOURCE_DISPLAY: Record<string, { label: string; icon: string }> = {
  goodreads: { label: "Goodreads", icon: "📚" },
  document: { label: "Documents", icon: "📄" },
  paperless: { label: "Paperless", icon: "🗂️" },
  custom_ocr: { label: "Documents (OCR)", icon: "📄" },
  "google-calendar": { label: "Calendar", icon: "📅" },
  uploaded: { label: "Uploaded", icon: "📤" },
  synced: { label: "Synced Files", icon: "🔄" },
  web_search: { label: "Web Search", icon: "🌐" },
  web_research: { label: "Deep Research", icon: "🔬" },
  web_page: { label: "Web Page", icon: "📖" },
  document_tool: { label: "Documents", icon: "📄" },
};

export function getSourceDisplayName(source: string): string {
  return SOURCE_DISPLAY[source]?.label || source;
}

export function getSourceIcon(source: string): string {
  return SOURCE_DISPLAY[source]?.icon || "🔄";
}
