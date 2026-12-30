import { randomUUID } from "node:crypto";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import prisma from "../prisma";
import { DOCUMENT_SOURCE } from "./constants";
import { embedTexts } from "./llm";

/**
 * Index a document into DocumentChunk for semantic search.
 *
 * Chunks are split per page (so results can cite the page) and each one
 * starts with a short metadata header (title, type, sender, people, date,
 * tags). The header is part of the embedded text, which lets searches like
 * "Sarah's eye exam" or "Green Mountain Power 2025" match on metadata, and it
 * gives the chat model context for every retrieved chunk.
 */

export { DOCUMENT_SOURCE };

const splitter = new RecursiveCharacterTextSplitter({
  chunkSize: 1200,
  chunkOverlap: 150,
});

export function documentPath(documentId: string): string {
  return `document://${documentId}`;
}

export async function indexDocument(documentId: string): Promise<number> {
  const doc = await prisma.document.findUniqueOrThrow({
    where: { id: documentId },
    include: {
      pages: { orderBy: { pageNumber: "asc" } },
      documentType: true,
      correspondent: true,
      people: { include: { person: true } },
      tags: { include: { tag: true } },
    },
  });

  const date = doc.documentDate
    ? doc.documentDate.toISOString().slice(0, 10)
    : null;
  const approvedTags = doc.tags
    .filter((t) => t.tag.status === "approved")
    .map((t) => t.tag.name);
  const header = [
    `Document: ${doc.title}`,
    doc.documentType ? `Type: ${doc.documentType.name}` : null,
    doc.correspondent ? `From: ${doc.correspondent.name}` : null,
    doc.people.length
      ? `For: ${doc.people.map((p) => p.person.name).join(", ")}`
      : null,
    date ? `Date: ${date}` : null,
    approvedTags.length ? `Tags: ${approvedTags.join(", ")}` : null,
  ]
    .filter(Boolean)
    .join(" | ");

  const pieces: Array<{
    content: string;
    pageNumber: number | null;
    chunkType: string;
  }> = [];
  if (doc.summary) {
    pieces.push({
      content: `${header}\nSummary: ${doc.summary}`,
      pageNumber: null,
      chunkType: "summary",
    });
  }
  const multiPage = doc.pages.length > 1;
  for (const page of doc.pages) {
    const text = page.text.trim();
    if (!text || text === "[blank page]") continue;
    const parts = await splitter.splitText(text);
    for (const part of parts) {
      pieces.push({
        content: `${header}${multiPage ? ` | Page ${page.pageNumber}` : ""}\n\n${part}`,
        pageNumber: page.pageNumber,
        chunkType: "content",
      });
    }
  }

  const vectors = await embedTexts(pieces.map((p) => p.content));
  const filePath = documentPath(doc.id);

  await prisma.$transaction(
    async (tx) => {
      await tx.documentChunk.deleteMany({ where: { documentId: doc.id } });
      for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i];
        const vector = `[${vectors[i].join(",")}]`;
        await tx.$executeRaw`
          INSERT INTO "DocumentChunk" (
            id, content, embedding, source, "fileName", "filePath", "fileType",
            "documentId", "pageNumber", "chunkIndex", "totalChunks", "chunkType",
            "documentDate", "embeddingVersion", "lastEmbedded", "createdAt", "updatedAt"
          ) VALUES (
            ${randomUUID()}, ${p.content}, ${vector}::vector, ${DOCUMENT_SOURCE},
            ${doc.title}, ${filePath}, ${doc.mimeType},
            ${doc.id}, ${p.pageNumber}, ${i}, ${pieces.length}, ${p.chunkType},
            ${date}, 1, NOW(), NOW(), NOW()
          )
        `;
      }
    },
    { timeout: 120_000 },
  );
  return pieces.length;
}
