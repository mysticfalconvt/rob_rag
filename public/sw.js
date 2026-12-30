// RobRAG service worker. Its only job is the Android share target: files
// (or a link, saved as a web page) shared from another app arrive as a POST
// to /share-target, get parked in the Cache API, and the documents page
// uploads them with the normal authenticated fetch. No other requests are
// intercepted or cached.
const SHARE_CACHE = "robrag-share";
const SHARE_PREFIX = "/__shared/";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) =>
  event.waitUntil(self.clients.claim()),
);

// The url field, or the first link in the shared text (many apps put it there)
function sharedLink(form) {
  const url = form.get("url");
  if (typeof url === "string" && /^https?:\/\//i.test(url.trim())) {
    return url.trim().slice(0, 4000);
  }
  const text = [form.get("text"), form.get("title")]
    .filter((v) => typeof v === "string")
    .join(" ");
  const m = text.match(/https?:\/\/[^\s<>"']+/i);
  return m ? m[0].replace(/[).,;!?]+$/, "").slice(0, 4000) : null;
}

async function handleShare(request) {
  try {
    const form = await request.formData();
    const files = form.getAll("files").filter((f) => f instanceof File);
    const cache = await caches.open(SHARE_CACHE);
    const stamp = Date.now();
    await Promise.all(
      files.map((file, i) =>
        cache.put(
          `${SHARE_PREFIX}${stamp}-${i}`,
          new Response(file, {
            headers: {
              "Content-Type": file.type || "application/octet-stream",
              "X-Filename": encodeURIComponent(file.name || `shared-${i}`),
            },
          }),
        ),
      ),
    );
    const text = [form.get("title"), form.get("text"), form.get("url")]
      .filter((v) => typeof v === "string" && v.trim())
      .join("\n");
    const params = new URLSearchParams({ shared: String(files.length) });
    // A shared link (no files): the documents page saves the web page
    const link = sharedLink(form);
    if (!files.length && link) params.set("sharedUrl", link);
    else if (!files.length && text)
      params.set("sharedText", text.slice(0, 500));
    return Response.redirect(`/documents?${params}`, 303);
  } catch {
    return Response.redirect("/documents?shared=error", 303);
  }
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method === "POST" &&
    url.origin === self.location.origin &&
    url.pathname === "/share-target"
  ) {
    event.respondWith(handleShare(event.request));
  }
});
