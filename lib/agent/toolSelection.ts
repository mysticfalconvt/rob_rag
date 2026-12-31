/**
 * Per-turn tool trimming.
 *
 * Every bound tool's JSON schema is re-sent on every model step. With ~55
 * tools that's thousands of tokens before the question is even read, which on
 * the local model costs seconds per step. Niche groups (GitHub, Docker, todos,
 * email, saving memories/notes) are only bound when the recent conversation
 * is plausibly about them.
 * Held-back tools aren't lost: the loop binds them again if the model asks for
 * one by name or loads a skill (see runToolLoop's `heldBackTools`).
 */

interface NicheGroup {
  key: string;
  matches: (toolName: string) => boolean;
  keywords: RegExp;
}

const NICHE_GROUPS: NicheGroup[] = [
  {
    key: "github",
    matches: (n) => n.startsWith("github_"),
    keywords:
      /\b(git ?hub|pull requests?|prs?|repos?|repositor(y|ies)|commits?|code reviews?|reviews? requested|merged?|branch(es)?|issues? assigned)\b/i,
  },
  {
    key: "docker",
    matches: (n) =>
      n.startsWith("list_container") ||
      n.startsWith("get_container") ||
      n === "list_exposed_ports",
    keywords:
      /\b(docker|containers?|portainer|servers?|services?|ports?|logs?|uptime|cpu|memory usage|restarted|running|coolify|deploy(ed|ment)?)\b/i,
  },
  {
    key: "todo",
    matches: (n) => n.startsWith("todo_"),
    keywords:
      /\b(todos?|to-?dos?|to do|chores?|tasks?|assigned|due today|overdue|xp)\b/i,
  },
  {
    // Writing memories/skills/notes; reading them (search_memories,
    // use_skill) stays bound because the prompt lists what's saved.
    key: "assistant-writes",
    matches: (n) =>
      n === "save_memory" ||
      n === "forget_memory" ||
      n === "save_skill" ||
      n === "save_assistant_response",
    keywords:
      /\b(remember|memor(y|ies|ize)|save|saved|note|notes|skills?|keep in mind|don'?t forget|forget|wrong|not true|no longer)\b/i,
  },
  {
    key: "email",
    matches: (n) => n.includes("email"),
    keywords:
      /\b(e-?mails?|mail|inbox|unread|newsletters?|messages? from|sent me|archive|spam)\b/i,
  },
];

/**
 * Split tools into the ones to bind now and the ones held back. `recentText`
 * should cover the current message and the last few turns, so a follow-up
 * ("and the other repo?") keeps the group that was in play.
 */
export function selectToolsForTurn<T extends { name: string }>(
  tools: T[],
  recentText: string,
): { bound: T[]; heldBack: T[] } {
  const inactive = NICHE_GROUPS.filter((g) => !g.keywords.test(recentText));
  if (inactive.length === 0) return { bound: tools, heldBack: [] };
  const bound: T[] = [];
  const heldBack: T[] = [];
  for (const tool of tools) {
    if (inactive.some((g) => g.matches(tool.name))) heldBack.push(tool);
    else bound.push(tool);
  }
  return { bound, heldBack };
}
