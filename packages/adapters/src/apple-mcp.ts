import type { CallToolResult } from "@modelcontextprotocol/client";
import type { LanternLogger } from "@lantern/observability";
import {
  AppleAppStoreConnectCollector,
  type AppleTokenProvider,
} from "./apple-app-store-connect.js";
import { AppleStoreListingCollector } from "./apple-store-listing.js";
import { withStdioMcpFactory } from "./mcp-factory.js";

const origin = "https://api.appstoreconnect.apple.com";
const maxBytes = 512 * 1024;
const routes: Readonly<Record<string, string>> = {
  apps: "apps_getInstance",
  "apps/appInfos": "apps_appInfos_getToManyRelated",
  "apps/appStoreVersions": "apps_appStoreVersions_getToManyRelated",
  "appInfos/appInfoLocalizations":
    "appInfos_appInfoLocalizations_getToManyRelated",
  "appStoreVersions/appStoreVersionLocalizations":
    "appStoreVersions_appStoreVersionLocalizations_getToManyRelated",
  "apps/analyticsReportRequests":
    "apps_analyticsReportRequests_getToManyRelated",
  "analyticsReportRequests/reports":
    "analyticsReportRequests_reports_getToManyRelated",
  "analyticsReports/instances": "analyticsReports_instances_getToManyRelated",
  "analyticsReportInstances/segments":
    "analyticsReportInstances_segments_getToManyRelated",
};

export type AppleMcpOptions = {
  command: string;
  args?: readonly string[];
  timeoutMs: number;
  tokenProvider: AppleTokenProvider;
  logger?: LanternLogger;
};

export type AppleMcpInvoker = {
  callTool(
    name: string,
    arguments_: Record<string, unknown>,
  ): Promise<CallToolResult>;
};

// Only the validated collectors receive this transport, never an agent/model.
// Their app/report binding checks, page bounds and byte integrity stay canonical.
export function createAppleMcpFetch(
  invoker: AppleMcpInvoker,
  nativeFetch: typeof fetch = fetch,
  allowReportDownloads = false,
): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (init?.method !== "GET" || url.username || url.password || url.hash)
      throw new Error("Apple MCP transport refused an invalid read request");
    if (url.origin !== origin) {
      // The report collector validates presigned segment URLs and digests. It
      // sends no Apple token to these hosts; retain the original compressed bytes.
      if (
        !allowReportDownloads ||
        url.protocol !== "https:" ||
        new Headers(init.headers).has("authorization")
      )
        throw new Error("Apple MCP transport refused an external request");
      return nativeFetch(input, init);
    }
    const match = /^\/v1\/([A-Za-z]+)\/([^/]+)(?:\/([A-Za-z]+))?$/.exec(
      url.pathname,
    );
    if (!match)
      throw new Error("Apple MCP transport refused an unknown API path");
    const [, resource, encodedId, relationship] = match;
    if (!resource || !encodedId)
      throw new Error("Apple MCP transport refused an invalid resource");
    // This newer Apple API is absent from the pinned generated MCP surface.
    // Explicit operation routing only: never fall back after an MCP failure.
    if (
      resource === "appStoreVersionLocalizations" &&
      relationship === "placements"
    )
      return nativeFetch(input, init);
    const tool = routes[`${resource}${relationship ? `/${relationship}` : ""}`];
    if (!tool)
      throw new Error("Apple MCP transport refused an unsupported operation");
    const args: Record<string, unknown> = {
      id: decodeURIComponent(encodedId),
    };
    for (const [key, value] of url.searchParams) {
      if (Object.hasOwn(args, key))
        throw new Error("Apple MCP transport refused a duplicate argument");
      if (key === "limit") {
        if (!/^[1-9][0-9]*$/.test(value) || Number(value) > 200)
          throw new Error("Apple MCP transport refused an invalid page limit");
        args[key] = Number(value);
      } else if (
        /^(?:fields|filter)\[[A-Za-z]+\]$/.test(key) ||
        key === "include" ||
        key === "sort"
      ) {
        args[key] = value.split(",");
      } else if (key === "cursor") args[key] = value;
      else
        throw new Error(
          "Apple MCP transport refused an unsupported query argument",
        );
    }
    const result = await invoker.callTool(tool, args);
    if (result.isError) {
      const details = result.structuredContent;
      const status =
        typeof details === "object" && details !== null && "status" in details
          ? details.status
          : undefined;
      return new Response(null, {
        status:
          typeof status === "number" && status >= 400 && status <= 599
            ? status
            : 502,
      });
    }
    // Keep exact upstream text where available; larger JSON may be delivered
    // as an embedded text resource by mcp_factory.
    const block = result.content[0];
    const text =
      result.content.length === 1 && block?.type === "text"
        ? block.text
        : result.content.length === 1 &&
            block?.type === "resource" &&
            "text" in block.resource
          ? block.resource.text
          : result.structuredContent !== undefined
            ? JSON.stringify(result.structuredContent)
            : null;
    if (text === null || Buffer.byteLength(text, "utf8") > maxBytes)
      throw new Error("Apple MCP returned an invalid or oversized result");
    return new Response(text, {
      headers: { "content-type": "application/json" },
    });
  };
}

async function withAppleMcp<T>(
  options: AppleMcpOptions,
  reports: boolean,
  execute: (token: AppleTokenProvider, transport: typeof fetch) => Promise<T>,
): Promise<T> {
  const bearerToken = await options.tokenProvider.getToken();
  return withStdioMcpFactory(
    { ...options, bearerToken, baseUrl: origin, profile: "all" },
    async (client) => {
      const invoker: AppleMcpInvoker = {
        callTool: (name, args) =>
          client.callTool(
            { name, arguments: args },
            {
              timeout: options.timeoutMs,
              maxTotalTimeout: options.timeoutMs,
            },
          ),
      };
      return execute(
        { getToken: () => Promise.resolve(bearerToken) },
        createAppleMcpFetch(invoker, fetch, reports),
      );
    },
  );
}

export function createAppleMcpListingCollector(
  options: AppleMcpOptions,
): Pick<AppleStoreListingCollector, "collect" | "verifyAccount"> {
  return {
    collect: (...args) =>
      withAppleMcp(options, false, (token, transport) =>
        new AppleStoreListingCollector(
          token,
          options.timeoutMs,
          transport,
          options.logger,
        ).collect(...args),
      ),
    verifyAccount: (...args) =>
      withAppleMcp(options, false, (token, transport) =>
        new AppleStoreListingCollector(
          token,
          options.timeoutMs,
          transport,
          options.logger,
        ).verifyAccount(...args),
      ),
  };
}

export function createAppleMcpReportCollector(
  options: AppleMcpOptions,
): Pick<AppleAppStoreConnectCollector, "collect" | "verifyAccount"> {
  return {
    collect: (...args) =>
      withAppleMcp(options, true, (token, transport) =>
        new AppleAppStoreConnectCollector(
          token,
          options.timeoutMs,
          transport,
          options.logger,
        ).collect(...args),
      ),
    verifyAccount: (...args) =>
      withAppleMcp(options, true, (token, transport) =>
        new AppleAppStoreConnectCollector(
          token,
          options.timeoutMs,
          transport,
          options.logger,
        ).verifyAccount(...args),
      ),
  };
}
