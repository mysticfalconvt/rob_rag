"use client";

import { useEffect, useState } from "react";
import { useInstallPrompt } from "@/lib/installPrompt";
import styles from "./InstallAppButton.module.css";

/**
 * "Install app" for the sidebar. On Android the installed app also shows up
 * in the share sheet (Share → RobRAG files documents). Hidden once installed
 * or when the browser doesn't offer it.
 */
export default function InstallAppButton() {
  const { state, install } = useInstallPrompt();
  const [iosHelp, setIosHelp] = useState(false);

  if (state === "available") {
    return (
      <button
        type="button"
        className={styles.button}
        onClick={() => install()}
        title="Install RobRAG as an app: its own icon, full screen, and Share → RobRAG from other apps"
      >
        <i className="fas fa-download" aria-hidden /> Install app
      </button>
    );
  }
  if (state === "ios") {
    return (
      <div className={styles.iosWrap}>
        <button
          type="button"
          className={styles.button}
          onClick={() => setIosHelp((v) => !v)}
          aria-expanded={iosHelp}
        >
          <i className="fas fa-mobile-screen" aria-hidden /> Add to Home Screen
        </button>
        {iosHelp && (
          <p className={styles.help}>
            Tap <i className="fas fa-arrow-up-from-bracket" aria-hidden /> Share
            in Safari, then <strong>Add to Home Screen</strong>.
          </p>
        )}
      </div>
    );
  }
  return null;
}

/**
 * Documents page hint: on Android, installing is what puts RobRAG in the
 * share sheet, so offer it right where documents get added.
 */
export function InstallShareHint() {
  const { state, isAndroid, install } = useInstallPrompt();
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    setHidden(window.localStorage.getItem("installHintDismissed") === "1");
  }, []);
  if (hidden || !isAndroid || state !== "available") return null;
  return (
    <div className={styles.hint} role="note">
      <i className="fas fa-share-nodes" aria-hidden />
      <span>
        Install RobRAG to send files here straight from other apps with{" "}
        <strong>Share → RobRAG</strong>.
      </span>
      <button
        type="button"
        className={styles.hintInstall}
        onClick={() => install()}
      >
        Install
      </button>
      <button
        type="button"
        className={styles.hintClose}
        aria-label="Dismiss"
        onClick={() => {
          window.localStorage.setItem("installHintDismissed", "1");
          setHidden(true);
        }}
      >
        <i className="fas fa-xmark" aria-hidden />
      </button>
    </div>
  );
}
