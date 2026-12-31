/**
 * Zoho Mail provider using IMAP (imapflow)
 * Connects to imap.zoho.com:993 with TLS
 * Short-lived connections: connect per-request, disconnect after
 */

import { ImapFlow, type SearchObject } from "imapflow";
import {
  EmailAccountData,
  EmailImportCandidate,
  EmailImportQuery,
  EmailMessage,
  EmailProvider,
  EmailSearchParams,
} from "./types";
import { simpleParser } from "mailparser";
import { resolvePublicHost } from "../netSafety";

export function createZohoProvider(account: EmailAccountData): EmailProvider {
  if (!account.imapPassword) {
    throw new Error(`Zoho account ${account.email}: IMAP password not configured`);
  }

  const host = account.imapHost || "imap.zoho.com";
  const port = account.imapPort || 993;

  const OPERATION_TIMEOUT_MS = 20_000; // 20 seconds for the entire operation

  async function withConnection<T>(
    fn: (client: ImapFlow) => Promise<T>,
    timeoutMs = OPERATION_TIMEOUT_MS,
  ): Promise<T> {
    // The host is user-supplied: refuse private/loopback/link-local targets
    // (set EMAIL_ALLOW_PRIVATE_HOSTS=true for a mail server on your LAN).
    // Connect to the checked IP; TLS still verifies the certificate for `host`.
    const address =
      process.env.EMAIL_ALLOW_PRIVATE_HOSTS === "true"
        ? host
        : await resolvePublicHost(host);
    const client = new ImapFlow({
      host: address,
      servername: host,
      port,
      secure: true,
      tls: { servername: host },
      auth: {
        user: account.email,
        pass: account.imapPassword!,
      },
      logger: false,
      greetingTimeout: 10_000,
      socketTimeout: 10_000,
    });

    // Catch errors emitted by imapflow so they don't become uncaught exceptions
    let emittedError: Error | null = null;
    client.on("error", (err: Error) => {
      console.error(`[ZohoProvider] ImapFlow error event for ${account.email}:`, err.message);
      emittedError = err;
    });

    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    // Wrap the entire connect + operation in an overall timeout
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        // Force-close the client when we timeout
        try { client.close(); } catch { /* ignore */ }
        reject(new Error(
          `IMAP operation timed out after ${timeoutMs / 1000}s for ${account.email}`
        ));
      }, timeoutMs);
    });

    const operationPromise = (async () => {
      try {
        console.log(`[ZohoProvider] Connecting to ${host}:${port} for ${account.email}...`);
        await client.connect();
        console.log(`[ZohoProvider] Connected to ${account.email}`);
        const result = await fn(client);
        return result;
      } finally {
        try { await client.logout(); } catch { /* ignore */ }
        try { client.close(); } catch { /* ignore */ }
      }
    })();

    try {
      return await Promise.race([operationPromise, timeoutPromise]);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  function buildSearchCriteria(params: EmailSearchParams): any {
    const criteria: any = {};

    if (params.from) criteria.from = params.from;
    if (params.to) criteria.to = params.to;
    if (params.subject) criteria.subject = params.subject;
    if (params.after) criteria.since = new Date(params.after);
    if (params.before) criteria.before = new Date(params.before);
    if (params.unreadOnly) criteria.unseen = true;
    if (params.readOnly) criteria.seen = true;
    if (params.query) criteria.body = params.query;

    // If no criteria specified, default to recent messages
    if (Object.keys(criteria).length === 0) {
      // Search last 7 days by default to avoid scanning entire mailbox
      const weekAgo = new Date();
      weekAgo.setDate(weekAgo.getDate() - 7);
      criteria.since = weekAgo;
    }

    return criteria;
  }

  function parseEnvelope(msg: any): EmailMessage {
    const envelope = msg.envelope;
    return {
      id: msg.uid?.toString() || msg.seq?.toString() || "",
      accountId: account.id,
      accountEmail: account.email,
      accountLabel: account.label || undefined,
      subject: envelope?.subject || "(no subject)",
      from: envelope?.from?.[0]
        ? `${envelope.from[0].name || ""} <${envelope.from[0].address || ""}>`
        : "unknown",
      to: (envelope?.to || []).map(
        (a: any) => `${a.name || ""} <${a.address || ""}>`.trim()
      ),
      cc: (envelope?.cc || []).map(
        (a: any) => `${a.name || ""} <${a.address || ""}>`.trim()
      ),
      date: envelope?.date ? new Date(envelope.date) : new Date(),
      snippet: msg.bodyStructure?.childNodes?.[0]?.description || "",
      isRead: msg.flags?.has("\\Seen") || false,
      labels: [msg.mailbox || "INBOX"],
      hasAttachments: msg.bodyStructure?.childNodes?.length > 1,
    };
  }

  const provider: EmailProvider = {
    async search(params: EmailSearchParams): Promise<EmailMessage[]> {
      return withConnection(async (client) => {
        const mailbox = params.label || "INBOX";
        const lock = await client.getMailboxLock(mailbox);
        try {
          const criteria = buildSearchCriteria(params);
          const limit = params.limit || 50;

          // Two-step: SEARCH for UIDs first (fast), then FETCH only those UIDs
          console.log(`[ZohoProvider] Searching ${mailbox} with criteria:`, JSON.stringify(criteria));
          const searchResult = await client.search(criteria, { uid: true });
          const uids = searchResult || [];
          console.log(`[ZohoProvider] Search returned ${uids.length} UIDs`);

          if (uids.length === 0) return [];

          // Take only the last N UIDs (most recent by UID order)
          const targetUids = uids.slice(-limit);
          const uidRange = targetUids.join(",");

          const messages: EmailMessage[] = [];
          for await (const msg of client.fetch(uidRange, {
            envelope: true,
            flags: true,
            bodyStructure: true,
            uid: true,
          }, { uid: true })) {
            messages.push(parseEnvelope(msg));
          }

          // Sort newest first
          messages.sort((a, b) => b.date.getTime() - a.date.getTime());
          return messages;
        } finally {
          lock.release();
        }
      });
    },

    async getEmail(messageId: string): Promise<EmailMessage | null> {
      return withConnection(async (client) => {
        const lock = await client.getMailboxLock("INBOX");
        try {
          const uid = parseInt(messageId, 10);
          if (isNaN(uid)) return null;

          // Fetch the full message source
          const download = await client.download(uid.toString(), undefined, { uid: true });
          if (!download) return null;

          const chunks: Buffer[] = [];
          for await (const chunk of download.content) {
            chunks.push(Buffer.from(chunk));
          }
          const raw = Buffer.concat(chunks);

          const parsed = await simpleParser(raw);

          return {
            id: messageId,
            accountId: account.id,
            accountEmail: account.email,
            accountLabel: account.label || undefined,
            subject: parsed.subject || "(no subject)",
            from: parsed.from?.text || "unknown",
            to: parsed.to
              ? (Array.isArray(parsed.to) ? parsed.to.map((t) => t.text) : [parsed.to.text])
              : [],
            cc: parsed.cc
              ? (Array.isArray(parsed.cc) ? parsed.cc.map((c) => c.text) : [parsed.cc.text])
              : [],
            date: parsed.date || new Date(),
            body: parsed.text || parsed.html || "",
            snippet: (parsed.text || "").substring(0, 200),
            isRead: true,
            hasAttachments: (parsed.attachments?.length || 0) > 0,
          };
        } finally {
          lock.release();
        }
      });
    },

    async listUnread(limit = 25): Promise<EmailMessage[]> {
      return provider.search({ unreadOnly: true, limit });
    },

    async archive(messageId: string): Promise<boolean> {
      return withConnection(async (client) => {
        const lock = await client.getMailboxLock("INBOX");
        try {
          const uid = parseInt(messageId, 10);
          if (isNaN(uid)) return false;

          // Move to Archive folder (Zoho uses "Archive")
          await client.messageMove(uid.toString(), "Archive", { uid: true });
          return true;
        } catch (error) {
          console.error(`[ZohoProvider] Failed to archive message ${messageId}:`, error);
          return false;
        } finally {
          lock.release();
        }
      });
    },

    async trash(messageId: string): Promise<boolean> {
      return withConnection(async (client) => {
        const lock = await client.getMailboxLock("INBOX");
        try {
          const uid = parseInt(messageId, 10);
          if (isNaN(uid)) return false;

          // Move to Trash folder
          await client.messageMove(uid.toString(), "Trash", { uid: true });
          return true;
        } catch (error) {
          console.error(`[ZohoProvider] Failed to trash message ${messageId}:`, error);
          return false;
        } finally {
          lock.release();
        }
      });
    },

    async disconnect(): Promise<void> {
      // No persistent connection to clean up
    },

    async listImportCandidates(
      query: EmailImportQuery,
    ): Promise<EmailImportCandidate[]> {
      const sources: Array<{ mailbox: string; criteria: SearchObject }> = [];
      if (query.folder?.trim()) {
        sources.push({ mailbox: query.folder.trim(), criteria: { all: true } });
      }
      if (query.toAddress?.trim()) {
        sources.push({
          mailbox: "INBOX",
          criteria: { to: query.toAddress.trim() },
        });
      }
      if (sources.length === 0) {
        throw new Error("Set a folder or a plus-address to import from");
      }
      const limit = query.limit || 50;
      return withConnection(async (client) => {
        const out: EmailImportCandidate[] = [];
        const seen = new Set<string>();
        for (const { mailbox, criteria } of sources) {
          const lock = await client.getMailboxLock(mailbox);
          try {
            const box = client.mailbox;
            const uidValidity = box ? String(box.uidValidity) : "";
            const found = (await client.search(criteria, { uid: true })) || [];
            // Walk back from the newest in pages, skipping messages already
            // handled, until `limit` new ones are found (or we've looked far
            // enough back). Taking just the newest `limit` UIDs meant older
            // unprocessed mail was never reached after a burst of new mail.
            const PAGE = 100;
            const MAX_SCANNED = 2000;
            const startCount = out.length;
            let end = found.length;
            while (
              end > 0 &&
              found.length - end < MAX_SCANNED &&
              out.length - startCount < limit
            ) {
              const page = found.slice(Math.max(0, end - PAGE), end);
              end -= page.length;
              const batch: EmailImportCandidate[] = [];
              for await (const msg of client.fetch(
                page.join(","),
                { envelope: true, bodyStructure: true, uid: true },
                { uid: true },
              )) {
                const parts = msg.bodyStructure?.childNodes?.length ?? 0;
                if (query.attachmentsOnly && parts < 2) continue;
                const env = msg.envelope;
                const stableId =
                  env?.messageId || `${mailbox}:${uidValidity}:${msg.uid}`;
                if (seen.has(stableId) || query.isKnown?.(stableId)) continue;
                seen.add(stableId);
                const sender = env?.from?.[0];
                batch.push({
                  id: String(msg.uid),
                  stableId,
                  mailbox,
                  subject: env?.subject || "(no subject)",
                  from: sender
                    ? `${sender.name || ""} <${sender.address || ""}>`.trim()
                    : "unknown",
                  date: env?.date ? new Date(env.date) : new Date(),
                });
              }
              // Newest first within the page too
              batch.sort((a, b) => Number(b.id) - Number(a.id));
              out.push(...batch.slice(0, limit - (out.length - startCount)));
            }
          } finally {
            lock.release();
          }
        }
        return out;
      }, 60_000);
    },

    async fetchForImport(candidate: EmailImportCandidate) {
      return withConnection(async (client) => {
        const lock = await client.getMailboxLock(candidate.mailbox || "INBOX");
        try {
          const download = await client.download(candidate.id, undefined, {
            uid: true,
          });
          if (!download) throw new Error(`Message ${candidate.id} not found`);
          const chunks: Buffer[] = [];
          for await (const chunk of download.content) {
            chunks.push(Buffer.from(chunk));
          }
          const parsed = await simpleParser(Buffer.concat(chunks));
          const html = typeof parsed.html === "string" ? parsed.html : "";
          return {
            subject: parsed.subject || candidate.subject,
            from: parsed.from?.text || candidate.from,
            date: parsed.date || candidate.date,
            text:
              parsed.text?.trim() ||
              html
                .replace(/<[^>]+>/g, " ")
                .replace(/\s+/g, " ")
                .trim(),
            attachments: (parsed.attachments || []).map((a, index) => ({
              index,
              filename: a.filename || `attachment-${index + 1}`,
              mimeType: a.contentType || "application/octet-stream",
              content: a.content,
              inline: a.contentDisposition === "inline",
            })),
          };
        } finally {
          lock.release();
        }
      }, 120_000);
    },

    async markImported(
      candidate: EmailImportCandidate,
      _query: EmailImportQuery,
      target: string,
    ) {
      return withConnection(async (client) => {
        const folder = target.trim();
        try {
          await client.mailboxCreate(folder);
        } catch {
          // Already exists
        }
        const lock = await client.getMailboxLock(candidate.mailbox || "INBOX");
        try {
          const moved = await client.messageMove(candidate.id, folder, {
            uid: true,
          });
          return Boolean(moved);
        } finally {
          lock.release();
        }
      });
    },
  };

  return provider;
}
