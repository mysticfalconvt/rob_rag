import prisma from "./prisma";

/**
 * Who "me" is: links app accounts (AuthUser) and Goodreads profiles to
 * household people (Person), so pages can default to the signed-in person.
 *
 * Matching is by first name only (the household shares a surname), with
 * aliases and common nicknames, and only links when exactly one candidate
 * matches. Ambiguous matches are left for an admin to set by hand.
 */

/** Names that are the same person (Katherine ↔ Kathy). Lowercase. */
const NICKNAME_GROUPS: string[][] = [
  [
    "katherine",
    "catherine",
    "kathryn",
    "katharine",
    "kathleen",
    "kathy",
    "cathy",
    "kate",
    "katie",
    "kat",
  ],
  ["robert", "rob", "robbie", "bob", "bobby"],
  ["william", "will", "bill", "billy", "liam"],
  ["elizabeth", "liz", "lizzie", "beth", "betsy", "eliza", "libby"],
  ["margaret", "maggie", "meg", "peggy"],
  ["james", "jim", "jimmy", "jamie"],
  ["michael", "mike", "mikey"],
  ["jennifer", "jen", "jenny"],
  ["christopher", "chris"],
  ["christina", "christine", "chris", "chrissy"],
  ["daniel", "dan", "danny"],
  ["thomas", "tom", "tommy"],
  ["richard", "rich", "rick", "ricky"],
  ["alexander", "alex"],
  ["alexandra", "alex", "sasha"],
  ["susan", "sue", "suzy"],
  ["rebecca", "becca", "becky"],
  ["jonathan", "jon"],
  ["john", "jack", "johnny"],
  ["joseph", "joe", "joey"],
  ["patricia", "pat", "patty", "trish"],
  ["deborah", "debbie", "deb"],
  ["samantha", "sam"],
  ["samuel", "sam"],
  ["benjamin", "ben"],
  ["nicholas", "nick"],
  ["matthew", "matt"],
  ["andrew", "andy", "drew"],
  ["anthony", "tony"],
  ["edward", "ed", "eddie", "ted"],
  ["gemma", "gem"],
];

const NICKNAMES = new Map<string, Set<string>>();
for (const group of NICKNAME_GROUPS) {
  for (const name of group) {
    const set = NICKNAMES.get(name) ?? new Set<string>([name]);
    for (const other of group) set.add(other);
    NICKNAMES.set(name, set);
  }
}

const normalize = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z\s'-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** First word of a name ("Kathy Boskind" → "kathy"); "" when none. */
export function firstName(name: string | null | undefined): string {
  if (!name) return "";
  return (
    normalize(name)
      .split(" ")[0]
      ?.replace(/^'+|'+$/g, "") ?? ""
  );
}

/** The first name in an email's local part ("rob.boskind@x" → "rob"). */
export function emailFirstName(email: string | null | undefined): string {
  if (!email) return "";
  const local = email.split("@")[0] ?? "";
  return firstName(local.replace(/[._+\-\d]+/g, " "));
}

export function sameFirstName(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  return NICKNAMES.get(a)?.has(b) ?? false;
}

export interface MatchablePerson {
  id: string;
  name: string;
  aliases: string[];
}

/**
 * Pick the one person these names refer to, or null when none or several
 * match. Tiers, strictest first: full name or alias, first name, nickname.
 * Each tier must have exactly one match; an ambiguous tier stops the search.
 */
export function matchPerson<P extends MatchablePerson>(
  names: Array<string | null | undefined>,
  people: P[],
): P | null {
  const full = names.map((n) => (n ? normalize(n) : "")).filter(Boolean);
  const firsts = [
    ...new Set(names.map((n) => firstName(n)).filter((n) => n.length >= 2)),
  ];
  if (full.length === 0 && firsts.length === 0) return null;

  const personNames = (p: P) => [p.name, ...p.aliases];
  const tiers: Array<(p: P) => boolean> = [
    (p) => personNames(p).some((n) => full.includes(normalize(n))),
    (p) => personNames(p).some((n) => firsts.includes(firstName(n))),
    (p) =>
      personNames(p).some((n) =>
        firsts.some((f) => sameFirstName(f, firstName(n))),
      ),
  ];
  for (const test of tiers) {
    const hits = people.filter(test);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) return null;
  }
  return null;
}

/**
 * Link an account to its household person when it has none yet. Only people
 * without an account are candidates. Returns the linked person id, or null.
 */
export async function autoLinkUserToPerson(
  userId: string,
): Promise<string | null> {
  const user = await prisma.authUser.findUnique({
    where: { id: userId },
    select: {
      name: true,
      userName: true,
      email: true,
      personAutoLinkTried: true,
      person: { select: { id: true } },
    },
  });
  if (!user) return null;
  if (user.person) return user.person.id;
  // Only ever try once per account: an admin may have removed the link
  if (user.personAutoLinkTried) return null;
  await prisma.authUser.update({
    where: { id: userId },
    data: { personAutoLinkTried: true },
  });

  const people = await prisma.person.findMany({
    where: { userId: null },
    select: { id: true, name: true, aliases: true },
  });
  const emailFirst = emailFirstName(user.email);
  const match = matchPerson(
    [user.name, user.userName, emailFirst || null],
    people,
  );
  if (!match) return null;

  // Guard against a concurrent link of the same person
  const { count } = await prisma.person.updateMany({
    where: { id: match.id, userId: null },
    data: { userId },
  });
  if (count === 0) return null;
  console.log(`[People] Linked account ${userId} to person ${match.name}`);
  return match.id;
}

/**
 * Link Goodreads profiles without a person to the household person with the
 * same (first) name. Returns how many were linked.
 */
export async function autoLinkGoodreadsUsers(): Promise<number> {
  const readers = await prisma.goodreadsUser.findMany({
    where: { personId: null },
    select: { id: true, name: true, email: true },
  });
  if (readers.length === 0) return 0;
  const people = await prisma.person.findMany({
    where: { goodreadsUser: null },
    select: {
      id: true,
      name: true,
      aliases: true,
      user: { select: { email: true } },
    },
  });

  let linked = 0;
  const taken = new Set<string>();
  for (const reader of readers) {
    const candidates = people.filter((p) => !taken.has(p.id));
    // A shared email is the strongest signal
    const byEmail = reader.email
      ? candidates.filter(
          (p) => p.user?.email?.toLowerCase() === reader.email?.toLowerCase(),
        )
      : [];
    const match =
      byEmail.length === 1
        ? byEmail[0]
        : matchPerson([reader.name], candidates);
    if (!match) continue;
    try {
      await prisma.goodreadsUser.update({
        where: { id: reader.id },
        data: { personId: match.id },
      });
      taken.add(match.id);
      linked++;
    } catch {
      // Linked concurrently; skip
    }
  }
  return linked;
}

export interface Me {
  person: { id: string; name: string } | null;
  goodreadsUser: { id: string; name: string } | null;
}

/**
 * The signed-in user's household person and Goodreads profile. Without a
 * linked profile, falls back to a Goodreads profile whose name matches the
 * account (or person) by first name, without saving the link.
 */
export async function getMe(userId: string): Promise<Me> {
  const user = await prisma.authUser.findUnique({
    where: { id: userId },
    select: {
      name: true,
      userName: true,
      person: {
        select: {
          id: true,
          name: true,
          aliases: true,
          goodreadsUser: { select: { id: true, name: true } },
        },
      },
    },
  });
  if (!user) return { person: null, goodreadsUser: null };
  const person = user.person
    ? { id: user.person.id, name: user.person.name }
    : null;
  if (user.person?.goodreadsUser) {
    return { person, goodreadsUser: user.person.goodreadsUser };
  }

  const readers = await prisma.goodreadsUser.findMany({
    where: { personId: null },
    select: { id: true, name: true },
  });
  const match = matchPerson(
    [
      user.name,
      user.userName,
      user.person?.name,
      ...(user.person?.aliases ?? []),
    ],
    readers.map((r) => ({ ...r, aliases: [] as string[] })),
  );
  return {
    person,
    goodreadsUser: match ? { id: match.id, name: match.name } : null,
  };
}
