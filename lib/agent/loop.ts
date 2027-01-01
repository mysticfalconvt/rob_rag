import {
  AIMessage,
  type AIMessageChunk,
  type BaseMessage,
  HumanMessage,
  ToolMessage,
} from "@langchain/core/messages";
import type { DynamicStructuredTool } from "@langchain/core/tools";
import type { ChatOpenAI } from "@langchain/openai";
import { estimateMessageTokens } from "../ai";
import type { LLMRequestTracker } from "../llmTracking";
import type { AgentEvent, AgentToolConfigurable } from "./types";

/**
 * Maximum number of model turns. A "turn" is one model call; a turn either
 * requests tools (which we execute and feed back) or produces the final answer.
 * The cap guards against runaway loops on models that never stop calling tools.
 */
const MAX_ITERATIONS = 6;

/** Told to the model before its tool-less final turn. */
const LAST_ROUND_NOTE =
  "No more tools are available. Write your answer to the user now, in plain prose, from what you've found. If something couldn't be confirmed (hours, prices, dates), say so and suggest how to check.";

/**
 * Longest tool result handed back to the model. Every character is re-read on
 * each later step, and the local model slows down sharply past a few thousand
 * tokens, so a runaway result (a huge list, a long document) is cut here.
 */
const MAX_TOOL_RESULT_CHARS = 20000;

/** How long one tool may run before we give up on it. */
const TOOL_TIMEOUT_MS = 90_000;
const SLOW_TOOL_TIMEOUT_MS: Record<string, number> = {
  deep_research: 300_000,
  web_search: 120_000,
};

/** Compact record of what a tool returned, kept for follow-up questions. */
export interface ToolTraceEntry {
  tool: string;
  args: unknown;
  result: string;
  ok: boolean;
}

function capResult(text: string): string {
  if (text.length <= MAX_TOOL_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n… (result cut at ${MAX_TOOL_RESULT_CHARS} of ${text.length} characters; ask for something narrower to see more)`;
}

function withTimeout<T>(promise: Promise<T>, ms: number, name: string) {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(new Error(`${name} timed out after ${Math.round(ms / 1000)}s`)),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Zod-style validation without importing zod types here. */
function validateArgs(
  tool: DynamicStructuredTool,
  args: unknown,
): { ok: true; value: any } | { ok: false; error: string } {
  const schema = (tool as any).schema;
  if (!schema || typeof schema.safeParse !== "function") {
    return { ok: true, value: args ?? {} };
  }
  const parsed = schema.safeParse(args ?? {});
  if (parsed.success) return { ok: true, value: parsed.data };
  const issues = (parsed.error?.issues ?? [])
    .map((i: any) => `${(i.path ?? []).join(".") || "input"}: ${i.message}`)
    .join("; ");
  return { ok: false, error: issues || "invalid arguments" };
}

/**
 * Turn a tool name + args into a friendly progress label for the web UI.
 */
function toolLabel(name: string, args: any): string {
  const q =
    typeof args?.query === "string"
      ? args.query
      : Array.isArray(args?.tags)
        ? args.tags.join(", ")
        : typeof args?.correspondent === "string"
          ? args.correspondent
          : "";
  const suffix = q ? ` for “${q.slice(0, 60)}”` : "";

  if (name === "search_knowledge_base")
    return `Searching your knowledge base${suffix}`;
  if (name.startsWith("search_goodreads"))
    return `Searching your books${suffix}`;
  if (name === "search_uploaded_files" || name === "search_files_by_type")
    return `Searching your files${suffix}`;
  if (name.startsWith("search_calendar") || name === "get_upcoming_events")
    return "Checking your calendar";
  if (name === "web_search") return `Searching the web${suffix}`;
  if (name === "read_webpage") {
    let host = "";
    try {
      host = new URL(String(args?.url ?? "")).hostname.replace(/^www\./, "");
    } catch {}
    return host ? `Reading ${host}` : "Reading a web page";
  }
  if (name === "search_past_conversations")
    return `Looking through earlier chats${suffix}`;
  if (name === "search_memories") return "Checking what I remember";
  if (name === "save_memory") return "Saving to memory";
  if (name === "forget_memory") return "Updating memory";
  if (name === "deep_research") return `Researching the web${suffix}`;
  if (name.includes("email")) return "Checking your email";
  if (
    name.startsWith("list_container") ||
    name.startsWith("get_container") ||
    name === "list_exposed_ports"
  )
    return "Checking Docker containers";
  if (name === "create_reminder") return "Setting a reminder";
  if (name === "list_reminders" || name === "cancel_reminder")
    return "Checking your reminders";
  if (name === "date_math") return "Checking the date";
  if (name === "save_assistant_response") return "Saving a note";
  if (name === "github_recent_commits") return "Checking recent commits";
  if (name === "github_list_repos" || name === "github_repo_activity")
    return "Checking GitHub repositories";
  if (name.startsWith("github_")) return "Checking GitHub";
  if (name.startsWith("todo_")) return "Checking your todos";
  if (name.startsWith("weather_")) return "Checking the weather";
  return `Using ${name}`;
}

/**
 * Run a bounded ReAct-style tool-calling loop.
 *
 * Replaces the old single-invoke tool-check + regex fallbacks + fresh-model
 * restream. The model can now chain tools across multiple turns (e.g. search the
 * knowledge base, then read a full document, then answer). The final answer turn
 * is streamed token-by-token via `onToken`.
 *
 * Streaming strategy: we stream every turn. On OpenAI-style models a turn emits
 * either tool-call deltas or user-facing content, not both, so we forward content
 * deltas live and suppress anything from a turn that turns out to be a tool call.
 */
export async function runToolLoop(args: {
  model: ChatOpenAI;
  tools: DynamicStructuredTool[];
  /**
   * Tools not bound up front (to keep prompts small) but still allowed. If
   * the model calls one by name, or loads a skill that may need them, they're
   * bound for the rest of the turn.
   */
  heldBackTools?: DynamicStructuredTool[];
  messages: BaseMessage[];
  toolConfig: { configurable: AgentToolConfigurable };
  tracker: LLMRequestTracker;
  onToken?: (delta: string) => void | Promise<void>;
  onEvent?: (event: AgentEvent) => void | Promise<void>;
}): Promise<{ finalText: string; toolTrace: ToolTraceEntry[] }> {
  const { model, messages, toolConfig, tracker, onToken, onEvent } = args;
  const heldBack = args.heldBackTools ?? [];
  let tools = args.tools;
  const modelName =
    (model as any).modelName || (model as any).model || "unknown";
  const convo: BaseMessage[] = [...messages];
  const toolTrace: ToolTraceEntry[] = [];
  let nudged = false;

  if (tools.length > 0 && onEvent) {
    await onEvent({ type: "status", kind: "thinking", label: "Thinking…" });
  }

  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    // On the last permitted iteration, bind no tools so the model is forced to
    // produce a prose answer — the user always gets a reply.
    const isLastAllowed = iteration === MAX_ITERATIONS - 1;
    const bound =
      tools.length > 0 && !isLastAllowed ? model.bindTools(tools) : model;

    const turnStart = Date.now();
    const turn = await streamTurn(bound, convo, onToken);
    const gathered = turn.gathered;
    const streamedText = turn.visibleText;
    if (!gathered) break;

    let toolCalls = gathered.tool_calls ?? [];
    const contentText = turn.raw
      ? streamedText
      : typeof gathered.content === "string"
        ? gathered.content
        : streamedText;

    // Tool calls that came through as text ([TOOL_CALLS]…): run them as real
    // calls while tools are available; otherwise ask for a plain answer.
    if (turn.raw && toolCalls.length === 0) {
      const parsed =
        tools.length > 0 && !isLastAllowed
          ? parseRawToolCalls(turn.allText)
          : [];
      if (parsed.length > 0) {
        toolCalls = parsed;
      } else if (!isLastAllowed) {
        convo.push(new AIMessage(streamedText || "(tried to call a tool)"));
        convo.push(
          new HumanMessage(
            "(System note: that tool call couldn't be used. Call the tool properly, or answer the user directly in plain prose.)",
          ),
        );
        continue;
      } else {
        // Out of tool rounds: the safety net below asks for prose
        convo.push(new AIMessage(streamedText || "(tried to call a tool)"));
        break;
      }
    }

    // Track this model turn.
    await tracker.trackCall(
      toolCalls.length > 0 ? "tool_execution" : "chat_completion",
      {
        model: modelName,
        promptTokens:
          (gathered as any).usage_metadata?.input_tokens ||
          estimateMessageTokens(convo),
        completionTokens:
          (gathered as any).usage_metadata?.output_tokens ||
          Math.ceil(contentText.length / 4),
        duration: Date.now() - turnStart,
        callPayload: JSON.stringify({
          type: toolCalls.length > 0 ? "tool_planning" : "final_answer",
          iteration,
          toolsAvailable: tools.length,
          toolsCalled: toolCalls.map((tc: any) => tc.name),
        }),
      },
    );

    // The model tried to call a tool but the call didn't parse (bad JSON,
    // unknown format). Tell it what went wrong and let it try again, instead
    // of returning an empty answer.
    const invalidCalls = (gathered as any).invalid_tool_calls ?? [];
    if (toolCalls.length === 0 && invalidCalls.length > 0 && !isLastAllowed) {
      const detail = invalidCalls
        .map(
          (c: any) =>
            `${c.name ?? "unknown tool"}: ${c.error ?? "arguments were not valid JSON"}`,
        )
        .join("; ");
      // Keep roles alternating (some chat templates insist): the model's
      // failed turn, then the note.
      convo.push(
        new AIMessage(contentText || "(tool call could not be parsed)"),
      );
      convo.push(
        new HumanMessage(
          `(System note: your last tool call could not be read — ${detail}. Call the tool again with valid JSON arguments, or answer directly.)`,
        ),
      );
      continue;
    }

    // No tool calls -> this turn is the final answer (already streamed live).
    if (toolCalls.length === 0) {
      const answer = streamedText || contentText;
      // An empty reply (some local models stop after thinking) gets one nudge.
      if (!answer.trim() && !nudged && !isLastAllowed) {
        nudged = true;
        convo.push(new AIMessage("(no reply)"));
        convo.push(
          new HumanMessage(
            "(System note: your reply was empty. Answer the user's last message now.)",
          ),
        );
        continue;
      }
      // If content only became available at the end (no live deltas), emit it now.
      if (!streamedText && contentText && onToken) {
        await onToken(contentText);
      }
      return { finalText: answer, toolTrace };
    }

    // Tool turn: record the assistant's tool-call message, then execute the
    // calls (in parallel — they're independent lookups) and feed the results
    // back as ToolMessages, in the order the model asked for them.
    convo.push(
      new AIMessage({
        content: turn.raw ? streamedText : (gathered.content ?? ""),
        tool_calls: toolCalls,
      }),
    );

    const callable =
      tools.length < args.tools.length + heldBack.length
        ? [...tools, ...heldBack]
        : tools;
    const results = await Promise.all(
      toolCalls.map((tc) =>
        runOneTool(tc, { tools: callable, toolConfig, tracker, onEvent }),
      ),
    );
    // Bind everything from now on if the model reached for a held-back tool
    // or loaded a skill (whose steps may use any tool).
    if (
      heldBack.length > 0 &&
      tools !== callable &&
      toolCalls.some(
        (tc) =>
          tc.name === "use_skill" || heldBack.some((t) => t.name === tc.name),
      )
    ) {
      tools = callable;
    }
    for (const r of results) {
      convo.push(r.message);
      toolTrace.push(r.trace);
    }
    // Next turn has no tools: say so, or the model keeps trying to call them
    // (and some write the calls out as text)
    if (iteration + 1 === MAX_ITERATIONS - 1) {
      const last = results[results.length - 1]?.message;
      if (last) {
        convo[convo.length - 1] = new ToolMessage({
          content: `${typeof last.content === "string" ? last.content : JSON.stringify(last.content)}\n\n${LAST_ROUND_NOTE}`,
          tool_call_id: last.tool_call_id,
          name: last.name,
        });
      }
    }
  }

  // Safety net: exhausted iterations without a final answer. Force one plain,
  // tool-less streamed turn so the user still gets a response.
  convo.push(new HumanMessage(`(System note: ${LAST_ROUND_NOTE})`));
  const final = await streamTurn(model, convo, onToken);
  let tail = final.visibleText;
  if (!tail.trim()) {
    tail =
      "Sorry, I ran out of steps before I could finish looking that up. Try asking again, maybe a little more specifically.";
    if (onToken) await onToken(tail);
  }
  return { finalText: tail, toolTrace };
}

/**
 * Mistral-family models mark tool calls with [TOOL_CALLS]. When the server
 * doesn't turn that into a structured call (or no tools are bound), the
 * marker and arguments arrive as plain text. Never show that to the user.
 */
const RAW_TOOL_MARK = "[TOOL_CALLS]";

/** Longest end of `text` that could be the start of the marker. */
function partialMarkTail(text: string): number {
  for (let n = Math.min(text.length, RAW_TOOL_MARK.length - 1); n > 0; n--) {
    if (RAW_TOOL_MARK.startsWith(text.slice(-n))) return n;
  }
  return 0;
}

/** The balanced JSON value ({…} or […]) starting at `start`, if any. */
function jsonAt(
  text: string,
  start: number,
): { value: unknown; end: number } | null {
  const open = text[start];
  if (open !== "{" && open !== "[") return null;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) {
        try {
          return { value: JSON.parse(text.slice(start, i + 1)), end: i + 1 };
        } catch {
          return null;
        }
      }
    }
  }
  return null; // cut off mid-arguments
}

/**
 * Tool calls written as text: `[TOOL_CALLS]name[ARGS]{…}` (newer Mistral
 * templates) or `[TOOL_CALLS][{"name":…,"arguments":{…}}]` (older ones).
 */
export function parseRawToolCalls(
  text: string,
): {
  name: string;
  args: Record<string, unknown>;
  id: string;
  type: "tool_call";
}[] {
  const calls: {
    name: string;
    args: Record<string, unknown>;
    id: string;
    type: "tool_call";
  }[] = [];
  const push = (name: unknown, args: unknown) => {
    if (typeof name !== "string" || !/^[\w.-]{1,64}$/.test(name)) return;
    const a = typeof args === "string" ? safeJson(args) : args;
    calls.push({
      name,
      args:
        a && typeof a === "object" && !Array.isArray(a)
          ? (a as Record<string, unknown>)
          : {},
      id: `raw_${Date.now().toString(36)}_${calls.length}`,
      type: "tool_call",
    });
  };
  let at = text.indexOf(RAW_TOOL_MARK);
  while (at !== -1) {
    let i = at + RAW_TOOL_MARK.length;
    while (text[i] === " " || text[i] === "\n") i++;
    if (text[i] === "[") {
      const list = jsonAt(text, i);
      if (list && Array.isArray(list.value)) {
        for (const c of list.value) push(c?.name, c?.arguments ?? c?.args);
      }
    } else {
      const m = /^([\w.-]+)\s*\[ARGS\]\s*/.exec(text.slice(i));
      if (m) {
        const json = jsonAt(text, i + m[0].length);
        if (json) push(m[1], json.value);
      }
    }
    at = text.indexOf(RAW_TOOL_MARK, at + RAW_TOOL_MARK.length);
  }
  return calls;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Stream one model turn: answer text goes to the user live, but anything
 * from a raw [TOOL_CALLS] marker on is held back.
 */
export async function streamTurn(
  bound: {
    stream: (m: BaseMessage[]) => Promise<AsyncIterable<AIMessageChunk>>;
  },
  convo: BaseMessage[],
  onToken?: (token: string) => void | Promise<void>,
) {
  const stream = await bound.stream(convo);
  let gathered: AIMessageChunk | undefined;
  let isToolTurn = false;
  let allText = "";
  let visibleText = "";
  let held = "";
  let raw = false;
  const emit = async (text: string) => {
    if (!text) return;
    visibleText += text;
    if (onToken) await onToken(text);
  };
  for await (const chunk of stream) {
    gathered = gathered !== undefined ? gathered.concat(chunk) : chunk;
    if (chunk.tool_call_chunks && chunk.tool_call_chunks.length > 0) {
      isToolTurn = true;
    }
    const delta = typeof chunk.content === "string" ? chunk.content : "";
    if (!delta || isToolTurn) continue;
    allText += delta;
    if (raw) continue;
    const pending = held + delta;
    const mark = pending.indexOf(RAW_TOOL_MARK);
    if (mark !== -1) {
      await emit(pending.slice(0, mark));
      held = "";
      raw = true;
      continue;
    }
    const keep = partialMarkTail(pending);
    held = keep ? pending.slice(-keep) : "";
    await emit(keep ? pending.slice(0, -keep) : pending);
  }
  if (!raw && held) await emit(held);
  return { gathered, isToolTurn, allText, visibleText, raw };
}

/** Execute one tool call; never throws (failures become a ToolMessage). */
async function runOneTool(
  tc: { id?: string; name: string; args: any },
  ctx: {
    tools: DynamicStructuredTool[];
    toolConfig: { configurable: AgentToolConfigurable };
    tracker: LLMRequestTracker;
    onEvent?: (event: AgentEvent) => void | Promise<void>;
  },
): Promise<{ message: ToolMessage; trace: ToolTraceEntry }> {
  const { tools, toolConfig, tracker, onEvent } = ctx;
  const toolCallId = tc.id ?? tc.name;
  const tool = tools.find((t) => t.name === tc.name);
  const toolStart = Date.now();
  const reply = (content: string, ok: boolean) => ({
    message: new ToolMessage({
      content,
      tool_call_id: toolCallId,
      name: tc.name,
    }),
    trace: { tool: tc.name, args: tc.args, result: content, ok },
  });

  if (!tool) {
    return reply(
      `Tool '${tc.name}' is not available. Available tools: ${tools.map((t) => t.name).join(", ")}.`,
      false,
    );
  }

  // Validate (and apply defaults) before calling `.func`, which skips
  // LangChain's own schema check. A bad argument goes back to the model as
  // a fixable error.
  const checked = validateArgs(tool, tc.args);
  if (!checked.ok) {
    return reply(
      `Tool '${tc.name}' was called with invalid arguments (${checked.error}). Fix them and call it again.`,
      false,
    );
  }

  const label = toolLabel(tc.name, tc.args);
  if (onEvent) {
    await onEvent({ type: "status", kind: "tool_start", tool: tc.name, label });
  }

  try {
    // NOTE: call `.func` (not `.invoke`) so `toolConfig.configurable`
    // reaches the tool as its 2nd argument. LangChain's `.invoke(input,
    // config)` does NOT forward `configurable` to a 2-arg tool function, so
    // tools that depend on it (web sourceCollector, email/calendar userId,
    // reminder matrixRoomId, note history) would silently get undefined.
    // (Cast: `.func`'s declared 2nd param is a CallbackManager, but at
    // runtime a plain RunnableConfig is delivered as the tool's 2nd arg.)
    const result = await withTimeout(
      (tool.func as (input: any, config: any) => Promise<string>)(
        checked.value,
        toolConfig,
      ),
      SLOW_TOOL_TIMEOUT_MS[tc.name] ?? TOOL_TIMEOUT_MS,
      tc.name,
    );
    const resultStr = capResult(
      typeof result === "string" ? result : JSON.stringify(result),
    );
    await tracker.trackCall("tool_execution", {
      model: "tool",
      promptTokens: 0,
      completionTokens: 0,
      duration: Date.now() - toolStart,
      callPayload: JSON.stringify({
        type: "tool_call",
        toolName: tc.name,
        args: tc.args,
        resultLength: resultStr.length,
        success: true,
        response: resultStr.substring(0, 2000),
      }),
    });
    if (onEvent) {
      await onEvent({
        type: "status",
        kind: "tool_end",
        tool: tc.name,
        label,
        ok: true,
      });
    }
    return reply(resultStr, true);
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : "Unknown error";
    await tracker.trackCall("tool_execution", {
      model: "tool",
      promptTokens: 0,
      completionTokens: 0,
      duration: Date.now() - toolStart,
      callPayload: JSON.stringify({
        type: "tool_call",
        toolName: tc.name,
        args: tc.args,
        success: false,
      }),
      error: errorMsg,
    });
    if (onEvent) {
      await onEvent({
        type: "status",
        kind: "tool_end",
        tool: tc.name,
        label,
        ok: false,
      });
    }
    return reply(`Tool '${tc.name}' failed: ${errorMsg}`, false);
  }
}

export { MAX_ITERATIONS };
