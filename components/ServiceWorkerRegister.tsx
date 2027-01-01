"use client";

import { useEffect } from "react";
// Loaded on every page so the install prompt is caught as early as possible
import "@/lib/installPrompt";

export default function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }, []);
  return null;
}
