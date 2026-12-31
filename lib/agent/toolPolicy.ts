import { randomInt } from "node:crypto";
import { DynamicStructuredTool } from "@langchain/core/tools";
import type { Channel } from "./types";

/**
 * Channel-level tool policy, applied after capability filtering.
 *
 * Tool output (emails, web pages, documents) can carry prompt-injection text,
 * so tools with lasting or destructive effects are restricted:
 *
 *  - save_skill changes what the assistant is told in every future
 *    conversation; save_memory / forget_memory change one person's memory.
 *    They are never bound for Matrix or scheduled runs. In web chat a skill
 *    is only *proposed* (the user confirms it on the save card), and memory
 *    tools only act when the user's own message asks (lib/memory/tools.ts).
 *  - Email write tools (archive/delete/cleanup) are never bound for Matrix or
 *    scheduled runs. In web chat they need a one-time code that must appear in
 *    the user's own next message (see withUserConfirmation).
 */

export const SELF_MODIFYING_TOOLS = [
  "save_skill",
  "save_memory",
  "forget_memory",
];
export const CONFIRMATION_REQUIRED_TOOLS = [
  "archive_email",
  "delete_email",
  "cleanup_old_email",
];

export function applyChannelToolPolicy<T extends DynamicStructuredTool>(
  tools: T[],
  channel: Channel,
): DynamicStructuredTool[] {
  if (channel !== "web") {
    return tools.filter(
      (t) =>
        !SELF_MODIFYING_TOOLS.includes(t.name) &&
        !CONFIRMATION_REQUIRED_TOOLS.includes(t.name),
    );
  }
  return tools.map((t) =>
    CONFIRMATION_REQUIRED_TOOLS.includes(t.name) ? withUserConfirmation(t) : t,
  );
}

// ─── One-time confirmation codes ────────────────────────────────────────────

interface PendingConfirmation {
  code: string;
  expiresAt: number;
}

const CONFIRM_TTL_MS = 10 * 60 * 1000;
// No 0/O/1/I/L, so the code is easy to read back and type
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const _global = globalThis as any;
if (!_global.__robrag_pendingConfirmations) {
  _global.__robrag_pendingConfirmations = new Map<
    string,
    PendingConfirmation
  >();
}
const pending: Map<string, PendingConfirmation> =
  _global.__robrag_pendingConfirmations;

function newCode(): string {
  let code = "";
  for (let i = 0; i < 6; i++)
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/** Stable key for "this user wants to run this tool with these arguments". */
export function confirmationKey(
  userId: string,
  toolName: string,
  args: Record<string, unknown>,
): string {
  const sorted = Object.keys(args)
    .filter((k) => args[k] !== undefined && args[k] !== null && args[k] !== "")
    .sort()
    .map((k) => [k, args[k]]);
  return `${userId}\u0000${toolName}\u0000${JSON.stringify(sorted)}`;
}

/** Whether the user's message contains the code as a separate word. */
export function messageContainsCode(message: string, code: string): boolean {
  return new RegExp(`(^|[^A-Za-z0-9])${code}($|[^A-Za-z0-9])`, "i").test(
    message,
  );
}

/**
 * Decide whether a confirmation-gated call may run now.
 * Returns { run: true } when a pending code for exactly this call appears in
 * the user's current message; otherwise issues a fresh code.
 */
export function checkConfirmation(
  key: string,
  userMessage: string,
  now = Date.now(),
): { run: true } | { run: false; code: string } {
  for (const [k, v] of pending) if (v.expiresAt < now) pending.delete(k);
  const existing = pending.get(key);
  if (existing && messageContainsCode(userMessage, existing.code)) {
    pending.delete(key);
    return { run: true };
  }
  const code = newCode();
  pending.set(key, { code, expiresAt: now + CONFIRM_TTL_MS });
  return { run: false, code };
}

function describeCall(toolName: string, args: Record<string, any>): string {
  switch (toolName) {
    case "archive_email":
      return `archive email ${args.messageId ?? "?"} in ${args.accountEmail ?? "?"}`;
    case "delete_email":
      return `move email ${args.messageId ?? "?"} in ${args.accountEmail ?? "?"} to the trash`;
    case "cleanup_old_email": {
      const filters = ["before", "from", "subject"]
        .filter((k) => args[k])
        .map((k) => `${k} ${JSON.stringify(args[k])}`)
        .join(", ");
      return `${args.action} up to ${args.limit || 50} emails matching ${filters || "no filters"}`;
    }
    default:
      return `run ${toolName}`;
  }
}

/**
 * Wrap a destructive tool so it only runs after the user confirms.
 *
 * First call: nothing happens; the tool returns a one-time code and asks the
 * model to show the user what will happen. The code is checked against the
 * user's *own* latest chat message (`configurable.originalQuery`), never
 * against tool arguments, so text injected through an email or web page
 * cannot confirm on the user's behalf. The code is bound to the exact
 * arguments and the user, is single-use and expires after 10 minutes.
 */
export function withUserConfirmation(
  tool: DynamicStructuredTool,
): DynamicStructuredTool {
  const inner = tool.func as (input: any, config: any) => Promise<string>;
  return new DynamicStructuredTool({
    name: tool.name,
    description: `${tool.description}\n\nThis action needs the user's confirmation: the first call only returns a confirmation code. Show the user exactly what will happen and the code. When the user's next message contains the code, call this tool again with the same arguments.`,
    schema: tool.schema as any,
    func: async (args: Record<string, any>, config: any) => {
      // Previewing a cleanup changes nothing and needs no confirmation
      if (tool.name === "cleanup_old_email" && args.action === "preview") {
        return inner(args, config);
      }
      const userId = config?.configurable?.userId;
      const userMessage = String(config?.configurable?.originalQuery ?? "");
      if (!userId) return "Cannot run this action: no user.";
      const check = checkConfirmation(
        confirmationKey(userId, tool.name, args),
        userMessage,
      );
      if (check.run) return inner(args, config);
      return `CONFIRMATION REQUIRED. Nothing has been done yet.
Action: ${describeCall(tool.name, args)}.
Tell the user exactly what will happen and ask them to reply with the code ${check.code} to go ahead (the code expires in 10 minutes). Do not call this tool again until the user's own message contains ${check.code}.`;
    },
  });
}
