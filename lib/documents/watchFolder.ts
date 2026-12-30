import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import prisma from "../prisma";
import { isStorageConfigured } from "../storage";
import { detectFileType } from "./fileTypes";
import { ingestDocument } from "./ingest";
import { IMPORTED_SUBFOLDER, resolveWatchFolderPath } from "./watchFolderPath";

/**
 * Watch folder: any supported file dropped into the folder (e.g. by a
 * scanner app syncing through Syncthing) is imported into the library, then
 * moved into the "Imported" subfolder (or left in place; duplicates are
 * detected by content hash either way).
 *
 * Partial files are ignored: Syncthing temp files, *.tmp, dotfiles, and
 * anything modified in the last minute (still being written or synced).
 */

export const WATCH_FOLDER_JOB = "watchfolder.scan";
/** How often the scheduler queues a scan. */
export const WATCH_FOLDER_INTERVAL_MS = 10 * 60_000;
export const FRESH_FILE_MS = 60_000;
const MAX_FILE_BYTES = 100 * 1024 * 1024;

export function isTempFile(name: string): boolean {
  return (
    name.startsWith(".") || // .syncthing.*.tmp, .DS_Store, editor swap files
    name.startsWith("~syncthing~") ||
    name.startsWith("~$") ||
    /\.(tmp|part|crdownload|partial)$/i.test(name)
  );
}

export interface WatchFolderFileResult {
  path: string;
  status:
    | "imported"
    | "duplicate"
    | "already-imported"
    | "unsupported"
    | "error";
  documentId?: string;
  error?: string;
}

export interface WatchFolderResult {
  at: string;
  folder: string;
  imported: number;
  duplicates: number;
  alreadyImported: number;
  moved: number;
  skippedFresh: number;
  skippedTemp: number;
  unsupported: number;
  errors: string[];
  files: WatchFolderFileResult[];
}

export interface WatchFolderOptions {
  folder: string;
  moveImported: boolean;
  now?: number;
}

async function listFiles(dir: string, root: string): Promise<string[]> {
  const out: string[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith(".")) continue;
      // The Imported subfolder at the top level holds files already done
      if (dir === root && entry.name === IMPORTED_SUBFOLDER) continue;
      out.push(...(await listFiles(full, root)));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

/** A free path in the Imported folder ("name (2).pdf" if taken). */
async function importedPath(root: string, rel: string): Promise<string> {
  const target = path.join(root, IMPORTED_SUBFOLDER, rel);
  const ext = path.extname(target);
  const base = target.slice(0, target.length - ext.length);
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? target : `${base} (${n})${ext}`;
    try {
      await fs.access(candidate);
    } catch {
      return candidate;
    }
  }
  return `${base} (${Date.now()})${ext}`;
}

async function moveFile(from: string, to: string) {
  await fs.mkdir(path.dirname(to), { recursive: true });
  try {
    await fs.rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    await fs.copyFile(from, to);
    await fs.unlink(from);
  }
}

/** Scan a folder once and import new files. */
export async function scanWatchFolder(
  options: WatchFolderOptions,
): Promise<WatchFolderResult> {
  const root = path.resolve(options.folder);
  const now = options.now ?? Date.now();
  const result: WatchFolderResult = {
    at: new Date(now).toISOString(),
    folder: root,
    imported: 0,
    duplicates: 0,
    alreadyImported: 0,
    moved: 0,
    skippedFresh: 0,
    skippedTemp: 0,
    unsupported: 0,
    errors: [],
    files: [],
  };
  await fs.mkdir(root, { recursive: true });

  for (const full of await listFiles(root, root)) {
    const rel = path.relative(root, full);
    const name = path.basename(full);
    if (isTempFile(name)) {
      result.skippedTemp++;
      continue;
    }
    try {
      const stat = await fs.stat(full);
      if (now - stat.mtimeMs < FRESH_FILE_MS) {
        result.skippedFresh++;
        continue;
      }
      if (stat.size === 0 || stat.size > MAX_FILE_BYTES) {
        result.unsupported++;
        result.files.push({ path: rel, status: "unsupported" });
        continue;
      }
      const buffer = await fs.readFile(full);
      if (!detectFileType(buffer, name)) {
        result.unsupported++;
        result.files.push({ path: rel, status: "unsupported" });
        continue;
      }
      const sha256 = createHash("sha256").update(buffer).digest("hex");
      const existing = await prisma.document.findUnique({
        where: { sha256 },
        select: { id: true, source: true },
      });
      let documentId: string;
      if (existing) {
        documentId = existing.id;
        if (!options.moveImported) {
          // Left in place on purpose: seen on every scan, so stay quiet
          result.alreadyImported++;
          continue;
        }
        if (existing.source === "folder") {
          result.alreadyImported++;
          result.files.push({
            path: rel,
            status: "already-imported",
            documentId,
          });
        } else {
          result.duplicates++;
          result.files.push({ path: rel, status: "duplicate", documentId });
        }
      } else {
        const { document, duplicate } = await ingestDocument({
          buffer,
          filename: name,
          source: "folder",
          sourceRef: `folder:${rel}:${sha256}`,
          capturedAt: stat.mtime,
          background: true,
          hints: {
            "file name in watch folder": rel,
          },
        });
        documentId = document.id;
        if (duplicate) result.duplicates++;
        else result.imported++;
        result.files.push({
          path: rel,
          status: duplicate ? "duplicate" : "imported",
          documentId,
        });
      }
      if (options.moveImported) {
        await moveFile(full, await importedPath(root, rel));
        result.moved++;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.errors.push(`${rel}: ${message}`);
      result.files.push({ path: rel, status: "error", error: message });
    }
  }
  result.files = result.files.slice(-50);
  return result;
}

/** Run the configured watch folder (job handler / daily sync / button). */
export async function runWatchFolder(
  options: { force?: boolean } = {},
): Promise<WatchFolderResult | { skipped: string }> {
  const settings = await prisma.settings.findFirst({
    select: {
      id: true,
      watchFolderEnabled: true,
      watchFolderPath: true,
      watchFolderMoveImported: true,
    },
  });
  if (!settings?.watchFolderEnabled && !options.force) {
    return { skipped: "Watch folder is off" };
  }
  let result: WatchFolderResult;
  try {
    // Recorded as a run (not thrown) so the scheduler waits its interval
    if (!isStorageConfigured()) {
      throw new Error("Document storage (S3) is not configured");
    }
    result = await scanWatchFolder({
      folder: resolveWatchFolderPath(settings?.watchFolderPath),
      moveImported: settings?.watchFolderMoveImported ?? true,
    });
  } catch (error) {
    result = {
      at: new Date().toISOString(),
      folder: resolveWatchFolderPath(settings?.watchFolderPath),
      imported: 0,
      duplicates: 0,
      alreadyImported: 0,
      moved: 0,
      skippedFresh: 0,
      skippedTemp: 0,
      unsupported: 0,
      errors: [error instanceof Error ? error.message : String(error)],
      files: [],
    };
  }
  if (settings) {
    await prisma.settings.update({
      where: { id: settings.id },
      data: {
        watchFolderLastRun: new Date(),
        watchFolderLastResult: result as unknown as Prisma.InputJsonValue,
      },
    });
  }
  return result;
}
