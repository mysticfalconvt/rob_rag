import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config";
import prisma from "../prisma";
import { PROCESS_JOB } from "./constants";
import { ingestDocument } from "./ingest";

/**
 * One-time migration of documents stored the old way into the library:
 *  - custom_ocr rows (vision-OCR'd uploads and Paperless re-OCRs) whose
 *    originals live in DOCUMENTS_FOLDER_PATH/Custom_Docs/originals
 *  - files uploaded into DOCUMENTS_FOLDER_PATH/File Uploads (source "uploaded")
 *
 * Originals go to object storage and are re-processed by the new pipeline.
 * The old IndexedFile rows are removed when each new document finishes
 * processing. Files on disk are left alone (moved aside for File Uploads so
 * the folder scanner does not index them again).
 * The Obsidian vault and other synced notes are not touched.
 */

export const LEGACY_MIGRATE_JOB = "legacy.migrate";

export interface LegacyItem {
  filePath: string;
  title: string;
  source: "upload" | "paperless";
  sourceRef?: string;
  diskPath: string | null;
  kind: "custom_ocr" | "uploaded";
}

/** Old rows store absolute container paths; map them onto the current folder. */
async function resolveDiskPath(stored: string | null): Promise<string | null> {
  if (!stored) return null;
  try {
    await fs.access(stored);
    return stored;
  } catch {
    // fall through
  }
  for (const marker of ["/Custom_Docs/", "/File Uploads/"]) {
    const i = stored.indexOf(marker);
    if (i >= 0) {
      const candidate = path.join(
        config.DOCUMENTS_FOLDER_PATH,
        stored.slice(i + 1),
      );
      try {
        await fs.access(candidate);
        return candidate;
      } catch {
        // keep looking
      }
    }
  }
  return null;
}

/**
 * Old index paths already handed to the pipeline. Their old rows stay until
 * the new document is processed, so they must not be listed (or re-queued)
 * as still to migrate. Uploaded files have also been moved by then.
 */
export async function legacyPathsInProgress(): Promise<Set<string>> {
  const jobs = await prisma.job.findMany({
    where: { type: PROCESS_JOB, status: { in: ["queued", "running"] } },
    select: { payload: true },
  });
  const paths = new Set<string>();
  for (const j of jobs) {
    const p = (j.payload as { legacyFilePath?: string | null } | null)
      ?.legacyFilePath;
    if (p) paths.add(p);
  }
  return paths;
}

export async function planLegacyMigration(): Promise<LegacyItem[]> {
  const inProgress = await legacyPathsInProgress();
  const rows = await prisma.indexedFile.findMany({
    where: {
      OR: [
        { source: "custom_ocr" },
        { source: "uploaded" },
        { filePath: { contains: "/File Uploads/" } },
      ],
    },
    orderBy: { createdAt: "asc" },
  });
  const items: LegacyItem[] = [];
  for (const row of rows) {
    if (inProgress.has(row.filePath)) continue;
    const paperlessId =
      row.paperlessId ??
      (row.filePath.startsWith("paperless://")
        ? Number(row.filePath.slice("paperless://".length))
        : null);
    if (row.source === "custom_ocr") {
      items.push({
        filePath: row.filePath,
        title:
          row.paperlessTitle ||
          path.basename(row.originalDocPath || row.filePath),
        source: paperlessId ? "paperless" : "upload",
        sourceRef: paperlessId ? `paperless:${paperlessId}` : undefined,
        diskPath: await resolveDiskPath(row.originalDocPath),
        kind: "custom_ocr",
      });
    } else {
      items.push({
        filePath: row.filePath,
        title: path.basename(row.filePath),
        source: "upload",
        diskPath: await resolveDiskPath(row.filePath),
        kind: "uploaded",
      });
    }
  }
  return items;
}

export async function runLegacyMigration(
  onProgress?: (fraction: number) => Promise<void>,
) {
  const items = await planLegacyMigration();
  const summary = {
    total: items.length,
    queued: 0,
    duplicates: 0,
    missingFile: [] as string[],
    errors: [] as string[],
  };

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    try {
      if (!item.diskPath) {
        summary.missingFile.push(item.filePath);
        continue;
      }
      const row = await prisma.indexedFile.findUnique({
        where: { filePath: item.filePath },
        include: { documentTags: { include: { tag: true } } },
      });
      const buffer = await fs.readFile(item.diskPath);
      const oldTags = row?.documentTags.map((t) => t.tag.name) ?? [];
      const { duplicate, document } = await ingestDocument({
        buffer,
        filename: path.basename(item.diskPath),
        background: true,
        source: item.source,
        sourceRef: item.sourceRef,
        title: item.kind === "custom_ocr" ? item.title : undefined,
        importedAt: row?.createdAt,
        // Paperless originals came from its archive (with Paperless' own OCR
        // layer); re-OCR them with the vision model as agreed.
        forceOcr: item.source === "paperless",
        legacyFilePath: item.filePath,
        hints: {
          title: row?.paperlessTitle,
          documentType: row?.documentType,
          documentDate: row?.extractedDate?.toISOString().slice(0, 10),
          correspondent: row?.paperlessCorrespondent,
          tags: oldTags.length ? oldTags.join(", ") : null,
        },
      });
      if (duplicate) {
        summary.duplicates++;
        // Already in the library: just drop the old index entry
        if (document.status === "ready") {
          const { removeLegacyIndex } = await import("./process");
          await removeLegacyIndex(item.filePath);
        }
      } else {
        summary.queued++;
      }
      // Keep the folder scanner from re-indexing migrated uploads
      if (item.kind === "uploaded") {
        const dir = path.join(path.dirname(item.diskPath), ".migrated");
        await fs.mkdir(dir, { recursive: true });
        await fs.rename(
          item.diskPath,
          path.join(dir, path.basename(item.diskPath)),
        );
      }
    } catch (error) {
      summary.errors.push(
        `${item.filePath}: ${error instanceof Error ? error.message : error}`,
      );
    }
    await onProgress?.((i + 1) / items.length);
  }
  return summary;
}
