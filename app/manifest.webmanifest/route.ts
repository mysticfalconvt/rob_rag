import { pwaManifest } from "@/lib/pwaManifest";

// Served as a route (not the app/manifest.ts convention) so the layout can
// link it with crossorigin="use-credentials": the site sits behind an
// Authentik proxy, and a manifest fetched without cookies gets the login
// redirect instead, which stops Android installing the app (and with it the
// Share → RobRAG target).
export function GET() {
  return new Response(JSON.stringify(pwaManifest()), {
    headers: {
      "Content-Type": "application/manifest+json",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
