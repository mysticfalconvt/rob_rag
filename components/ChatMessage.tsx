"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import SourceCitation from "@/components/SourceCitation";
import type { Source } from "@/types/source";
import styles from "./ChatMessage.module.css";

interface ActivityStep {
  tool?: string;
  label: string;
  status: "running" | "done" | "error";
}

interface Message {
  role: "user" | "assistant";
  content: string;
  sources?: Source[];
  steps?: ActivityStep[];
  route?: string | null;
}

const ROUTE_LABELS: Record<
  string,
  { icon: string; label: string; title: string }
> = {
  general: {
    icon: "fa-lightbulb",
    label: "General knowledge",
    title: "Answered from the model's own knowledge, without your data",
  },
  web: {
    icon: "fa-globe",
    label: "Web",
    title: "Answered from the web, without your data",
  },
  personal: {
    icon: "fa-house",
    label: "Your data",
    title: "Answered from your documents, books, calendar and other data",
  },
  mixed: {
    icon: "fa-layer-group",
    label: "Your data + web",
    title: "Answered from your data and the web",
  },
};

interface ChatMessageProps {
  message: Message;
}

function StepIcon({ status }: { status: ActivityStep["status"] }) {
  if (status === "running")
    return <i className={`fas fa-spinner fa-spin ${styles.stepIconRunning}`} />;
  if (status === "error")
    return (
      <i className={`fas fa-triangle-exclamation ${styles.stepIconError}`} />
    );
  return <i className={`fas fa-check ${styles.stepIconDone}`} />;
}

export default function ChatMessage({ message }: ChatMessageProps) {
  const steps = message.steps ?? [];
  return (
    <div className={`${styles.message} ${styles[message.role]}`}>
      <div className={styles.avatar}>
        {message.role === "user" ? (
          <i className="fas fa-user"></i>
        ) : (
          <i className="fas fa-robot"></i>
        )}
      </div>
      <div className={styles.content}>
        {message.role === "assistant" && steps.length > 0 && (
          <ul className={styles.activity}>
            {steps.map((step, i) => (
              <li
                key={i}
                className={`${styles.step} ${step.status === "running" ? styles.stepActive : ""}`}
              >
                <StepIcon status={step.status} />
                <span>{step.label}</span>
              </li>
            ))}
          </ul>
        )}
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            // Render answer links as real, visible links that open in a new tab.
            a: ({ href, children }) => (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className={styles.inlineLink}
              >
                {children}
              </a>
            ),
          }}
        >
          {message.content}
        </ReactMarkdown>
        {message.role === "assistant" && (
          <SourceCitation
            sources={message.sources ?? []}
            answer={message.content}
            badge={
              message.route && ROUTE_LABELS[message.route] ? (
                <span
                  className={styles.routeChip}
                  title={ROUTE_LABELS[message.route].title}
                >
                  <i className={`fas ${ROUTE_LABELS[message.route].icon}`} />{" "}
                  {ROUTE_LABELS[message.route].label}
                </span>
              ) : undefined
            }
          />
        )}
      </div>
    </div>
  );
}
