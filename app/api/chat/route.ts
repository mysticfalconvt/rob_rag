import { randomUUID } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { endRun, RunStoppedError, startRun } from "@/lib/agent/activeRuns";
import { runAgent } from "@/lib/agent/runAgent";
import { initializeApp, initializeMatrix } from "@/lib/init";
import prisma from "@/lib/prisma";
import { sendPushToUser } from "@/lib/push";
import { requireAuth } from "@/lib/session";

export const maxDuration = 300;

/** Answers quicker than this were almost certainly watched as they came in */
const NOTIFY_AFTER_MS = 15_000;

/**
 * "Answer ready" push for longer answers. The service worker only shows it
 * when no RobRAG window is in view, so it doesn't pop up over the answer.
 */
function notifyAnswerReady(
  userId: string,
  conversationId: string | null,
  startedAt: number,
) {
  if (Date.now() - startedAt < NOTIFY_AFTER_MS) return;
  const url = conversationId
    ? `/?conversation=${encodeURIComponent(conversationId)}`
    : "/";
  sendPushToUser(userId, {
    title: "Answer ready",
    body: "RobRAG finished answering your question.",
    url,
    tag: conversationId ? `answer-${conversationId}` : "answer",
  }).catch((error) => console.error("[Chat API] push failed:", error));
}

/**
 * Web chat endpoint. This is now a thin adapter around the single `runAgent`
 * orchestrator — all the answering logic (tools, RAG, streaming, persistence,
 * source attribution) lives there and is shared with the Matrix handler and the
 * scheduler, which call `runAgent` in-process rather than POSTing here.
 */
export async function POST(req: NextRequest) {
  try {
    initializeApp();
    initializeMatrix();

    const body = await req.json();
    const {
      messages,
      conversationId,
      sourceFilter,
      sourceCount = 35,
      documentPath,
      webSearchQuery,
      webResearchQuery,
      dataMode,
    } = body;

    // Authenticate the web user and load their profile.
    const session = await requireAuth(req);
    const userId = session.user.id;
    const user = await prisma.authUser.findUnique({
      where: { id: userId },
      select: { userName: true, userBio: true, userPreferences: true },
    });
    const userProfile = {
      userName: user?.userName || null,
      userBio: user?.userBio || null,
      userPreferences: user?.userPreferences
        ? JSON.parse(user.userPreferences)
        : null,
    };

    // `#search` / `#research` prefixes become an explicit web intent + a cleaned
    // query, instead of the old bespoke pre-pass. The agent then calls the tool.
    const runMessages = [...messages];
    let webIntent: "search" | "research" | undefined;
    if (webResearchQuery) {
      webIntent = "research";
      runMessages[runMessages.length - 1] = {
        role: "user",
        content: webResearchQuery,
      };
    } else if (webSearchQuery) {
      webIntent = "search";
      runMessages[runMessages.length - 1] = {
        role: "user",
        content: webSearchQuery,
      };
    }

    // Newline-delimited JSON event stream. Each line is one JSON object:
    //   {"type":"token","value":"..."}   — a chunk of the final answer
    //   {"type":"status", ...}            — a progress/activity event
    //   {"type":"sources","sources":[...],"conversationId":"..."}  — final trailer
    // JSON.stringify escapes newlines inside values, so line-splitting is safe.
    const encoder = new TextEncoder();
    const runId = randomUUID();
    const run = startRun(runId, userId);
    // The browser can go away mid-answer (phone locked, app in the
    // background). Writing to the closed stream used to throw and kill the
    // run; now the answer finishes, is saved, and the user gets notified.
    let clientGone = false;
    let streamController: ReadableStreamDefaultController | null = null;
    const send = (obj: unknown) => {
      if (clientGone || !streamController) return;
      try {
        streamController.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`));
      } catch {
        clientGone = true;
      }
    };
    const checkStopped = () => {
      if (run.stopped) throw new RunStoppedError();
    };

    const byteStream = new ReadableStream({
      async start(controller) {
        streamController = controller;
        send({ type: "run", runId });
        try {
          const result = await runAgent({
            messages: runMessages,
            channel: "web",
            userId,
            userProfile,
            conversationId: conversationId ?? null,
            sourceFilter,
            sourceCount,
            documentPath,
            webIntent,
            dataMode:
              dataMode === "always" || dataMode === "never" ? dataMode : "auto",
            onConversation: (id) => {
              run.conversationId = id;
              send({ type: "conversation", conversationId: id });
            },
            onToken: (value) => {
              checkStopped();
              send({ type: "token", value });
            },
            onEvent: (event) => {
              checkStopped();
              send(event);
            },
          });

          // Memory/skill saves the agent proposed: the user approves them
          // on the save card (nothing is written until then).
          for (const draft of result.saveProposals) {
            send({ type: "save_proposal", draft });
          }
          endRun(runId); // done before the page reloads the conversation
          send({
            type: "sources",
            sources: result.sources,
            conversationId: result.conversationId,
            route: result.route ?? null,
          });
          notifyAnswerReady(userId, result.conversationId, run.startedAt);
        } catch (error) {
          if (!(error instanceof RunStoppedError)) {
            console.error("[Chat API] runAgent error:", error);
            send({ type: "error", message: "Something went wrong" });
          }
        } finally {
          endRun(runId);
          if (!clientGone) {
            try {
              controller.close();
            } catch {
              // already closed
            }
          }
        }
      },
      cancel() {
        clientGone = true;
      },
    });

    return new NextResponse(byteStream, {
      headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Chat API error:", error);
    return NextResponse.json(
      {
        error: "Internal Server Error",
        details: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 },
    );
  }
}
