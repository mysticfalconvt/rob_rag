import type { EmailAccount, Prisma } from "@prisma/client";
import { logActivity } from "../activity";
import { createEmailProvider } from "../email";
import type {
  EmailAccountData,
  EmailImportCandidate,
  EmailImportQuery,
  EmailProvider,
} from "../email/types";
import prisma from "../prisma";
import { isStorageConfigured } from "../storage";
import { detectFileType } from "./fileTypes";
import { ingestDocument } from "./ingest";

/**
 * "Email in": attachments of messages in a chosen label/folder, or sent to a
 * plus-address, become library documents.
 *
 * - Each message is handled once: processed messages are recorded in
 *   EmailImportRecord (accountId + stable message id). Each attachment's
 *   document gets sourceRef "email:<accountId>:<messageId>:<index>", so even
 *   a re-run after a crash mid-message does not import an attachment twice.
 * - The body can be imported as a text document when a message has no
 *   attachments (off by default).
 * - Subject, sender and date go to the tagger as hints.
 * - Optionally labels (Gmail) or moves (IMAP) processed messages.
 */

export const EMAIL_IMPORT_JOB = "email.import";

/** Images smaller than this are signature logos / tracking pixels. */
const MIN_IMAGE_BYTES = 15 * 1024;
const MAX_MESSAGES_PER_RUN = 50;
/** A message that keeps failing is left alone after this many tries. */
export const MAX_IMPORT_ATTEMPTS = 5;

export interface EmailImportAccountResult {
  accountId: string;
  email: string;
  messages: number;
  skipped: number;
  imported: number;
  duplicates: number;
  marked: number;
  errors: string[];
}

export type ProviderFactory = (account: EmailAccountData) => EmailProvider;

export function importQueryFor(account: EmailAccount): EmailImportQuery {
  return {
    folder: account.libraryImportFolder,
    toAddress: account.libraryImportAlias,
    // Gmail: labeled messages are done; skip them in the search itself
    excludeLabel:
      account.libraryImportMark && account.provider === "gmail"
        ? account.libraryImportMarkFolder
        : null,
    attachmentsOnly: !account.libraryImportBody,
    limit: MAX_MESSAGES_PER_RUN,
  };
}

function hintsFor(c: { subject: string; from: string; date: Date }) {
  return {
    "email subject": c.subject,
    "email sender": c.from,
    "email date": Number.isNaN(c.date.getTime())
      ? null
      : c.date.toISOString().slice(0, 10),
  };
}

function safeFilename(name: string): string {
  return (
    [...name]
      .map((ch) => (ch.charCodeAt(0) < 32 ? " " : ch))
      .join("")
      .replace(/[\\/:*?"<>|]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120) || "Email"
  );
}

async function importMessage(
  account: EmailAccount,
  provider: EmailProvider,
  candidate: EmailImportCandidate,
  query: EmailImportQuery,
  result: EmailImportAccountResult,
): Promise<string[]> {
  if (!provider.fetchForImport) throw new Error("Provider cannot fetch mail");
  const content = await provider.fetchForImport(candidate, query);
  const meta = {
    subject: content.subject || candidate.subject,
    from: content.from || candidate.from,
    date: content.date ?? candidate.date,
  };
  const refBase = `email:${account.id}:${candidate.stableId}`;
  const documentIds: string[] = [];

  const usable = content.attachments.filter((a) => {
    const type = detectFileType(a.content, a.filename, a.mimeType);
    if (!type || a.content.length === 0) return false;
    if (type.kind === "image" && a.content.length < MIN_IMAGE_BYTES) {
      return false;
    }
    return true;
  });

  const ingestOne = async (
    buffer: Buffer,
    filename: string,
    sourceRef: string,
    declaredMime?: string,
  ) => {
    const existing = await prisma.document.findFirst({
      where: { source: "email", sourceRef },
      select: { id: true },
    });
    if (existing) {
      result.duplicates++;
      documentIds.push(existing.id);
      return;
    }
    const { document, duplicate } = await ingestDocument({
      buffer,
      filename,
      declaredMime,
      source: "email",
      sourceRef,
      background: true,
      uploadedById: account.userId,
      hints: hintsFor(meta),
    });
    documentIds.push(document.id);
    if (duplicate) result.duplicates++;
    else result.imported++;
  };

  for (const a of usable) {
    await ingestOne(a.content, a.filename, `${refBase}:${a.index}`, a.mimeType);
  }

  if (usable.length === 0 && account.libraryImportBody && content.text) {
    const body = [
      `# ${meta.subject}`,
      "",
      `From: ${meta.from}`,
      `Date: ${meta.date.toISOString().slice(0, 10)}`,
      "",
      content.text,
    ].join("\n");
    await ingestOne(
      Buffer.from(body, "utf-8"),
      `${safeFilename(meta.subject)}.md`,
      refBase,
      "text/markdown",
    );
  }
  return documentIds;
}

/** Check one account's import label/alias and import new messages. */
export async function runEmailImportForAccount(
  account: EmailAccount,
  factory: ProviderFactory = createEmailProvider,
): Promise<EmailImportAccountResult> {
  const result: EmailImportAccountResult = {
    accountId: account.id,
    email: account.email,
    messages: 0,
    skipped: 0,
    imported: 0,
    duplicates: 0,
    marked: 0,
    errors: [],
  };
  try {
    const provider = factory(account as unknown as EmailAccountData);
    if (!provider.listImportCandidates || !provider.fetchForImport) {
      throw new Error(`${account.provider} accounts cannot feed the library`);
    }
    // Everything already handled (or given up on) for this account, so the
    // provider can look past it to older unprocessed mail.
    const done = new Set(
      (
        await prisma.emailImportRecord.findMany({
          where: {
            accountId: account.id,
            OR: [
              { status: { in: ["done", "skipped"] } },
              { status: "error", attempts: { gte: MAX_IMPORT_ATTEMPTS } },
            ],
          },
          select: { messageId: true },
        })
      ).map((r) => r.messageId),
    );
    const query = {
      ...importQueryFor(account),
      isKnown: (id: string) => done.has(id),
    };
    try {
      const candidates = await provider.listImportCandidates(query);
      for (const candidate of candidates) {
        if (done.has(candidate.stableId)) {
          result.skipped++;
          continue;
        }
        result.messages++;
        const key = {
          accountId_messageId: {
            accountId: account.id,
            messageId: candidate.stableId,
          },
        };
        try {
          const documentIds = await importMessage(
            account,
            provider,
            candidate,
            query,
            result,
          );
          let marked = false;
          if (
            documentIds.length > 0 &&
            account.libraryImportMark &&
            account.libraryImportMarkFolder?.trim() &&
            provider.markImported
          ) {
            try {
              marked = await provider.markImported(
                candidate,
                query,
                account.libraryImportMarkFolder,
              );
              if (marked) result.marked++;
            } catch (error) {
              result.errors.push(
                `Could not label/move "${candidate.subject}": ${error instanceof Error ? error.message : error}`,
              );
            }
          }
          const data = {
            subject: candidate.subject.slice(0, 500),
            sender: candidate.from.slice(0, 500),
            status: documentIds.length ? "done" : "skipped",
            documentIds,
            error: null,
            marked,
          };
          await prisma.emailImportRecord.upsert({
            where: key,
            update: data,
            create: {
              accountId: account.id,
              messageId: candidate.stableId,
              ...data,
            },
          });
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          result.errors.push(`"${candidate.subject}": ${message}`);
          // Not marked done: retried on the next check
          // (retried on later checks, up to MAX_IMPORT_ATTEMPTS)
          const data = {
            subject: candidate.subject.slice(0, 500),
            sender: candidate.from.slice(0, 500),
            status: "error",
            error: message.slice(0, 2000),
          };
          await prisma.emailImportRecord.upsert({
            where: key,
            update: { ...data, attempts: { increment: 1 } },
            create: {
              accountId: account.id,
              messageId: candidate.stableId,
              ...data,
              attempts: 1,
            },
          });
        }
      }
    } finally {
      await provider.disconnect().catch(() => {});
    }
  } catch (error) {
    result.errors.push(error instanceof Error ? error.message : String(error));
  }

  await prisma.emailAccount.update({
    where: { id: account.id },
    data: {
      libraryImportLastRun: new Date(),
      libraryImportLastResult: {
        ...result,
        errors: result.errors.slice(0, 20),
        at: new Date().toISOString(),
      } as unknown as Prisma.InputJsonValue,
    },
  });
  return result;
}

/** Check every account with library import turned on (or just one). */
export async function runEmailImport(
  options: { accountId?: string } = {},
  factory: ProviderFactory = createEmailProvider,
): Promise<{ accounts: EmailImportAccountResult[] }> {
  if (!isStorageConfigured()) {
    throw new Error("Document storage (S3) is not configured");
  }
  const accounts = await prisma.emailAccount.findMany({
    where: {
      enabled: true,
      libraryImportEnabled: true,
      ...(options.accountId ? { id: options.accountId } : {}),
    },
  });
  const results: EmailImportAccountResult[] = [];
  for (const account of accounts) {
    if (
      !account.libraryImportFolder?.trim() &&
      !account.libraryImportAlias?.trim()
    ) {
      continue;
    }
    results.push(await runEmailImportForAccount(account, factory));
  }
  if (results.length) {
    const imported = results.reduce((n, r) => n + r.imported, 0);
    await logActivity({
      action: "import.email",
      targetType: "import",
      summary: `Email import checked ${results.length} account(s): ${imported} document(s) imported`,
      metadata: { accounts: results.length, imported },
    });
  }
  return { accounts: results };
}
