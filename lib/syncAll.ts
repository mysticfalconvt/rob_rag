import prisma from "./prisma";
import {
  GoogleAuthError,
  indexCalendarEvents,
  syncCalendarEvents,
} from "./googleCalendar";
import { cleanupStaleFileIndexes } from "./indexer";
import { PAPERLESS_IMPORT_JOB } from "./documents/paperlessImport";
import { EMAIL_IMPORT_JOB } from "./documents/emailImport";
import { WATCH_FOLDER_JOB } from "./documents/watchFolder";
import { enqueueJob } from "./jobs/queue";
import { isStorageConfigured } from "./storage";
import { syncGoodreadsUser } from "./goodreadsWidget";
import { refreshGmailTokens } from "./email/gmailProvider";
import { EmailAccountData } from "./email/types";

interface SyncResult {
  calendar: number;
  goodreads: number;
  paperlessImportStarted: boolean;
  staleFilesRemoved: number;
  emailImportStarted?: boolean;
  watchFolderScanStarted?: boolean;
}

/** Queue the library's email import and watch-folder scan, when set up. */
async function startLibraryIngest(): Promise<{
  email: boolean;
  folder: boolean;
}> {
  const [emailAccounts, settings] = await Promise.all([
    prisma.emailAccount.count({
      where: { enabled: true, libraryImportEnabled: true },
    }),
    prisma.settings.findFirst({ select: { watchFolderEnabled: true } }),
  ]);
  const out = { email: false, folder: false };
  const wanted = emailAccounts > 0 || Boolean(settings?.watchFolderEnabled);
  if (wanted && !isStorageConfigured()) {
    throw new Error("Document storage (S3) is not configured");
  }
  const once = { maxAttempts: 1 };
  if (emailAccounts > 0) {
    await enqueueJob(EMAIL_IMPORT_JOB, {}, { ...once, dedupeKey: EMAIL_IMPORT_JOB });
    out.email = true;
  }
  if (settings?.watchFolderEnabled) {
    await enqueueJob(WATCH_FOLDER_JOB, {}, { ...once, dedupeKey: WATCH_FOLDER_JOB });
    out.folder = true;
  }
  return out;
}

/**
 * Queue an import of Paperless documents not yet in the library, when
 * Paperless is set up and nightly import is on. The import skips documents
 * already imported, so this only picks up new ones.
 */
async function startPaperlessImport(): Promise<boolean> {
  const settings = await prisma.settings.findFirst({
    select: {
      paperlessEnabled: true,
      paperlessApiToken: true,
      paperlessUrl: true,
      paperlessExternalUrl: true,
    },
  });
  if (
    !settings?.paperlessEnabled ||
    !settings.paperlessApiToken ||
    !(settings.paperlessUrl || settings.paperlessExternalUrl)
  ) {
    return false;
  }
  if (!isStorageConfigured()) {
    throw new Error("Document storage (S3) is not configured");
  }
  await enqueueJob(
    PAPERLESS_IMPORT_JOB,
    {},
    { dedupeKey: PAPERLESS_IMPORT_JOB, maxAttempts: 1 },
  );
  return true;
}

/**
 * Unified function to sync all data sources
 * Called by:
 * - Manual "Sync Now" button in UI
 * - Daily scheduled sync
 */
export async function syncAllDataSources(): Promise<SyncResult> {
  const result: SyncResult = {
    calendar: 0,
    goodreads: 0,
    paperlessImportStarted: false,
    staleFilesRemoved: 0,
  };

  const errors: string[] = [];

  // 1. Sync Google Calendar
  try {
    console.log("[Sync All] Syncing Google Calendar...");
    // Index what did sync even if one calendar failed, then report the failure.
    const syncError = await syncCalendarEvents().then(
      () => null,
      (error: unknown) => error,
    );
    if (syncError instanceof GoogleAuthError) throw syncError;
    const indexed = await indexCalendarEvents(true); // Incremental sync
    result.calendar = indexed;
    console.log(`[Sync All] Calendar: ${indexed} events indexed`);
    if (syncError) throw syncError;
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : "Unknown error";
    console.error("[Sync All] Google Calendar sync failed:", errorMsg);
    errors.push(`Calendar: ${errorMsg}`);
  }

  // 2. Sync Goodreads
  try {
    console.log("[Sync All] Syncing Goodreads...");
    let totalIndexed = 0;

    const users = await prisma.goodreadsUser.findMany({
      include: {
        goodreadsSources: true,
      },
    });

    for (const user of users) {
      if (user.goodreadsSources) {
        try {
          const r = await syncGoodreadsUser(user.id);
          totalIndexed += r.indexed;
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          console.error(`[Sync All] Error syncing Goodreads for ${user.name}:`, msg);
          errors.push(`Goodreads (${user.name}): ${msg}`);
        }
      }
    }

    result.goodreads = totalIndexed;
    console.log(`[Sync All] Goodreads: ${totalIndexed} books indexed`);
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : "Unknown error";
    console.error("[Sync All] Goodreads sync failed:", errorMsg);
    errors.push(`Goodreads: ${errorMsg}`);
  }

  // 3. Import new Paperless documents into the library
  try {
    result.paperlessImportStarted = await startPaperlessImport();
    if (result.paperlessImportStarted) {
      console.log("[Sync All] Paperless: import of new documents queued");
    }
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : "Unknown error";
    console.error("[Sync All] Paperless import failed to start:", errorMsg);
    errors.push(`Paperless: ${errorMsg}`);
  }

  // 3b. Library "email in" and watch folder
  try {
    const started = await startLibraryIngest();
    result.emailImportStarted = started.email;
    result.watchFolderScanStarted = started.folder;
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : "Unknown error";
    console.error("[Sync All] Library email/folder import failed:", errorMsg);
    errors.push(`Library import: ${errorMsg}`);
  }

  // 4. Refresh Gmail tokens (keeps tokens fresh for on-demand queries)
  try {
    console.log("[Sync All] Refreshing Gmail tokens...");
    const gmailAccounts = await prisma.emailAccount.findMany({
      where: { provider: "gmail", enabled: true, gmailRefreshToken: { not: null } },
    });

    let refreshed = 0;
    for (const account of gmailAccounts) {
      const success = await refreshGmailTokens(account as EmailAccountData);
      if (success) refreshed++;
    }
    console.log(`[Sync All] Gmail tokens: ${refreshed}/${gmailAccounts.length} refreshed`);
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : "Unknown error";
    console.error("[Sync All] Gmail token refresh failed:", errorMsg);
    errors.push(`Gmail tokens: ${errorMsg}`);
  }

  // 5. Clean up stale file indexes (deleted or now-excluded files)
  try {
    console.log("[Sync All] Cleaning up stale file indexes...");
    const removed = await cleanupStaleFileIndexes();
    result.staleFilesRemoved = removed;
    console.log(`[Sync All] Stale cleanup: ${removed} files removed`);
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : "Unknown error";
    console.error("[Sync All] Stale file cleanup failed:", errorMsg);
    errors.push(`Stale cleanup: ${errorMsg}`);
  }

  // Update last sync status in database
  const now = new Date();
  const status = errors.length === 0 ? "success" : "failed";
  const errorMessage = errors.length > 0 ? errors.join("; ") : null;

  await prisma.settings.update({
    where: { id: "singleton" },
    data: {
      dailySyncLastRun: now,
      dailySyncLastStatus: status,
      dailySyncLastError: errorMessage,
    },
  });

  console.log(`[Sync All] Complete. Status: ${status}`);

  return result;
}
