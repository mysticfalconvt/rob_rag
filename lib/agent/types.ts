import type { SourceCollector } from "./sourceCollector";

/**
 * Which entry point invoked the agent. This replaces the old `triggerSource`
 * string and the separate `/api/chat-direct` endpoint — every caller now goes
 * through the same orchestrator and only differs by channel.
 */
export type Channel = "web" | "matrix" | "scheduled";

/**
 * A normalized source used for citation in the UI and Matrix formatting.
 * Both knowledge-base chunks and web results are coerced into this shape.
 */
export interface AgentSource {
  fileName: string;
  filePath: string;
  chunk: string;
  score: number;
  source: string;
  pageNumber?: number | null;
  relevanceScore?: number;
  isReferenced?: boolean;
}

export interface AgentUserProfile {
  userName: string | null;
  userBio: string | null;
  userPreferences: unknown;
}

export interface RunAgentInput {
  /**
   * Full turn history including the latest user message (last element).
   * `authorName` (Matrix) attributes multi-speaker turns so the agent can tell
   * who said what and reply to anyone; omitted for single-user (web) chats.
   */
  messages: {
    role: "user" | "assistant";
    content: string;
    authorName?: string;
  }[];
  channel: Channel;
  /** Resolved real AuthUser id (never "system" — Matrix senders are resolved to real rows). */
  userId: string;
  userProfile: AgentUserProfile;

  /**
   * Existing conversation id, or null to resolve/create one.
   * Web new-chat passes null; Matrix/scheduler pass the room-scoped conversation.
   */
  conversationId?: string | null;

  // Behaviour overrides — "mode" is now decided by the agent, these are just
  // capability constraints the caller can impose.
  /** When true, no tools are bound (a plain LLM turn). */
  disableTools?: boolean;
  /** UI source scoping. "none" disables the RAG tool specifically. */
  sourceFilter?: string | string[];
  sourceCount?: number;
  /** Chat scoped to a single document. */
  documentPath?: string | null;

  /** Matrix room id — needed for reminder tools and conversation scoping. */
  matrixRoomId?: string;
  /** Matrix sender (MXID) of the message, recorded on reminders they create. */
  matrixSender?: string;

  /**
   * Capability-group keys this caller is allowed to use (see
   * lib/agent/capabilities.ts). `undefined`/`null` means unrestricted (the
   * default for web/scheduled and for Matrix users with no policy). When set,
   * tools outside these groups are not bound and RAG is scoped to permitted
   * document sources.
   */
  allowedCapabilities?: string[] | null;

  /**
   * Whose private documents this turn may see (lib/viewer.ts). Defaults to
   * `userId` for the web channel and to nobody (household documents only) for
   * Matrix and scheduled runs, whose replies can land in shared rooms.
   */
  viewerUserId?: string | null;

  /**
   * Explicit web intent from the `#search` / `#research` commands. Rather than a
   * bespoke pre-pass, this nudges the agent to call the corresponding web tool.
   * (There is no general "web on/off" toggle — the agent decides when to search
   * the web via the always-bound web_search / deep_research tools.)
   */
  webIntent?: "search" | "research";

  /**
   * Whether this chat may use the family's own data: "auto" (decided per
   * message, lib/agent/router.ts), "always", or "never" (general + web only).
   */
  dataMode?: import("./router").DataMode;

  /** Streaming callback for final-answer tokens. */
  onToken?: (delta: string) => void | Promise<void>;

  /**
   * Streaming callback for progress/activity events (tool calls, phases). Used by
   * the web UI to show "what's going on" live. Matrix/scheduler omit this and just
   * use the final text.
   */
  onEvent?: (event: AgentEvent) => void | Promise<void>;
  /** Called once the conversation exists (new or continued) */
  onConversation?: (conversationId: string) => void;
}

/** A progress event describing what the agent is doing mid-run. */
export interface AgentEvent {
  type: "status";
  kind: "thinking" | "tool_start" | "tool_end";
  /** Human-friendly description, e.g. "Searching your knowledge base". */
  label: string;
  /** The tool name, when kind is tool_start/tool_end. */
  tool?: string;
  /** Whether the tool call succeeded (kind === "tool_end"). */
  ok?: boolean;
}

export interface RunAgentResult {
  text: string;
  sources: AgentSource[];
  conversationId: string | null;
  /** Memory/skill saves the agent proposed (web only); the user confirms. */
  saveProposals: import("../assistant/tools").SaveProposal[];
  /** Which sources the answer was routed to */
  route?: import("./router").Route;
}

/** Shape carried on RunnableConfig.configurable and consumed by tools. */
export interface AgentToolConfigurable {
  matrixRoomId?: string;
  matrixSender?: string;
  channel: Channel;
  conversationHistory: { role: string; content: string }[];
  userId: string;
  originalQuery: string;
  sourceCollector: SourceCollector;
  saveProposals: import("../assistant/tools").SaveProposal[];
  conversationId?: string;
  /** Pages read_webpage may open: links from this conversation and web results */
  readableUrls?: Set<string>;
}
