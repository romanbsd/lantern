import { createHash } from "node:crypto";
import type { LookupAddress, LookupOptions } from "node:dns";
import { lookup as systemLookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import { load } from "cheerio";
import { Client } from "undici";

const MAX_FORUM_PAGE_BYTES = 512 * 1_024;
const MAX_FORUM_DISCOVERY_LINKS = 50;
const MAX_FORUM_TEXT_CHARS = 12_000;
const MAX_URL_LENGTH = 2_048;
const DEFAULT_TIMEOUT_MS = 8_000;
const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);

export type ForumSourceEligibilityInput = {
  applicationId: string;
  sourceId: string;
  allowedHost: string;
  accessStatus: "public" | "access_needed" | "blocked" | "unknown";
  termsStatus: "reviewed_bounded_public_read" | "restricted" | "unreviewed";
  robotsStatus: "reviewed_path_specific" | "disallowed" | "unknown";
};

export type ForumSourceEligibility =
  | { status: "eligible" }
  | {
      status: "blocked";
      reason:
        | "missing_scope"
        | "invalid_host"
        | "access_needed"
        | "source_blocked"
        | "policy_restricted"
        | "policy_unreviewed"
        | "robots_disallowed"
        | "robots_unverified";
    };

type ForumSourceProvenance = {
  applicationId: string;
  sourceId: string;
  sourceRevision: string;
  sourceAuthoritySha256: string;
  provider: "public-forum";
  query: string;
  sourceUrl: string;
  retrievedAt: string;
  sourceTime: string | null;
  coverage: "discovered_snippet" | "original_thread" | "partial";
  contentTrust: "untrusted";
  contentSha256: string;
};

export type ForumDiscoveryItem = {
  title: string;
  threadUrl: string;
  excerpt: string;
  provenance: ForumSourceProvenance;
};

export type ForumThreadRead = {
  text: string;
  provenance: ForumSourceProvenance;
};

export class ForumSourceReadError extends Error {
  override readonly name = "ForumSourceReadError";

  constructor(
    readonly reason:
      | "eligibility_blocked"
      | "invalid_url"
      | "host_not_allowed"
      | "dns_failed"
      | "non_public_address"
      | "timeout"
      | "transport_failed"
      | "redirect_refused"
      | "http_status"
      | "content_type"
      | "response_too_large"
      | "invalid_html"
      | "unsupported_page",
    message: string,
    options?: ErrorOptions,
    readonly statusCode: number | null = null,
  ) {
    super(message, options);
  }
}

export type ForumSourceReaderSource = ForumSourceEligibilityInput & {
  sourceRevision: string;
  sourceAuthoritySha256: string;
  query: string;
  discoveryUrls: readonly string[];
  threadPathPrefix: string;
  allowedPathPrefixes: readonly string[];
};

type ResolvedAddress = { address: string; family: number };
type HtmlResponse = {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: AsyncIterable<Uint8Array>;
  close(): Promise<void>;
};

export type ForumSourceReaderDependencies = {
  lookup?: (host: string) => Promise<readonly ResolvedAddress[]>;
  request?: (
    url: URL,
    addresses: readonly ResolvedAddress[],
    timeoutMs: number,
    signal: AbortSignal,
  ) => Promise<HtmlResponse>;
  now?: () => Date;
  timeoutMs?: number;
};

export function classifyForumSourceEligibility(
  input: ForumSourceEligibilityInput,
): ForumSourceEligibility {
  if (!input.applicationId.trim() || !input.sourceId.trim())
    return { status: "blocked", reason: "missing_scope" };
  if (!isValidAllowedHost(input.allowedHost))
    return { status: "blocked", reason: "invalid_host" };
  if (input.accessStatus === "access_needed")
    return { status: "blocked", reason: "access_needed" };
  if (input.accessStatus === "blocked")
    return { status: "blocked", reason: "source_blocked" };
  if (input.accessStatus !== "public")
    return { status: "blocked", reason: "access_needed" };
  if (input.termsStatus === "restricted")
    return { status: "blocked", reason: "policy_restricted" };
  if (input.termsStatus !== "reviewed_bounded_public_read")
    return { status: "blocked", reason: "policy_unreviewed" };
  if (input.robotsStatus === "disallowed")
    return { status: "blocked", reason: "robots_disallowed" };
  if (input.robotsStatus !== "reviewed_path_specific")
    return { status: "blocked", reason: "robots_unverified" };
  return { status: "eligible" };
}

export async function discoverForumThreads(input: {
  source: ForumSourceReaderSource;
  discoveryUrl: string;
  dependencies?: ForumSourceReaderDependencies;
}): Promise<readonly ForumDiscoveryItem[]> {
  const url = validateUrl(input.discoveryUrl, input.source);
  if (
    !input.source.discoveryUrls.some((candidate) => {
      try {
        return new URL(candidate).href === url.href;
      } catch {
        return false;
      }
    })
  )
    throw new ForumSourceReadError(
      "host_not_allowed",
      "Forum discovery URL is not an exact configured source URL",
    );
  const html = await readHtml(
    url,
    input.source,
    MAX_FORUM_PAGE_BYTES,
    input.dependencies,
  );
  const $ = load(html, { scriptingEnabled: false });
  $("script, style, noscript, template, svg, nav, footer, header").remove();

  const discovered: ForumDiscoveryItem[] = [];
  const seen = new Set<string>();
  $("a[href]").each((_index, element): false | undefined => {
    if (discovered.length >= MAX_FORUM_DISCOVERY_LINKS) return false;
    const href = $(element).attr("href");
    if (!href) return;
    let threadUrl: URL;
    try {
      threadUrl = new URL(href, url);
      validateUrl(threadUrl.href, input.source);
    } catch {
      return;
    }
    if (!isConfiguredThreadUrl(threadUrl, input.source)) return;
    if (threadUrl.href === url.href || seen.has(threadUrl.href)) return;
    seen.add(threadUrl.href);
    const title = cleanText($(element).text());
    if (title.length < 4) return;
    const excerpt = redactPersonalData(
      cleanText(
        $(element).closest("article, li, .topic, .thread, .row").text(),
      ),
    ).slice(0, 500);
    const snippet = excerpt || title;
    discovered.push({
      title: redactPersonalData(title).slice(0, 300),
      threadUrl: threadUrl.href,
      excerpt: snippet,
      provenance: provenance({
        source: input.source,
        sourceUrl: url.href,
        retrievedAt: input.dependencies?.now?.() ?? new Date(),
        coverage: "discovered_snippet",
        content: `${title}\n${snippet}`,
      }),
    });
    return undefined;
  });
  return discovered;
}

export async function readForumThread(input: {
  source: ForumSourceReaderSource;
  threadUrl: string;
  dependencies?: ForumSourceReaderDependencies;
}): Promise<ForumThreadRead> {
  const url = validateUrl(input.threadUrl, input.source);
  if (!isConfiguredThreadUrl(url, input.source))
    throw new ForumSourceReadError(
      "host_not_allowed",
      "Forum thread URL does not match the configured topic path shape",
    );
  const html = await readHtml(
    url,
    input.source,
    MAX_FORUM_PAGE_BYTES,
    input.dependencies,
  );
  const $ = load(html, { scriptingEnabled: false });
  $(
    "script, style, noscript, template, svg, nav, footer, header, form",
  ).remove();
  const permiesPosts = $(".postItem .postText");
  const main = $("main").first();
  const content = permiesPosts.length
    ? permiesPosts
    : main.length
      ? main
      : $("article").first();
  if (!content.length)
    throw new ForumSourceReadError(
      "unsupported_page",
      "Forum page has no supported post, main, or article content region",
    );
  content
    .find(
      ".author, .username, .avatar, .user-info, time, .post-meta, .postButtonsToolbar",
    )
    .remove();
  const rawText = cleanText(content.text());
  if (rawText.length < 40)
    throw new ForumSourceReadError(
      "unsupported_page",
      "Forum page has too little readable thread content",
    );
  const text = redactPersonalData(rawText).slice(0, MAX_FORUM_TEXT_CHARS);
  const complete = rawText.length <= MAX_FORUM_TEXT_CHARS;
  return {
    text,
    provenance: provenance({
      source: input.source,
      sourceUrl: url.href,
      retrievedAt: input.dependencies?.now?.() ?? new Date(),
      coverage: complete ? "original_thread" : "partial",
      content: text,
    }),
  };
}

async function readHtml(
  url: URL,
  source: ForumSourceReaderSource,
  maxBytes: number,
  dependencies: ForumSourceReaderDependencies = {},
): Promise<string> {
  assertEligible(source);
  const timeoutMs = dependencies.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(), timeoutMs);
  timeout.unref();
  try {
    const addresses = await withTimeout(
      (dependencies.lookup ?? resolveAddresses)(url.hostname),
      timeoutMs,
    ).catch((error: unknown) => {
      if (error instanceof ForumSourceReadError) throw error;
      if (isTimeoutError(error))
        throw new ForumSourceReadError(
          "timeout",
          "Forum DNS lookup timed out",
          {
            cause: error,
          },
        );
      throw new ForumSourceReadError("dns_failed", "Forum DNS lookup failed", {
        cause: error,
      });
    });
    validateResolvedAddresses(addresses);
    const response = await withTimeout(
      (dependencies.request ?? requestPinned)(
        url,
        addresses,
        timeoutMs,
        abortController.signal,
      ),
      timeoutMs,
    ).catch((error: unknown) => {
      if (error instanceof ForumSourceReadError) throw error;
      if (isTimeoutError(error))
        throw new ForumSourceReadError("timeout", "Forum request timed out", {
          cause: error,
        });
      throw new ForumSourceReadError(
        "transport_failed",
        "Forum request failed",
        { cause: error },
      );
    });
    try {
      if (response.statusCode >= 300 && response.statusCode < 400)
        throw new ForumSourceReadError(
          "redirect_refused",
          "Forum redirects are not followed",
        );
      if (response.statusCode < 200 || response.statusCode >= 300)
        throw new ForumSourceReadError(
          "http_status",
          `Forum request returned HTTP ${String(response.statusCode)}`,
          undefined,
          response.statusCode,
        );
      const contentType = header(response.headers, "content-type")
        ?.split(";")[0]
        ?.trim()
        .toLowerCase();
      if (!contentType || !HTML_TYPES.has(contentType))
        throw new ForumSourceReadError(
          "content_type",
          "Forum page did not return HTML",
        );
      const declaredLength = Number(header(response.headers, "content-length"));
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes)
        throw new ForumSourceReadError(
          "response_too_large",
          "Forum response exceeded the byte limit",
        );
      const chunks: Buffer[] = [];
      let byteLength = 0;
      for await (const chunk of response.body) {
        if (abortController.signal.aborted)
          throw new ForumSourceReadError("timeout", "Forum request timed out");
        byteLength += chunk.byteLength;
        if (byteLength > maxBytes)
          throw new ForumSourceReadError(
            "response_too_large",
            "Forum response exceeded the byte limit",
          );
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks).toString("utf8");
    } finally {
      await response.close();
    }
  } catch (error) {
    if (abortController.signal.aborted)
      throw new ForumSourceReadError("timeout", "Forum request timed out", {
        cause: error,
      });
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function requestPinned(
  url: URL,
  addresses: readonly ResolvedAddress[],
  timeoutMs: number,
  signal: AbortSignal,
): Promise<HtmlResponse> {
  const pinned = addresses[0];
  if (!pinned)
    throw new ForumSourceReadError(
      "dns_failed",
      "Forum host has no DNS answers",
    );
  const lookup = (
    _hostname: string,
    options: LookupOptions,
    callback: (
      error: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number,
    ) => void,
  ) => {
    if (options.all)
      callback(
        null,
        addresses.map((row) => ({ address: row.address, family: row.family })),
      );
    else callback(null, pinned.address, pinned.family);
  };
  const client = new Client(url.origin, {
    connect: { lookup } as NonNullable<Client.Options["connect"]>,
    connectTimeout: timeoutMs,
    headersTimeout: timeoutMs,
    bodyTimeout: timeoutMs,
    maxResponseSize: MAX_FORUM_PAGE_BYTES,
    maxHeaderSize: 16 * 1_024,
    pipelining: 0,
  });
  try {
    const response = await client.request({
      path: `${url.pathname}${url.search}`,
      method: "GET",
      headers: {
        accept: "text/html, application/xhtml+xml;q=0.9",
        "user-agent": "Lantern-Forum-Reader/1.0 (+public-source-intake)",
      },
      signal,
    });
    return {
      statusCode: response.statusCode,
      headers: response.headers,
      body: response.body,
      close: async () => {
        await response.body.dump().catch(() => undefined);
        await client.close().catch(() => undefined);
      },
    };
  } catch (error) {
    await client.destroy().catch(() => undefined);
    throw error;
  }
}

async function resolveAddresses(
  host: string,
): Promise<readonly ResolvedAddress[]> {
  const rows = await systemLookup(host, { all: true, order: "verbatim" });
  return rows.map((row) => ({
    address: row.address,
    family: row.family,
  }));
}

function validateResolvedAddresses(
  addresses: readonly ResolvedAddress[],
): void {
  if (addresses.length === 0 || addresses.length > 16)
    throw new ForumSourceReadError(
      "dns_failed",
      "Forum DNS answers are invalid",
    );
  for (const row of addresses) {
    if (
      (row.family !== 4 && row.family !== 6) ||
      !ipaddr.isValid(row.address) ||
      ipaddr.process(row.address).range() !== "unicast"
    ) {
      throw new ForumSourceReadError(
        "non_public_address",
        "Forum host resolved to a non-public address",
      );
    }
  }
}

function validateUrl(value: string, source: ForumSourceReaderSource): URL {
  assertEligible(source);
  if (value.length > MAX_URL_LENGTH)
    throw new ForumSourceReadError("invalid_url", "Forum URL is too long");
  const rawPath = value.split(/[?#]/, 1)[0] ?? "";
  if (rawPath.includes("\\"))
    throw new ForumSourceReadError(
      "invalid_url",
      "Forum URL paths cannot contain backslashes",
    );
  let url: URL;
  try {
    url = new URL(value);
  } catch (error) {
    throw new ForumSourceReadError("invalid_url", "Forum URL is invalid", {
      cause: error,
    });
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443")
  )
    throw new ForumSourceReadError(
      "invalid_url",
      "Forum URLs must use HTTPS without credentials or a nonstandard port",
    );
  if (/%(?:2f|5c|2e|25)/i.test(url.pathname))
    throw new ForumSourceReadError(
      "invalid_url",
      "Forum URL paths cannot contain encoded separators, dot segments, or double encoding",
    );
  if (url.hostname.toLowerCase() !== source.allowedHost.toLowerCase())
    throw new ForumSourceReadError(
      "host_not_allowed",
      "Forum URL host is not allowlisted",
    );
  if (
    !source.allowedPathPrefixes.some((prefix) =>
      url.pathname.startsWith(prefix),
    )
  )
    throw new ForumSourceReadError(
      "host_not_allowed",
      "Forum URL path is not allowlisted",
    );
  return url;
}
function isConfiguredThreadUrl(
  url: URL,
  source: ForumSourceReaderSource,
): boolean {
  if (!url.pathname.startsWith(source.threadPathPrefix)) return false;
  if (url.search || url.hash) return false;
  const remainder = url.pathname.slice(source.threadPathPrefix.length);
  return /^\d+(?:\/|$)/.test(remainder);
}

function assertEligible(source: ForumSourceReaderSource): void {
  if (classifyForumSourceEligibility(source).status !== "eligible")
    throw new ForumSourceReadError(
      "eligibility_blocked",
      "Forum source is not eligible for retrieval",
    );
}

function provenance(input: {
  source: ForumSourceReaderSource;
  sourceUrl: string;
  retrievedAt: Date;
  coverage: ForumSourceProvenance["coverage"];
  content: string;
}): ForumSourceProvenance {
  return {
    applicationId: input.source.applicationId,
    sourceId: input.source.sourceId,
    sourceRevision: input.source.sourceRevision,
    sourceAuthoritySha256: input.source.sourceAuthoritySha256,
    provider: "public-forum",
    query: input.source.query,
    sourceUrl: input.sourceUrl,
    retrievedAt: input.retrievedAt.toISOString(),
    sourceTime: null,
    coverage: input.coverage,
    contentTrust: "untrusted",
    contentSha256: createHash("sha256").update(input.content).digest("hex"),
  };
}

function cleanText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function redactPersonalData(value: string): string {
  return value
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[redacted email]")
    .replace(/(?<!\w)@[A-Z0-9_]{2,30}\b/gi, "[redacted handle]")
    .replace(/(?<!\w)(?:\+?\d[\d ().-]{7,}\d)(?!\w)/g, "[redacted phone]");
}

function isValidAllowedHost(host: string): boolean {
  return (
    host === host.trim() &&
    host.length <= 253 &&
    host === host.toLowerCase() &&
    !host.endsWith(".") &&
    !ipaddr.isValid(host) &&
    host
      .split(".")
      .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  );
}

function header(
  headers: HtmlResponse["headers"],
  key: string,
): string | undefined {
  const value = headers[key] ?? headers[key.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(new ForumSourceReadError("timeout", "Forum request timed out")),
      timeoutMs,
    );
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof ForumSourceReadError && error.reason === "timeout";
}
