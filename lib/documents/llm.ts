import { config, getActiveConfig } from "../config";

/**
 * Thin OpenAI-compatible client for LM Studio, used by the document pipeline.
 * (LangChain's ChatOpenAI is used for chat; here we need image inputs, JSON
 * schema output and batch embeddings with tight control over timeouts.)
 */

type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
}

interface CompletionOptions {
  model: string;
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  timeoutMs?: number;
  retries?: number;
}

function headers(): Record<string, string> {
  return {
    "Content-Type": "application/json",
    ...(config.LM_STUDIO_API_KEY
      ? { Authorization: `Bearer ${config.LM_STUDIO_API_KEY}` }
      : {}),
  };
}

export function imagePart(jpeg: Buffer): ContentPart {
  return {
    type: "image_url",
    image_url: { url: `data:image/jpeg;base64,${jpeg.toString("base64")}` },
  };
}

export async function chatCompletion(
  options: CompletionOptions,
): Promise<string> {
  const retries = options.retries ?? 2;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const body: Record<string, unknown> = {
        model: options.model,
        messages: options.messages,
        max_tokens: options.maxTokens ?? 4096,
        temperature: options.temperature ?? 0,
      };
      if (options.jsonSchema) {
        body.response_format = {
          type: "json_schema",
          json_schema: {
            name: options.jsonSchema.name,
            strict: true,
            schema: options.jsonSchema.schema,
          },
        };
      }
      const res = await fetch(`${config.LM_STUDIO_API_URL}/chat/completions`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(options.timeoutMs ?? 180_000),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`LLM API ${res.status}: ${text.slice(0, 500)}`);
      }
      const data = await res.json();
      const content: string | undefined = data.choices?.[0]?.message?.content;
      if (typeof content !== "string") {
        throw new Error("LLM API returned no content");
      }
      return content;
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** Parse a JSON object from a model reply, tolerating code fences or prose. */
export function parseJsonObject(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
    const candidate = fenced
      ? fenced[1]
      : trimmed.slice(trimmed.indexOf("{"), trimmed.lastIndexOf("}") + 1);
    return JSON.parse(candidate);
  }
}

/**
 * Embed several texts in one request. Guards against LM Studio silently
 * serving a different model (see generateEmbedding in lib/ai.ts).
 */
export async function embedTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const activeConfig = await getActiveConfig();
  const model = activeConfig.EMBEDDING_MODEL_NAME;
  const out: number[][] = [];
  const BATCH = 32;
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH).map((t) => t.replace(/\n/g, " "));
    const res = await fetch(`${config.LM_STUDIO_API_URL}/embeddings`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ model, input: batch }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      throw new Error(
        `Embedding API ${res.status}: ${(await res.text()).slice(0, 300)}`,
      );
    }
    const data = await res.json();
    const served: string | undefined = data.model;
    if (served) {
      const want = model.toLowerCase();
      const got = served.toLowerCase();
      if (!got.includes(want) && !want.includes(got)) {
        throw new Error(
          `Embedding model mismatch: requested "${model}" but LM Studio served "${served}"`,
        );
      }
    }
    const vectors = [...(data.data || [])]
      .sort((a: any, b: any) => (a.index ?? 0) - (b.index ?? 0))
      .map((d: any) => d.embedding);
    if (
      vectors.length !== batch.length ||
      vectors.some((v) => !Array.isArray(v))
    ) {
      throw new Error("Embedding API returned an unexpected number of vectors");
    }
    out.push(...vectors);
  }
  return out;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

/** The model used for OCR and metadata extraction (vision if configured). */
export async function getVisionModel(): Promise<string | null> {
  const prisma = (await import("../prisma")).default;
  const settings = await prisma.settings.findFirst({
    select: { visionModel: true },
  });
  return settings?.visionModel || null;
}
