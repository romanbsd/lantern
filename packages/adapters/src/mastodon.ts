import { isIPv4, isIPv6 } from "node:net";
import { lookup as nodeDnsLookup } from "node:dns/promises";
import { lookup as nodeDnsLookupCallback, type LookupAddress } from "node:dns";
import { Agent, fetch as undiciFetch } from "undici";
import { z } from "zod";
import {
  MastodonRecoveryCandidateSchema,
  MastodonReconciliationStatusIdSchema,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import { normalizeStatusText } from "./mastodon-status-text.js";

type DnsLookup = (
  hostname: string,
  options: { all: true; verbatim?: boolean },
) => Promise<readonly { address: string; family: number }[]>;
const defaultDnsLookup: DnsLookup = nodeDnsLookup;

// The subset of node:dns's LookupOptions that node:net's LookupFunction
// contract actually passes through at the connect call site.
type NodeDnsLookupOptions = {
  all?: boolean | undefined;
  family?: number | string | undefined;
};

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 256 * 1_024;

export type MastodonErrorKind =
  | "authentication"
  | "authorization_scope"
  | "rate_limit"
  | "outage"
  | "integrity"
  | "network"
  | "dns"
  | "unreachable";

export class MastodonError extends Error {
  override readonly name = "MastodonError";
  constructor(
    message: string,
    readonly kind: MastodonErrorKind,
    readonly retryable: boolean,
    readonly statusCode: number | null,
    options?: ErrorOptions,
    // Only ever set for a 429 that carried a `Retry-After` header; null means
    // "no provider-supplied wait window", not "wait zero".
    readonly retryAfterMs: number | null = null,
  ) {
    super(message, options);
  }
}

// Mastodon (like the wider HTTP ecosystem) sends `Retry-After` as either
// delta-seconds or an HTTP-date (RFC 7231 7.1.3) — parse both, and fail closed
// (null) rather than guess at a malformed or missing header.
function parseRetryAfterMs(header: string | null): number | null {
  if (header === null) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1_000);
  const dateMs = Date.parse(header);
  if (Number.isNaN(dateMs)) return null;
  return Math.max(0, dateMs - Date.now());
}

const MastodonAccountSchema = z.looseObject({
  id: z.string(),
  username: z.string(),
  acct: z.string(),
  url: z.string(),
});
export type MastodonAccount = z.infer<typeof MastodonAccountSchema>;

const MastodonMediaAttachmentSchema = z.looseObject({
  id: z.string(),
  url: z.string().nullable().optional(),
});
export type MastodonMediaAttachment = z.infer<
  typeof MastodonMediaAttachmentSchema
>;

const MastodonStatusSchema = z.looseObject({
  id: z.string(),
  url: z.string().nullable().optional(),
  uri: z.string(),
  content: z.string(),
  created_at: z.string(),
  account: MastodonAccountSchema,
});
export type MastodonStatus = z.infer<typeof MastodonStatusSchema>;
export function normalizeMastodonRecoveryCandidate(raw: unknown) {
  const s = MastodonStatusSchema.parse(raw);
  return MastodonRecoveryCandidateSchema.parse({
    provider: "mastodon",
    statusId: s.id,
    accountId: s.account.id,
    statusUrl: s.url ?? s.uri,
    permalink: s.url ?? null,
    publishedAt: s.created_at,
    plainText: normalizeStatusText(s.content),
    sourceSha256: canonicalSha256(s),
  });
}

const MastodonStatusListSchema = z.array(MastodonStatusSchema).max(200);

const MastodonNotificationStatusSchema = z.looseObject({
  id: z.string(),
  url: z.string().nullable().optional(),
  uri: z.string(),
  content: z.string(),
  created_at: z.string(),
  edited_at: z.string().nullable().optional(),
  in_reply_to_id: z.string().nullable().optional(),
  visibility: z.string(),
  account: MastodonAccountSchema,
});
export type MastodonNotificationStatus = z.infer<
  typeof MastodonNotificationStatusSchema
>;

const MastodonNotificationSchema = z.looseObject({
  id: z.string(),
  type: z.string(),
  created_at: z.string(),
  status: MastodonNotificationStatusSchema.nullable().optional(),
});
export type MastodonNotification = z.infer<typeof MastodonNotificationSchema>;

const MastodonNotificationListSchema = z
  .array(MastodonNotificationSchema)
  .max(30);

// Mastodon paginates notifications via the `Link` response header (RFC 8288),
// not a body field — https://docs.joinmastodon.org/api/guidelines/#pagination.
// Only `rel="next"` is followed; `rel="prev"` is ignored since this collector
// never walks backward.
function parseNextMaxId(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part.trim());
    if (!match?.[1]) continue;
    try {
      return new URL(match[1]).searchParams.get("max_id");
    } catch {
      return null;
    }
  }
  return null;
}

// Blocks loopback, private, link-local (including the cloud metadata IP),
// and common internal-only suffixes so an operator-entered or
// attacker-influenced account identity can't point this Bearer-token-bearing
// client at an internal host. This is the cheap literal-host check; the
// resolved IP is also validated per-request (assertSafeResolvedHost below)
// and redirects are never followed.
const UNSAFE_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\.0\.0\.0$/,
  /^\[?::1\]?$/,
  /\.local$/i,
  /\.internal$/i,
  /\.localhost$/i,
];

// Deny-lists only RFC1918/loopback/link-local, so it misses non-global but
// still shared/reserved ranges (e.g. 100.64.0.0/10 CGNAT, used by carrier
// NAT and overlay networks like Tailscale) that a pinned connector would
// still happily send the Bearer token to. Instead of enumerating every
// gap individually, this allows only globally routable unicast space per
// IANA's IPv4 Special-Purpose Address Registry.
function isUnsafeIPv4(host: string): boolean {
  const octets = host.split(".");
  if (octets.length !== 4) return false;
  const parts = octets.map(Number);
  if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255))
    return false;
  const [a = -1, b = -1, c = -1] = parts;
  return (
    a === 0 || // 0.0.0.0/8 "this network"
    a === 10 || // 10.0.0.0/8 private
    a === 127 || // 127.0.0.0/8 loopback
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT / shared address space
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 private
    (a === 192 && b === 168) || // 192.168.0.0/16 private
    (a === 169 && b === 254) || // 169.254.0.0/16 link-local
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF protocol assignments + TEST-NET-1
    (a === 192 && b === 88 && c === 99) || // 6to4 relay anycast
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // multicast (224-239), reserved (240-255), broadcast
  );
}

// Expands any valid IPv6 textual form (compressed "::", mixed IPv4-tail
// notation like "::ffff:10.0.0.1", or full 8-group form) to its 16 raw
// address bytes, so range checks operate on the actual bits rather than on
// one specific textual representation — a resolver or attacker-controlled
// record can express the same address (e.g. an IPv4-mapped loopback) in
// forms a textual-prefix regex would miss.
function ipv6ToBytes(input: string): number[] | null {
  let text = input;
  const ipv4Tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (ipv4Tail) {
    const octets = (ipv4Tail[2] ?? "").split(".").map(Number);
    if (
      octets.length !== 4 ||
      octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
    ) {
      return null;
    }
    const high = (((octets[0] ?? 0) << 8) | (octets[1] ?? 0)).toString(16);
    const low = (((octets[2] ?? 0) << 8) | (octets[3] ?? 0)).toString(16);
    text = `${ipv4Tail[1] ?? ""}${high}:${low}`;
  }
  const sides = text.split("::");
  if (sides.length > 2) return null;
  const headGroups = sides[0]
    ? sides[0].split(":").filter((group) => group.length > 0)
    : [];
  const tailGroups =
    sides.length === 2 && sides[1]
      ? sides[1].split(":").filter((group) => group.length > 0)
      : [];
  let groups: string[];
  if (sides.length === 2) {
    const missing = 8 - headGroups.length - tailGroups.length;
    if (missing < 0) return null;
    groups = [
      ...headGroups,
      ...Array<string>(missing).fill("0"),
      ...tailGroups,
    ];
  } else {
    groups = headGroups;
  }
  if (groups.length !== 8) return null;
  const bytes: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    const value = parseInt(group, 16);
    bytes.push((value >> 8) & 0xff, value & 0xff);
  }
  return bytes;
}

// Deny-lists only the loopback/unique-local/link-local prefixes, so it
// misses any other non-global representation — including the same
// IPv4-mapped address expressed in fully-expanded hex groups instead of
// the "::ffff:a.b.c.d" textual form this used to require. Mirror the IPv4
// allowlist strategy instead: normalize to raw bytes and allow only the
// current global unicast allocation, carving out the handful of blocks
// inside it (6to4, documentation, Teredo, benchmarking, ORCHIDv2) that are
// not actually globally routable to a fixed, safe destination.
function isUnsafeIPv6(host: string): boolean {
  const normalized = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (!isIPv6(normalized)) return false;
  const bytes = ipv6ToBytes(normalized);
  if (!bytes) return true; // Unparsable: fail closed rather than trust it.
  const [b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0] = bytes;

  // 6to4 (2002::/16) carries an attacker-influenced IPv4 address in the 32
  // bits immediately after the prefix, and otherwise falls inside the
  // globally-routable /3 allowed below — defer to the IPv4 allowlist
  // instead of trusting the IPv6 wrapper around it.
  if (b0 === 0x20 && b1 === 0x02) {
    return isUnsafeIPv4([b2, b3, b4, b5].join("."));
  }

  if (b0 === 0x20 && b1 === 0x01) {
    // 2001::/23 (b2 in {0x00, 0x01}) is reserved in full for IETF Protocol
    // Assignments — Teredo, benchmarking, AMT, AS112-v6, ORCHID and ORCHIDv2
    // (both the historic 2001:10::/28 and current 2001:20::/28 forms), and
    // any other reservation carved from it — none of it is delegated to a
    // real network operator, unlike e.g. 2001:4860::/32 well outside this
    // narrow slice. Block the whole /23 instead of enumerating each
    // sub-assignment individually, so a new or historic reservation inside
    // it can't be missed.
    if (b2 <= 0x01) return true;
    if (b2 === 0x0d && b3 === 0xb8) return true; // 2001:db8::/32 documentation
  }
  // 3fff::/20 documentation (RFC 9637).
  if (b0 === 0x3f && b1 === 0xff && (b2 & 0xf0) === 0x00) return true;

  // Everything else — unspecified, loopback, unique-local, link-local,
  // IPv4-mapped/compatible/NAT64 embeddings, multicast, and any
  // future/reserved block — is rejected by simply not being inside the
  // current global unicast allocation (2000::/3), with no need to
  // enumerate each one individually.
  return (b0 & 0xe0) !== 0x20;
}

function assertSafeHost(host: string): void {
  if (
    !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host) ||
    host.includes("..") ||
    UNSAFE_HOST_PATTERNS.some((pattern) => pattern.test(host))
  ) {
    throw new MastodonError(
      `Unsafe Mastodon host: ${host}`,
      "integrity",
      false,
      null,
    );
  }
  // The regex above accepts alternative IPv4 literal forms (decimal,
  // octal, hex, e.g. "2130706433") that the pattern list doesn't match
  // textually, but that the WHATWG URL parser used by fetch() canonicalizes
  // to a dotted-decimal address, which can land on a blocked host anyway.
  // Canonicalize through the same parser and re-check the resolved address.
  let canonical: string;
  try {
    canonical = new URL(`https://${host}`).hostname;
  } catch (error) {
    throw new MastodonError(
      `Unsafe Mastodon host: ${host}`,
      "integrity",
      false,
      null,
      { cause: error },
    );
  }
  if (canonical !== host && isUnsafeIPv4(canonical)) {
    throw new MastodonError(
      `Unsafe Mastodon host: ${host}`,
      "integrity",
      false,
      null,
    );
  }
}

// Rejects once `signal` aborts, without cancelling the underlying lookup
// (node:dns has no abort support) so a slow resolver can't hold a request
// open past its configured timeout.
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason as Error);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason as Error);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

// A hostname can textually pass the literal checks above yet resolve to a
// private/loopback/link-local address that would receive the Bearer token.
// Re-resolve and re-check before every request rather than only once at
// construction time. This is the fast-fail layer (bounded by the same
// timeout as the request, and using the injectable `dnsLookup` for tests);
// pinnedLookup below is the authoritative layer that closes the DNS-rebind
// TOCTOU gap by making the same validated address the one the socket
// actually connects to.
async function assertSafeResolvedHost(
  host: string,
  dnsLookup: DnsLookup,
  signal: AbortSignal,
): Promise<void> {
  if (isIPv4(host) || isIPv6(host)) {
    // A literal IP host never reaches DNS, so the unsafe-address predicates
    // (which cover ranges like 0.0.0.0/8 that the construction-time literal
    // patterns don't enumerate) must run here directly.
    if (isUnsafeIPv4(host) || isUnsafeIPv6(host)) {
      throw new MastodonError(
        `Unsafe Mastodon host: ${host}`,
        "integrity",
        false,
        null,
      );
    }
    return;
  }
  let addresses: readonly { address: string }[];
  try {
    addresses = await raceAbort(
      dnsLookup(host, { all: true, verbatim: true }),
      signal,
    );
  } catch (error) {
    // Nothing has been sent to Mastodon yet at this point, so a timeout or
    // abort here is unambiguous (definitely not published) — always a plain
    // retryable failure, never the ambiguous-outcome TimeoutError the
    // post-send path propagates for reconciliation. A distinct "dns" kind
    // (rather than "network") matters here: the action runtime treats kind
    // "network" as an ambiguous mid-request failure worth reconciling
    // against recent statuses; a pre-send resolution failure is definitely
    // not ambiguous and reconciling it would be pointless work that also
    // wrongly blocks the next publication until it resolves.
    throw new MastodonError(
      `Unable to resolve Mastodon host: ${host}`,
      "dns",
      true,
      null,
      { cause: error },
    );
  }
  if (
    addresses.some(
      (entry) => isUnsafeIPv4(entry.address) || isUnsafeIPv6(entry.address),
    )
  ) {
    throw new MastodonError(
      `Unsafe Mastodon host: ${host}`,
      "integrity",
      false,
      null,
    );
  }
}

// The authoritative rebind-proof check: this function IS the resolver undici
// uses to open the TCP connection (wired in via Agent's connect.lookup
// below), so the address validated here is guaranteed to be the address
// actually connected to — no separate check-then-connect race.
//
// Must satisfy node:net's LookupFunction contract exactly, including the
// `options.all` branch: Node's happy-eyeballs dual-stack connect (the
// default on modern Node) calls this with `all: true` and expects the
// callback's second argument to be the *array* of candidate addresses, not
// a single one — returning a scalar there breaks every real (non-mocked)
// request with ERR_INVALID_IP_ADDRESS.
// Exported only so the `options.all` array-callback branch (exercised by
// Node's real happy-eyeballs connect, never by the mocked-fetchImpl tests
// elsewhere in this file) can be unit tested directly.
export function pinnedLookup(
  hostname: string,
  options: NodeDnsLookupOptions,
  callback: (
    error: NodeJS.ErrnoException | null,
    address: string | LookupAddress[],
    family?: number,
  ) => void,
): void {
  nodeDnsLookupCallback(
    hostname,
    { all: true, order: "verbatim" },
    (error, addresses) => {
      if (error) {
        callback(error, "", 4);
        return;
      }
      const unsafe = addresses.find(
        (entry) => isUnsafeIPv4(entry.address) || isUnsafeIPv6(entry.address),
      );
      if (unsafe) {
        const refusal = new Error(
          `Unsafe Mastodon host resolution: ${hostname} -> ${unsafe.address}`,
        ) as NodeJS.ErrnoException;
        refusal.code = "EUNSAFEHOST";
        callback(refusal, "", 4);
        return;
      }
      const chosen = addresses[0];
      if (!chosen) {
        const notFound = new Error(
          `No DNS results for ${hostname}`,
        ) as NodeJS.ErrnoException;
        notFound.code = "ENOTFOUND";
        callback(notFound, "", 4);
        return;
      }
      if (options.all) {
        callback(null, addresses);
        return;
      }
      callback(null, chosen.address, chosen.family);
    },
  );
}

// By the time any caller reads a body, the HTTP status line (and for
// postStatus, a possible 2xx) has already been received — a stream failure
// here can't be distinguished from "Mastodon created the status but the
// connection dropped before we saw the body", so this must be
// network/ambiguous (worth reconciling) rather than a definite integrity
// failure.
async function readNextChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  status: number,
): ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]> {
  try {
    return await reader.read();
  } catch (error) {
    throw new MastodonError(
      "Mastodon response stream failed",
      "network",
      true,
      status,
      { cause: error },
    );
  }
}

async function readBoundedBytes(
  response: Response,
  limit: number,
): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    throw new MastodonError(
      "Mastodon response exceeded the byte limit",
      "integrity",
      false,
      response.status,
    );
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await readNextChunk(reader, response.status);
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      // A successful POST's body may already be fully written server-side by
      // the time this fires, so the statusCode carried below is what lets
      // the caller (see social-publisher-actions.ts) treat a 2xx here as an
      // ambiguous outcome worth reconciling rather than a definite failure.
      // reader.cancel() rejecting (e.g. the stream already errored) must not
      // replace that status-bearing error with an unclassified one.
      await reader.cancel().catch(() => undefined);
      throw new MastodonError(
        "Mastodon response exceeded the byte limit",
        "integrity",
        false,
        response.status,
      );
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

async function readBoundedBody(
  response: Response,
  limit: number,
): Promise<string> {
  return (await readBoundedBytes(response, limit)).toString("utf8");
}

// System error codes that only ever occur before any request bytes are sent:
// the TCP handshake was refused/unreachable, the TLS handshake failed
// certificate validation, or pinnedLookup's own connect-time DNS-rebind check
// refused/failed to resolve the host (EUNSAFEHOST/ENOTFOUND above — these are
// raised before Node ever opens a socket). Anything else (ECONNRESET,
// ETIMEDOUT, EPIPE, ...) can occur after the request was already in flight,
// so it stays ambiguous.
const PRE_CONNECT_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "EUNSAFEHOST",
  "ENOTFOUND",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

function collectErrorCodes(error: unknown): string[] {
  if (error instanceof AggregateError) {
    return error.errors.flatMap((cause: unknown) => collectErrorCodes(cause));
  }
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return [error.code];
  }
  return [];
}

// undici's fetch() wraps every connect-time failure in a single generic
// "TypeError: fetch failed", losing the underlying phase — so the only way
// to tell a refused/failed handshake apart from a mid-request reset is the
// wrapped system error code(s) (possibly several, from Happy Eyeballs
// dual-stack attempts). Require every candidate cause to be a known
// pre-connect code, and fail closed (treat as ambiguous) if none were found.
function isDefinitelyPreConnectFailure(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  const codes = collectErrorCodes(cause);
  return (
    codes.length > 0 && codes.every((code) => PRE_CONNECT_ERROR_CODES.has(code))
  );
}

function classifyStatus(status: number): {
  kind: MastodonErrorKind;
  retryable: boolean;
} {
  if (status === 401) return { kind: "authentication", retryable: false };
  if (status === 403) return { kind: "authorization_scope", retryable: false };
  if (status === 429) return { kind: "rate_limit", retryable: true };
  if (status >= 500) return { kind: "outage", retryable: true };
  return { kind: "integrity", retryable: false };
}

async function parseJson<T>(
  response: Response,
  schema: z.ZodType<T>,
  limit: number,
): Promise<T> {
  const text = await readBoundedBody(response, limit);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new MastodonError(
      "Mastodon response was not valid JSON",
      "integrity",
      false,
      response.status,
      { cause: error },
    );
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new MastodonError(
      "Mastodon response failed schema validation",
      "integrity",
      false,
      response.status,
      { cause: parsed.error },
    );
  }
  return parsed.data;
}

export type MastodonClientOptions = {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  maxResponseBytes?: number;
  dnsLookup?: DnsLookup;
};

/**
 * Thin fetch-based Mastodon REST client. Only the surface this slice needs:
 * verify credentials, publish a status (with an Idempotency-Key header, per
 * https://docs.joinmastodon.org/methods/statuses/#idempotency), read
 * recent statuses back for ambiguous-outcome reconciliation, and upload
 * media (implemented for API-surface completeness; the action adapter
 * currently refuses any package revision carrying media — see
 * packages/contracts/src/social-publisher.ts).
 */
export class MastodonClient {
  async close(): Promise<void> {
    await this.dispatcher.close();
  }
  private readonly maxResponseBytes: number;
  // One pool per client (client lifetime == host lifetime): connect.lookup
  // pins every socket this client opens to a freshly re-validated address,
  // closing the resolve-then-connect DNS-rebind race that a separate
  // check-then-fetch call can't.
  private readonly dispatcher = new Agent({
    connect: { lookup: pinnedLookup },
  });

  constructor(
    private readonly host: string,
    private readonly accessToken: string,
    private readonly options: MastodonClientOptions = {},
  ) {
    assertSafeHost(host);
    this.maxResponseBytes = options.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  }

  private async request(
    path: string,
    init: Omit<RequestInit, "headers"> & {
      signal?: AbortSignal;
      headers?: Record<string, string>;
    },
  ): Promise<Response> {
    // Combine (rather than replace) a caller-supplied signal with our own
    // timeout: without this, a caller signal that never times out (e.g. the
    // action adapter's execution-lease signal) lets a hung request run past
    // this client's configured timeout, and the caller's original signal is
    // left untouched so it can still be reused for reconciliation afterward.
    // Created before the DNS pre-check (not just the fetch call) so a
    // stalled resolver can't hold the request open past this timeout either.
    const timeoutSignal = AbortSignal.timeout(
      this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    const signal = init.signal
      ? AbortSignal.any([init.signal, timeoutSignal])
      : timeoutSignal;
    await assertSafeResolvedHost(
      this.host,
      this.options.dnsLookup ?? defaultDnsLookup,
      signal,
    );
    // Default to undici's own fetch (rather than Node's global fetch) so the
    // dispatcher below and this client's fetch calls share the same undici
    // instance — a dispatcher created from a different undici module
    // instance than the one powering the fetch call isn't guaranteed to be
    // honored.
    const fetchImpl =
      this.options.fetchImpl ?? (undiciFetch as unknown as typeof fetch);
    const url = `https://${this.host}${path}`;
    let response: Response;
    try {
      // Two independent `Dispatcher` type declarations (undici's own vs.
      // @types/node's bundled undici-types) are structurally identical at
      // runtime but not nominally assignable under exactOptionalPropertyTypes,
      // so the whole init literal (rather than just the `dispatcher` field)
      // is cast once to the concrete `RequestInit` type fetchImpl expects.
      const requestInit = {
        ...init,
        signal,
        // Never silently follow a redirect: the Bearer token is attached to
        // this exact request, and a redirect target bypasses every host
        // check above.
        redirect: "error",
        dispatcher: this.dispatcher,
        headers: {
          authorization: `Bearer ${this.accessToken}`,
          ...init.headers,
        },
      } as unknown as RequestInit;
      response = await fetchImpl(url, requestInit);
    } catch (error) {
      // Let a caller-visible timeout (DOMException "TimeoutError") propagate
      // untouched: the agent-runtime classifies that as an ambiguous outcome
      // that must be reconciled, not blindly retried.
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw error;
      }
      // A connection that was refused, or a TLS handshake that never
      // completed, means no bytes of the HTTP request reached the server —
      // this is provably not published, unlike a reset or timeout after the
      // request was already in flight. Classify it as "unreachable" (like
      // the pre-send "dns" kind) instead of "network" so the agent-runtime
      // doesn't force it through reconciliation, which would only fail again
      // against the same unreachable instance and leave the action stuck
      // "reconciling" instead of receiving a plain retry.
      if (isDefinitelyPreConnectFailure(error)) {
        throw new MastodonError(
          "Mastodon host is unreachable",
          "unreachable",
          true,
          null,
          { cause: error },
        );
      }
      throw new MastodonError(
        "Mastodon request failed",
        "network",
        true,
        null,
        { cause: error },
      );
    }
    if (!response.ok) {
      const { kind, retryable } = classifyStatus(response.status);
      const body = await readBoundedBody(
        response,
        Math.min(this.maxResponseBytes, 4_096),
      ).catch(() => "");
      throw new MastodonError(
        `Mastodon request failed with ${String(response.status)}: ${body.slice(0, 200)}`,
        kind,
        retryable,
        response.status,
        undefined,
        kind === "rate_limit"
          ? parseRetryAfterMs(response.headers.get("Retry-After"))
          : null,
      );
    }
    return response;
  }

  async verifyCredentials(signal?: AbortSignal): Promise<MastodonAccount> {
    const response = await this.request("/api/v1/accounts/verify_credentials", {
      method: "GET",
      ...(signal ? { signal } : {}),
    });
    return parseJson(response, MastodonAccountSchema, this.maxResponseBytes);
  }

  async uploadMedia(
    input: {
      bytes: Buffer;
      mimeType: string;
      filename: string;
      description?: string | null;
    },
    signal?: AbortSignal,
  ): Promise<MastodonMediaAttachment> {
    const form = new FormData();
    form.append(
      "file",
      new Blob([new Uint8Array(input.bytes)], { type: input.mimeType }),
      input.filename,
    );
    if (input.description) form.append("description", input.description);
    const response = await this.request("/api/v2/media", {
      method: "POST",
      body: form,
      ...(signal ? { signal } : {}),
    });
    return parseJson(
      response,
      MastodonMediaAttachmentSchema,
      this.maxResponseBytes,
    );
  }

  async postStatus(
    input: {
      status: string;
      idempotencyKey: string;
      visibility?: "public" | "unlisted" | "private" | "direct";
      mediaIds?: readonly string[];
    },
    signal?: AbortSignal,
  ): Promise<MastodonStatus> {
    const response = await this.request("/api/v1/statuses", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "Idempotency-Key": input.idempotencyKey,
      },
      body: JSON.stringify({
        status: input.status,
        visibility: input.visibility ?? "public",
        media_ids: input.mediaIds ?? [],
      }),
      ...(signal ? { signal } : {}),
    });
    return parseJson(response, MastodonStatusSchema, this.maxResponseBytes);
  }

  async recentStatuses(
    accountId: string,
    options: { limit?: number } = {},
    signal?: AbortSignal,
  ): Promise<readonly MastodonStatus[]> {
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 40);
    const response = await this.request(
      `/api/v1/accounts/${encodeURIComponent(accountId)}/statuses?limit=${String(limit)}&exclude_reblogs=true`,
      { method: "GET", ...(signal ? { signal } : {}) },
    );
    return parseJson(response, MastodonStatusListSchema, this.maxResponseBytes);
  }

  async getStatus(
    statusId: string,
    signal?: AbortSignal,
  ): Promise<MastodonStatus> {
    if (!MastodonReconciliationStatusIdSchema.safeParse(statusId).success)
      throw new Error("Invalid Mastodon status ID");
    const response = await this.request(
      `/api/v1/statuses/${encodeURIComponent(statusId)}`,
      { method: "GET", ...(signal ? { signal } : {}) },
    );
    return parseJson(response, MastodonStatusSchema, this.maxResponseBytes);
  }

  /**
   * Bounded single page of mention notifications, newest-first, per
   * https://docs.joinmastodon.org/methods/notifications/. Callers drive
   * pagination themselves with the returned `nextMaxId`; this method never
   * follows more than one page. Pass `minId` (not `maxId`) to fetch the top
   * of the timeline down to a previously recorded watermark — per
   * https://docs.joinmastodon.org/api/guidelines/#pagination, `maxId` alone
   * always walks strictly backward into history and never returns to page 1.
   */
  async listMentionNotifications(
    options: {
      limit?: number;
      maxId?: string | null;
      minId?: string | null;
    } = {},
    signal?: AbortSignal,
  ): Promise<{
    notifications: readonly MastodonNotification[];
    nextMaxId: string | null;
  }> {
    const limit = Math.min(Math.max(options.limit ?? 30, 1), 30);
    const params = new URLSearchParams();
    params.set("limit", String(limit));
    params.append("types[]", "mention");
    if (options.maxId) params.set("max_id", options.maxId);
    if (options.minId) params.set("min_id", options.minId);
    const response = await this.request(
      `/api/v1/notifications?${params.toString()}`,
      { method: "GET", ...(signal ? { signal } : {}) },
    );
    const notifications = await parseJson(
      response,
      MastodonNotificationListSchema,
      this.maxResponseBytes,
    );
    return {
      notifications,
      nextMaxId: parseNextMaxId(response.headers.get("Link")),
    };
  }
}
