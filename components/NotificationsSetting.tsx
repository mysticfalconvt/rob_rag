"use client";

import { useEffect, useState } from "react";
import {
  disablePush,
  enablePush,
  getPushState,
  type PushState,
} from "@/lib/pushClient";
import styles from "./NotificationsSetting.module.css";

const DISMISS_KEY = "notifyPromptDismissed";

/** Settings row: "Notify me when a long answer is ready" on this device. */
export default function NotificationsSetting() {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    getPushState()
      .then(setState)
      .catch(() => setState("unsupported"));
  }, []);

  const run = async (action: () => Promise<PushState>) => {
    setBusy(true);
    setMessage(null);
    try {
      setState(await action());
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Something failed");
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/push/test", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      setMessage(
        res.ok && data.sent
          ? "Sent. It should appear in a moment."
          : "Nothing was sent; try turning notifications off and on.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      {state === "unsupported" && (
        <p className={styles.note}>
          This browser can't show notifications from RobRAG. On iPhone, add it
          to your Home Screen first.
        </p>
      )}
      {state === "denied" && (
        <p className={styles.note}>
          Notifications are blocked for this site. Allow them in the browser's
          site settings, then come back here.
        </p>
      )}
      {(state === "off" || state === "on") && (
        <div className={styles.row}>
          <button
            type="button"
            className={`${styles.button} ${state === "on" ? styles.on : ""}`}
            disabled={busy}
            onClick={() => run(state === "on" ? disablePush : enablePush)}
          >
            <i
              className={`fas ${state === "on" ? "fa-bell" : "fa-bell-slash"}`}
            />
            {state === "on" ? "On for this device" : "Turn on"}
          </button>
          {state === "on" && (
            <button
              type="button"
              className={styles.link}
              disabled={busy}
              onClick={test}
            >
              Send a test
            </button>
          )}
        </div>
      )}
      {message && <p className={styles.note}>{message}</p>}
    </div>
  );
}

/**
 * Shown under a reply that's taking a while, until notifications are on or
 * the prompt is dismissed: the moment it's useful is when you're waiting.
 */
export function NotifyWhenReadyPrompt({ active }: { active: boolean }) {
  const [state, setState] = useState<PushState | null>(null);
  const [dismissed, setDismissed] = useState(true);
  const [show, setShow] = useState(false);

  useEffect(() => {
    setDismissed(window.localStorage.getItem(DISMISS_KEY) === "1");
    getPushState()
      .then(setState)
      .catch(() => setState("unsupported"));
  }, []);

  // Only once the answer has been going for a bit
  useEffect(() => {
    if (!active) {
      setShow(false);
      return;
    }
    const timer = setTimeout(() => setShow(true), 8000);
    return () => clearTimeout(timer);
  }, [active]);

  if (!show || dismissed || state !== "off") return null;
  return (
    <div className={styles.prompt} role="note">
      <i className="fas fa-bell" aria-hidden />
      <span>Taking a while? Get a notification when the answer is ready.</span>
      <button
        type="button"
        className={styles.promptButton}
        onClick={async () => {
          try {
            setState(await enablePush());
          } catch {
            setState("off");
          }
        }}
      >
        Notify me
      </button>
      <button
        type="button"
        className={styles.promptClose}
        aria-label="Dismiss"
        onClick={() => {
          window.localStorage.setItem(DISMISS_KEY, "1");
          setDismissed(true);
        }}
      >
        <i className="fas fa-xmark" aria-hidden />
      </button>
    </div>
  );
}
