import { lookup } from "node:dns/promises";
import net from "node:net";

/**
 * Guard for outbound connections to user-supplied hosts (e.g. an IMAP server
 * typed into the email settings), so the app can't be used to probe its own
 * network: loopback, private, link-local, CGNAT and other non-public ranges
 * are refused after DNS resolution.
 */

export class BlockedHostError extends Error {
  constructor(host: string) {
    super(`Connections to ${host} are not allowed`);
    this.name = "BlockedHostError";
  }
}

function ipv4ToInt(ip: string): number {
  return (
    ip
      .split(".")
      .reduce((acc, part) => (acc << 8) + Number.parseInt(part, 10), 0) >>> 0
  );
}

const BLOCKED_V4: [string, number][] = [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // CGNAT / Tailscale
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private (incl. Docker networks)
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
];

function isBlockedV4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  return BLOCKED_V4.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (ipv4ToInt(base) & mask);
  });
}

/** Whether an IP address is not a public unicast address. */
export function isNonPublicAddress(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) return isBlockedV4(ip);
  if (version !== 6) return true;
  const lower = ip.toLowerCase();
  // IPv4-mapped / -compatible (::ffff:a.b.c.d)
  const mapped = lower.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isBlockedV4(mapped[1]);
  if (lower === "::" || lower === "::1") return true;
  const first = Number.parseInt(lower.split(":")[0] || "0", 16);
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
  if ((first & 0xff00) === 0xff00) return true; // multicast
  if (lower.startsWith("64:ff9b:")) return true; // NAT64 (can reach v4)
  if (lower.startsWith("2001:db8:")) return true; // documentation
  return false;
}

/**
 * Resolve `host` and return a public address to connect to. Throws
 * BlockedHostError if any resolved address is non-public (so a name that
 * mixes public and private records is refused too). Connect to the returned
 * IP (with the hostname for TLS SNI) so a second DNS lookup can't swap it.
 */
export async function resolvePublicHost(host: string): Promise<string> {
  const trimmed = host.trim().replace(/^\[|\]$/g, "");
  if (!trimmed) throw new BlockedHostError(host);
  const addresses = net.isIP(trimmed)
    ? [{ address: trimmed }]
    : await lookup(trimmed, { all: true, verbatim: true });
  if (addresses.length === 0) throw new BlockedHostError(host);
  if (addresses.some((a) => isNonPublicAddress(a.address))) {
    throw new BlockedHostError(host);
  }
  return addresses[0].address;
}
