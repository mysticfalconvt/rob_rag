// Files handed over by the share-target service worker (public/sw.js).
const SHARE_CACHE = "robrag-share";

/** Take (and remove) any files parked by the service worker. */
export async function takeSharedFiles(): Promise<File[]> {
  if (typeof caches === "undefined") return [];
  if (!(await caches.has(SHARE_CACHE))) return [];
  const cache = await caches.open(SHARE_CACHE);
  const files: File[] = [];
  for (const request of await cache.keys()) {
    const res = await cache.match(request);
    await cache.delete(request);
    if (!res) continue;
    const blob = await res.blob();
    const name = decodeURIComponent(
      res.headers.get("X-Filename") ?? "shared-file",
    );
    files.push(new File([blob], name, { type: blob.type }));
  }
  return files;
}
