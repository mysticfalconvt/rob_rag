import prisma from "../prisma";

/**
 * One line describing the household for the chat system prompt, so questions
 * like "what did Kathy's doctor send?" or "my W-2" map to the right person
 * in document searches. Empty when no people are set up.
 */
export async function getHouseholdContext(
  userId?: string | null,
): Promise<string> {
  try {
    const people = await prisma.person.findMany({
      select: { name: true, relationship: true, userId: true, aliases: true },
      orderBy: { name: "asc" },
      take: 20,
    });
    if (people.length === 0) return "";
    const parts = people.map((p) => {
      const notes = [
        p.userId && p.userId === userId ? "this user" : null,
        p.relationship,
        p.aliases.length ? `aka ${p.aliases.slice(0, 3).join(", ")}` : null,
      ].filter(Boolean);
      return `${p.name}${notes.length ? ` (${notes.join("; ")})` : ""}`;
    });
    return `Household members (people documents can be "for"): ${parts.join(", ")}`;
  } catch {
    return "";
  }
}
