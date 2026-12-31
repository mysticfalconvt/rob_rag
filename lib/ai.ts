import type { BaseMessage } from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";
import { config, getActiveConfig } from "./config";
import type { LLMCallMetrics } from "./llmTracking";

/**
 * Get chat model instance with current configuration
 * This checks database settings first, then falls back to env vars
 */
export async function getChatModel(): Promise<ChatOpenAI> {
  const activeConfig = await getActiveConfig();

  return new ChatOpenAI({
    apiKey: config.LM_STUDIO_API_KEY || "lm-studio",
    configuration: {
      baseURL: config.LM_STUDIO_API_URL,
    },
    modelName: activeConfig.CHAT_MODEL_NAME,
    // Lower temperature: the main model mostly picks tools and fills in their
    // arguments, where creativity just means malformed calls.
    temperature: 0.3,
    // A stuck LM Studio request shouldn't hang a chat (or a Matrix reply) for
    // minutes: give up on one call after 3 minutes and retry once, not 6 times.
    timeout: 180_000,
    maxRetries: 1,
  });
}

/**
 * Get fast chat model for auxiliary tasks (rephrasing, title generation, etc.)
 * Falls back to main chat model if no fast model is configured
 */
export async function getFastChatModel(): Promise<ChatOpenAI> {
  const activeConfig = await getActiveConfig();

  return new ChatOpenAI({
    apiKey: config.LM_STUDIO_API_KEY || "lm-studio",
    configuration: {
      baseURL: config.LM_STUDIO_API_URL,
    },
    modelName:
      activeConfig.FAST_CHAT_MODEL_NAME || activeConfig.CHAT_MODEL_NAME,
    temperature: 0.7,
    timeout: 120_000,
    maxRetries: 1,
  });
}

/**
 * Direct HTTP embedding function (bypasses LangChain due to compatibility issues)
 * This respects database settings for the embedding model
 */
export async function generateEmbedding(
  text: string,
  onMetrics?: (metrics: LLMCallMetrics) => void | Promise<void>,
): Promise<number[]> {
  const startTime = Date.now();
  try {
    // Get active config to respect database settings
    const activeConfig = await getActiveConfig();

    // Remove newlines to improve embedding quality
    const cleanText = text.replace(/\n/g, " ");

    const response = await fetch(`${config.LM_STUDIO_API_URL}/embeddings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: activeConfig.EMBEDDING_MODEL_NAME,
        input: cleanText,
      }),
    });

    if (!response.ok) {
      let errorDetails = response.statusText;
      try {
        const errorBody = await response.json();
        errorDetails = JSON.stringify(errorBody);
        console.error("Embedding API error details:", errorBody);
      } catch (e) {
        // Could not parse error body
      }
      const errorMsg = `Embedding API returned ${response.status}: ${errorDetails}`;
      const duration = Date.now() - startTime;

      if (onMetrics) {
        await onMetrics({
          model: activeConfig.EMBEDDING_MODEL_NAME,
          promptTokens: estimateTokens(cleanText),
          completionTokens: 0,
          duration,
          error: errorMsg,
        });
      }

      throw new Error(errorMsg);
    }

    const data = await response.json();
    const embedding = data.data?.[0]?.embedding;
    const duration = Date.now() - startTime;

    // Guard against silent embedding-model mismatch. On memory-constrained
    // setups LM Studio may evict the embedding model when a chat model loads and
    // serve the request from a DIFFERENT model. That produces vectors in an
    // incompatible space, so semantic search silently returns garbage (e.g. a
    // search for "boat" surfacing unrelated calendar events). Fail loudly instead
    // so the cause is obvious rather than manifesting as confidently-wrong answers.
    if (!Array.isArray(embedding) || embedding.length === 0) {
      throw new Error(
        `Embedding API returned no vector for model ${activeConfig.EMBEDDING_MODEL_NAME}. ` +
          `Is the embedding model loaded in LM Studio?`,
      );
    }
    const servedModel: string | undefined = data.model;
    if (servedModel) {
      const want = activeConfig.EMBEDDING_MODEL_NAME.toLowerCase();
      const got = servedModel.toLowerCase();
      if (!got.includes(want) && !want.includes(got)) {
        throw new Error(
          `Embedding model mismatch: requested "${activeConfig.EMBEDDING_MODEL_NAME}" but LM Studio ` +
            `served "${servedModel}". The embedding model is likely not loaded — retrieval would be ` +
            `unreliable. Load "${activeConfig.EMBEDDING_MODEL_NAME}" in LM Studio (and keep it resident).`,
        );
      }
    }

    // Track metrics if callback provided
    if (onMetrics) {
      await onMetrics({
        model: activeConfig.EMBEDDING_MODEL_NAME,
        promptTokens: data.usage?.prompt_tokens || estimateTokens(cleanText),
        completionTokens: 0, // Embeddings don't generate tokens
        duration,
      });
    }

    return embedding;
  } catch (error) {
    const duration = Date.now() - startTime;
    if (onMetrics && error instanceof Error) {
      const activeConfig = await getActiveConfig();
      await onMetrics({
        model: activeConfig.EMBEDDING_MODEL_NAME,
        promptTokens: estimateTokens(text),
        completionTokens: 0,
        duration,
        error: error.message,
      });
    }
    console.error("Error generating embedding:", error);
    throw error;
  }
}

/**
 * Simple token estimation (roughly 4 chars per token for English)
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Estimate tokens for messages array
 */
export function estimateMessageTokens(messages: BaseMessage[]): number {
  return messages.reduce((total, msg) => {
    const content =
      typeof msg.content === "string"
        ? msg.content
        : JSON.stringify(msg.content);
    return total + estimateTokens(content);
  }, 0);
}

/**
 * Wrapper to track a chat model invocation
 */
export async function trackChatInvoke(
  model: ChatOpenAI,
  messages: BaseMessage[],
  onMetrics?: (metrics: LLMCallMetrics) => void | Promise<void>,
) {
  const startTime = Date.now();
  const modelName =
    (model as any).modelName || (model as any).model || "unknown";

  try {
    const response = await model.invoke(messages);
    const duration = Date.now() - startTime;

    const responseContent =
      typeof response.content === "string"
        ? response.content
        : JSON.stringify(response.content);

    const lastMsg =
      messages.length > 0 ? messages[messages.length - 1].content : "";
    const lastMsgPreview =
      typeof lastMsg === "string" ? lastMsg.substring(0, 100) : "";

    const metrics: LLMCallMetrics = {
      model: modelName,
      promptTokens:
        (response as any).usage_metadata?.input_tokens ||
        estimateMessageTokens(messages),
      completionTokens:
        (response as any).usage_metadata?.output_tokens ||
        estimateTokens(responseContent),
      duration,
      callPayload: JSON.stringify({
        messageCount: messages.length,
        lastMessagePreview: lastMsgPreview,
      }),
    };

    if (onMetrics) {
      await onMetrics(metrics);
    }

    return response;
  } catch (error) {
    const duration = Date.now() - startTime;

    if (onMetrics && error instanceof Error) {
      await onMetrics({
        model: modelName,
        promptTokens: estimateMessageTokens(messages),
        completionTokens: 0,
        duration,
        error: error.message,
      });
    }

    throw error;
  }
}
