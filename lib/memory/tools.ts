import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import { looksSecret } from "./extract";
import {
  addMemory,
  deleteMemory,
  findMemoryByShortId,
  MEMORY_CATEGORIES,
  memoryOwnerIds,
  searchMemories,
  shortMemoryId,
} from "./store";

/**
 * Memory tools for the chat agent. Memories belong to the signed-in person
 * (configurable.userId). Saving and forgetting only happen when the person's
 * own message asks for it, so a web page or document can't make the
 * assistant rewrite its memory.
 */

const ASKS_TO_REMEMBER =
  /\b(remember|memori[sz]e|don'?t forget|keep in mind|note (that|this)|make a note|save (that|this))\b/i;
const ASKS_TO_FORGET =
  /\b(forget|remove|delete|wrong|not true|incorrect|no longer|isn'?t|doesn'?t|don'?t)\b/i;

function context(config: unknown) {
  const c =
    (config as { configurable?: Record<string, unknown> } | undefined)
      ?.configurable ?? {};
  return {
    userId: typeof c.userId === "string" ? c.userId : null,
    query: typeof c.originalQuery === "string" ? c.originalQuery : "",
    conversationId:
      typeof c.conversationId === "string" ? c.conversationId : null,
  };
}

const searchMemoriesTool = new DynamicStructuredTool({
  name: "search_memories",
  description:
    "Search what you remember about the user from earlier conversations (preferences, family, plans). " +
    "The most relevant memories are already in the system prompt; use this to look for something specific that isn't there.",
  schema: z.object({
    query: z.string().describe("What to look for, e.g. 'favorite authors'"),
  }),
  func: async ({ query }, config) => {
    const { userId } = context(config);
    if (!userId) return "Memory isn't available here.";
    const rows = await searchMemories(await memoryOwnerIds(userId), query, 10);
    if (rows.length === 0) return "No memories saved yet.";
    return rows
      .map((m) => `- [m:${shortMemoryId(m.id)}] ${m.content}`)
      .join("\n");
  },
});

const saveMemoryTool = new DynamicStructuredTool({
  name: "save_memory",
  description:
    'Remember a lasting fact or preference about the user, when they ask you to ("remember that …", "keep in mind …"). ' +
    "Write it as one short sentence about them.",
  schema: z.object({
    content: z
      .string()
      .describe(
        "The fact, as one short sentence, e.g. 'Rob prefers window seats.'",
      ),
    category: z.enum(MEMORY_CATEGORIES).optional(),
  }),
  func: async ({ content, category }, config) => {
    const { userId, query, conversationId } = context(config);
    if (!userId) return "Memory isn't available here.";
    if (!ASKS_TO_REMEMBER.test(query)) {
      return "Not saved: only save a memory when the user's own message asks you to remember something.";
    }
    if (looksSecret(content)) {
      return "Not saved: memories never hold passwords, PINs or account/ID numbers.";
    }
    const row = await addMemory({
      userId,
      content,
      category,
      source: "chat",
      conversationId,
    });
    return row
      ? `Saved to memory: "${row.content}". Tell the user briefly; they can review memories on the Memory page.`
      : "Couldn't save that memory.";
  },
});

const forgetMemoryTool = new DynamicStructuredTool({
  name: "forget_memory",
  description:
    "Delete a memory that is wrong or that the user asks you to forget. Pass its id from the memory list (m:xxxxxxxx).",
  schema: z.object({
    id: z.string().describe("The memory id, e.g. m:1a2b3c4d"),
  }),
  func: async ({ id }, config) => {
    const { userId, query } = context(config);
    if (!userId) return "Memory isn't available here.";
    if (!ASKS_TO_FORGET.test(query) && !ASKS_TO_REMEMBER.test(query)) {
      return "Not deleted: only forget a memory when the user's own message asks for it or corrects it.";
    }
    // Only the person's own memories, even for an admin who uses everyone's
    const row = await findMemoryByShortId(id, [userId]);
    if (!row) return `No memory ${id} of yours.`;
    await deleteMemory(row.id, [userId]);
    return `Forgot: "${row.content}".`;
  },
});

export function generateMemoryTools(): DynamicStructuredTool[] {
  return [searchMemoriesTool, saveMemoryTool, forgetMemoryTool];
}
