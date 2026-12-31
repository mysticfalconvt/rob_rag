import { currentDateTimeLine } from "../timezone";
import type { Channel } from "./types";

/**
 * Note appended for scheduled (reminder-triggered) runs so the agent doesn't
 * try to re-create the reminder that triggered it. Moved out of the route's
 * inline mutations.
 */
const SCHEDULED_NOTE =
  "This is a scheduled query execution triggered by a previously-created reminder. " +
  "Execute the query and return the results directly. Do NOT create new reminders or suggest creating reminders. " +
  "Simply answer the question or retrieve the requested information.";

/**
 * Build tool-usage guidance from the set of bound tool names. This replaces the
 * scattered inline `if (tools.some(...))` prompt mutations that used to live in
 * the chat route. Guidance is only included for tools that are actually bound.
 */
export function buildToolGuidance(toolNames: string[]): string {
  if (toolNames.length === 0) return "";

  const has = (name: string) => toolNames.includes(name);
  const hasAny = (pred: (n: string) => boolean) => toolNames.some(pred);

  let guidance =
    "You have tools for the household's own data. Answer general-knowledge questions (definitions, math, " +
    "common facts, jokes) directly without tools. For anything about the family's own documents, books, " +
    "calendar, files or notes, use a tool rather than guessing. " +
    "Call several tools in one step when they're independent, and chain them when one result decides the " +
    "next call. Stop calling tools once you can answer. " +
    'When a tool reports a count ("ACCURATE COUNT"), trust it: the tools query the full database. ' +
    "Report only facts that came from tool results; never invent identifiers, dates, amounts, names or " +
    "counts. If a tool didn't return what was asked, say so and suggest the right lookup.";

  if (has("search_knowledge_base")) {
    guidance +=
      " search_knowledge_base does semantic search over everything indexed (document text, books, calendar, " +
      'notes); use it to find things ABOUT a topic ("my boat", "the roof repair").';
  }
  if (
    hasAny((n) =>
      [
        "search_documents",
        "get_document",
        "document_totals",
        "list_person_documents",
        "tax_checklist",
      ].includes(n),
    )
  ) {
    guidance +=
      " For the document library (bills, statements, tax forms, medical and school records): search_documents " +
      "filters by words, type, tag, sender, person and dates; get_document reads one document's full text by id " +
      '(use the ids from earlier results); document_totals adds up amounts ("how much did we spend on electric ' +
      "in 2025\"); list_person_documents lists what's on file for one person and their upcoming due or " +
      "expiration dates; tax_checklist shows which tax forms are in for a year and which are missing compared " +
      "with earlier years. Prefer these over search_knowledge_base when the question names a kind of document, " +
      "a sender, a person, an amount or a date range.";
  }
  if (
    has("get_upcoming_events") ||
    hasAny((n) => n.startsWith("search_calendar_"))
  ) {
    guidance +=
      " Calendar: get_upcoming_events reads Google Calendar live for today, tomorrow or any upcoming range " +
      "(pass startDate/endDate as YYYY-MM-DD; endDate is inclusive). For past events, or events with a person, " +
      "at a place or by title, use search_calendar_events (filters combine; omit endDate for a single day). " +
      "Times in results are already in the household's time zone.";
  }
  if (has("goodreads_reading_summary")) {
    guidance +=
      " For what someone read in a year or month, reading stats, favorite books of a period, or a " +
      "'year in books' / 'wrapped' recap, call goodreads_reading_summary ONCE (with the reader and year " +
      "or dates): it returns complete counts and the full list. Don't use search_knowledge_base for that.";
  }
  if (has("web_search")) {
    guidance +=
      " You have a web_search tool for looking up current events, news, weather, and real-time information. " +
      "Use it when the user asks about recent events, current facts, or anything that requires up-to-date information.";
  }
  if (has("deep_research")) {
    guidance +=
      " You have a deep_research tool for comprehensive, in-depth research on complex topics. " +
      "Use it when the user asks for thorough analysis, academic research, or detailed investigation of a subject.";
  }
  if (has("list_containers") || has("get_container_details")) {
    guidance +=
      " You have Docker/Portainer tools that can list containers, inspect container details, show resource usage (CPU/memory), " +
      "view logs, and check exposed ports. Use these when the user asks about their server, Docker containers, " +
      "running services, port usage, or container health.";
  }
  if (hasAny((n) => n.includes("email"))) {
    guidance +=
      " You also have email tools that can search, list, and manage emails across the user's connected accounts. " +
      "When the user asks about emails, inbox, unread messages, or wants to manage mail, ALWAYS use the email tools. " +
      "Never say you cannot access the user's email.";
  }
  if (hasAny((n) => n.startsWith("github_"))) {
    guidance +=
      " You have read-only GitHub tools: what's assigned to you (github_assigned), your open PRs (github_my_prs), " +
      "PRs awaiting your review (github_review_requests), your repositories (github_list_repos), per-repo activity " +
      "(github_repo_activity), recent commits (github_recent_commits), and full detail on a single PR (github_pr_details). " +
      "To see EVERY open PR in specific repos (any author, with author + how long open, oldest first), use github_open_prs with a " +
      "list of repos. For a cross-repo overview of what's going on in the repos you're involved with — automatically the repos where " +
      "you have an open PR you authored, are assigned to, or were asked to review, plus any extra repos passed in — use " +
      "github_involved_prs (a skill may supply a pinned repo list via its extraRepos argument). " +
      "The PR-list tools already report how long each PR has been open and its author; pass includeChangeStats=true to " +
      "those tools when the user asks about files changed or lines added/removed. For depth on one specific PR (files, " +
      "lines, commits, reviewers, merge state) use github_pr_details with the repo + number or the PR URL. For a list of " +
      "commits use github_recent_commits — do NOT list commits from github_repo_activity, which only returns the single " +
      "latest one. These GitHub tools are READ-ONLY: you cannot comment, merge, close, or create anything, so do not offer to.";
  }
  if (hasAny((n) => n.startsWith("todo_"))) {
    guidance +=
      " You have read-only Todo XP tools for the family's tasks: what's due today/overdue for the account owner (todo_today), " +
      "the upcoming week (todo_week), and the family roster + who's assigned which chores (todo_family). " +
      "For what a SPECIFIC family member (e.g. a kid) is assigned or needs to do, use todo_family with their name — it covers every " +
      "member. Only use todo_today for a person who has their own configured token (usually you). " +
      "These Todo tools are READ-ONLY: you cannot check off, add, or edit tasks, so do not offer to.";
  }
  if (hasAny((n) => n.startsWith("weather_"))) {
    guidance +=
      " You have weather tools: current conditions (weather_current) and a daily forecast (weather_forecast). " +
      "Pass a city/place name, or omit it to use the configured default location.";
  }

  return guidance;
}

/**
 * Assemble the single canonical system prompt from composable sections. Replaces
 * the ~7 inline prompt mutations that used to be spread across the chat route.
 */
export function buildSystemPrompt(opts: {
  basePrompt: string;
  userContext: string;
  channel: Channel;
  toolNames: string[];
  isScheduled: boolean;
  matrixFormattingPrompt: string;
  webIntent?: "search" | "research";
  /** Assistant persona ("soul"), injected before everything else. */
  soul?: string;
  /** Compact catalog of available skills (see lib/assistant/store.ts). */
  skillsCatalog?: string;
  /** Compact index of known memories (see lib/assistant/store.ts). */
  memoryIndex?: string;
  /** Override "now" (tests). */
  now?: Date;
  /** Every tool the person may use, including ones not bound this turn. */
  capabilityToolNames?: string[];
}): string {
  let prompt = `${opts.basePrompt}\n\n${currentDateTimeLine(opts.now)}`;

  // Persona comes first so it colors everything that follows.
  if (opts.soul?.trim()) {
    prompt += `\n\n${opts.soul.trim()}`;
  }

  if (opts.userContext) {
    prompt += `\n\n${opts.userContext}`;
  }

  if (opts.memoryIndex?.trim()) {
    prompt += `\n\n${opts.memoryIndex.trim()}`;
  }

  // Matrix (and scheduled, which posts to Matrix) needs formatting guidance +
  // capability disclosure. Web renders full markdown so it is skipped there.
  if (opts.channel !== "web" && opts.matrixFormattingPrompt) {
    prompt += `\n\n${opts.matrixFormattingPrompt}`;
  }
  if (opts.channel !== "web") {
    const caps = describeCapabilities(
      opts.capabilityToolNames ?? opts.toolNames,
    );
    if (caps) {
      prompt += `\n\nIf asked what you can do, describe exactly these (they reflect this person's access): ${caps}. Chat commands: #search <query> (web search), #research <query> (in-depth research), #clear (reset the conversation).`;
    }
  }

  const guidance = buildToolGuidance(opts.toolNames);
  if (guidance) {
    prompt += `\n\n${guidance}`;
  }

  if (opts.skillsCatalog?.trim()) {
    prompt += `\n\n${opts.skillsCatalog.trim()}`;
  }

  if (opts.webIntent === "search") {
    prompt +=
      "\n\nThe user explicitly requested a web search. Use the web_search tool for this query, then synthesize the results.";
  } else if (opts.webIntent === "research") {
    prompt +=
      "\n\nThe user explicitly requested in-depth research. Use the deep_research tool for this query, then synthesize the findings.";
  }

  if (opts.isScheduled) {
    prompt += `\n\n${SCHEDULED_NOTE}`;
  }

  return prompt;
}

/** Plain-language list of what the bound tools let the assistant do. */
export function describeCapabilities(toolNames: string[]): string {
  const has = (pred: (n: string) => boolean) => toolNames.some(pred);
  const parts: string[] = [];
  if (has((n) => n === "search_knowledge_base"))
    parts.push("search their notes, files, books and documents");
  if (has((n) => n === "search_documents" || n === "get_document"))
    parts.push(
      "find and read documents in the library (bills, tax forms, records), total up amounts and list upcoming due dates",
    );
  if (
    has((n) => n === "get_upcoming_events" || n.startsWith("search_calendar_"))
  )
    parts.push("check the calendar");
  if (
    has(
      (n) =>
        n.startsWith("search_goodreads_") || n === "goodreads_reading_summary",
    )
  )
    parts.push("answer questions about books read and suggest books");
  if (has((n) => n.includes("email")))
    parts.push("search, read and tidy email");
  if (has((n) => n === "web_search" || n === "deep_research"))
    parts.push("search the web and do in-depth research");
  if (has((n) => n === "create_reminder"))
    parts.push("set, list and cancel reminders");
  if (has((n) => n.startsWith("weather_"))) parts.push("check the weather");
  if (has((n) => n.startsWith("todo_")))
    parts.push("look up family todos and chores");
  if (has((n) => n.startsWith("github_")))
    parts.push("check GitHub pull requests and commits");
  if (
    has((n) => n.startsWith("list_container") || n.startsWith("get_container"))
  )
    parts.push("check Docker containers");
  if (has((n) => n === "save_memory" || n === "save_assistant_response"))
    parts.push("remember things and save notes");
  parts.push("work out dates");
  return parts.join("; ");
}
