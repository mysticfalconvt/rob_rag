import fs from "node:fs/promises";
import { type NextRequest, NextResponse } from "next/server";
import { readFileContent } from "@/lib/files";
import { eventTimeLines } from "@/lib/googleCalendar";
import { resolveInsideDocumentsRoot } from "@/lib/pathSafety";
import prisma from "@/lib/prisma";
import { requireAuth } from "@/lib/session";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  try {
    await requireAuth(req);
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { path } = await params;
    // Decode the path segments and join them
    const decodedPath = path
      .map((segment) => decodeURIComponent(segment))
      .join("/");
    // Goodreads and Calendar paths (linked from chat citations) come as a
    // single encoded segment; local paths may or may not have a leading slash
    const filePath =
      decodedPath.startsWith("/") ||
      decodedPath.startsWith("goodreads:") ||
      decodedPath.startsWith("calendar/")
        ? decodedPath
        : `/${decodedPath}`;

    // Check if this is a Google Calendar event
    if (filePath.startsWith("calendar/")) {
      // Extract calendarId and eventId from path: calendar/{calendarId}/{eventId}
      const parts = filePath.replace("calendar/", "").split("/");
      if (parts.length !== 2) {
        return NextResponse.json(
          { error: "Invalid calendar path format" },
          { status: 400 },
        );
      }

      const [calendarId, eventId] = parts;

      // Fetch event from database
      const event = await prisma.calendarEvent.findUnique({
        where: { eventId },
      });

      if (!event) {
        return NextResponse.json({ error: "Event not found" }, { status: 404 });
      }

      // Parse attendees
      let attendeeList: string[] = [];
      if (event.attendees) {
        try {
          const attendees = JSON.parse(event.attendees);
          attendeeList = attendees
            .map((a: any) => a.email || a.displayName)
            .filter(Boolean);
        } catch (e) {
          console.error("Error parsing attendees:", e);
        }
      }

      // Format event content as markdown
      const content = `# ${event.title}

**Calendar:** ${event.calendarName || "Unknown"}

${eventTimeLines(event.startTime, event.endTime)
  .replace(/^(\w+):/gm, "**$1:**")
  .replace(/\n/g, "\n\n")}

${event.location ? `**Location:** ${event.location}\n` : ""}
${attendeeList.length > 0 ? `**Attendees:** ${attendeeList.join(", ")}\n` : ""}
${event.description ? `\n## Description\n\n${event.description}` : ""}
${event.htmlLink ? `\n---\n\n[View in Google Calendar](${event.htmlLink})` : ""}`;

      // Get file ID and tags for this calendar event
      const fileRecord = await prisma.indexedFile.findUnique({
        where: { filePath },
        include: {
          documentTags: {
            include: { tag: true },
          },
        },
      });

      return NextResponse.json({
        fileId: fileRecord?.id,
        fileName: event.title,
        filePath,
        fileType: "google-calendar",
        content,
        source: "google-calendar",
        tags:
          fileRecord?.documentTags.map((dt) => ({
            id: dt.tag.id,
            name: dt.tag.name,
            status: dt.tag.status,
            color: dt.tag.color,
          })) || [],
        metadata: {
          chunkCount: 1,
          lastIndexed: event.lastEmbedded || event.updatedAt,
          eventStartTime: event.startTime.toISOString(),
          eventEndTime: event.endTime.toISOString(),
          eventLocation: event.location,
          eventAttendees: attendeeList.join(", "),
          calendarName: event.calendarName,
        },
      });
    }

    // Check if this is a Goodreads book
    if (filePath.startsWith("goodreads://")) {
      // Extract userId and bookId from path: goodreads://userId/bookId
      const parts = filePath.replace("goodreads://", "").split("/");
      if (parts.length !== 2) {
        return NextResponse.json(
          { error: "Invalid Goodreads path format" },
          { status: 400 },
        );
      }

      const [userId, bookId] = parts;

      // Fetch book from database
      const book = await prisma.goodreadsBook.findUnique({
        where: { id: bookId },
        include: {
          user: {
            select: {
              name: true,
              email: true,
            },
          },
        },
      });

      if (!book) {
        return NextResponse.json({ error: "Book not found" }, { status: 404 });
      }

      // Parse shelves
      let shelves: string[] = [];
      if (book.shelves) {
        try {
          shelves = JSON.parse(book.shelves);
        } catch (e) {
          // Fallback for comma-separated format
          shelves = book.shelves
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
        }
      }

      // Parse read dates
      let readDates: string[] = [];
      if (book.readDates) {
        try {
          readDates = JSON.parse(book.readDates);
        } catch (e) {
          console.error("Error parsing readDates:", e);
        }
      }

      // Format book content as markdown
      const content = `# ${book.title}

**Author:** ${book.author}${book.additionalAuthors ? ` (with ${book.additionalAuthors})` : ""}

${book.userRating ? `**My Rating:** ${"⭐".repeat(book.userRating)}` : ""}

${book.averageRating ? `**Average Rating:** ${book.averageRating.toFixed(2)} / 5` : ""}

${readDates.length > 0 ? `**Read Dates:** ${readDates.map((d) => new Date(d).toLocaleDateString()).join(", ")}` : book.dateRead ? `**Date Read:** ${new Date(book.dateRead).toLocaleDateString()}` : ""}

${book.dateAdded ? `**Date Added:** ${new Date(book.dateAdded).toLocaleDateString()}` : ""}

${book.readCount && book.readCount > 1 ? `**Read Count:** ${book.readCount} times` : ""}

${shelves.length > 0 ? `**Shelves:** ${shelves.join(", ")}` : ""}

${book.pages ? `**Pages:** ${book.pages}` : ""}

${book.yearPublished ? `**Year Published:** ${book.yearPublished}` : ""}

${book.isbn ? `**ISBN:** ${book.isbn}` : ""}

${book.isbn13 ? `**ISBN13:** ${book.isbn13}` : ""}

${book.goodreadsBookId ? `**Goodreads Book ID:** ${book.goodreadsBookId}` : ""}

${book.reviewText ? `## My Review\n\n${book.reviewText}` : ""}

${book.privateNotes ? `## Private Notes\n\n${book.privateNotes}` : ""}

---

*From ${book.user.name}'s Goodreads library*`;

      // Get file ID and tags for this Goodreads book
      const fileRecord = await prisma.indexedFile.findUnique({
        where: { filePath },
        include: {
          documentTags: {
            include: { tag: true },
          },
        },
      });

      return NextResponse.json({
        fileId: fileRecord?.id,
        fileName: book.title,
        filePath,
        fileType: "goodreads",
        content,
        source: "goodreads",
        goodreadsBookId: book.goodreadsBookId,
        tags:
          fileRecord?.documentTags.map((dt) => ({
            id: dt.tag.id,
            name: dt.tag.name,
            status: dt.tag.status,
            color: dt.tag.color,
          })) || [],
        metadata: {
          author: book.author,
          rating: book.userRating,
          dateRead: book.dateRead,
          dateAdded: book.dateAdded,
          shelves,
          userName: book.user.name,
          chunkCount: 1,
          lastIndexed: book.updatedAt,
        },
      });
    }

    // Disk paths must be inside the documents folder
    if (!resolveInsideDocumentsRoot(filePath)) {
      return NextResponse.json(
        { error: "File not found in index" },
        { status: 404 },
      );
    }

    // Get file metadata from database
    const fileRecord = await prisma.indexedFile.findUnique({
      where: { filePath },
      include: {
        documentTags: {
          include: { tag: true },
        },
      },
    });

    if (!fileRecord) {
      return NextResponse.json(
        { error: "File not found in index" },
        { status: 404 },
      );
    }

    // Paperless documents and old vision-OCR uploads now live in the
    // document library; leftover rows are only waiting to be imported.
    if (
      fileRecord.source === "paperless" ||
      fileRecord.source === "custom_ocr"
    ) {
      return NextResponse.json(
        {
          error:
            "This document has moved to the document library. Import or migrate it from Documents → Manage.",
        },
        { status: 404 },
      );
    }

    // Local file handling
    const { content } = await readFileContent(filePath);
    const stats = await fs.stat(filePath);

    return NextResponse.json({
      fileId: fileRecord.id,
      fileName: filePath.split("/").pop(),
      filePath,
      fileType: filePath.split(".").pop() || "txt",
      content,
      source: "local",
      tags: fileRecord.documentTags.map((dt) => ({
        id: dt.tag.id,
        name: dt.tag.name,
        status: dt.tag.status,
        color: dt.tag.color,
      })),
      metadata: {
        size: stats.size,
        lastModified: stats.mtime,
        chunkCount: fileRecord.chunkCount,
        lastIndexed: fileRecord.lastIndexed,
      },
    });
  } catch (error) {
    console.error("Error fetching file:", error);
    return NextResponse.json(
      { error: "Failed to fetch file" },
      { status: 500 },
    );
  }
}
