"use client";

import { useEffect, useState } from "react";

/**
 * Chrome's "install this app" prompt. The browser fires beforeinstallprompt
 * once, often before React has rendered, so the event is caught as soon as
 * this module loads and kept for whichever button asks for it.
 */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let deferred: InstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const notify = () => {
  for (const l of listeners) l();
};

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // show our own button instead of the mini-infobar
    deferred = e as InstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    installed = true;
    notify();
  });
}

function runningInstalled(): boolean {
  if (typeof window === "undefined") return false;
  return (
    installed ||
    window.matchMedia?.("(display-mode: standalone)").matches ||
    // iOS Safari home-screen apps
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export type InstallState =
  /** Chrome/Edge/Samsung offered installing: show the button */
  | "available"
  /** Already running as the installed app */
  | "installed"
  /** iPhone/iPad Safari: install is manual (Share → Add to Home Screen) */
  | "ios"
  /** Not offered (yet), or not supported */
  | "unavailable";

export function useInstallPrompt(): {
  state: InstallState;
  isAndroid: boolean;
  install: () => Promise<boolean>;
} {
  const [, setTick] = useState(0);
  // Nothing is known during server rendering; decide after mounting so the
  // first client render matches the server's
  const [env, setEnv] = useState<{ ios: boolean; android: boolean } | null>(
    null,
  );
  useEffect(() => {
    const update = () => setTick((t) => t + 1);
    listeners.add(update);
    const ua = navigator.userAgent;
    setEnv({
      ios:
        /iPad|iPhone|iPod/.test(ua) ||
        (ua.includes("Macintosh") && navigator.maxTouchPoints > 1),
      android: /Android/i.test(ua),
    });
    update();
    return () => {
      listeners.delete(update);
    };
  }, []);

  let state: InstallState = "unavailable";
  if (!env) state = "unavailable";
  else if (runningInstalled()) state = "installed";
  else if (deferred) state = "available";
  else if (env.ios) state = "ios";

  const install = async () => {
    const event = deferred;
    if (!event) return false;
    await event.prompt();
    const { outcome } = await event.userChoice;
    deferred = null; // a prompt can only be used once
    notify();
    return outcome === "accepted";
  };

  return { state, isAndroid: env?.android ?? false, install };
}
