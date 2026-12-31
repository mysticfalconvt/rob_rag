/**
 * Email integration types and interfaces
 */

export interface EmailMessage {
  id: string; // Provider-specific message ID
  accountId: string; // EmailAccount.id
  accountEmail: string;
  accountLabel?: string;
  subject: string;
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  date: Date;
  snippet?: string; // Short preview text
  body?: string; // Full body (only when fetching detail)
  isRead: boolean;
  labels?: string[]; // Gmail labels or IMAP folders
  threadId?: string; // Gmail thread ID
  hasAttachments?: boolean;
}

export interface EmailSearchParams {
  query?: string; // Free-text search
  from?: string;
  to?: string;
  subject?: string;
  after?: string; // ISO date
  before?: string; // ISO date
  unreadOnly?: boolean;
  readOnly?: boolean; // Only read/seen emails
  label?: string; // Gmail label or IMAP folder
  accountEmail?: string; // Filter to specific account
  limit?: number;
}

export type EmailPermission = "read" | "read_write" | "read_write_delete";

export interface EmailProvider {
  /** Search emails matching criteria */
  search(params: EmailSearchParams): Promise<EmailMessage[]>;

  /** Get full email content by ID */
  getEmail(messageId: string): Promise<EmailMessage | null>;

  /** List unread emails */
  listUnread(limit?: number): Promise<EmailMessage[]>;

  /** Archive an email (remove from inbox) */
  archive(messageId: string): Promise<boolean>;

  /** Move email to trash */
  trash(messageId: string): Promise<boolean>;

  /** Disconnect / cleanup */
  disconnect(): Promise<void>;

  /**
   * Document library import ("email in"). Optional: a provider without these
   * cannot feed the library.
   */
  listImportCandidates?(
    query: EmailImportQuery,
  ): Promise<EmailImportCandidate[]>;
  fetchForImport?(
    candidate: EmailImportCandidate,
    query: EmailImportQuery,
  ): Promise<EmailImportContent>;
  /** Label (Gmail) or move (IMAP) a processed message. */
  markImported?(
    candidate: EmailImportCandidate,
    query: EmailImportQuery,
    target: string,
  ): Promise<boolean>;
}

/** Which messages feed the library: a folder/label, a plus-address, or both. */
export interface EmailImportQuery {
  folder?: string | null;
  toAddress?: string | null;
  /** Skip messages already carrying this label (Gmail) */
  excludeLabel?: string | null;
  /** Only messages with attachments */
  attachmentsOnly?: boolean;
  /** Most new candidates to return per run */
  limit?: number;
  /**
   * Messages already handled. Providers skip them while listing, so older
   * unprocessed mail is still reached once more than `limit` newer messages
   * have piled up (instead of only ever looking at the newest `limit`).
   */
  isKnown?: (stableId: string) => boolean;
}

export interface EmailImportCandidate {
  /** Provider id used to fetch the message (Gmail id, IMAP UID) */
  id: string;
  /** Stable id for "already imported" bookkeeping (Gmail id, RFC Message-ID) */
  stableId: string;
  /** IMAP mailbox the message was found in */
  mailbox?: string;
  subject: string;
  from: string;
  date: Date;
}

export interface EmailAttachmentData {
  /** Position among the message's attachments (stable for a given message) */
  index: number;
  filename: string;
  mimeType: string;
  content: Buffer;
  /** Content-Disposition inline (e.g. signature logos) */
  inline?: boolean;
}

export interface EmailImportContent {
  subject: string;
  from: string;
  date: Date;
  text: string;
  attachments: EmailAttachmentData[];
}

export interface EmailAccountData {
  id: string;
  userId: string;
  provider: "gmail" | "zoho";
  email: string;
  label: string | null;
  permissions: EmailPermission;
  enabled: boolean;
  // Gmail
  gmailAccessToken: string | null;
  gmailRefreshToken: string | null;
  gmailTokenExpiry: Date | null;
  // Zoho IMAP
  imapHost: string | null;
  imapPort: number | null;
  imapPassword: string | null;
  // Status
  lastConnected: Date | null;
  connectionError: string | null;
}
