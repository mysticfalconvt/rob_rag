import path from "node:path";
import { config } from "./config";

/** Absolute path of the configured documents folder (no trailing separator). */
export function documentsRoot(): string {
  return path.resolve(config.DOCUMENTS_FOLDER_PATH);
}

/**
 * Whether `candidate` resolves to a path strictly inside `root`. Uses
 * path.resolve (collapses `..` and `.`) and a prefix check that includes the
 * separator, so `/docs-evil` is not treated as inside `/docs`.
 */
export function isPathInside(candidate: string, root: string): boolean {
  if (typeof candidate !== "string" || !candidate || candidate.includes("\0")) {
    return false;
  }
  const resolvedRoot = path.resolve(root);
  // Relative paths resolve against the working directory, as fs would.
  const resolved = path.resolve(candidate);
  return resolved.startsWith(resolvedRoot + path.sep);
}

/**
 * Resolve a client-supplied disk path and confirm it is inside the documents
 * folder. Returns the normalized absolute path, or null when it escapes.
 */
export function resolveInsideDocumentsRoot(candidate: string): string | null {
  const root = documentsRoot();
  if (!isPathInside(candidate, root)) return null;
  return path.resolve(candidate);
}
