import { generateEmbedding } from "./ai";
import { config } from "./config";
import {
  getAllFiles,
  getFileHash,
  processFile,
  processPaperlessDocument,
} from "./files";
import prisma from "./prisma";

export async function indexFile(filePath: string, uploadedBy?: string) {
  try {
    console.log(`Indexing file: ${filePath}`);

    // 1. Check if file needs indexing (hash check)
    const currentHash = await getFileHash(filePath);
    const existingRecord = await prisma.indexedFile.findUnique({
      where: { filePath },
    });

    if (
      existingRecord &&
      existingRecord.fileHash === currentHash &&
      existingRecord.status === "indexed"
    ) {
      console.log(`File ${filePath} is already up to date.`);
      return;
    }

    // 2. Process file into chunks
    const chunks = await processFile(filePath);
    console.log(`Generated ${chunks.length} chunks for ${filePath}`);

    // 3. Determine file source based on path
    const isUploaded = filePath.includes("/File Uploads/");
    const isNote = filePath.includes("/Notes/");
    const source = isUploaded ? "uploaded" : isNote ? "user_note" : "synced";

    // 4. Delete old chunks for this file if they exist
    await prisma.documentChunk.deleteMany({
      where: { filePath },
    });

    // 5. Get tags for this document to include in embeddings
    let documentTags: string[] = [];
    const fileRecord = await prisma.indexedFile.findUnique({
      where: { filePath },
      include: {
        documentTags: {
          include: { tag: true },
        },
      },
    });
    if (fileRecord?.documentTags) {
      documentTags = fileRecord.documentTags.map((dt) => dt.tag.name);
    }

    // 5. Generate embeddings and create DocumentChunks
    let chunksCreated = 0;
    const { v4: uuidv4 } = await import("uuid");

    for (const chunk of chunks) {
      // Skip if content is empty or too large
      if (!chunk.content || chunk.content.length === 0) {
        console.warn(`Skipping empty chunk for ${filePath}`);
        continue;
      }
      if (chunk.content.length > 100000) {
        console.warn(`Skipping oversized chunk for ${filePath}`);
        continue;
      }

      // Append tags to content for embedding if tags exist
      let contentWithTags = chunk.content;
      if (documentTags.length > 0) {
        contentWithTags = `${chunk.content}\n\nTags: ${documentTags.join(", ")}`;
      }

      const embedding = await generateEmbedding(contentWithTags);
      const chunkId = uuidv4();
      const embeddingStr = `[${embedding.join(",")}]`;

      // Create DocumentChunk with pgvector embedding using raw SQL
      await prisma.$executeRaw`
        INSERT INTO "DocumentChunk" (
          id, content, embedding, source, "fileName", "filePath", "fileType",
          "chunkIndex", "totalChunks", "embeddingVersion", "lastEmbedded",
          "createdAt", "updatedAt"
        ) VALUES (
          ${chunkId}, ${chunk.content}, ${embeddingStr}::vector, ${source},
          ${chunk.metadata.fileName}, ${chunk.metadata.filePath}, ${chunk.metadata.fileType},
          ${chunk.metadata.chunkIndex}, ${chunk.metadata.totalChunks}, ${1}, NOW(), NOW(), NOW()
        )
      `;
      chunksCreated++;
    }

    console.log(`Created ${chunksCreated} chunks in PostgreSQL`);

    // 6. Update IndexedFile
    await prisma.indexedFile.upsert({
      where: { filePath },
      update: {
        fileHash: currentHash,
        lastModified: new Date(), // Ideally get from fs.stat
        lastIndexed: new Date(),
        chunkCount: chunks.length,
        status: "indexed",
        source,
        ...(uploadedBy && { uploadedBy }),
      },
      create: {
        filePath,
        fileHash: currentHash,
        lastModified: new Date(),
        chunkCount: chunks.length,
        status: "indexed",
        source,
        ...(uploadedBy && { uploadedBy }),
      },
    });

    console.log(`Successfully indexed ${filePath}`);
  } catch (error) {
    console.error(`Error indexing ${filePath}:`, error);
    // Update status to error
    await prisma.indexedFile.upsert({
      where: { filePath },
      update: { status: "error" },
      create: {
        filePath,
        fileHash: "error",
        lastModified: new Date(),
        chunkCount: 0,
        status: "error",
      },
    });
    throw error;
  }
}

export async function deleteFileIndex(filePath: string) {
  try {
    console.log(`Deleting index for: ${filePath}`);

    // Delete DocumentChunks (cascades from IndexedFile if linked)
    await prisma.documentChunk.deleteMany({
      where: { filePath },
    });

    // Delete from IndexedFile
    await prisma.indexedFile.delete({
      where: { filePath },
    });

    console.log(`Successfully deleted index for ${filePath}`);
  } catch (error) {
    console.error(`Error deleting index for ${filePath}:`, error);
    throw error;
  }
}

/**
 * Remove IndexedFile records for disk-backed sources whose files
 * are no longer found by the scanner (deleted or now excluded).
 * Returns the number of records cleaned up.
 */
export async function cleanupStaleFileIndexes(
  currentFiles?: string[],
): Promise<number> {
  // If no file list provided, scan fresh
  const allFiles =
    currentFiles || (await getAllFiles(config.DOCUMENTS_FOLDER_PATH));
  const allFilesSet = new Set(allFiles);

  // Build patterns for system-excluded directories to catch any source
  const { SYSTEM_EXCLUDED_DIRS } = await import("./files");
  const excludedPathSegments = SYSTEM_EXCLUDED_DIRS.map((d) => `/${d}/`);

  // Find all disk-backed indexed files (real filesystem paths, not virtual like paperless:// or uploaded://)
  const dbFiles = await prisma.indexedFile.findMany({
    where: {
      filePath: { startsWith: "/" }, // Only real filesystem paths
    },
    select: { filePath: true, source: true },
  });

  // Safety guard: if the documents folder looks empty or unmounted (a share
  // that didn't come up, a permissions problem), the scan finds nothing and
  // every indexed note would be deleted — and then all re-embedded once the
  // share is back. Refuse when the scan lost most of what's indexed.
  const missing = dbFiles.filter(
    (f) =>
      !allFilesSet.has(f.filePath) &&
      !excludedPathSegments.some((seg) => f.filePath.includes(seg)),
  ).length;
  if (
    dbFiles.length >= 20 &&
    (allFiles.length === 0 || missing / dbFiles.length > 0.5)
  ) {
    const message = `Skipped cleanup: the scan of ${config.DOCUMENTS_FOLDER_PATH} found ${allFiles.length} files but ${missing} of ${dbFiles.length} indexed files are missing. Is the folder mounted?`;
    console.error(`[Indexer] ${message}`);
    throw new Error(message);
  }

  let deleted = 0;
  for (const dbFile of dbFiles) {
    // Remove if file is inside a system-excluded directory (regardless of source)
    const inExcludedDir = excludedPathSegments.some((seg) =>
      dbFile.filePath.includes(seg),
    );

    // Remove if file is no longer found by the scanner
    const notInScan = !allFilesSet.has(dbFile.filePath);

    if (inExcludedDir || notInScan) {
      try {
        await deleteFileIndex(dbFile.filePath);
        deleted++;
        console.log(
          `Cleaned up stale index: ${dbFile.filePath} (source: ${dbFile.source}, reason: ${inExcludedDir ? "excluded dir" : "not in scan"})`,
        );
      } catch (error) {
        console.error(
          `Failed to delete stale index for ${dbFile.filePath}:`,
          error,
        );
      }
    }
  }

  if (deleted > 0) {
    console.log(`Cleanup complete: removed ${deleted} stale file indexes`);
  }

  return deleted;
}

export async function scanAllFiles() {
  console.log("Starting full scan...");

  // 1. Scan local files
  const allFiles = await getAllFiles(config.DOCUMENTS_FOLDER_PATH);

  let localIndexed = 0;
  for (const filePath of allFiles) {
    try {
      console.log(`Indexing file ${filePath}...`);
      await indexFile(filePath);
      console.log(`✅ Indexed ${filePath}`);
      localIndexed++;
    } catch (error) {
      console.error(`Failed to index ${filePath} during scan:`, error);
    }
  }

  // 2. Remove stale local files (deleted from disk or now excluded from scanning)
  let localDeleted = 0;
  try {
    localDeleted = await cleanupStaleFileIndexes(allFiles);
  } catch (error) {
    // Guard tripped (folder empty/unmounted): keep the index, report it
    console.error("[Indexer] Stale cleanup skipped:", error);
  }

  console.log(
    `Local scan complete. Indexed: ${localIndexed}, Deleted: ${localDeleted}`,
  );

  console.log(`Full scan complete. Local: ${localIndexed}/${localDeleted}`);
  return { localIndexed, localDeleted };
}
