export interface NamedRef {
  id: string;
  name: string;
}

export interface DocTag extends NamedRef {
  status: string;
  color?: string | null;
  assignment: "suggested" | "confirmed" | string;
}

export interface DocPerson extends NamedRef {
  status: "suggested" | "confirmed" | string;
}

export interface LibraryDocument {
  id: string;
  title: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  pageCount: number | null;
  status: "pending" | "processing" | "ready" | "error" | string;
  statusMessage: string | null;
  source: string;
  sourceRef: string | null;
  documentDate: string | null;
  dateConfidence: string | null;
  capturedAt: string | null;
  importedAt: string;
  processedAt: string | null;
  summary: string | null;
  notes: string | null;
  asn: number | null;
  customFields: Record<string, unknown> | null;
  fieldStatus: Record<string, "suggested" | "confirmed"> | null;
  needsReview: boolean;
  /** "household" | "private" (only the owner sees it) */
  visibility?: "household" | "private" | string;
  ownerUserId?: string | null;
  excerpt?: string | null;
  duplicateOfId: string | null;
  duplicateStatus: "suspected" | "dismissed" | null;
  ocrMethod: string | null;
  documentType: NamedRef | null;
  correspondent: NamedRef | null;
  people: DocPerson[];
  tags: DocTag[];
  thumbnailUrl: string | null;
  fileUrl: string;
}

export interface DocumentPage {
  pageNumber: number;
  text: string;
  width: number | null;
  height: number | null;
  ocrMethod: string | null;
  imageUrl: string | null;
}

export interface DocumentDetail extends LibraryDocument {
  ocrModel: string | null;
  language: string | null;
  uploadedBy: NamedRef | null;
  owner?: NamedRef | null;
  /** Whether the signed-in user may switch household/private */
  canChangeVisibility?: boolean;
  /** Set while this document is a suspected copy of another one */
  duplicateOf: { id: string; title: string } | null;
  /** Documents suspected to be copies of this one */
  duplicates: { id: string; title: string }[];
  /** Straighten setting: null = automatic for camera photos */
  straighten?: boolean | null;
  /** The page images were straightened from the photo */
  pagesStraightened?: boolean;
  pages: DocumentPage[];
  job: {
    status: string;
    progress: number | null;
    lastError: string | null;
    attempts: number;
  } | null;
}

export interface VocabularyEntry extends NamedRef {
  documentCount: number;
}

export interface Vocabulary {
  types: (VocabularyEntry & { description: string | null })[];
  correspondents: (VocabularyEntry & { aliases: string[] })[];
  people: (VocabularyEntry & {
    aliases: string[];
    relationship: string | null;
    notes: string | null;
    userId: string | null;
    user: { id: string; name: string | null; email: string } | null;
  })[];
  tags: (VocabularyEntry & {
    description: string | null;
    status: string;
    color: string | null;
  })[];
}

export const isBusy = (status: string) =>
  status === "pending" || status === "processing";

export function formatDate(value: string | null | undefined): string {
  if (!value) return "";
  // Plain YYYY-MM-DD dates are calendar dates: don't shift them by timezone
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T12:00:00`)
    : new Date(value);
  return Number.isNaN(d.getTime())
    ? value
    : d.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export async function fetchJson<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data as T;
}
