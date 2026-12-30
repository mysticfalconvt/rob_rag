import { type NextRequest, NextResponse } from "next/server";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import {
  groupTimeline,
  mentionsName,
  type TimelineItem,
} from "@/lib/documents/timeline";
import {
  VISIBILITY_PRIVATE,
  visibleDocumentWhere,
} from "@/lib/documents/visibility";
import prisma from "@/lib/prisma";

const day = (d: Date) => d.toISOString().slice(0, 10);

/**
 * GET /api/library/people/[id]/timeline
 * A household person's documents by date (documentDate, else when added),
 * plus their Goodreads reads (if they have a profile) and calendar events
 * whose title names them. Private documents follow the usual rules.
 * Query: type (document type id) to show only that type; books=0, events=0
 * to leave those out.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const p = req.nextUrl.searchParams;

  const person = await prisma.person.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      aliases: true,
      relationship: true,
      goodreadsUser: { select: { id: true } },
    },
  });
  if (!person) return jsonError("Person not found", 404);

  const typeFilter = p.get("type");
  const docs = await prisma.document.findMany({
    where: {
      AND: [
        { people: { some: { personId: id } } },
        { status: { not: "error" } },
        visibleDocumentWhere(auth.user.id),
      ],
    },
    select: {
      id: true,
      title: true,
      documentDate: true,
      importedAt: true,
      visibility: true,
      documentType: { select: { id: true, name: true } },
      correspondent: { select: { name: true } },
    },
    take: 2000,
  });

  // Type counts for the filter chips come from all of the person's documents
  const typeCounts = new Map<
    string,
    { id: string; name: string; count: number }
  >();
  for (const d of docs) {
    if (!d.documentType) continue;
    const t = typeCounts.get(d.documentType.id) ?? {
      ...d.documentType,
      count: 0,
    };
    t.count++;
    typeCounts.set(d.documentType.id, t);
  }

  const items: TimelineItem[] = docs
    .filter((d) => !typeFilter || d.documentType?.id === typeFilter)
    .map((d) => ({
      kind: "document" as const,
      id: d.id,
      date: day(d.documentDate ?? d.importedAt),
      dateApprox: !d.documentDate,
      title: d.title,
      typeName: d.documentType?.name ?? null,
      subtitle: d.correspondent?.name ?? null,
      href: `/documents/${d.id}`,
      private: d.visibility === VISIBILITY_PRIVATE,
    }));

  const wantBooks = !typeFilter && p.get("books") !== "0";
  const wantEvents = !typeFilter && p.get("events") !== "0";
  let bookCount = 0;
  let eventCount = 0;

  if (wantBooks && person.goodreadsUser) {
    const books = await prisma.goodreadsBook.findMany({
      where: { userId: person.goodreadsUser.id, dateRead: { not: null } },
      select: { id: true, title: true, author: true, dateRead: true },
      orderBy: { dateRead: "desc" },
      take: 1000,
    });
    bookCount = books.length;
    for (const b of books) {
      if (!b.dateRead) continue;
      items.push({
        kind: "book",
        id: b.id,
        date: day(b.dateRead),
        title: b.title,
        typeName: "book",
        subtitle: b.author,
        href: "/books",
      });
    }
  }

  if (wantEvents) {
    // Cheap pre-filter in SQL on the title, exact whole-word match in JS
    const names = [person.name, ...person.aliases].filter(
      (n) => n.trim().length >= 2,
    );
    if (names.length) {
      const events = await prisma.calendarEvent.findMany({
        where: {
          OR: names.map((n) => ({
            title: { contains: n.trim(), mode: "insensitive" as const },
          })),
        },
        select: { id: true, title: true, startTime: true, htmlLink: true },
        orderBy: { startTime: "desc" },
        take: 300,
      });
      for (const e of events) {
        if (!mentionsName(e.title, names)) continue;
        eventCount++;
        items.push({
          kind: "event",
          id: e.id,
          date: day(e.startTime),
          title: e.title,
          typeName: "event",
          href: e.htmlLink ?? null,
        });
      }
    }
  }

  return NextResponse.json({
    person: {
      id: person.id,
      name: person.name,
      relationship: person.relationship,
      hasGoodreads: Boolean(person.goodreadsUser),
    },
    types: [...typeCounts.values()].sort((a, b) => b.count - a.count),
    counts: { documents: docs.length, books: bookCount, events: eventCount },
    years: groupTimeline(items),
  });
}
