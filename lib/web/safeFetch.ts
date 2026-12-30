import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import zlib from "node:zlib";

/**
 * Fetch a user-supplied URL from the server without letting it reach the
 * household network (SSRF guard), used by "Save a web page".
 *
 * - http/https only, no credentials in the URL
 * - every hostname is resolved and the connection goes to the checked
 *   address (the check runs inside the socket's DNS lookup, so a DNS answer
 *   that changes between check and connect cannot slip through)
 * - private, loopback, link-local, CGNAT, multicast, reserved and cloud
 *   metadata ranges are refused, IPv4 and IPv6 (incl. IPv4-mapped, NAT64,
 *   6to4 and Teredo addresses that embed a private IPv4)
 * - redirects are followed by hand (max 5), each hop checked again
 * - response size and total time are capped
 */

export class UnsafeUrlError extends Error {}
export class FetchLimitError extends Error {}

export interface SafeFetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  /** Override the address policy (tests). */
  isBlockedAddress?: (address: string) => boolean;
  /** Override DNS (tests). Returns the host's addresses. */
  resolve?: (hostname: string) => Promise<string[]>;
  headers?: Record<string, string>;
}

export interface SafeFetchResult {
  url: string;
  status: number;
  contentType: string;
  body: Buffer;
  redirects: number;
}

const DEFAULTS = {
  maxBytes: 5 * 1024 * 1024,
  timeoutMs: 15_000,
  maxRedirects: 5,
};

const blockList = new net.BlockList();
for (const [addr, prefix] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT (also Alibaba metadata 100.100.100.200)
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata 169.254.169.254
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
] as const) {
  blockList.addSubnet(addr, prefix, "ipv4");
}
for (const [addr, prefix] of [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["::", 96], // IPv4-compatible (deprecated)
  ["100::", 64], // discard
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local (incl. fd00:ec2::254 metadata)
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated)
  ["ff00::", 8], // multicast
] as const) {
  blockList.addSubnet(addr, prefix, "ipv6");
}

function expandIpv6(ip: string): number[] | null {
  // Returns the 8 hextets of an IPv6 address (with an embedded IPv4 tail)
  let s = ip.toLowerCase().split("%")[0];
  const v4 = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const parts = v4[1].split(".").map(Number);
    if (parts.some((p) => p > 255)) return null;
    s = s.replace(
      v4[1],
      `${((parts[0] << 8) | parts[1]).toString(16)}:${((parts[2] << 8) | parts[3]).toString(16)}`,
    );
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  const all = [...head, ...Array(missing).fill("0"), ...tail];
  const nums = all.map((h) => Number.parseInt(h || "0", 16));
  return nums.some((n) => Number.isNaN(n) || n > 0xffff) ? null : nums;
}

const v4FromHextets = (a: number, b: number) =>
  `${a >> 8}.${a & 0xff}.${b >> 8}.${b & 0xff}`;

/** True for any address a server-side fetch must not reach. */
export function isBlockedAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, "");
  const family = net.isIP(ip);
  if (family === 4) return blockList.check(ip, "ipv4");
  if (family !== 6) return true; // not an IP at all: refuse
  const h = expandIpv6(ip);
  if (!h) return true;
  // IPv4-mapped ::ffff:a.b.c.d and NAT64 64:ff9b::a.b.c.d → check the IPv4
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) {
    return isBlockedAddress(v4FromHextets(h[6], h[7]));
  }
  if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => !x)) {
    return isBlockedAddress(v4FromHextets(h[6], h[7]));
  }
  if (h[0] === 0x64 && h[1] === 0xff9b && h[2] === 1) return true; // local NAT64
  // 6to4 2002:AABB:CCDD::/48 embeds an IPv4 address
  if (h[0] === 0x2002) return isBlockedAddress(v4FromHextets(h[1], h[2]));
  // Teredo 2001:0::/32: the client IPv4 is obfuscated; refuse outright
  if (h[0] === 0x2001 && h[1] === 0) return true;
  return blockList.check(ip, "ipv6");
}

/** Check scheme and shape before any network access. */
export function checkUrlShape(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new UnsafeUrlError("That doesn't look like a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UnsafeUrlError("Only http:// and https:// links can be saved");
  }
  if (url.username || url.password) {
    throw new UnsafeUrlError(
      "Links with a username or password can't be saved",
    );
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host) throw new UnsafeUrlError("The link has no host name");
  return url;
}

/**
 * IP-literal hosts never reach the socket's DNS lookup, so they are checked
 * here (also catches odd IPv4 spellings, which URL normalizes to dotted quads).
 */
function checkLiteralHost(url: URL, blocked: (address: string) => boolean) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) && blocked(host)) {
    throw new UnsafeUrlError(
      `${host} is a private or reserved address; only public sites can be saved`,
    );
  }
}

async function defaultResolve(hostname: string): Promise<string[]> {
  const records = await dns.promises.lookup(hostname, {
    all: true,
    verbatim: true,
  });
  return records.map((r) => r.address);
}

/**
 * A socket DNS lookup that only ever hands back allowed addresses, so the
 * address checked is the address connected to.
 */
function guardedLookup(
  resolve: (hostname: string) => Promise<string[]>,
  blocked: (address: string) => boolean,
): net.LookupFunction {
  type Callback = (
    error: Error | null,
    address?: string | Array<{ address: string; family: number }>,
    family?: number,
  ) => void;
  return ((
    hostname: string,
    options: { all?: boolean } | Callback,
    callback?: Callback,
  ) => {
    const cb = (typeof options === "function" ? options : callback) as Callback;
    const opts = typeof options === "object" && options ? options : {};
    const literal = hostname.replace(/^\[|\]$/g, "");
    const lookup = net.isIP(literal)
      ? Promise.resolve([literal])
      : resolve(hostname);
    lookup.then(
      (addresses) => {
        if (addresses.length === 0) {
          cb(new UnsafeUrlError(`Could not resolve ${hostname}`));
          return;
        }
        const bad = addresses.find(blocked);
        if (bad) {
          cb(
            new UnsafeUrlError(
              `${hostname} points to a private or reserved address (${bad}); only public sites can be saved`,
            ),
          );
          return;
        }
        const list = addresses.map((address) => ({
          address,
          family: net.isIP(address),
        }));
        if (opts.all) cb(null, list);
        else cb(null, list[0].address, list[0].family);
      },
      (error) => cb(error),
    );
  }) as net.LookupFunction;
}

function requestOnce(
  url: URL,
  options: Required<Pick<SafeFetchOptions, "maxBytes">> & {
    lookup: net.LookupFunction;
    signal: AbortSignal;
    headers: Record<string, string>;
  },
): Promise<{
  status: number;
  location?: string;
  contentType: string;
  body: Buffer;
}> {
  return new Promise((resolvePromise, reject) => {
    const mod = url.protocol === "https:" ? https : http;
    const req = mod.request(
      url,
      {
        method: "GET",
        lookup: options.lookup,
        signal: options.signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; HouseholdLibrary/1.0)",
          Accept: "text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5",
          "Accept-Encoding": "gzip, deflate, br",
          ...options.headers,
        },
        // Never reuse a pooled socket: each request goes through the lookup
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const contentType = String(res.headers["content-type"] ?? "");
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          resolvePromise({
            status,
            location: res.headers.location,
            contentType,
            body: Buffer.alloc(0),
          });
          return;
        }
        const declared = Number(res.headers["content-length"]);
        if (Number.isFinite(declared) && declared > options.maxBytes) {
          res.destroy();
          reject(new FetchLimitError("The page is larger than 5 MB"));
          return;
        }
        const encoding = String(res.headers["content-encoding"] ?? "")
          .trim()
          .toLowerCase();
        let stream: NodeJS.ReadableStream = res;
        if (encoding === "gzip" || encoding === "x-gzip") {
          stream = res.pipe(zlib.createGunzip());
        } else if (encoding === "deflate") {
          stream = res.pipe(zlib.createInflate());
        } else if (encoding === "br") {
          stream = res.pipe(zlib.createBrotliDecompress());
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let failed = false;
        stream.on("data", (chunk: Buffer) => {
          if (failed) return;
          size += chunk.length;
          if (size > options.maxBytes) {
            failed = true;
            res.destroy();
            reject(new FetchLimitError("The page is larger than 5 MB"));
            return;
          }
          chunks.push(chunk);
        });
        stream.on("end", () => {
          if (!failed) {
            resolvePromise({
              status,
              contentType,
              body: Buffer.concat(chunks),
            });
          }
        });
        stream.on("error", (error: Error) => {
          if (!failed) reject(error);
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

export async function safeFetch(
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const maxBytes = options.maxBytes ?? DEFAULTS.maxBytes;
  const maxRedirects = options.maxRedirects ?? DEFAULTS.maxRedirects;
  const blocked = options.isBlockedAddress ?? isBlockedAddress;
  const lookup = guardedLookup(options.resolve ?? defaultResolve, blocked);
  const signal = AbortSignal.timeout(options.timeoutMs ?? DEFAULTS.timeoutMs);

  let url = checkUrlShape(rawUrl);
  for (let redirects = 0; ; redirects++) {
    checkLiteralHost(url, blocked);
    let res: Awaited<ReturnType<typeof requestOnce>>;
    try {
      res = await requestOnce(url, {
        maxBytes,
        lookup,
        signal,
        headers: options.headers ?? {},
      });
    } catch (error) {
      if (signal.aborted) {
        throw new FetchLimitError("The site took too long to respond");
      }
      // Errors from the lookup arrive wrapped by the socket
      const cause = (error as { cause?: unknown })?.cause;
      if (cause instanceof UnsafeUrlError) throw cause;
      throw error;
    }
    if (res.location) {
      if (redirects >= maxRedirects) {
        throw new FetchLimitError("Too many redirects");
      }
      url = checkUrlShape(new URL(res.location, url).toString());
      continue;
    }
    return {
      url: url.toString(),
      status: res.status,
      contentType: res.contentType,
      body: res.body,
      redirects,
    };
  }
}
