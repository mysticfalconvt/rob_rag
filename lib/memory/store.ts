import { generateEmbedding } from "../ai";
import prisma from "../prisma";

/**
 * What the assistant remembers about each person: short facts and
 * preferences ("Rob prefers metric units", "Luna is in 3rd grade at Derby
 * Elementary"). Picked up automatically from chats (lib/memory/extract.ts),
 * saved when someone says "remember …", or written on the Memory page.
 *
 * Memories belong to one person. An admin can opt in to having everyone's
 * memories used in their own chats (AuthUser.useAllMemories).
 */

export const MEMORY_CATEGORIES = [
  "preference",
  "fact",
  "person",
  "project",
  "other",
] as const;

export const MAX_MEMORY_CHARS = 400;
/** Inject every memory when someone has this few; otherwise pick the relevant ones */
const INJECT_ALL_BELOW = 30;
const INJECT_TOP = 18;

export interface MemoryRow {
  id: string;
  userId: string;
  content: string;
  category: string | null;
  source: string;
  createdAt: Date;
  updatedAt: Date;
}

const memorySelect = {
  id: true,
  userId: true,
  content: true,
  category: true,
  source: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** Whose memories this person's chats use: their own, or everyone's for an opted-in admin. */
export async function memoryOwnerIds(userId: string): Promise<string[]> {
  const user = await prisma.authUser.findUnique({
    where: { id: userId },
    select: { role: true, useAllMemories: true },
  });
  if (user?.role === "admin" && user.useAllMemories) {
    const all = await prisma.authUser.findMany({
      where: { isActive: true },
      select: { id: true },
    });
    return all.map((u) => u.id);
  }
  return [userId];
}

export function normalizeCategory(category: unknown): string | null {
  const c = String(category ?? "")
    .trim()
    .toLowerCase();
  return (MEMORY_CATEGORIES as readonly string[]).includes(c) ? c : null;
}

function cleanContent(content: string): string {
  return content.replace(/\s+/g, " ").trim().slice(0, MAX_MEMORY_CHARS);
}

async function embed(text: string): Promise<number[] | null> {
  try {
    return await generateEmbedding(text);
  } catch {
    // Saved without a vector; it's still used (by recency) and re-embedded later
    return null;
  }
}

export async function listMemories(userIds: string[]): Promise<MemoryRow[]> {
  return prisma.userMemory.findMany({
    where: { userId: { in: userIds } },
    select: memorySelect,
    orderBy: { updatedAt: "desc" },
  });
}

export async function addMemory(input: {
  userId: string;
  content: string;
  category?: string | null;
  source: "auto" | "chat" | "manual";
  conversationId?: string | null;
}): Promise<MemoryRow | null> {
  const content = cleanContent(input.content);
  if (content.length < 3) return null;
  // Same fact again: keep one
  const existing = await prisma.userMemory.findFirst({
    where: {
      userId: input.userId,
      content: { equals: content, mode: "insensitive" },
    },
    select: memorySelect,
  });
  if (existing) return existing;
  return prisma.userMemory.create({
    data: {
      userId: input.userId,
      content,
      category: normalizeCategory(input.category),
      source: input.source,
      conversationId: input.conversationId ?? null,
      embedding: (await embed(content)) ?? undefined,
    },
    select: memorySelect,
  });
}

export async function updateMemory(
  id: string,
  userIds: string[],
  patch: { content?: string; category?: string | null },
): Promise<MemoryRow | null> {
  const row = await prisma.userMemory.findFirst({
    where: { id, userId: { in: userIds } },
    select: { id: true },
  });
  if (!row) return null;
  const content =
    patch.content !== undefined ? cleanContent(patch.content) : undefined;
  if (content !== undefined && content.length < 3) return null;
  return prisma.userMemory.update({
    where: { id },
    data: {
      ...(content !== undefined
        ? { content, embedding: (await embed(content)) ?? undefined }
        : {}),
      ...(patch.category !== undefined
        ? { category: normalizeCategory(patch.category) }
        : {}),
    },
    select: memorySelect,
  });
}

export async function deleteMemory(
  id: string,
  userIds: string[],
): Promise<boolean> {
  const { count } = await prisma.userMemory.deleteMany({
    where: { id, userId: { in: userIds } },
  });
  return count > 0;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * The memories worth showing the model for this turn: all of them when there
 * are few, otherwise the most similar to `text` plus the newest couple.
 */
export async function relevantMemories(
  userIds: string[],
  text: string,
  limit = INJECT_TOP,
): Promise<MemoryRow[]> {
  const rows = await prisma.userMemory.findMany({
    where: { userId: { in: userIds } },
    select: { ...memorySelect, embedding: true },
    orderBy: { updatedAt: "desc" },
  });
  const strip = ({ embedding: _e, ...m }: (typeof rows)[number]) => m;
  if (rows.length <= Math.max(limit, INJECT_ALL_BELOW)) return rows.map(strip);
  const q = text.trim() ? await embed(text.slice(0, 2000)) : null;
  if (!q) return rows.slice(0, limit).map(strip);
  const scored = rows.map((r) => ({
    row: r,
    score: Array.isArray(r.embedding) ? cosine(q, r.embedding as number[]) : 0,
  }));
  scored.sort((a, b) => b.score - a.score);
  const picked = new Map<string, (typeof rows)[number]>();
  for (const s of scored.slice(0, limit - 2)) picked.set(s.row.id, s.row);
  for (const r of rows.slice(0, 2)) picked.set(r.id, r); // newest
  return [...picked.values()].map(strip);
}

/** Short id shown to the model, so it can refer to a memory (forget/update). */
export const shortMemoryId = (id: string) => id.slice(0, 8);

/** System-prompt section listing what the assistant knows about the person. */
export async function buildMemorySection(opts: {
  userId: string;
  userName: string | null;
  text: string;
}): Promise<string> {
  const owners = await memoryOwnerIds(opts.userId);
  const memories = await relevantMemories(owners, opts.text);
  if (memories.length === 0) return "";
  let names = new Map<string, string>();
  if (owners.length > 1) {
    const users = await prisma.authUser.findMany({
      where: { id: { in: owners } },
      select: { id: true, name: true, userName: true },
    });
    names = new Map(users.map((u) => [u.id, u.userName || u.name]));
  }
  const lines = memories.map((m) => {
    const whose =
      owners.length > 1 && m.userId !== opts.userId
        ? ` (about ${names.get(m.userId) ?? "another household member"})`
        : "";
    return `- [m:${shortMemoryId(m.id)}] ${m.content}${whose}`;
  });
  return (
    `WHAT YOU REMEMBER about ${opts.userName || "the user"} from earlier conversations. ` +
    "Use these naturally when they matter; don't recite them. If one is wrong or the " +
    "user asks you to forget it, call forget_memory with its id:\n" +
    lines.join("\n")
  );
}

/** Find a memory by the short id the model saw (or a full id). */
export async function findMemoryByShortId(
  shortId: string,
  userIds: string[],
): Promise<MemoryRow | null> {
  const prefix = shortId.replace(/^m:/, "").trim();
  if (prefix.length < 6) return null;
  return prisma.userMemory.findFirst({
    where: { id: { startsWith: prefix }, userId: { in: userIds } },
    select: memorySelect,
  });
}

/** Search memories by meaning (embedding), falling back to words. */
export async function searchMemories(
  userIds: string[],
  query: string,
  limit = 10,
): Promise<MemoryRow[]> {
  const rows = await prisma.userMemory.findMany({
    where: { userId: { in: userIds } },
    select: { ...memorySelect, embedding: true },
  });
  const q = await embed(query);
  const words = query
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length > 2);
  const scored = rows.map((r) => {
    const sem =
      q && Array.isArray(r.embedding) ? cosine(q, r.embedding as number[]) : 0;
    const lower = r.content.toLowerCase();
    const lex = words.length
      ? words.filter((w) => lower.includes(w)).length / words.length
      : 0;
    return { r, score: sem + lex * 0.3 };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ r: { embedding: _e, ...m } }) => m);
}
