import { existsSync } from "node:fs";
import path from "node:path";
import { config } from "../config";

/**
 * Where the watch folder lives. Kept free of heavy imports: the notes indexer
 * (lib/files.ts) uses it to skip the folder so files are not indexed twice.
 */

export const DEFAULT_WATCH_FOLDER = "Scans Inbox";
export const IMPORTED_SUBFOLDER = "Imported";

/** Absolute path of the watch folder (relative settings resolve against the notes folder). */
export function resolveWatchFolderPath(
  setting: string | null | undefined,
  root: string = config.DOCUMENTS_FOLDER_PATH,
): string {
  const value = setting?.trim() || DEFAULT_WATCH_FOLDER;
  return path.resolve(root, value);
}

/** True when `child` is `parent` or inside it. */
export function isWithin(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Is the folder inside an Obsidian vault (a folder with ".obsidian") under
 * the notes root? Used to warn: the watch folder moves files around.
 */
export function isInsideVault(
  folder: string,
  root: string = config.DOCUMENTS_FOLDER_PATH,
): boolean {
  const absRoot = path.resolve(root);
  let dir = path.resolve(folder);
  while (isWithin(dir, absRoot)) {
    if (existsSync(path.join(dir, ".obsidian"))) return true;
    if (dir === absRoot) break;
    dir = path.dirname(dir);
  }
  return false;
}

/** Validate a watch folder setting; returns an error message or null. */
export function validateWatchFolder(
  setting: string | null | undefined,
  root: string = config.DOCUMENTS_FOLDER_PATH,
): string | null {
  const abs = resolveWatchFolderPath(setting, root);
  if (isWithin(path.resolve(root), abs)) {
    return "The watch folder cannot be the notes folder itself or contain it";
  }
  if (abs === path.parse(abs).root) return "The watch folder cannot be /";
  return null;
}
