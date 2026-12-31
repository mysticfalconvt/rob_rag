import { HumanMessage } from "@langchain/core/messages";
import { getFastChatModel } from "./ai";

interface Message {
  role: string;
  content: string;
}

/**
 * Approximate token count (rough estimate: 1 token ≈ 4 characters)
 * For more accurate counting, you'd use tiktoken or similar
 */
export function estimateTokenCount(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Calculate total tokens in a message array
 */
export function calculateMessageTokens(messages: Message[]): number {
  return messages.reduce(
    (total, msg) => total + estimateTokenCount(msg.content),
    0,
  );
}

/**
 * Sliding window approach: Keep most recent N messages
 * Simple but effective for maintaining recent context
 */
export function applySlidingWindow(
  messages: Message[],
  maxMessages: number = 20,
): Message[] {
  if (messages.length <= maxMessages) {
    return messages;
  }

  // Keep the last N messages
  return messages.slice(-maxMessages);
}

/**
 * Token-based sliding window: Keep messages within token budget
 */
export function applyTokenWindow(
  messages: Message[],
  maxTokens: number = 4000, // Conservative limit for most models
  systemPromptTokens: number = 0,
): Message[] {
  if (messages.length === 0) return messages;

  // Always keep the last message (current question)
  const result: Message[] = [];
  let tokenCount = systemPromptTokens;

  // Work backwards from the most recent message
  for (let i = messages.length - 1; i >= 0; i--) {
    const msgTokens = estimateTokenCount(messages[i].content);

    if (tokenCount + msgTokens > maxTokens) {
      // Would exceed limit, stop here
      break;
    }

    result.unshift(messages[i]);
    tokenCount += msgTokens;
  }

  return result;
}

/** A conversation summary saved between turns (see Conversation.summary). */
export interface SummaryCache {
  summary: string;
  /** How many of the oldest messages the summary covers. */
  count: number;
  /**
   * Start of the last covered message. Matrix history arrives as a moving
   * window, so positions shift between turns; the anchor realigns them.
   */
  anchor?: string;
}

const anchorOf = (m: Message | undefined) => m?.content.slice(0, 200) ?? "";

/** Re-find where a saved summary ends in this turn's history (-1: lost). */
function alignCache(cache: SummaryCache | null, old: Message[]) {
  if (!cache?.summary) return null;
  if (cache.anchor === undefined) {
    return cache.count > 0 && cache.count <= old.length ? cache : null;
  }
  if (cache.count > 0 && anchorOf(old[cache.count - 1]) === cache.anchor) {
    return cache;
  }
  for (let i = old.length - 1; i >= 0; i--) {
    if (anchorOf(old[i]) === cache.anchor) return { ...cache, count: i + 1 };
  }
  return null;
}

/**
 * Smart context management: Combine sliding window with summarization
 * Keeps recent messages + summary of older ones.
 *
 * The summary is cached on the conversation, so each turn only folds in the
 * messages that slid out of the window since last time (or reuses the summary
 * untouched when only a couple did), instead of re-summarizing the whole
 * history with a model call on every message.
 */
export async function applySmartContext(
  messages: Message[],
  maxRecentMessages: number = 10,
  cache: SummaryCache | null = null,
): Promise<{
  messages: Message[];
  summary: string | null;
  cache: SummaryCache | null;
}> {
  if (messages.length <= maxRecentMessages) {
    return { messages, summary: null, cache };
  }

  // Split into old and recent messages
  const oldMessages = messages.slice(0, -maxRecentMessages);
  const recentMessages = messages.slice(-maxRecentMessages);

  const usable = alignCache(cache, oldMessages);
  const fresh = usable ? oldMessages.slice(usable.count) : oldMessages;

  // A couple of uncovered messages aren't worth a model call: keep them as
  // plain messages ahead of the window.
  if (usable && fresh.length <= 4) {
    return {
      messages: [...fresh, ...recentMessages],
      summary: usable.summary,
      cache: usable,
    };
  }

  const transcript = fresh
    .map(
      (m) =>
        `${m.role === "user" ? "User" : "Assistant"}: ${m.content.slice(0, 2000)}`,
    )
    .join("\n\n");
  const summaryPrompt = usable
    ? `Here is a summary of the earlier part of a conversation, followed by the messages that came after it. Write an updated summary in 2-3 concise paragraphs covering both. Keep key topics, decisions, names, dates and numbers that would help continue the conversation.

EARLIER SUMMARY:
${usable.summary}

LATER MESSAGES:
${transcript}

Updated summary:`
    : `Summarize the following conversation history in 2-3 concise paragraphs. Focus on key topics, decisions, and important information (names, dates, numbers) that would be helpful for continuing the conversation:

${transcript}

Summary:`;

  try {
    const chatModel = await getFastChatModel();
    const response = await chatModel.invoke([new HumanMessage(summaryPrompt)]);
    const summary =
      typeof response.content === "string" && response.content.trim()
        ? response.content.trim()
        : (usable?.summary ?? "Previous conversation covered various topics.");

    console.log(
      `[Context] Summarized ${fresh.length} message(s)${usable ? " into the saved summary" : ""} → ${estimateTokenCount(summary)} tokens`,
    );

    return {
      messages: recentMessages,
      summary,
      cache: {
        summary,
        count: oldMessages.length,
        anchor: anchorOf(oldMessages[oldMessages.length - 1]),
      },
    };
  } catch (error) {
    console.error("Error generating conversation summary:", error);
    // Fallback: the old summary (if any) plus recent messages
    return {
      messages: recentMessages,
      summary: usable?.summary ?? null,
      cache: usable,
    };
  }
}

/**
 * Main context management function
 * Chooses strategy based on conversation length and available budget
 */
export async function manageContext(
  messages: Message[],
  systemPrompt: string,
  maxContextTokens: number = 8000, // Adjust based on model
  strategy: "sliding" | "token" | "smart" = "smart",
  slidingWindowSize: number = 10,
  summaryCache: SummaryCache | null = null,
): Promise<{
  messages: Message[];
  summary: string | null;
  truncated: boolean;
  /** Updated summary to save on the conversation (smart strategy only). */
  summaryCache?: SummaryCache | null;
}> {
  const systemTokens = estimateTokenCount(systemPrompt);
  const availableTokens = maxContextTokens - systemTokens;

  // Calculate current usage
  const currentTokens = calculateMessageTokens(messages);
  const truncated = currentTokens > availableTokens;

  console.log(
    `[Context] Messages: ${messages.length}, Tokens: ${currentTokens}/${maxContextTokens} (System: ${systemTokens})`,
  );

  if (!truncated) {
    return { messages, summary: null, truncated: false };
  }

  // Apply strategy
  switch (strategy) {
    case "sliding": {
      const slidingResult = applySlidingWindow(messages, slidingWindowSize);
      console.log(
        `[Context] Applied sliding window: ${messages.length} → ${slidingResult.length} messages`,
      );
      return { messages: slidingResult, summary: null, truncated: true };
    }

    case "token": {
      const tokenResult = applyTokenWindow(
        messages,
        availableTokens,
        systemTokens,
      );
      console.log(
        `[Context] Applied token window: ${messages.length} → ${tokenResult.length} messages`,
      );
      return { messages: tokenResult, summary: null, truncated: true };
    }

    case "smart": {
      const {
        messages: smartMessages,
        summary,
        cache,
      } = await applySmartContext(messages, slidingWindowSize, summaryCache);
      console.log(
        `[Context] Applied smart context: ${messages.length} → ${smartMessages.length} messages + summary`,
      );
      return {
        messages: smartMessages,
        summary,
        truncated: true,
        summaryCache: cache,
      };
    }

    default:
      return { messages, summary: null, truncated: false };
  }
}
