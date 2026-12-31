/**
 * Per-turn source routing: decide what a question needs before the model
 * sees any tools.
 *
 *   general  — the model's own knowledge (explanations, how-to, ideas,
 *              opinions, writing). No household tools: just talk.
 *   web      — current or changing facts (news, prices, scores, releases,
 *              a link to read). Web search + page reader.
 *   personal — the family's own data (documents, books, calendar, email,
 *              notes, todos, servers). Household tools.
 *   mixed    — both, e.g. "is our property tax normal for Vermont?".
 *
 * Cheap keyword rules, no model call: they run on every turn. Ambiguous
 * short follow-ups ("and Kathy?", "what about 2024") keep the previous
 * turn's route. The person can override per chat (dataMode).
 */

export type Route = "general" | "web" | "personal" | "mixed";
export type DataMode = "auto" | "always" | "never";

export interface RouteInput {
  query: string;
  /** The last few messages before this one, oldest first */
  recent: { role: string; content: string }[];
  /** Route of the previous assistant reply in this conversation */
  previousRoute?: Route | null;
  /** Names of household members, pets, etc. (mentioning one means personal) */
  householdNames?: string[];
  dataMode?: DataMode;
  /** Chat about a document / set of documents */
  documentContext?: boolean;
  /** #search / #research */
  webIntent?: boolean;
}

export interface RouteDecision {
  route: Route;
  reason: string;
}

// Things that live in the household's own data
const PERSONAL_TOPICS =
  /\b(documents?|docs?|files?|folders?|uploads?|scans?|scanned|pdfs?|receipts?|bills?|invoices?|statements?|tax(es)?|w-?2s?|1099s?|1098s?|1095s?|returns?|paperwork|insurance|polic(y|ies)|warrant(y|ies)|manuals?|contracts?|lease|deed|mortgage|title|registration|license|passport|birth certificate|report cards?|progress reports?|vaccinations?|immunizations?|medical records?|calendar|appointments?|events?|meetings?|schedule[ds]?|birthdays?|anniversar(y|ies)|books?|read|reading|goodreads|shelf|tbr|to-?read|authors?|notes?|journal|emails?|inbox|unread|mail|reminders?|todos?|to-?dos?|chores?|tasks?|github|pull requests?|prs?|repos?|commits?|containers?|docker|servers?|portainer|coolify|uptime|electric(ity)?|utilit(y|ies)|propane|heating oil|fuel|internet|phone bill|water bill|spend|spent|paid|pay|payments?|expenses?|purchases?|bought|orders?|subscriptions?|budget)\b/i;

// First-person ownership: "my", "our", "did I", "do we have"
const OWNERSHIP =
  /\b(my|mine|our|ours|we've|we're|we have|did we|do we|have we|are we|were we|did i|do i|have i|am i|was i|i've|i have|i had|i got|i paid|i bought|i read|i own|me)\b/i;

// Always about the household's own systems, with or without "my"
const OWN_SYSTEMS =
  /\b(paperless|obsidian|goodreads|docker|containers?|portainer|coolify|ports? (are |that are )?(in use|taken|used|exposed|open)|(ports?|containers?) (on|in|starting|that start)|reminders?|todos?|to-?dos?|chores?|pull requests?|prs?|pr's|remind (me|us)|inbox|unread (e-?mails?|mail)|my calendar|the calendar)\b/i;

// Questions asking for one of the family's own facts: "what is my VIN",
// "when is our next…", "how many kw is my generator", "do I have…"
const OWN_FACT =
  /\b(what|when|where|which|who|how (many|much|long|old|big|often))\b[^?.!]{0,40}\b(is|are|was|were|does|did|do|'s)\b[^?.!]{0,40}\b(my|our)\b|\b(what('s| is| are| was| were)|when('s| is| was| are)|where('s| is| are)|who('s| is)|which|how (many|much|long|old|big|often))\s+(my|our)\b|\b(do|did) (i|we) (have|own|get|pay|buy|read|go)\b/i;

// Plans and schedule: "what are we doing today", "what do I have this week"
const SCHEDULE =
  /\b(we|i|my|our)\b[^?.!]{0,40}\b(today|tonight|tomorrow|this (week|weekend|month)|next (week|weekend|month)|on (monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/i;

// Questions about this assistant's memory of earlier chats
const MEMORY_TALK =
  /\b(remember|you know about me|about me|last time|we talked|we discussed|you told me|i told you|earlier conversation|previous(ly)? (chat|conversation))\b/i;

// Clearly about the outside world right now
const WEB_CUES =
  /\b(news|headlines?|right now|at the moment|so far this|live|price|prices|cost of|how much (is|are|does) (a|an|the)\b|stock|shares|market|exchange rate|score|scores|standings|who won|winner|election|poll|forecast|weather|release date|released|coming out|announced|trending|open now|near me|reviews|look (it|this|that)? ?up|search (the )?(web|internet|online)|google|online|website|web ?site|yesterday|last night)\b/i;
// Time words that point at the web only when the question isn't about the
// family's own things ("the latest Sanderson book" vs "Gemma's latest report")
const WEAK_WEB_CUES =
  /\b(latest|newest|recent(ly)?|today'?s|tonight|this (week|month|morning|weekend)|currently|current|update[ds]?|version|this morning|last week)\b/i;
const URL_RE =
  /https?:\/\/\S+|\bwww\.\S+|\b[a-z0-9-]+\.(com|org|net|io|gov|edu|co|ai|dev|app)\b/i;

// Short follow-ups that only make sense with the previous turn
const FOLLOW_UP =
  /^(and|also|what about|how about|ok(ay)?|so|then|but|why|really|which|what else|more|another|same|that|those|these|it|they|them|he|she|his|her)\b/i;

function currentYear(): number {
  return new Date().getFullYear();
}

function mentionsRecentYear(text: string): boolean {
  const years = text.match(/\b20\d\d\b/g) ?? [];
  const now = currentYear();
  return years.some((y) => Number(y) >= now - 1);
}

function mentionsName(text: string, names: string[] = []): string | null {
  for (const raw of names) {
    const name = raw.trim();
    if (name.length < 3) continue;
    const re = new RegExp(
      `\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}('s)?\\b`,
      "i",
    );
    if (re.test(text)) return name;
  }
  return null;
}

/**
 * The part of a message worth classifying: without chat-name prefixes
 * ("smartypants: …", "rob-rag-bot: …"), @mentions and Matrix links, and for
 * long pastes only the start and end (where the instruction usually is).
 */
export function questionText(raw: string): string {
  let text = raw
    .replace(/^\s*\*?\s*[\w.-]{2,30}:\s+/, "")
    .replace(/\[@[^\]]*\]\(https:\/\/matrix\.to\/[^)]*\)/g, "")
    .replace(/@[\w.-]+:[\w.-]+/g, "")
    .trim();
  if (text.length > 800) text = `${text.slice(0, 400)}\n${text.slice(-300)}`;
  return text;
}

/** What the question itself (without history) points at. */
export function classifyText(
  raw: string,
  householdNames: string[] = [],
): { personal: string | null; web: string | null } {
  const text = questionText(raw);
  let personal: string | null = null;
  const topic = text.match(PERSONAL_TOPICS)?.[0];
  const owns = text.match(OWNERSHIP)?.[0];
  const name = mentionsName(text, householdNames);
  if (name) personal = `mentions ${name}`;
  else if (MEMORY_TALK.test(text)) personal = "asks about earlier chats";
  else if (OWN_SYSTEMS.test(text))
    personal = `household ${text.match(OWN_SYSTEMS)?.[0]}`;
  else if (OWN_FACT.test(text)) personal = "asks for one of your own facts";
  else if (SCHEDULE.test(text)) personal = "asks about your schedule";
  else if (topic && owns) personal = `"${owns} … ${topic}"`;
  else if (
    topic &&
    /\b(the|this|that|last|latest|next|upcoming)\b/i.test(text) &&
    /\b(bills?|receipts?|invoices?|statements?|appointments?|calendar|inbox|emails?|reminders?|chores?|todos?|w-?2s?|1099s?|tax return)\b/i.test(
      text,
    )
  )
    personal = `household ${topic}`;
  else if (
    owns &&
    /\b(wife|husband|spouse|kids?|son|daughter|family|house|home|car|truck|boat|tesla|vehicle|vin|generator|furnace|panel|dog|cat|school|work|job|doctor|dentist|bank|account)\b/i.test(
      text,
    )
  )
    personal = `"${owns}" + family/home`;

  let web: string | null = null;
  if (URL_RE.test(text)) web = "contains a link";
  else if (WEB_CUES.test(text)) web = `"${text.match(WEB_CUES)?.[0]}"`;
  else if (!personal && WEAK_WEB_CUES.test(text))
    web = `"${text.match(WEAK_WEB_CUES)?.[0]}"`;
  // A recent year alone is a weak hint ("my W-2 for 2025" is still personal)
  else if (!personal && mentionsRecentYear(text))
    web = "mentions a recent year";
  return { personal, web };
}

export function routeTurn(input: RouteInput): RouteDecision {
  const query = input.query.trim();
  if (input.documentContext) {
    return { route: "personal", reason: "chatting about documents" };
  }
  if (input.webIntent) {
    return input.dataMode === "always"
      ? { route: "mixed", reason: "web search requested" }
      : { route: "web", reason: "web search requested" };
  }

  const { personal, web } = classifyText(query, input.householdNames);

  if (input.dataMode === "never") {
    return web
      ? { route: "web", reason: `${web} (your data is off)` }
      : { route: "general", reason: "your data is off" };
  }
  if (input.dataMode === "always") {
    return web
      ? { route: "mixed", reason: `${web} (your data is on)` }
      : { route: "personal", reason: "your data is on" };
  }

  if (personal && web) return { route: "mixed", reason: `${personal}; ${web}` };
  if (personal) return { route: "personal", reason: personal };

  // A short follow-up keeps the previous turn's sources
  const words = query.split(/\s+/).filter(Boolean).length;
  const prev = input.previousRoute;
  if (prev && prev !== "general" && (words <= 8 || FOLLOW_UP.test(query))) {
    if (web && prev === "personal")
      return { route: "mixed", reason: `follow-up; ${web}` };
    return { route: prev, reason: "follow-up to the previous answer" };
  }
  // Without a previous route (old conversations), look at the last user message
  if (!prev && words <= 8) {
    const lastUser = [...input.recent].reverse().find((m) => m.role === "user");
    if (lastUser) {
      const before = classifyText(lastUser.content, input.householdNames);
      if (before.personal)
        return {
          route: web ? "mixed" : "personal",
          reason: "follow-up to a question about your data",
        };
    }
  }

  if (web) return { route: "web", reason: web };
  return { route: "general", reason: "general question" };
}

/** Short label for the answer chip. */
export function routeLabel(route: Route): string {
  switch (route) {
    case "general":
      return "General knowledge";
    case "web":
      return "Web";
    case "personal":
      return "Your data";
    case "mixed":
      return "Your data + web";
  }
}

/**
 * The route to show once the answer is done: what was actually used. The
 * planned route is a guess made before the model runs; a "general" question
 * that ended up searching the web was answered from the web. Tools that leave
 * no sources (calendar, reminders…) can't be seen here, so a planned personal
 * route is kept when only web sources show up (shown as mixed).
 */
export function routeFromSources(planned: Route, sourceTypes: string[]): Route {
  const web = sourceTypes.some((s) => WEB_SOURCE_TYPES.has(s));
  const personal = sourceTypes.some((s) => !WEB_SOURCE_TYPES.has(s));
  const plannedPersonal = planned === "personal" || planned === "mixed";
  const plannedWeb = planned === "web" || planned === "mixed";
  if (web && (personal || plannedPersonal)) return "mixed";
  if (web) return "web";
  if (personal) return plannedWeb ? "mixed" : "personal";
  return planned;
}

const WEB_SOURCE_TYPES = new Set(["web_search", "web_research", "web_page"]);
