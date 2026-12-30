import { NextResponse } from "next/server";

// The service worker (public/sw.js) normally intercepts share-target POSTs.
// This only runs if it isn't installed yet, e.g. the very first share right
// after installing the app. A shared link can still be passed on (the
// documents page saves it); files need the service worker, so ask to retry.
export async function POST(req: Request) {
  let link: string | null = null;
  let hasFiles = false;
  try {
    const form = await req.formData();
    hasFiles = form.getAll("files").some((f) => typeof f === "object");
    const url = form.get("url");
    const text = [form.get("text"), form.get("title")]
      .filter((v): v is string => typeof v === "string")
      .join(" ");
    const candidate =
      typeof url === "string" && /^https?:\/\//i.test(url.trim())
        ? url.trim()
        : text.match(/https?:\/\/[^\s<>"']+/i)?.[0];
    link = candidate
      ? candidate.replace(/[).,;!?]+$/, "").slice(0, 4000)
      : null;
  } catch {
    // fall through to the retry hint
  }
  const target =
    link && !hasFiles
      ? `/documents?sharedUrl=${encodeURIComponent(link)}`
      : "/documents?shared=retry";
  return NextResponse.redirect(new URL(target, req.url), 303);
}
