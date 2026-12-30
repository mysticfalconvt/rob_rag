/**
 * Best-effort client IP for audit logging (session records). Not used for
 * any access decision: these headers can be forged by anyone who reaches the
 * app without going through Cloudflare.
 *
 * Production path: Cloudflare tunnel → Caddy → Traefik (Coolify) → app.
 * Traefik does not trust Caddy, so it overwrites X-Forwarded-For/X-Real-IP
 * with the Docker gateway address. CF-Connecting-IP is set at the Cloudflare
 * edge and passes through untouched, so it is checked first.
 */
export function getClientIp(req: Request): string {
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;

  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();

  return req.headers.get("x-real-ip")?.trim() || "unknown";
}
