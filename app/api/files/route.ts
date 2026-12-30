import fs from "node:fs/promises";
import path from "node:path";
import { type NextRequest, NextResponse } from "next/server";
import { deleteFileIndex, indexFile } from "@/lib/indexer";
import prisma from "@/lib/prisma";
import { resolveInsideDocumentsRoot } from "@/lib/pathSafety";
import { requireAdmin, requireAuth } from "@/lib/session";

// Sources the Files page doesn't show. Paperless documents and old vision-OCR
// uploads now live in the document library; any leftover rows are only
// waiting to be imported or migrated from Documents → Manage. ("uploaded"
// rows stay visible: those are vault files under "File Uploads/".)
const HIDDEN_SOURCES = ["paperless", "custom_ocr"];

export async function GET(req: NextRequest) {
  try {
    // Require authentication to view files
    await requireAuth(req);

    // Parse pagination params
    const { searchParams } = new URL(req.url);
    const offset = parseInt(searchParams.get("offset") || "0", 10);
    const limit = parseInt(searchParams.get("limit") || "100", 10);

    // Limit max to prevent abuse
    const safeLimit = Math.min(limit, 500);

    const files = await prisma.indexedFile.findMany({
      where: { source: { notIn: HIDDEN_SOURCES } },
      orderBy: { lastIndexed: "desc" },
      skip: offset,
      take: safeLimit,
      include: {
        documentTags: {
          include: {
            tag: true,
          },
        },
      },
    });

    // Flag files changed on disk since they were last indexed
    const filesWithStatus = await Promise.all(
      files.map(async (file) => {
        const tags = file.documentTags.map((dt) => dt.tag.name);
        try {
          const stats = await fs.stat(file.filePath);
          const needsReindexing = stats.mtime > file.lastIndexed;
          return { ...file, needsReindexing, tags };
        } catch (_error) {
          // File might have been deleted
          return { ...file, needsReindexing: false, fileMissing: true, tags };
        }
      }),
    );

    return NextResponse.json(filesWithStatus);
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Error fetching files:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    // Re-indexing reads the file from disk: admin only, and only inside the
    // documents folder.
    await requireAdmin(req);
    const { filePath } = await req.json();

    if (!filePath || typeof filePath !== "string") {
      return NextResponse.json({ error: "Missing filePath" }, { status: 400 });
    }

    if (!resolveInsideDocumentsRoot(filePath)) {
      return NextResponse.json(
        { error: "Path is outside the documents folder" },
        { status: 400 },
      );
    }

    await indexFile(filePath);
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "Unauthorized") {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
      if (error.message.startsWith("Forbidden")) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }
    console.error("Error re-indexing file:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const session = await requireAuth(req);
    const { searchParams } = new URL(req.url);
    const filePath = searchParams.get("path");

    if (!filePath) {
      return NextResponse.json(
        { error: "Missing path parameter" },
        { status: 400 },
      );
    }

    // Only files that are actually in the index can be deleted
    const fileRecord = await prisma.indexedFile.findUnique({
      where: { filePath },
      select: { uploadedBy: true, source: true },
    });

    if (!fileRecord) {
      return NextResponse.json({ error: "File not found" }, { status: 404 });
    }

    const isAdmin = session.user.role === "admin";
    const isOwner = fileRecord.uploadedBy === session.user.id;
    const isUserUpload = fileRecord.source === "uploaded";

    // Permission check:
    // - Admins can delete anything
    // - Users can only delete their own uploads
    // - Synced/local files require admin
    if (!isAdmin && (!isUserUpload || !isOwner)) {
      return NextResponse.json(
        { error: "Forbidden: You can only delete your own uploaded files" },
        { status: 403 },
      );
    }

    // Delete from index
    await deleteFileIndex(filePath);

    // Old text uploads lived under "File Uploads/" in the vault: remove the
    // file too, or the next sync would index it again. Only ever unlink
    // inside the documents folder.
    const diskPath = resolveInsideDocumentsRoot(filePath);
    if (diskPath?.includes(`${path.sep}File Uploads${path.sep}`)) {
      try {
        await fs.unlink(diskPath);
        console.log(`Deleted file from disk: ${diskPath}`);
      } catch (err: any) {
        if (err.code === "ENOENT") {
          console.warn(`File not found on disk: ${diskPath}`);
        } else {
          console.error(`Error deleting file from disk: ${diskPath}`, err);
          // We don't fail the request if disk delete fails, but we log it
        }
      }
    }

    return NextResponse.json({
      success: true,
      message: "File deleted successfully",
    });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "Unauthorized") {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }
    }
    console.error("Error deleting file:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 },
    );
  }
}
