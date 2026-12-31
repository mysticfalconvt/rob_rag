import { HumanMessage } from "@langchain/core/messages";
import { getFastChatModel } from "../ai";

/**
 * Post-conversation triage: decide whether a conversation produced a reusable
 * skill worth saving. (Memories about the person are picked up automatically
 * by lib/memory/extract.ts.) Runs on the fast model
 * (same pattern as topic extraction in lib/contextBuilder.ts). The overwhelming
 * majority of conversations should return "none".
 */

export interface TriageResult {
  decision: "none" | "memory" | "skill";
  name?: string;
  description?: string;
  body?: string;
  /** memory only */
  type?: string;
  /** skill only */
  whenToUse?: string;
}

const TRIAGE_PROMPT = `You review a finished chat between a user and their personal assistant and decide
whether it produced a reusable skill worth saving. Be conservative: MOST conversations
are one-off and should be saved as NOTHING. (Facts about the user are remembered
separately; never suggest saving those.)

Save a SKILL only if the conversation established a reusable, repeatable procedure
the assistant should follow next time (e.g. "how to format the weekly status report").
A skill is instructions, not a fact.

KNOWN ITEMS (do not duplicate these):
{{known}}

CONVERSATION:
{{conversation}}

Respond with ONLY a JSON object, no prose. Shape:
{"decision":"none"}
or {"decision":"skill","name":"Short Name","description":"one line","whenToUse":"when to apply","body":"the full instructions"}`;

export async function triageConversation(
  messages: { role: string; content: string }[],
  knownIndex: string,
): Promise<TriageResult> {
  try {
    const convo = messages
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`)
      .join("\n");

    if (!convo.trim()) return { decision: "none" };

    const prompt = TRIAGE_PROMPT.replace(
      "{{known}}",
      knownIndex.trim() || "(none)",
    ).replace("{{conversation}}", convo);

    const model = await getFastChatModel();
    const response = await model.invoke([new HumanMessage(prompt)]);
    const text =
      typeof response.content === "string" ? response.content.trim() : "";

    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return { decision: "none" };

    const parsed = JSON.parse(match[0]);
    if (parsed?.decision === "skill" && parsed.name && parsed.body) {
      return {
        decision: "skill",
        name: String(parsed.name),
        description: String(parsed.description ?? ""),
        whenToUse: String(parsed.whenToUse ?? ""),
        body: String(parsed.body),
      };
    }
    return { decision: "none" };
  } catch (error) {
    console.error("[assistant/triage] failed:", error);
    return { decision: "none" };
  }
}
