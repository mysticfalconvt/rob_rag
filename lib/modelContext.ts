import { config } from "./config";

/**
 * How much conversation fits in the chat model's context window.
 *
 * Settings.maxContextTokens 0 means automatic: ask LM Studio how large a
 * context the model is loaded with (its native /api/v0/models endpoint) and
 * use most of it, leaving room for the reply. Capped, because very long
 * prompts get slow on a local GPU and rarely help.
 */

const CACHE_MS = 5 * 60 * 1000;
const REPLY_RESERVE = 6_000;
const AUTO_CAP = 32_000;
const FALLBACK = 8_000;

let cache: { model: string; at: number; loaded: number | null } | null = null;

/** Loaded context length LM Studio reports for a model, or null. */
export async function loadedContextLength(
  model: string,
): Promise<number | null> {
  if (cache && cache.model === model && Date.now() - cache.at < CACHE_MS)
    return cache.loaded;
  let loaded: number | null = null;
  try {
    const base = config.LM_STUDIO_API_URL.replace(/\/v1\/?$/, "");
    const res = await fetch(`${base}/api/v0/models`, {
      signal: AbortSignal.timeout(4000),
      headers: config.LM_STUDIO_API_KEY
        ? { Authorization: `Bearer ${config.LM_STUDIO_API_KEY}` }
        : undefined,
    });
    if (res.ok) {
      const data = (await res.json()) as {
        data?: { id: string; loaded_context_length?: number }[];
      };
      const entry = data.data?.find((m) => m.id === model);
      loaded =
        typeof entry?.loaded_context_length === "number"
          ? entry.loaded_context_length
          : null;
    }
  } catch {
    loaded = null;
  }
  cache = { model, at: Date.now(), loaded };
  return loaded;
}

/** Token budget for one chat turn's prompt (system + history + question). */
export async function chatContextBudget(
  setting: number | null | undefined,
  model: string,
): Promise<number> {
  if (setting && setting > 0) return setting;
  const loaded = await loadedContextLength(model);
  if (!loaded) return FALLBACK;
  return Math.max(4_000, Math.min(loaded - REPLY_RESERVE, AUTO_CAP));
}
