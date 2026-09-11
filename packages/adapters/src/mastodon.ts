import { isIPv4, isIPv6 } from "node:net";
import { lookup as nodeDnsLookup } from "node:dns/promises";
import { z } from "zod";

type DnsLookup = (
  hostname: string,
  options: { all: true; verbatim?: boolean },
) => Promise<readonly { address: string; family: number }[]>;
const defaultDnsLookup: DnsLookup = nodeDnsLookup;

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 256 * 1_024;

export type MastodonErrorKind =
  | "authentication"
  | "authorization_scope"
  | "rate_limit"
  | "outage"
  | "integrity"
  | "network";

export class MastodonError extends Error {
  override readonly name = "MastodonError";
  constructor(
    message: string,
    readonly kind: MastodonErrorKind,
    readonly retryable: boolean,
    readonly statusCode: number | null,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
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

const MastodonStatusListSchema = z.array(MastodonStatusSchema).max(200);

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

function isUnsafeIPv4(host: string): boolean {
  const octets = host.split(".");
  if (octets.length !== 4) return false;
  const parts = octets.map(Number);
  if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255))
    return false;
  const [a = -1, b = -1] = parts;
  return (
    a === 127 ||
    a === 10 ||
    a === 0 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

function isUnsafeIPv6(host: string): boolean {
  const normalized = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (!isIPv6(normalized)) return false;
  if (normalized === "::1" || normalized === "::") return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  if (mapped) return isUnsafeIPv4(mapped.at(1) ?? "");
  const firstGroup = parseInt(normalized.split(":")[0] ?? "0", 16);
  if (Number.isNaN(firstGroup)) return false;
  // fc00::/7 (unique local) and fe80::/10 (link-local).
  return (firstGroup & 0xfe00) === 0xfc00 || (firstGroup & 0xffc0) === 0xfe80;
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

// A hostname can textually pass the literal checks above yet resolve (now,
// or later via a short-TTL DNS rebind) to a private/loopback/link-local
// address that would receive the Bearer token. Re-resolve and re-check
// before every request rather than only once at construction time.
// ponytail: this validates the address our own lookup returns, not the one
// fetch's internal resolver ultimately connects to — full rebinding-proofing
// needs a dispatcher that pins the connection to the checked IP. Upgrade if
// this client ever proxies untrusted, operator-supplied hosts.
async function assertSafeResolvedHost(
  host: string,
  dnsLookup: DnsLookup,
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
    addresses = await dnsLookup(host, { all: true, verbatim: true });
  } catch (error) {
    throw new MastodonError(
      `Unable to resolve Mastodon host: ${host}`,
      "network",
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
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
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
  private readonly maxResponseBytes: number;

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
    await assertSafeResolvedHost(
      this.host,
      this.options.dnsLookup ?? defaultDnsLookup,
    );
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const url = `https://${this.host}${path}`;
    // Combine (rather than replace) a caller-supplied signal with our own
    // timeout: without this, a caller signal that never times out (e.g. the
    // action adapter's execution-lease signal) lets a hung request run past
    // this client's configured timeout, and the caller's original signal is
    // left untouched so it can still be reused for reconciliation afterward.
    const timeoutSignal = AbortSignal.timeout(
      this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    const signal = init.signal
      ? AbortSignal.any([init.signal, timeoutSignal])
      : timeoutSignal;
    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...init,
        signal,
        // Never silently follow a redirect: the Bearer token is attached to
        // this exact request, and a redirect target bypasses every host
        // check above.
        redirect: "error",
        headers: {
          authorization: `Bearer ${this.accessToken}`,
          ...init.headers,
        },
      });
    } catch (error) {
      // Let a caller-visible timeout (DOMException "TimeoutError") propagate
      // untouched: the agent-runtime classifies that as an ambiguous outcome
      // that must be reconciled, not blindly retried. Anything else (DNS
      // failure, connection refused, a blocked redirect, ...) is a definite
      // network failure.
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw error;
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
}
