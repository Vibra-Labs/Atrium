import { lookup } from "dns/promises";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { isIP } from "net";

/**
 * SSRF guard. Rejects requests whose hostname resolves to a private,
 * loopback, link-local, multicast, or broadcast address. Used by the link
 * unfurler to fetch arbitrary URLs safely.
 */

// ── IPv4 ──

interface CidrV4 {
  network: number;
  bits: number;
}

/** Parses a dotted quad to an unsigned 32-bit number, or null if malformed. */
function parseIPv4(ip: string): number | null {
  const parts: string[] = ip.split(".");
  if (parts.length !== 4) return null;
  let n: number = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet: number = parseInt(part, 10);
    if (octet > 255) return null;
    n = n * 256 + octet;
  }
  return n;
}

function cidrV4(ip: string, bits: number): CidrV4 {
  return { network: parseIPv4(ip) as number, bits };
}

// IPv4 ranges we refuse to connect to.
const PRIVATE_V4: readonly CidrV4[] = [
  cidrV4("0.0.0.0", 8), // "this network"
  cidrV4("10.0.0.0", 8), // private
  cidrV4("100.64.0.0", 10), // carrier-grade NAT
  cidrV4("127.0.0.0", 8), // loopback
  cidrV4("169.254.0.0", 16), // link-local (incl. 169.254.169.254 cloud metadata)
  cidrV4("172.16.0.0", 12), // private
  cidrV4("192.0.0.0", 24), // IETF protocol assignments
  cidrV4("192.0.2.0", 24), // TEST-NET-1
  cidrV4("192.168.0.0", 16), // private
  cidrV4("198.18.0.0", 15), // network interconnect benchmarks
  cidrV4("198.51.100.0", 24), // TEST-NET-2
  cidrV4("203.0.113.0", 24), // TEST-NET-3
  cidrV4("224.0.0.0", 4), // multicast
  cidrV4("240.0.0.0", 4), // reserved + broadcast (255.255.255.255)
];

function isPrivateIPv4Int(n: number): boolean {
  return PRIVATE_V4.some((range: CidrV4): boolean => {
    const mask: number = range.bits === 0 ? 0 : (~0 << (32 - range.bits)) >>> 0;
    return ((n & mask) >>> 0) === ((range.network & mask) >>> 0);
  });
}

function isPrivateIPv4(ip: string): boolean {
  const n: number | null = parseIPv4(ip);
  return n === null || isPrivateIPv4Int(n); // malformed → treat as unsafe
}

// ── IPv6 ──

/**
 * Parses an IPv6 address (any compressed form, optional dotted-quad tail,
 * zone id and brackets already stripped) to a 128-bit value, or null if malformed.
 */
function parseIPv6(ip: string): bigint | null {
  let text: string = ip.toLowerCase();
  // A dotted-quad tail ("::ffff:1.2.3.4") stands for the last two groups.
  const lastColon: number = text.lastIndexOf(":");
  if (text.includes(".", lastColon)) {
    const v4: number | null = parseIPv4(text.slice(lastColon + 1));
    if (v4 === null) return null;
    text = `${text.slice(0, lastColon + 1)}${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }

  const halves: string[] = text.split("::");
  if (halves.length > 2) return null;
  const toGroups = (part: string): string[] => (part === "" ? [] : part.split(":"));
  const head: string[] = toGroups(halves[0]);
  const tail: string[] = halves.length === 2 ? toGroups(halves[1]) : [];
  const given: number = head.length + tail.length;
  if (halves.length === 2 ? given > 7 : given !== 8) return null;

  const groups: string[] = [...head, ...Array<string>(8 - given).fill("0"), ...tail];
  let value: bigint = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    value = (value << 16n) | BigInt(parseInt(group, 16));
  }
  return value;
}

interface CidrV6 {
  network: bigint;
  bits: number;
  /** Bit offset (from the top) of an embedded IPv4 address to check instead of blocking outright. */
  embeddedV4At?: number;
}

function cidrV6(ip: string, bits: number, embeddedV4At?: number): CidrV6 {
  return { network: parseIPv6(ip) as bigint, bits, embeddedV4At };
}

function inCidrV6(value: bigint, range: CidrV6): boolean {
  const shift: bigint = BigInt(128 - range.bits);
  return value >> shift === range.network >> shift;
}

// IPv6 ranges we refuse to connect to, or whose embedded IPv4 we check.
const SPECIAL_V6: readonly CidrV6[] = [
  cidrV6("::ffff:0:0", 96, 96), // IPv4-mapped
  cidrV6("::ffff:0:0:0", 96, 96), // IPv4-translated (SIIT)
  cidrV6("64:ff9b::", 96, 96), // NAT64 well-known prefix
  cidrV6("2002::", 16, 16), // 6to4: IPv4 in bits 16..47
  cidrV6("::", 96), // unspecified, loopback and deprecated IPv4-compatible
  cidrV6("64:ff9b:1::", 48), // NAT64 local-use (network-specific layout)
  cidrV6("100::", 64), // discard-only
  cidrV6("2001::", 32), // Teredo (tunnels to an arbitrary IPv4)
  cidrV6("2001:db8::", 32), // documentation
  cidrV6("fc00::", 7), // unique local
  cidrV6("fe80::", 10), // link-local
  cidrV6("fec0::", 10), // site-local (deprecated)
  cidrV6("ff00::", 8), // multicast
];

function isPrivateIPv6(ip: string): boolean {
  const value: bigint | null = parseIPv6(ip.replace(/%.*$/, "")); // drop a zone id ("fe80::1%eth0")
  if (value === null) return true; // malformed → treat as unsafe
  const range: CidrV6 | undefined = SPECIAL_V6.find((r: CidrV6): boolean => inCidrV6(value, r));
  if (!range) return false;
  if (range.embeddedV4At === undefined) return true;
  const v4: number = Number((value >> BigInt(96 - range.embeddedV4At)) & 0xffffffffn);
  return isPrivateIPv4Int(v4);
}

/** Strips the brackets a URL puts around an IPv6 host ("[::1]" → "::1"). */
function unbracket(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

export function isPrivateAddress(ip: string): boolean {
  const address: string = unbracket(ip.trim());
  if (isIP(address) === 4) return isPrivateIPv4(address);
  if (address.includes(":")) return isPrivateIPv6(address);
  return true; // not a valid IP
}

export class SsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfError";
  }
}

/** Resolves a hostname to every address it has, like `dns.lookup(host, { all: true })`. */
export type Resolver = (hostname: string) => Promise<{ address: string; family: number }[]>;

const systemResolver: Resolver = (hostname: string) => lookup(hostname, { all: true });

/**
 * Resolves `host` once and returns every address to try, IPv4 first. Throws
 * `SsrfError` if it (or, for a name, any address it resolves to) is private,
 * unless `allowPrivate`. Connect to a returned address rather than the name:
 * resolving again lets a DNS server that answers differently the second time
 * (rebinding) point the request at an internal address.
 */
export async function resolveAddresses(
  host: string,
  resolve: Resolver = systemResolver,
  allowPrivate: boolean = false,
): Promise<string[]> {
  const hostname: string = unbracket(host);
  if (isIP(hostname) || hostname.includes(":")) {
    if (!allowPrivate && isPrivateAddress(hostname)) {
      throw new SsrfError(`Refusing to fetch private address: ${hostname}`);
    }
    return [hostname];
  }
  const results = await resolve(hostname);
  if (!results.length) {
    throw new SsrfError(`Could not resolve hostname: ${hostname}`);
  }
  if (!allowPrivate) {
    for (const r of results) {
      if (isPrivateAddress(r.address)) {
        throw new SsrfError(`Hostname ${hostname} resolves to private address ${r.address}`);
      }
    }
  }
  // IPv4 first: many containers have no IPv6 route, and the lookup lists IPv6 first.
  const v4: string[] = results.filter((r) => isIP(r.address) === 4).map((r) => r.address);
  const rest: string[] = results.filter((r) => isIP(r.address) !== 4).map((r) => r.address);
  return [...new Set([...v4, ...rest])];
}

/**
 * Check that `hostname` resolves to a public IP. Throws `SsrfError` otherwise.
 * If the hostname IS an IP literal, validates that directly. Checking alone
 * does not stop rebinding; to fetch, use `pinnedFetch`.
 */
export async function assertHostnameIsPublic(host: string): Promise<void> {
  await resolveAddresses(host);
}

export interface PinnedRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  signal?: AbortSignal;
  /** Fails the request when the socket sits idle this long (a backstop for `signal`). */
  idleTimeoutMs?: number;
}

export type PinnedRequestFn = (url: URL, address: string, init: PinnedRequestInit) => Promise<Response>;

/** Statuses whose responses never have a body (a Response refuses one). */
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 204, 205, 304]);

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error("The request was aborted");
}

/**
 * One HTTP(S) request for `url`, connected to `address` instead of resolving
 * the host again. The Host header and the TLS server name (SNI and
 * certificate check) still use the URL's host. Redirects are not followed.
 *
 * The signal is handled here rather than passed to node:http: Bun ignores it
 * until response headers arrive, so a server that accepts and never answers
 * would hang past any timeout. An abort also ends a body that is still streaming.
 */
export const requestPinned: PinnedRequestFn = (url: URL, address: string, init: PinnedRequestInit) => {
  const hostname: string = unbracket(url.hostname);
  const secure: boolean = url.protocol === "https:";
  const options: https.RequestOptions = {
    host: address,
    port: url.port ? Number(url.port) : secure ? 443 : 80,
    path: `${url.pathname}${url.search}`,
    method: init.method ?? "GET",
    headers: { ...init.headers, Host: url.host },
    // A name is needed for SNI and the certificate check; an IP literal has none.
    ...(secure && !isIP(hostname) ? { servername: hostname } : {}),
  };
  const signal: AbortSignal | undefined = init.signal;
  return new Promise<Response>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    let res: http.IncomingMessage | undefined;
    // Rejects before destroying: in Bun destroy() emits "close" synchronously, and
    // the close handler would otherwise settle the promise with a vaguer error first.
    const fail = (err: Error): void => {
      reject(err);
      req.destroy(err);
      res?.destroy(err);
    };
    const onAbort = (): void => fail(abortReason(signal as AbortSignal));
    const done = (): void => signal?.removeEventListener("abort", onAbort);
    const onResponse = (incoming: http.IncomingMessage): void => {
      res = incoming;
      incoming.once("close", done);
      incoming.on("error", () => undefined); // surfaced to the reader through the body stream
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (Array.isArray(value)) value.forEach((v: string) => headers.append(name, v));
        else if (value !== undefined) headers.set(name, value);
      }
      const status: number = incoming.statusCode ?? 502;
      const empty: boolean = NULL_BODY_STATUSES.has(status) || options.method === "HEAD";
      if (empty) incoming.resume();
      const body = empty ? null : (Readable.toWeb(incoming) as unknown as ReadableStream<Uint8Array>);
      resolve(new Response(body, { status, headers }));
    };
    const req: http.ClientRequest = secure ? https.request(options, onResponse) : http.request(options, onResponse);
    signal?.addEventListener("abort", onAbort, { once: true });
    req.on("error", (err: Error) => {
      done();
      reject(err);
    });
    req.on("close", () => {
      if (res) return;
      done();
      // Deferred so a more specific error wins: on its idle timeout Bun emits
      // "close" before "timeout". A promise settles once, so a later reject is a no-op.
      setImmediate(() => reject(new Error("Connection closed before a response")));
    });
    if (init.idleTimeoutMs) {
      req.setTimeout(init.idleTimeoutMs, () => fail(new Error(`No activity for ${init.idleTimeoutMs}ms`)));
    }
    req.end(init.body);
  });
};

/** Errors raised before a connection exists, so trying another address cannot send twice. */
const CONNECT_ERROR_CODES: ReadonlySet<string> = new Set([
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EADDRNOTAVAIL",
  "UND_ERR_CONNECT_TIMEOUT",
]);

function isConnectError(err: unknown): boolean {
  const code: unknown = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && CONNECT_ERROR_CODES.has(code);
}

export interface PinnedFetchDeps {
  resolve?: Resolver;
  request?: PinnedRequestFn;
  /** Skip the private-address check (still pinned to the address that was resolved). */
  allowPrivate?: boolean;
}

/**
 * Resolves the URL's host once, refuses private addresses, and requests only
 * the addresses it checked: IPv4 first, moving to the next one when a
 * connection cannot be made (until the signal aborts).
 */
export async function pinnedFetch(
  url: URL,
  init: PinnedRequestInit,
  deps: PinnedFetchDeps = {},
): Promise<Response> {
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new SsrfError(`Refusing URL scheme: ${url.protocol}`);
  }
  const addresses: string[] = await resolveAddresses(url.hostname, deps.resolve, deps.allowPrivate);
  const request: PinnedRequestFn = deps.request ?? requestPinned;
  for (let i = 0; ; i++) {
    try {
      return await request(url, addresses[i], init);
    } catch (err) {
      const last: boolean = i === addresses.length - 1;
      if (last || init.signal?.aborted || !isConnectError(err)) throw err;
    }
  }
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** Accept header to send (default: text/html). */
  accept?: string;
  /** For tests: how hostnames are resolved and requests made. */
  resolve?: Resolver;
  request?: PinnedRequestFn;
}

export interface SafeFetchResult {
  finalUrl: string;
  status: number;
  contentType: string | null;
  body: string;
}

const DEFAULTS = {
  timeoutMs: 5000,
  maxBytes: 1_000_000, // 1 MB
  maxRedirects: 3,
};

/**
 * Fetch a URL with SSRF protection and hard limits on timeout, size, and
 * redirects. Follows redirects manually so the IP can be re-checked per hop.
 *
 * - https only (prevents plaintext MITM + cleartext metadata leakage)
 * - DNS-level private-address check on every hop, and the connection goes to
 *   the address that was checked (no second lookup to rebind)
 * - Aborts after timeoutMs in total (body included) or when body exceeds maxBytes
 */
export async function safeFetch(
  urlString: string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const opts = { ...DEFAULTS, ...options };
  const accept = options.accept ?? "text/html,application/xhtml+xml";

  let current: URL;
  try {
    current = new URL(urlString);
  } catch {
    throw new SsrfError("Invalid URL");
  }

  // One deadline for the whole fetch, body included, so a slow or stalled
  // body cannot hold the caller past timeoutMs.
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`Timed out after ${opts.timeoutMs}ms`)),
    opts.timeoutMs,
  );
  try {
    for (let hop = 0; hop <= opts.maxRedirects; hop++) {
      if (current.protocol !== "https:") {
        throw new SsrfError(
          `Refusing non-https URL: ${current.protocol}//${current.hostname}`,
        );
      }
      const response: Response = await pinnedFetch(
        current,
        {
          signal: controller.signal,
          idleTimeoutMs: opts.timeoutMs,
          headers: {
            Accept: accept,
            "User-Agent": "AtriumLinkPreview/1.0 (+https://atrium.app)",
          },
        },
        { resolve: options.resolve, request: options.request },
      );

      // Redirects: re-check the next hop.
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        await response.body?.cancel().catch(() => undefined);
        if (!location) {
          throw new SsrfError(`Redirect ${response.status} without Location`);
        }
        current = new URL(location, current);
        continue;
      }

      // Terminal response. Read body with a size cap.
      const contentType = response.headers.get("content-type");
      const body = await readCapped(response, opts.maxBytes, controller.signal);
      return {
        finalUrl: current.toString(),
        status: response.status,
        contentType,
        body,
      };
    }
  } finally {
    clearTimeout(timer);
  }

  throw new SsrfError("Too many redirects");
}

async function readCapped(response: Response, maxBytes: number, signal: AbortSignal): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  // Rejects when the signal aborts, even if the stream itself never settles.
  const aborted = new Promise<never>((_resolve, reject) => {
    if (signal.aborted) reject(abortReason(signal));
    signal.addEventListener("abort", () => reject(abortReason(signal)), { once: true });
  });
  aborted.catch(() => undefined); // only observed through the race below
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    let result: Awaited<ReturnType<typeof reader.read>>;
    try {
      result = await Promise.race([reader.read(), aborted]);
    } catch (err) {
      reader.cancel().catch(() => undefined);
      throw err;
    }
    const { value, done } = result;
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      break;
    }
    chunks.push(value);
  }
  const combined = new Uint8Array(total > maxBytes ? maxBytes : total);
  let offset = 0;
  for (const c of chunks) {
    if (offset + c.byteLength > combined.byteLength) {
      combined.set(c.subarray(0, combined.byteLength - offset), offset);
      break;
    }
    combined.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(combined);
}
