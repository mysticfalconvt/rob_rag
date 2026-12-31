import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import type { AgentToolConfigurable } from "../agent/types";
import prisma from "../prisma";
import { formatDateOnly } from "../timezone";

/**
 * search_past_conversations: find what was said in the person's earlier
 * chats ("what did we decide about the gutters?", "that recipe you gave me
 * last month"). Full-text search over their own messages, newest first
 * among matches; never other people's conversations.
 */

interface Hit {
  conversationId: string;
  title: string;
  createdAt: Date;
  role: string;
  snippet: string;
  rank: number;
}

export async function searchPastConversations(
  userId: string,
  query: string,
  excludeConversationId: string | null,
  limit = 12,
): Promise<Hit[]> {
  const rows = await prisma.$queryRaw<Hit[]>`
    SELECT m."conversationId", c.title, m."createdAt", m.role,
      ts_headline('english', m.content, websearch_to_tsquery('english', ${query}),
        'StartSel=**, StopSel=**, MaxWords=45, MinWords=15, MaxFragments=2, FragmentDelimiter=" … "') AS snippet,
      ts_rank(to_tsvector('english', m.content), websearch_to_tsquery('english', ${query})) AS rank
    FROM "Message" m
    JOIN "Conversation" c ON c.id = m."conversationId"
    WHERE c."userId" = ${userId}
      AND (${excludeConversationId}::text IS NULL OR c.id <> ${excludeConversationId})
      AND to_tsvector('english', m.content) @@ websearch_to_tsquery('english', ${query})
    ORDER BY rank DESC, m."createdAt" DESC
    LIMIT ${limit}`;
  if (rows.length > 0) return rows;
  // Nothing for the whole phrase: any of its longer words
  const words = query
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length > 3)
    .slice(0, 6);
  if (words.length < 2) return [];
  return searchPastConversations(
    userId,
    words.join(" OR "),
    excludeConversationId,
    limit,
  );
}

export const pastConversationsTool = new DynamicStructuredTool({
  name: "search_past_conversations",
  description:
    "Search the user's earlier chats with you, for when they refer to a past conversation " +
    '("what did you tell me about…", "the plan we made last week", "that recipe from before").',
  schema: z.object({
    query: z.string().describe("Words to look for, e.g. 'gutter repair quote'"),
  }),
  func: async ({ query }, config) => {
    const ctx = (config as unknown as { configurable?: AgentToolConfigurable })
      ?.configurable;
    if (!ctx?.userId) return "Past conversations aren't available here.";
    const hits = await searchPastConversations(
      ctx.userId,
      query,
      ctx.conversationId ?? null,
    );
    if (hits.length === 0)
      return `No earlier conversations mention "${query}".`;
    const byConversation = new Map<string, Hit[]>();
    for (const h of hits) {
      const list = byConversation.get(h.conversationId) ?? [];
      list.push(h);
      byConversation.set(h.conversationId, list);
    }
    return [...byConversation.values()]
      .slice(0, 6)
      .map((list) => {
        const first = list[0];
        const lines = list
          .slice(0, 3)
          .map(
            (h) =>
              `  - ${h.role === "user" ? "User" : "You"}: ${h.snippet.replace(/\s+/g, " ")}`,
          );
        return `"${first.title}" (${formatDateOnly(first.createdAt)}):\n${lines.join("\n")}`;
      })
      .join("\n\n");
  },
});
