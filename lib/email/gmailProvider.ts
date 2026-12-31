/**
 * Gmail provider using googleapis
 * Per-account OAuth tokens, shares Google Client ID/Secret from Settings
 */

import { google, gmail_v1 } from "googleapis";
import prisma from "../prisma";
import {
  EmailAccountData,
  EmailAttachmentData,
  EmailImportCandidate,
  EmailImportQuery,
  EmailMessage,
  EmailProvider,
  EmailSearchParams,
} from "./types";

async function getGmailClient(account: EmailAccountData): Promise<gmail_v1.Gmail> {
  const settings = await prisma.settings.findUnique({
    where: { id: "singleton" },
    select: { googleClientId: true, googleClientSecret: true },
  });

  if (!settings?.googleClientId || !settings?.googleClientSecret) {
    throw new Error("Google Client ID/Secret not configured in Settings. Set them up in the Calendar integration first.");
  }

  if (!account.gmailAccessToken) {
    throw new Error(`Gmail account ${account.email}: not authenticated. Complete OAuth flow first.`);
  }

  const oauth2Client = new google.auth.OAuth2(
    settings.googleClientId,
    settings.googleClientSecret
  );

  oauth2Client.setCredentials({
    access_token: account.gmailAccessToken,
    refresh_token: account.gmailRefreshToken || undefined,
    expiry_date: account.gmailTokenExpiry?.getTime(),
  });

  // Handle token refresh
  oauth2Client.on("tokens", async (tokens) => {
    try {
      await prisma.emailAccount.update({
        where: { id: account.id },
        data: {
          gmailAccessToken: tokens.access_token || account.gmailAccessToken,
          gmailRefreshToken: tokens.refresh_token || account.gmailRefreshToken,
          gmailTokenExpiry: tokens.expiry_date ? new Date(tokens.expiry_date) : undefined,
        },
      });
      console.log(`[GmailProvider] Refreshed tokens for ${account.email}`);
    } catch (error) {
      console.error(`[GmailProvider] Failed to save refreshed tokens for ${account.email}:`, error);
    }
  });

  return google.gmail({ version: "v1", auth: oauth2Client });
}

function parseGmailHeaders(headers: gmail_v1.Schema$MessagePartHeader[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const h of headers) {
    if (h.name && h.value) {
      map[h.name.toLowerCase()] = h.value;
    }
  }
  return map;
}

function gmailMessageToEmail(
  msg: gmail_v1.Schema$Message,
  account: EmailAccountData
): EmailMessage {
  const headers = parseGmailHeaders(msg.payload?.headers || []);

  return {
    id: msg.id || "",
    accountId: account.id,
    accountEmail: account.email,
    accountLabel: account.label || undefined,
    subject: headers["subject"] || "(no subject)",
    from: headers["from"] || "unknown",
    to: (headers["to"] || "").split(",").map((s) => s.trim()).filter(Boolean),
    cc: (headers["cc"] || "").split(",").map((s) => s.trim()).filter(Boolean),
    date: headers["date"] ? new Date(headers["date"]) : new Date(),
    snippet: msg.snippet || "",
    isRead: !(msg.labelIds || []).includes("UNREAD"),
    labels: msg.labelIds || [],
    threadId: msg.threadId || undefined,
    hasAttachments: (msg.payload?.parts || []).some(
      (p) => p.filename && p.filename.length > 0
    ),
  };
}

function decodeBody(payload: gmail_v1.Schema$MessagePart | undefined): string {
  if (!payload) return "";

  // Check for direct body data
  if (payload.body?.data) {
    return Buffer.from(payload.body.data, "base64url").toString("utf-8");
  }

  // Check parts (multipart messages)
  if (payload.parts) {
    // Prefer text/plain
    const textPart = payload.parts.find((p) => p.mimeType === "text/plain");
    if (textPart?.body?.data) {
      return Buffer.from(textPart.body.data, "base64url").toString("utf-8");
    }

    // Fall back to text/html
    const htmlPart = payload.parts.find((p) => p.mimeType === "text/html");
    if (htmlPart?.body?.data) {
      return Buffer.from(htmlPart.body.data, "base64url").toString("utf-8");
    }

    // Recurse into nested parts
    for (const part of payload.parts) {
      const result = decodeBody(part);
      if (result) return result;
    }
  }

  return "";
}

/** Gmail search syntax for a label name: spaces and slashes become dashes. */
function gmailLabelTerm(name: string): string {
  return `label:${name.trim().replace(/[\s/]+/g, "-")}`;
}

/** Search query for the library import (exported for tests). */
export function buildGmailImportQuery(query: EmailImportQuery): string {
  const sources: string[] = [];
  if (query.folder?.trim()) sources.push(gmailLabelTerm(query.folder));
  if (query.toAddress?.trim()) {
    const a = query.toAddress.trim();
    sources.push(`to:${a}`, `deliveredto:${a}`);
  }
  if (sources.length === 0) {
    throw new Error("Set a label or a plus-address to import from");
  }
  const parts = [sources.length === 1 ? sources[0] : `{${sources.join(" ")}}`];
  if (query.excludeLabel?.trim()) {
    parts.push(`-${gmailLabelTerm(query.excludeLabel)}`);
  }
  if (query.attachmentsOnly) parts.push("has:attachment");
  return parts.join(" ");
}

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function createGmailProvider(account: EmailAccountData): EmailProvider {
  const provider: EmailProvider = {
    async search(params: EmailSearchParams): Promise<EmailMessage[]> {
      const gmail = await getGmailClient(account);
      const limit = params.limit || 50;

      // Build Gmail search query
      const queryParts: string[] = [];
      if (params.query) queryParts.push(params.query);
      if (params.from) queryParts.push(`from:${params.from}`);
      if (params.to) queryParts.push(`to:${params.to}`);
      if (params.subject) queryParts.push(`subject:${params.subject}`);
      if (params.after) queryParts.push(`after:${params.after}`);
      if (params.before) queryParts.push(`before:${params.before}`);
      if (params.unreadOnly) queryParts.push("is:unread");
      if (params.readOnly) queryParts.push("is:read");
      if (params.label) queryParts.push(`label:${params.label}`);

      const q = queryParts.join(" ") || "in:inbox";
      console.log(`[GmailProvider] Searching ${account.email} with query: "${q}", limit: ${limit}`);

      const listRes = await gmail.users.messages.list({
        userId: "me",
        q,
        maxResults: limit,
      });

      const messageIds = listRes.data.messages || [];
      console.log(`[GmailProvider] Found ${messageIds.length} messages for ${account.email}`);
      if (messageIds.length === 0) return [];

      // Fetch metadata for each message (batch would be ideal but keep simple)
      const messages: EmailMessage[] = [];
      for (const { id } of messageIds) {
        if (!id) continue;
        const msg = await gmail.users.messages.get({
          userId: "me",
          id,
          format: "metadata",
          metadataHeaders: ["From", "To", "Cc", "Subject", "Date"],
        });
        messages.push(gmailMessageToEmail(msg.data, account));
      }

      return messages;
    },

    async getEmail(messageId: string): Promise<EmailMessage | null> {
      const gmail = await getGmailClient(account);

      const msg = await gmail.users.messages.get({
        userId: "me",
        id: messageId,
        format: "full",
      });

      if (!msg.data) return null;

      const email = gmailMessageToEmail(msg.data, account);
      email.body = decodeBody(msg.data.payload);
      return email;
    },

    async listUnread(limit = 25): Promise<EmailMessage[]> {
      return provider.search({ unreadOnly: true, limit });
    },

    async archive(messageId: string): Promise<boolean> {
      try {
        const gmail = await getGmailClient(account);
        await gmail.users.messages.modify({
          userId: "me",
          id: messageId,
          requestBody: {
            removeLabelIds: ["INBOX"],
          },
        });
        return true;
      } catch (error) {
        console.error(`[GmailProvider] Failed to archive ${messageId}:`, error);
        return false;
      }
    },

    async trash(messageId: string): Promise<boolean> {
      try {
        const gmail = await getGmailClient(account);
        await gmail.users.messages.trash({
          userId: "me",
          id: messageId,
        });
        return true;
      } catch (error) {
        console.error(`[GmailProvider] Failed to trash ${messageId}:`, error);
        return false;
      }
    },

    async disconnect(): Promise<void> {
      // No persistent connection
    },

    async listImportCandidates(
      query: EmailImportQuery,
    ): Promise<EmailImportCandidate[]> {
      const gmail = await getGmailClient(account);
      const q = buildGmailImportQuery(query);
      const limit = query.limit || 50;
      const MAX_SCANNED = 2000;
      const ids: string[] = [];
      let scanned = 0;
      let pageToken: string | undefined;
      do {
        const res = await gmail.users.messages.list({
          userId: "me",
          q,
          maxResults: 100,
          pageToken,
        });
        for (const m of res.data.messages || []) {
          scanned++;
          // Gmail ids are the stable ids; skip handled ones before counting
          if (!m.id || query.isKnown?.(m.id)) continue;
          if (ids.length < limit) ids.push(m.id);
        }
        pageToken = res.data.nextPageToken || undefined;
      } while (pageToken && ids.length < limit && scanned < MAX_SCANNED);

      const out: EmailImportCandidate[] = [];
      for (const id of ids) {
        const msg = await gmail.users.messages.get({
          userId: "me",
          id,
          format: "metadata",
          metadataHeaders: ["From", "Subject", "Date"],
        });
        const email = gmailMessageToEmail(msg.data, account);
        out.push({
          id,
          stableId: id,
          subject: email.subject,
          from: email.from,
          date: email.date,
        });
      }
      return out;
    },

    async fetchForImport(candidate: EmailImportCandidate) {
      const gmail = await getGmailClient(account);
      const msg = await gmail.users.messages.get({
        userId: "me",
        id: candidate.id,
        format: "full",
      });
      const email = gmailMessageToEmail(msg.data, account);
      const attachments: EmailAttachmentData[] = [];
      let plain = "";
      let html = "";
      const walk = async (part: gmail_v1.Schema$MessagePart | undefined) => {
        if (!part) return;
        if (part.filename) {
          let data = part.body?.data;
          if (!data && part.body?.attachmentId) {
            const att = await gmail.users.messages.attachments.get({
              userId: "me",
              messageId: candidate.id,
              id: part.body.attachmentId,
            });
            data = att.data.data;
          }
          const disposition =
            parseGmailHeaders(part.headers || [])["content-disposition"] || "";
          if (data) {
            attachments.push({
              index: attachments.length,
              filename: part.filename,
              mimeType: part.mimeType || "application/octet-stream",
              content: Buffer.from(data, "base64url"),
              inline: /^\s*inline/i.test(disposition),
            });
          }
          return;
        }
        if (part.mimeType === "text/plain" && part.body?.data && !plain) {
          plain = Buffer.from(part.body.data, "base64url").toString("utf-8");
        } else if (part.mimeType === "text/html" && part.body?.data && !html) {
          html = Buffer.from(part.body.data, "base64url").toString("utf-8");
        }
        for (const child of part.parts || []) await walk(child);
      };
      await walk(msg.data.payload);
      return {
        subject: email.subject,
        from: email.from,
        date: email.date,
        text: plain.trim() || htmlToText(html),
        attachments,
      };
    },

    async markImported(
      candidate: EmailImportCandidate,
      query: EmailImportQuery,
      target: string,
    ): Promise<boolean> {
      // Needs the gmail.modify scope (requested by the OAuth login route)
      const gmail = await getGmailClient(account);
      const labels =
        (await gmail.users.labels.list({ userId: "me" })).data.labels || [];
      const find = (name: string) =>
        labels.find(
          (l) => l.name?.toLowerCase() === name.trim().toLowerCase(),
        );
      let targetLabel = find(target);
      if (!targetLabel) {
        targetLabel = (
          await gmail.users.labels.create({
            userId: "me",
            requestBody: {
              name: target.trim(),
              labelListVisibility: "labelShow",
              messageListVisibility: "show",
            },
          })
        ).data;
      }
      // "Move": drop the source label so the message leaves the import label
      const source = query.folder ? find(query.folder) : undefined;
      await gmail.users.messages.modify({
        userId: "me",
        id: candidate.id,
        requestBody: {
          addLabelIds: targetLabel.id ? [targetLabel.id] : [],
          removeLabelIds:
            source?.id && source.id !== targetLabel.id ? [source.id] : [],
        },
      });
      return true;
    },
  };

  return provider;
}

/**
 * Refresh Gmail tokens for an account (used during sync)
 */
export async function refreshGmailTokens(account: EmailAccountData): Promise<boolean> {
  try {
    const settings = await prisma.settings.findUnique({
      where: { id: "singleton" },
      select: { googleClientId: true, googleClientSecret: true },
    });

    if (!settings?.googleClientId || !settings?.googleClientSecret) return false;
    if (!account.gmailRefreshToken) return false;

    const oauth2Client = new google.auth.OAuth2(
      settings.googleClientId,
      settings.googleClientSecret
    );

    oauth2Client.setCredentials({
      refresh_token: account.gmailRefreshToken,
    });

    const { credentials } = await oauth2Client.refreshAccessToken();

    await prisma.emailAccount.update({
      where: { id: account.id },
      data: {
        gmailAccessToken: credentials.access_token || undefined,
        gmailRefreshToken: credentials.refresh_token || account.gmailRefreshToken,
        gmailTokenExpiry: credentials.expiry_date ? new Date(credentials.expiry_date) : undefined,
        connectionError: null,
        lastConnected: new Date(),
      },
    });

    console.log(`[GmailProvider] Token refreshed for ${account.email}`);
    return true;
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : "Unknown error";
    console.error(`[GmailProvider] Token refresh failed for ${account.email}:`, errorMsg);

    await prisma.emailAccount.update({
      where: { id: account.id },
      data: { connectionError: `Token refresh failed: ${errorMsg}` },
    });

    return false;
  }
}
