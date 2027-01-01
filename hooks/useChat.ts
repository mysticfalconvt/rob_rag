"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { Source } from "@/types/source";

export interface ActivityStep {
  tool?: string;
  label: string;
  status: "running" | "done" | "error";
}

export interface SaveProposalDraft {
  decision: "memory" | "skill";
  name?: string;
  description?: string;
  body?: string;
  type?: string;
  whenToUse?: string;
}

interface Message {
  role: "user" | "assistant";
  content: string;
  sources?: Source[];
  /** Live activity trace (tool calls / progress) for assistant messages. */
  steps?: ActivityStep[];
  /** Which sources the answer used: general | web | personal | mixed */
  route?: string | null;
}

export function useChat(
  conversationId: string | null,
  documentPath: string | null = null,
) {
  const router = useRouter();
  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [currentConversationId, setCurrentConversationId] = useState<
    string | null
  >(conversationId);
  const [abortControllerRef, setAbortController] =
    useState<AbortController | null>(null);
  const readerRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(
    null,
  );
  // A memory/skill the agent proposed saving; the page asks the user.
  const [saveProposal, setSaveProposal] = useState<SaveProposalDraft | null>(
    null,
  );

  // The answer in flight: its run (for Stop) and conversation (to find the
  // saved answer again if the connection drops)
  const runIdRef = useRef<string | null>(null);
  const runConversationRef = useRef<string | null>(null);
  // Bumped to cancel any wait-for-answer loop (conversation switched)
  const waitTokenRef = useRef(0);

  const fetchMessages = async (id: string): Promise<Message[] | null> => {
    const res = await fetch(`/api/conversations/${id}`);
    if (!res.ok) return null;
    const data = await res.json();
    return data.messages.map((msg: any) => ({
      role: msg.role,
      content: msg.content,
      sources: msg.sources ? JSON.parse(msg.sources) : undefined,
      route: msg.route ?? null,
    }));
  };

  const answerRunning = async (id: string): Promise<boolean> => {
    try {
      const res = await fetch(
        `/api/chat/status?conversationId=${encodeURIComponent(id)}`,
      );
      if (!res.ok) return false;
      const data = await res.json();
      if (data.runId) runIdRef.current = data.runId; // lets Stop reach it
      return Boolean(data.running);
    } catch {
      return true; // offline for a moment: keep waiting
    }
  };

  /**
   * The server keeps writing an answer after the page loses its connection
   * (phone locked, app in the background) and saves it. Show what's saved so
   * far and check back until it's done.
   */
  const waitForAnswer = async (id: string, isNew: boolean) => {
    const token = ++waitTokenRef.current;
    setIsLoading(true);
    const stillWorking: ActivityStep = {
      label: "Still working on it. You can leave; the answer will be saved.",
      status: "running",
    };
    try {
      while (token === waitTokenRef.current) {
        const running = await answerRunning(id);
        const saved = await fetchMessages(id).catch(() => null);
        if (token !== waitTokenRef.current) return;
        if (saved) {
          if (running) {
            const last = saved[saved.length - 1];
            if (last?.role === "assistant") {
              saved[saved.length - 1] = { ...last, steps: [stillWorking] };
            } else {
              saved.push({
                role: "assistant",
                content: "",
                steps: [stillWorking],
              });
            }
          }
          setMessages(saved);
        }
        if (!running) break;
        // Check again soon, or right away when the page comes back into view
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            document.removeEventListener("visibilitychange", onVisible);
            resolve();
          };
          const onVisible = () => {
            if (document.visibilityState === "visible") done();
          };
          const timer = setTimeout(done, 4000);
          document.addEventListener("visibilitychange", onVisible);
        });
      }
      if (token === waitTokenRef.current && isNew) {
        setCurrentConversationId(id);
        const params = new URLSearchParams();
        params.set("conversation", id);
        if (documentPath) params.set("document", documentPath);
        router.push(`/?${params.toString()}`);
      }
    } finally {
      if (token === waitTokenRef.current) setIsLoading(false);
    }
  };

  useEffect(() => {
    // Stop waiting on the previous conversation
    waitTokenRef.current++;
    if (!readerRef.current) setIsLoading(false);
    const loadConversation = async () => {
      if (conversationId) {
        try {
          const loadedMessages = await fetchMessages(conversationId);
          if (loadedMessages) {
            setMessages(loadedMessages);
            setCurrentConversationId(conversationId);
            // Reopened while an answer is still being written
            if (!readerRef.current && (await answerRunning(conversationId))) {
              waitForAnswer(conversationId, false);
            }
          }
        } catch (error) {
          console.error("Failed to load conversation:", error);
        }
      } else {
        setMessages([]);
        setCurrentConversationId(null);
      }
    };

    loadConversation();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  const sendMessage = async (
    input: string,
    sourceFilter:
      | "all"
      | "uploaded"
      | "synced"
      | "paperless"
      | "goodreads"
      | "custom_ocr"
      | "none"
      | string[],
    documentPath?: string | null,
    dataMode: "auto" | "always" | "never" = "auto",
  ) => {
    if (!input.trim() || isLoading) return;

    const abortController = new AbortController();
    setAbortController(abortController);
    runIdRef.current = null;
    runConversationRef.current = currentConversationId;
    let finished = false;
    let failed = false;

    const userMessage: Message = { role: "user", content: input };
    setMessages((prev) => [...prev, userMessage]);
    setIsLoading(true);

    try {
      const body: Record<string, unknown> = {
        messages: [...messages, userMessage],
        conversationId: currentConversationId,
        sourceFilter,
        dataMode,
      };
      if (documentPath) body.documentPath = documentPath;

      // Detect #search and #research command prefixes
      const trimmedInput = input.trim();
      const lowerInput = trimmedInput.toLowerCase();
      if (lowerInput.startsWith("#search ")) {
        body.webSearchQuery = trimmedInput.substring(8).trim();
      } else if (lowerInput.startsWith("#research ")) {
        body.webResearchQuery = trimmedInput.substring(10).trim();
      }

      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: abortController.signal,
        body: JSON.stringify(body),
      });

      if (!response.ok) throw new Error("Failed to send message");

      const reader = response.body?.getReader();
      if (!reader) return;
      readerRef.current = reader;

      // Push the assistant message up front so activity steps can stream into it
      // before the first answer token arrives.
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "", steps: [] },
      ]);

      // Local accumulators mirrored into the last message on each event.
      let content = "";
      let steps: ActivityStep[] = [];
      const patchLast = (patch: Partial<Message>) =>
        setMessages((prev) => {
          const next = [...prev];
          const i = next.length - 1;
          next[i] = { ...next[i], ...patch };
          return next;
        });

      const markRunningDone = () => {
        let changed = false;
        steps = steps.map((s) => {
          if (s.status === "running") {
            changed = true;
            return { ...s, status: "done" as const };
          }
          return s;
        });
        return changed;
      };

      const handleEvent = (ev: any) => {
        if (ev.type === "token") {
          if (steps.some((s) => s.status === "running")) markRunningDone();
          content += ev.value ?? "";
          patchLast({ content, steps });
        } else if (ev.type === "status") {
          if (ev.kind === "thinking") {
            steps = [...steps, { label: ev.label, status: "running" }];
          } else if (ev.kind === "tool_start") {
            const last = steps[steps.length - 1];
            if (last && last.label === ev.label) {
              // Collapse consecutive identical activity into one line.
              steps = steps.map((s, i) =>
                i === steps.length - 1
                  ? { ...s, status: "running" as const }
                  : s,
              );
            } else {
              markRunningDone();
              steps = [
                ...steps,
                { tool: ev.tool, label: ev.label, status: "running" },
              ];
            }
          } else if (ev.kind === "tool_end") {
            // Mark the matching running step done/error.
            let matched = false;
            steps = steps.map((s) => {
              if (!matched && s.status === "running" && s.tool === ev.tool) {
                matched = true;
                return {
                  ...s,
                  status:
                    ev.ok === false ? ("error" as const) : ("done" as const),
                };
              }
              return s;
            });
          }
          patchLast({ steps });
        } else if (ev.type === "run") {
          runIdRef.current = ev.runId ?? null;
        } else if (ev.type === "conversation") {
          runConversationRef.current = ev.conversationId ?? null;
        } else if (ev.type === "error") {
          failed = true;
          markRunningDone();
          content = content.trim()
            ? `${content}\n\n_⚠️ Something went wrong while answering._`
            : "Sorry, something went wrong.";
          patchLast({ content, steps });
        } else if (ev.type === "save_proposal" && ev.draft) {
          setSaveProposal(ev.draft as SaveProposalDraft);
        } else if (ev.type === "sources") {
          finished = true;
          markRunningDone();
          patchLast({ sources: ev.sources, steps, route: ev.route ?? null });
          if (ev.conversationId && !currentConversationId) {
            setCurrentConversationId(ev.conversationId);
            const params = new URLSearchParams();
            params.set("conversation", ev.conversationId);
            if (documentPath) params.set("document", documentPath);
            router.push(`/?${params.toString()}`);
          }
        }
      };

      const decoder = new TextDecoder();
      let buffer = "";
      const drain = (flush: boolean) => {
        const lines = buffer.split("\n");
        buffer = flush ? "" : (lines.pop() ?? "");
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            handleEvent(JSON.parse(trimmed));
          } catch {
            // Ignore malformed/partial lines.
          }
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          drain(true);
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        drain(false);
      }
      // The stream ended early (a proxy or the network cut it): the server
      // is still writing the answer, so pick it up from the conversation
      if (!finished && !failed && runConversationRef.current) {
        readerRef.current = null;
        await waitForAnswer(runConversationRef.current, !currentConversationId);
      }
    } catch (error: any) {
      if (error.name === "AbortError") {
        // Request was cancelled — keep the assistant bubble but mark it stopped
        // (and stop any spinning activity steps) instead of blanking it out.
        setMessages((prev) => {
          const next = [...prev];
          const i = next.length - 1;
          const last = next[i];
          if (last?.role === "assistant") {
            const steps = (last.steps || []).map((s) =>
              s.status === "running" ? { ...s, status: "done" as const } : s,
            );
            const note = "_⏹ Stopped by user._";
            next[i] = {
              ...last,
              content: last.content?.trim()
                ? `${last.content}\n\n${note}`
                : note,
              steps,
            };
          }
          return next;
        });
      } else if (runConversationRef.current) {
        // Connection lost (phone locked, app in the background). The answer
        // keeps going on the server; wait for it instead of failing.
        readerRef.current = null;
        await waitForAnswer(runConversationRef.current, !currentConversationId);
      } else {
        console.error("Error:", error);
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: "Sorry, something went wrong." },
        ]);
      }
    } finally {
      setIsLoading(false);
      setAbortController(null);
      readerRef.current = null;
    }
  };

  const cancelRequest = () => {
    // Closing the connection no longer stops the answer, so ask explicitly
    if (runIdRef.current) {
      fetch("/api/chat/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId: runIdRef.current }),
      }).catch(() => {});
      runIdRef.current = null;
    }
    waitTokenRef.current++; // stop waiting for a dropped answer too
    if (abortControllerRef) {
      abortControllerRef.abort();
      setAbortController(null);
      setIsLoading(false);
    }
    if (readerRef.current) {
      readerRef.current.cancel().catch(() => {
        // Ignore cancellation errors
      });
      readerRef.current = null;
    }
  };

  return {
    messages,
    isLoading,
    currentConversationId,
    sendMessage,
    cancelRequest,
    saveProposal,
    clearSaveProposal: () => setSaveProposal(null),
  };
}
