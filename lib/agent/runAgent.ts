import {
  AIMessage,
  type BaseMessage,
  HumanMessage,
  SystemMessage,
} from "@langchain/core/messages";
import type { DynamicStructuredTool } from "@langchain/core/tools";
import { estimateMessageTokens, getChatModel, getFastChatModel } from "../ai";
import { buildSkillsCatalog, listSkills, readSoul } from "../assistant/store";
import { generateAssistantTools, type SaveProposal } from "../assistant/tools";
import { getActiveConfig } from "../config";
import { buildUserContext, updateConversationTopics } from "../contextBuilder";
import type { SummaryCache } from "../contextWindow";
import { manageContext } from "../contextWindow";
import { getHouseholdContext, getHouseholdNames } from "../documents/household";
import { isDocumentScope, resolveDocumentScope } from "../documents/scope";
import { getHomeLocation, homeLocationLine } from "../homeLocation";
import { LLMRequestTracker } from "../llmTracking";
import { scheduleMemoryExtraction } from "../memory/extract";
import { buildMemorySection } from "../memory/store";
import { generateMemoryTools } from "../memory/tools";
import { chatContextBudget } from "../modelContext";
import prisma from "../prisma";
import { getPrompts, interpolatePrompt } from "../prompts";
import { analyzeReferencedSources } from "../sourceAnalysis";
import { generateToolsForConfiguredPlugins } from "../toolGenerator";
import { createRagTool } from "../tools/ragTool";
import { urlsInText } from "../tools/webReaderTool";
import { generateUtilityTools } from "../utilityTools";
import { runAsViewer } from "../viewer";
import {
  filterToolsByCapabilities,
  ragSourceFilterForCapabilities,
} from "./capabilities";
import { runToolLoop, type ToolTraceEntry } from "./loop";
import {
  createAssistantMessage,
  loadContextSummary,
  loadPreviousToolNotes,
  resolveConversation,
  saveContextSummary,
  saveToolNotes,
  saveUserMessage,
  touchConversation,
  updateAssistantMessage,
} from "./persistence";
import { type Route, routeFromSources, routeTurn } from "./router";
import { SourceCollector } from "./sourceCollector";
import { buildSystemPrompt } from "./systemPrompt";
import { applyChannelToolPolicy } from "./toolPolicy";
import { selectToolsForTurn } from "./toolSelection";
import type { AgentSource, RunAgentInput, RunAgentResult } from "./types";

const REMINDER_TOOL_NAMES = [
  "create_reminder",
  "list_reminders",
  "cancel_reminder",
];

const SAVE_INTERVAL_MS = 2000;

/**
 * The single answering path. Every entry point (web route, Matrix handler,
 * scheduler) calls this in-process. "Mode" is no longer a user toggle — the
 * agent decides whether to search / use tools / just answer via the tool loop.
 */
export async function runAgent(input: RunAgentInput): Promise<RunAgentResult> {
  // Whose private documents this turn may read (lib/viewer.ts). Web chats are
  // the signed-in user; other channels must opt in (see RunAgentInput).
  const viewer =
    input.viewerUserId !== undefined
      ? input.viewerUserId
      : input.channel === "web"
        ? input.userId
        : null;
  return runAsViewer(viewer, () => runAgentAsViewer(input));
}

async function runAgentAsViewer(input: RunAgentInput): Promise<RunAgentResult> {
  const {
    messages,
    channel,
    userId,
    userProfile,
    conversationId = null,
    disableTools = false,
    sourceFilter,
    sourceCount = 35,
    documentPath,
    matrixRoomId,
    matrixSender,
    webIntent,
    dataMode = "auto",
    allowedCapabilities,
    onToken,
    onEvent,
    onConversation,
  } = input;

  // Per-user capability gating. null => unrestricted (default).
  const allowedCaps =
    allowedCapabilities != null ? new Set(allowedCapabilities) : null;

  const lastMessage = messages[messages.length - 1];
  const query = lastMessage?.content ?? ""; // raw text — for storage, RAG, tools
  const lastAuthor = lastMessage?.authorName;
  const isFirstMessage = messages.length === 1;
  const history = messages.slice(0, -1); // raw — for RAG rephrase context

  // Attribute multi-speaker turns for the MODEL only (storage stays raw). In a
  // shared Matrix room/thread this lets the agent tell who said what.
  const attribute = (m: {
    role: string;
    content: string;
    authorName?: string;
  }) =>
    m.role === "user" && m.authorName
      ? `${m.authorName}: ${m.content}`
      : m.content;
  const attributedHistory = history.map((m) => ({
    role: m.role,
    content: attribute(m),
  }));
  const attributedQuery = attribute(lastMessage);

  // 1. Prompts + context settings + assistant soul/skills.
  const [prompts, contextSettings, soul, skills, householdNames] =
    await Promise.all([
      getPrompts(),
      prisma.settings.findUnique({
        where: { id: "singleton" },
        select: {
          maxContextTokens: true,
          contextStrategy: true,
          slidingWindowSize: true,
          enableContextSummary: true,
        },
      }),
      readSoul(),
      listSkills(),
      getHouseholdNames(),
    ]);

  // 2. Conversation + persist the user's message.
  const convId = await resolveConversation({
    channel,
    userId,
    conversationId,
    matrixRoomId,
    firstMessageText: query,
  });
  const userMessage = await saveUserMessage(convId, query, lastAuthor);
  onConversation?.(convId);

  // 2b. What this message needs: general knowledge, the web, the family's
  // own data, or both (lib/agent/router.ts). Scheduled runs keep everything.
  const previousRoute = isFirstMessage
    ? null
    : (((
        await prisma.message.findFirst({
          where: {
            conversationId: convId,
            role: "assistant",
            route: { not: null },
            id: { not: userMessage.id },
          },
          orderBy: { createdAt: "desc" },
          select: { route: true },
        })
      )?.route as Route | null) ?? null);
  const decision =
    channel === "scheduled" || disableTools
      ? null
      : routeTurn({
          query,
          recent: history.slice(-4),
          previousRoute,
          householdNames: [
            ...householdNames,
            ...(userProfile.userName ? [userProfile.userName] : []),
          ],
          dataMode,
          documentContext:
            typeof documentPath === "string" && documentPath.trim() !== "",
          webIntent: Boolean(webIntent),
        });
  const route: Route | undefined = decision?.route;

  // 3. LLM request tracker.
  const tracker = new LLMRequestTracker({
    conversationId: convId,
    messageId: userMessage.id,
    userId,
    requestType:
      channel === "matrix"
        ? "matrix_chat"
        : channel === "scheduled"
          ? "scheduled_task"
          : "user_chat",
    requestPayload: JSON.stringify({
      query: query.substring(0, 200),
      channel,
      sourceFilter,
      sourceCount,
      isFirstMessage,
      matrixRoomId,
    }),
  });

  // 4. Assemble tools (all configured tools are bound; the agent chooses).
  const sourceCollector = new SourceCollector();
  const saveProposals: SaveProposal[] = [];
  let tools: DynamicStructuredTool[] = [];
  let heldBackTools: DynamicStructuredTool[] = [];

  // Scope RAG document sources to the user's permitted sources. "none" from the
  // caller (RAG explicitly off) always wins; otherwise capabilities may narrow
  // the filter or disable RAG (knowledge_base denied).
  let effectiveSourceFilter = sourceFilter;
  if (sourceFilter !== "none" && allowedCaps) {
    const capFilter = ragSourceFilterForCapabilities(allowedCaps);
    if (capFilter === "none") effectiveSourceFilter = "none";
    else if (Array.isArray(capFilter)) effectiveSourceFilter = capFilter;
  }

  // "Chat about these documents": resolve the scope once for this turn.
  // (Not for someone whose access excludes the document library.)
  const scope =
    typeof documentPath === "string" &&
    isDocumentScope(documentPath.trim()) &&
    (!allowedCaps || allowedCaps.has("paperless"))
      ? await resolveDocumentScope(documentPath.trim())
      : null;

  if (!disableTools) {
    const [pluginTools, utilityTools] = [
      await generateToolsForConfiguredPlugins(),
      generateUtilityTools(),
    ];

    const ragTool =
      effectiveSourceFilter !== "none"
        ? createRagTool({
            sourceFilter: effectiveSourceFilter,
            sourceCount: sourceCount || 35,
            documentPath:
              typeof documentPath === "string" && !scope
                ? documentPath.trim()
                : null,
            scopePaths: scope ? scope.paths : null,
            userName: userProfile.userName,
            userBio: userProfile.userBio,
            isFirstMessage,
            conversationHistory: history,
            onEmbeddingMetrics: (metrics) =>
              tracker.trackCall("embedding", {
                ...metrics,
                callPayload: JSON.stringify({ type: "rag_tool_search" }),
              }),
            onSearchResults: (results) =>
              sourceCollector.addRagResults(results),
          })
        : null;

    tools = [
      ...pluginTools,
      ...utilityTools,
      ...generateAssistantTools(),
      ...generateMemoryTools(),
      ...(ragTool ? [ragTool] : []),
    ];

    // Reminder tools depend on a Matrix room and only make sense there.
    if (channel !== "matrix") {
      tools = tools.filter((t) => !REMINDER_TOOL_NAMES.includes(t.name));
    }

    // Per-user capability gating: drop any tool outside the permitted groups.
    tools = filterToolsByCapabilities(tools, allowedCaps);

    // Channel policy: no memory/skill writes or email changes from Matrix or
    // scheduled runs; in web chat they need the user's confirmation.
    tools = applyChannelToolPolicy(tools, channel);

    // Keep niche tool groups (GitHub, Docker, todos, email) out of the prompt
    // unless the recent conversation is about them. Scheduled runs (skills,
    // digests) keep everything.
    if (channel !== "scheduled") {
      const recentText = [
        ...history.slice(-4).map((m) => m.content),
        query,
      ].join("\n");
      const picked = selectToolsForTurn(tools, recentText);
      tools = picked.bound;
      heldBackTools = picked.heldBack;
    }

    // General and web questions don't get the household tools: fewer tool
    // schemas (more room, faster) and no searching documents for a question
    // about black holes. They stay held back, so a call to one still works.
    if (route === "general" || route === "web") {
      const keep = route === "general" ? GENERAL_TOOL : WEB_TOOL;
      heldBackTools = [...heldBackTools, ...tools.filter((t) => !keep(t.name))];
      tools = tools.filter((t) => keep(t.name));
    }
  }

  // 5. System prompt (single canonical builder).
  const userContextString = [
    buildUserContext(userProfile.userName, userProfile.userBio),
    await getHouseholdContext(userId),
    homeLocationLine(await getHomeLocation()),
  ]
    .filter(Boolean)
    .join("\n");
  const toolNames = tools.map((t) => t.name);
  const allToolNames = [...toolNames, ...heldBackTools.map((t) => t.name)];
  const systemPrompt = buildSystemPrompt({
    basePrompt: prompts.noSourcesSystemPrompt,
    userContext: userContextString,
    channel,
    toolNames,
    capabilityToolNames: allToolNames,
    isScheduled: channel === "scheduled",
    matrixFormattingPrompt: prompts.matrixFormattingPrompt,
    webIntent,
    soul,
    // Only advertise skills when their tool is actually bound.
    skillsCatalog: toolNames.includes("use_skill")
      ? buildSkillsCatalog(skills)
      : undefined,
    memorySection:
      channel === "scheduled" || (allowedCaps && !allowedCaps.has("assistant"))
        ? undefined
        : await buildMemorySection({
            userId,
            userName: userProfile.userName,
            text: [history[history.length - 1]?.content ?? "", query].join(
              "\n",
            ),
          }).catch((err) => {
            console.error("[runAgent] memory section failed:", err);
            return "";
          }),
    route,
  });

  // 6. Context-window management over prior turns. 0 = automatic: most of
  // the context LM Studio loaded the model with (lib/modelContext.ts).
  const maxTokens = await chatContextBudget(
    contextSettings?.maxContextTokens,
    (await getActiveConfig()).CHAT_MODEL_NAME,
  );
  const strategy = (contextSettings?.contextStrategy ?? "smart") as
    | "sliding"
    | "token"
    | "smart";
  const windowSize = contextSettings?.slidingWindowSize ?? 10;
  const savedSummary = await loadContextSummary(convId);
  const {
    messages: managedMessages,
    summary,
    summaryCache,
  } = await manageContext(
    attributedHistory,
    systemPrompt,
    maxTokens,
    strategy,
    windowSize,
    savedSummary,
  );
  if (summaryCache && summaryCache !== savedSummary) {
    saveContextSummary(convId, summaryCache).catch((err) =>
      console.error("[runAgent] saving context summary failed:", err),
    );
  }

  // What the tools returned on the previous reply, so a follow-up ("open the
  // second one", "how much was that bill?") can use those ids and numbers
  // instead of searching again.
  const previousToolNotes =
    !isFirstMessage && tools.length > 0
      ? await loadPreviousToolNotes(convId, userMessage.id)
      : null;

  // 7. Build the LangChain message list.
  const langchainMessages: BaseMessage[] = [new SystemMessage(systemPrompt)];
  if (scope) {
    langchainMessages.push(
      new SystemMessage(
        `The user is asking about a set of documents: ${scope.label} (${scope.count} document${scope.count === 1 ? "" : "s"}). Answer from these documents only. search_knowledge_base searches just their text; get_document reads one in full by id; document_totals and search_documents can add up or filter them further (use filters that match this set). Say so if they don't contain the answer.\n\nThe documents (newest first):\n${scope.listing || "(none — tell the user the filter matches no documents)"}`,
      ),
    );
  } else if (typeof documentPath === "string" && documentPath.trim()) {
    // Single-document chat ("Chat about this document")
    langchainMessages.push(
      new SystemMessage(
        "The user is asking about one specific document. Before answering, call the knowledge-base search tool to read it (searches are limited to that document), and answer from its contents. Say so if the document doesn't contain the answer.",
      ),
    );
  }
  if (summary) {
    langchainMessages.push(
      new SystemMessage(`Previous conversation summary:\n${summary}`),
    );
  }
  if (previousToolNotes) {
    langchainMessages.push(
      new SystemMessage(
        `Tool results behind your previous reply (use them for follow-up questions; call a tool again only if you need more):\n${previousToolNotes}`,
      ),
    );
  }
  langchainMessages.push(
    ...managedMessages.map((m: { role: string; content: string }) =>
      m.role === "user"
        ? new HumanMessage(m.content)
        : new AIMessage(m.content),
    ),
  );
  langchainMessages.push(new HumanMessage(attributedQuery));

  // 8. Assistant message row (saved incrementally so it survives disconnects).
  const assistantMessage = await createAssistantMessage(convId);
  let fullResponse = "";
  let lastSaveTime = Date.now();

  const wrappedOnToken = async (delta: string) => {
    fullResponse += delta;
    if (onToken) await onToken(delta);
    const now = Date.now();
    if (now - lastSaveTime >= SAVE_INTERVAL_MS) {
      lastSaveTime = now;
      updateAssistantMessage(assistantMessage.id, fullResponse).catch((err) =>
        console.error("[runAgent] incremental save error:", err),
      );
    }
  };

  // 9. Run the tool-calling loop.
  const model = await getChatModel();
  const streamStart = Date.now();
  let finalText = "";
  let toolTrace: ToolTraceEntry[] = [];
  try {
    const result = await runToolLoop({
      model,
      tools,
      heldBackTools,
      messages: langchainMessages,
      toolConfig: {
        configurable: {
          ...(matrixRoomId ? { matrixRoomId } : {}),
          ...(matrixSender ? { matrixSender } : {}),
          channel,
          conversationHistory: messages,
          userId,
          originalQuery: query,
          sourceCollector,
          saveProposals,
          conversationId: convId,
          readableUrls: new Set(urlsInText(query)),
        },
      },
      tracker,
      onToken: wrappedOnToken,
      onEvent,
    });
    finalText = result.finalText;
    toolTrace = result.toolTrace;
  } catch (error) {
    const stopped = error instanceof Error && error.name === "RunStoppedError";
    if (!stopped) console.error("[runAgent] tool loop error:", error);
    // Persist whatever we streamed before failing, with a note, so a page
    // that reconnects later shows what happened instead of a blank reply.
    const note = stopped
      ? "_⏹ Stopped by user._"
      : "_⚠️ Something went wrong while answering. Try asking again._";
    await updateAssistantMessage(
      assistantMessage.id,
      fullResponse.trim() ? `${fullResponse}\n\n${note}` : note,
    ).catch(() => {});
    await tracker.save().catch(() => {});
    throw error;
  }

  // 10. Post-processing: final save, sources, title, topics, tracking.
  await updateAssistantMessage(assistantMessage.id, finalText);
  // Label the answer by what it actually drew on, not the up-front guess
  const shownRoute = route
    ? routeFromSources(
        route,
        sourceCollector.getAll().map((s) => s.source),
      )
    : undefined;
  if (shownRoute) {
    await prisma.message
      .update({
        where: { id: assistantMessage.id },
        data: { route: shownRoute },
      })
      .catch(() => {});
  }
  await touchConversation(convId).catch(() => {});
  if (toolTrace.length > 0) {
    saveToolNotes(assistantMessage.id, toolTrace).catch((err) =>
      console.error("[runAgent] saving tool notes failed:", err),
    );
  }

  // Library documents the document tools returned become citations too.
  for (const s of await documentSourcesFromTrace(toolTrace, finalText)) {
    sourceCollector.addSource(s);
  }

  // Title generation on the first web message only.
  if (isFirstMessage && channel === "web") {
    try {
      const titlePrompt = interpolatePrompt(prompts.titleGenerationPrompt, {
        userMessage: query,
        assistantMessage: finalText,
      });
      const titleModel = await getFastChatModel();
      const titleStart = Date.now();
      const titleMessages = [new HumanMessage(titlePrompt)];
      const titleResponse = await titleModel.invoke(titleMessages);
      const newTitle =
        typeof titleResponse.content === "string"
          ? titleResponse.content.replace(/^["']|["']$/g, "").trim()
          : "";
      await tracker.trackCall("title_generation", {
        model: (titleModel as any).modelName || "unknown",
        promptTokens:
          (titleResponse as any).usage_metadata?.input_tokens ||
          estimateMessageTokens(titleMessages),
        completionTokens:
          (titleResponse as any).usage_metadata?.output_tokens ||
          Math.ceil(newTitle.length / 4),
        duration: Date.now() - titleStart,
        callPayload: JSON.stringify({
          type: "conversation_title",
          conversationId: convId,
          generatedTitle: newTitle,
        }),
      });
      if (newTitle) {
        await prisma.conversation.update({
          where: { id: convId },
          data: { title: newTitle },
        });
      }
    } catch (error) {
      console.error("[runAgent] title generation failed:", error);
    }
  }

  // Automatic memories from what the person said (async, best-effort).
  // Web chats only: Matrix rooms can have several speakers.
  if (channel === "web" && (!allowedCaps || allowedCaps.has("assistant"))) {
    scheduleMemoryExtraction(convId);
  }

  // Topic extraction (async, best-effort).
  updateConversationTopics(convId, finalText).catch((err) =>
    console.error("[runAgent] topic update failed:", err),
  );

  // Final chat-completion tracking snapshot.
  await tracker.trackCall("chat_completion", {
    model: (model as any).modelName || "unknown",
    promptTokens: estimateMessageTokens(langchainMessages),
    completionTokens: Math.ceil(finalText.length / 4),
    duration: Date.now() - streamStart,
    callPayload: JSON.stringify({
      type: "agent_run",
      responseLength: finalText.length,
      sourceCount: sourceCollector.getAll().length,
    }),
  });
  await tracker
    .save()
    .catch((err) => console.error("[runAgent] tracker save failed:", err));

  // Source attribution: figure out which sources the answer actually used.
  // Web and document-tool citations are decided directly; only knowledge-base
  // chunks go through the (embedding-based) analysis, and only the best few,
  // since each chunk costs an embedding call.
  const MAX_ANALYZED = 15;
  const collected = sourceCollector.getAll();
  const isWeb = (s: AgentSource) =>
    s.source === "web_search" ||
    s.source === "web_research" ||
    s.source === "web_page";
  const docToolSources = collected
    .filter((s) => s.source === "document_tool")
    .map((s) => ({ ...s, source: "document", isReferenced: s.score >= 1 }));
  // Always surface web sources as citations: if the agent searched the web to
  // answer, the user should see where the data came from. (Embedding-based
  // relevance is unreliable for short web snippets vs a synthesized answer.)
  const webSources = collected
    .filter(isWeb)
    .map((s) => ({ ...s, isReferenced: true }));
  const ragSources = collected
    .filter((s) => !isWeb(s) && s.source !== "document_tool")
    .sort((a, b) => b.score - a.score);
  let analyzed: AgentSource[] = ragSources;
  if (finalText && ragSources.length > 0) {
    try {
      analyzed = [
        ...(await analyzeReferencedSources(
          finalText,
          ragSources.slice(0, MAX_ANALYZED),
        )),
        ...ragSources
          .slice(MAX_ANALYZED)
          .map((s) => ({ ...s, isReferenced: false })),
      ];
    } catch (error) {
      console.error("[runAgent] source analysis failed:", error);
    }
  }
  const sources: AgentSource[] = [
    ...docToolSources,
    ...analyzed,
    ...webSources,
  ];
  await updateAssistantMessage(assistantMessage.id, finalText, sources).catch(
    () => {},
  );

  return {
    text: finalText,
    sources,
    conversationId: convId,
    saveProposals: channel === "web" ? saveProposals : [],
    route: shownRoute,
  };
}

/** Tools any question may use: memory, earlier chats, dates, skills. */
const COMMON_TOOLS = new Set([
  "date_math",
  "search_memories",
  "save_memory",
  "forget_memory",
  "search_past_conversations",
  "use_skill",
]);
const GENERAL_TOOL = (name: string) =>
  COMMON_TOOLS.has(name) || name === "web_search" || name === "read_webpage";
const WEB_TOOL = (name: string) =>
  COMMON_TOOLS.has(name) ||
  name === "web_search" ||
  name === "deep_research" ||
  name === "read_webpage" ||
  name.startsWith("weather_");

const DOC_ID =
  /(?:id: |\/documents\/)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/g;
const DOCUMENT_TOOLS = new Set([
  "search_documents",
  "get_document",
  "document_totals",
  "list_person_documents",
  "tax_checklist",
]);

/**
 * Citations for library documents found by the document tools. A document
 * counts as referenced when it was opened with get_document or its title
 * shows up in the answer (score 1); the rest are listed as also-found.
 */
async function documentSourcesFromTrace(
  trace: ToolTraceEntry[],
  answer: string,
) {
  const opened = new Set<string>();
  const found = new Set<string>();
  for (const t of trace) {
    if (!t.ok || !DOCUMENT_TOOLS.has(t.tool)) continue;
    if (t.tool === "get_document") {
      const id = String((t.args as any)?.documentId ?? "").trim();
      if (id) opened.add(id);
    }
    for (const m of t.result.matchAll(DOC_ID)) found.add(m[1]);
  }
  const ids = [...new Set([...opened, ...found])].slice(0, 40);
  if (ids.length === 0) return [];
  const docs = await prisma.document.findMany({
    where: { id: { in: ids } },
    select: { id: true, title: true, summary: true },
  });
  const lowerAnswer = answer.toLowerCase();
  return docs
    .map((d) => {
      const mentioned =
        d.title.length >= 4 && lowerAnswer.includes(d.title.toLowerCase());
      return {
        fileName: d.title,
        filePath: `document://${d.id}`,
        chunk: d.summary || d.title,
        score: opened.has(d.id) || mentioned ? 1 : 0.5,
        source: "document_tool",
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 12);
}
