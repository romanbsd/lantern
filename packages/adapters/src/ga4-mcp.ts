import { Buffer } from "node:buffer";
import type { CallToolResult, Client } from "@modelcontextprotocol/client";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import { parseRetryAt } from "./http-retry-after.js";
import {
  withStdioMcpFactory,
  type StdioMcpFactoryOptions,
} from "./mcp-factory.js";
import {
  Ga4CollectorError,
  Ga4DataApiCollector,
  MAX_GA4_RESPONSE_BYTES,
  type Ga4AccessTokenProvider,
  type Ga4Report,
  type Ga4ReportRequest,
} from "./ga4.js";

export const ga4McpRunReportTool = "analyticsdata_v1beta_properties_runReport";
export const MAX_GA4_MCP_RESULT_BYTES = MAX_GA4_RESPONSE_BYTES;
export type Ga4McpInvoker = {
  callTool(name: string, arguments_: Record<string, unknown>): Promise<unknown>;
};

export class Ga4McpCollector {
  constructor(
    private readonly invoker: Ga4McpInvoker,
    private readonly tokenProvider: Ga4AccessTokenProvider,
    private readonly timeoutMs: number,
    private readonly logger?: LanternLogger,
  ) {}

  async collect(request: Ga4ReportRequest): Promise<Ga4Report> {
    let expectedUrl: URL;
    try {
      expectedUrl = new URL(
        `https://analyticsdata.googleapis.com/v1beta/${request.property}:runReport`,
      );
    } catch (error) {
      throw new Ga4CollectorError(
        "GA4 request URL is invalid",
        "configuration",
        false,
        null,
        undefined,
        { cause: error },
      );
    }
    const fetchBridge: typeof fetch = async (input, init) => {
      const inputUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const url = new URL(inputUrl);
      if (url.href !== expectedUrl.href || init?.method !== "POST")
        throw new Ga4CollectorError(
          "GA4 MCP bridge rejected an unexpected request",
          "configuration",
          false,
        );
      const auth = new Headers(init.headers).get("authorization");
      if (!auth?.startsWith("Bearer "))
        throw new Ga4CollectorError(
          "GA4 MCP bridge requires bearer authentication",
          "authentication",
          false,
        );
      let body: unknown;
      try {
        if (typeof init.body !== "string")
          throw new Ga4CollectorError(
            "GA4 request body must be JSON text",
            "configuration",
            false,
          );
        body = JSON.parse(init.body);
      } catch (error) {
        throw new Ga4CollectorError(
          "GA4 request body is invalid",
          "configuration",
          false,
          null,
          undefined,
          { cause: error },
        );
      }
      if (!body || typeof body !== "object" || Array.isArray(body))
        throw new Ga4CollectorError(
          "GA4 request body must be an object",
          "configuration",
          false,
        );
      const result = await this.invoker.callTool(ga4McpRunReportTool, {
        property: request.property,
        // Discovery represents protobuf int64 values as decimal strings.
        body: { ...body, limit: String(request.rowLimit) },
      });
      const raw = extractGa4McpToolResult(result);
      const serialized = typeof raw === "string" ? raw : JSON.stringify(raw);
      if (Buffer.byteLength(serialized, "utf8") > MAX_GA4_MCP_RESULT_BYTES)
        throw new Ga4CollectorError(
          "GA4 MCP result exceeds byte limit",
          "cardinality",
          false,
        );
      return new Response(serialized, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    return new Ga4DataApiCollector(
      this.tokenProvider,
      this.timeoutMs,
      fetchBridge,
      this.logger,
    ).collect(request);
  }
}

export function extractGa4McpToolResult(result: unknown): unknown {
  if (!isCallToolResult(result))
    throw new Ga4CollectorError(
      "GA4 MCP returned an invalid tool result",
      "configuration",
      false,
    );
  if (result.isError) {
    const detail = result.structuredContent;
    const status = findStatusCode(detail);
    const retryAt = parseRetryAt(findRetryAfter(detail));
    if (status === 401)
      throw new Ga4CollectorError(
        "Google authentication failed",
        "authentication",
        false,
        null,
        status,
      );
    if (status === 403)
      throw new Ga4CollectorError(
        "Google denied GA4 access",
        "authorization_scope",
        false,
        null,
        status,
      );
    if (status === 429)
      throw new Ga4CollectorError(
        "GA4 rate limit exceeded",
        "rate_limit",
        true,
        retryAt,
        status,
      );
    const retryable =
      findRetryable(detail) ?? (status === undefined || status >= 500);
    throw new Ga4CollectorError(
      "GA4 MCP provider request failed",
      "outage",
      retryable,
      retryAt,
      status,
    );
  }
  const texts = result.content.filter((item) => item.type === "text");
  if (texts.length === 1) {
    const [block] = texts;
    if (!block)
      throw new Ga4CollectorError(
        "GA4 MCP result is missing its JSON response",
        "configuration",
        false,
      );
    const text = block.text;
    if (Buffer.byteLength(text, "utf8") > MAX_GA4_MCP_RESULT_BYTES)
      throw new Ga4CollectorError(
        "GA4 MCP result exceeds byte limit",
        "cardinality",
        false,
      );
    try {
      JSON.parse(text);
      return text;
    } catch (error) {
      throw new Ga4CollectorError(
        "GA4 MCP result is not valid JSON",
        "configuration",
        false,
        null,
        undefined,
        { cause: error },
      );
    }
  }
  const embeddedText = result.content.filter(isEmbeddedTextResult);
  if (embeddedText.length === 1 && result.content.length === 1) {
    const [block] = embeddedText;
    if (!block)
      throw new Ga4CollectorError(
        "GA4 MCP embedded result is missing",
        "configuration",
        false,
      );
    const { uri, text } = block.resource;
    if (uri !== `embedded://tool/${ga4McpRunReportTool}/response`)
      throw new Ga4CollectorError(
        "GA4 MCP returned an unexpected embedded resource",
        "configuration",
        false,
      );
    if (Buffer.byteLength(text, "utf8") > MAX_GA4_MCP_RESULT_BYTES)
      throw new Ga4CollectorError(
        "GA4 MCP result exceeds byte limit",
        "cardinality",
        false,
      );
    try {
      JSON.parse(text);
      return text;
    } catch (error) {
      throw new Ga4CollectorError(
        "GA4 MCP result is not valid JSON",
        "configuration",
        false,
        null,
        undefined,
        { cause: error },
      );
    }
  }
  if (result.structuredContent !== undefined) {
    const serialized = JSON.stringify(result.structuredContent);
    if (Buffer.byteLength(serialized, "utf8") > MAX_GA4_MCP_RESULT_BYTES)
      throw new Ga4CollectorError(
        "GA4 MCP result exceeds byte limit",
        "cardinality",
        false,
      );
    return result.structuredContent;
  }
  throw new Ga4CollectorError(
    "GA4 MCP result must contain one JSON response",
    "configuration",
    false,
  );
}

export async function withStdioGa4Mcp<T>(
  options: StdioMcpFactoryOptions,
  tokenProvider: Ga4AccessTokenProvider,
  timeoutMs: number,
  logger: LanternLogger | undefined,
  execute: (collector: Ga4McpCollector) => Promise<T>,
): Promise<T> {
  const accessToken = await tokenProvider.getAccessToken();
  return withStdioMcpFactory(
    {
      ...options,
      bearerToken: accessToken,
      ...(logger ? { logger } : {}),
    },
    async (client: Client) => {
      const invoker: Ga4McpInvoker = {
        callTool: async (name, arguments_) =>
          await client.callTool(
            { name, arguments: arguments_ },
            { timeout: timeoutMs, maxTotalTimeout: timeoutMs },
          ),
      };
      try {
        return await execute(
          new Ga4McpCollector(
            invoker,
            { getAccessToken: () => Promise.resolve(accessToken) },
            timeoutMs,
            logger,
          ),
        );
      } catch (error) {
        logger?.error(
          { err: normalizeError(error), eventType: "adapter.ga4_mcp.failed" },
          "GA4 MCP collection failed",
        );
        throw error;
      }
    },
  );
}

function isEmbeddedTextResult(
  item: CallToolResult["content"][number],
): item is Extract<CallToolResult["content"][number], { type: "resource" }> & {
  resource: { uri: string; text: string };
} {
  return (
    item.type === "resource" &&
    "text" in item.resource &&
    typeof item.resource.text === "string"
  );
}

function isCallToolResult(value: unknown): value is CallToolResult {
  return (
    typeof value === "object" &&
    value !== null &&
    "content" in value &&
    Array.isArray((value as { content?: unknown }).content)
  );
}
function findStatusCode(value: unknown): number | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const candidate = record.statusCode ?? record.status ?? record.code;
  if (typeof candidate === "number" && Number.isInteger(candidate))
    return candidate;
  for (const child of Object.values(record)) {
    const found = findStatusCode(child);
    if (found !== undefined) return found;
  }
  return undefined;
}
function findRetryAfter(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const candidate = record.retry_after ?? record.retryAfter;
  if (typeof candidate === "string" || typeof candidate === "number")
    return String(candidate);
  for (const child of Object.values(record)) {
    const found = findRetryAfter(child);
    if (found !== null) return found;
  }
  return null;
}
function findRetryable(value: unknown): boolean | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.retryable === "boolean") return record.retryable;
  for (const child of Object.values(record)) {
    const found = findRetryable(child);
    if (found !== undefined) return found;
  }
  return undefined;
}
