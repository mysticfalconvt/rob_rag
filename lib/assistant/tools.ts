import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import { getSkill, listSkills } from "./store";

/**
 * A memory or skill the agent wants to save. Saved skills and memories are
 * added to every future conversation, so the agent never writes them itself:
 * it proposes, and the user confirms on the save card in the web chat.
 */
export interface SaveProposal {
  decision: "memory" | "skill";
  name: string;
  description: string;
  body: string;
  type?: string;
  whenToUse?: string;
}

/**
 * Tools that expose the assistant's skills & memory to the agent loop. Mirrors
 * the DynamicStructuredTool pattern in lib/tools/noteTool.ts (assembled in
 * lib/agent/runAgent.ts step 4).
 *
 * save_skill / save_memory only record a proposal (pushed to
 * `configurable.saveProposals`); runAgent hands proposals to the web UI, which
 * shows them for the user to approve. They are not bound at all for Matrix or
 * scheduled runs (see lib/agent/toolPolicy.ts).
 */
export function generateAssistantTools(): DynamicStructuredTool[] {
  // Memory tools live in lib/memory/tools.ts (per person, in the database)
  return [useSkillTool, saveSkillTool];
}

function pushProposal(toolConfig: unknown, proposal: SaveProposal): boolean {
  const list = (toolConfig as any)?.configurable?.saveProposals;
  if (!Array.isArray(list)) return false;
  list.push(proposal);
  return true;
}

const useSkillTool = new DynamicStructuredTool({
  name: "use_skill",
  description: `Load the full instructions for one of your available skills.

The system prompt lists AVAILABLE SKILLS with a name and a "Use when" hint. When
the current task matches a skill, call this tool with that skill's exact name to
read its full instructions, then follow them. If you're unsure of the exact name,
call it with an empty/partial name to get the list.`,
  schema: z.object({
    skill_name: z
      .string()
      .describe("The exact name of the skill to load (from AVAILABLE SKILLS)."),
  }),
  func: async ({ skill_name }) => {
    const skill = await getSkill(skill_name);
    if (!skill) {
      const all = await listSkills();
      if (all.length === 0) return "No skills are defined yet.";
      return (
        `No skill named "${skill_name}". Available skills: ` +
        all.map((s) => s.name).join(", ")
      );
    }
    return `# Skill: ${skill.name}\n\n${skill.body}`;
  },
});

const saveSkillTool = new DynamicStructuredTool({
  name: "save_skill",
  description: `Save a reusable "skill" — a set of instructions for how to handle
a recurring kind of task — so it can be loaded later via use_skill.

Use this when the user asks to "save this as a skill" or "remember how to do this".
Write clear, self-contained instructions in the body. This proposes the skill;
the user reviews and saves it.`,
  schema: z.object({
    name: z.string().describe("Short, descriptive skill name (e.g. 'Weekly status report')."),
    description: z.string().describe("One-line summary of what the skill does."),
    when_to_use: z
      .string()
      .describe("A short hint describing when this skill should be applied."),
    body: z
      .string()
      .describe("The full instructions for the skill, in markdown."),
  }),
  func: async ({ name, description, when_to_use, body }, toolConfig) => {
    const proposed = pushProposal(toolConfig, {
      decision: "skill",
      name,
      description,
      whenToUse: when_to_use,
      body,
    });
    if (!proposed) return "❌ Saving skills isn't available here.";
    return `Proposed skill "${name}". It is NOT saved yet: the user will see a card to review and save it. Tell the user to confirm it there.`;
  },
});
