import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getActiveConfig } from "@/lib/config";
import { authOrResponse, jsonError } from "@/lib/documents/api";
import { chatCompletion } from "@/lib/documents/llm";
import { type NlLlm, parseNaturalFilter } from "@/lib/documents/nlFilter";
import { loadVocabulary } from "@/lib/documents/vocabulary";

const schema = z.object({ query: z.string().trim().min(1).max(300) });

/**
 * POST /api/library/nl-filter { query }
 * Plain-English search → structured filters (ids) for the Documents page.
 */
export async function POST(req: NextRequest) {
  const auth = await authOrResponse(req);
  if (auth instanceof NextResponse) return auth;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Type what you're looking for");

  const vocab = await loadVocabulary();
  const model = (await getActiveConfig()).FAST_CHAT_MODEL_NAME;
  const llm: NlLlm = (prompt, jsonSchema) =>
    chatCompletion({
      model,
      messages: [{ role: "user", content: prompt }],
      maxTokens: 400,
      temperature: 0,
      jsonSchema: { name: "document_filters", schema: jsonSchema },
      timeoutMs: 30_000,
      retries: 0,
    });
  const result = await parseNaturalFilter(parsed.data.query, vocab, { llm });
  return NextResponse.json(result);
}
