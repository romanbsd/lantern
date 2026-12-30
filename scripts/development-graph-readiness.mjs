import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readFileSync, openSync, readSync, closeSync } from "node:fs";
import { Buffer } from "node:buffer";
import { StringDecoder } from "node:string_decoder";
import { callReviewToolBounded } from "./review-mcp-server.mjs";
import {
  closeGraphClient,
  graphBridgeUnavailable,
  graphBackendStartupTimeoutMs,
} from "./development-graph-mcp.mjs";
import {
  graphProject,
  graphReadTools,
  repositoryRoot,
  isMain,
  fail,
  errorMessage,
  ocrConfigurationPath,
} from "./development-lib.mjs";

const anchor = `${graphProject}.scripts.development-graph-mcp.scopedGraphArguments`;
const anchorPath = "scripts/development-graph-mcp.mjs";
const requiredTools = graphReadTools.map((name) => `lantern_${name}`);
const bridgeStartupTimeoutMs = graphBackendStartupTimeoutMs + 5000;
const graphQueryBudgetMs = 15000;
const graphRequestTimeoutMs = 5000;

export function graphServerConfiguration(config) {
  const server = config?.mcp_servers?.lantern_graph;
  if (
    !server ||
    typeof server.command !== "string" ||
    !Array.isArray(server.args) ||
    !server.args.every((arg) => typeof arg === "string") ||
    !Array.isArray(server.tools) ||
    !requiredTools.every((name) => server.tools?.includes(name))
  )
    throw new Error(
      "OCR lantern_graph is missing or incomplete; run configure-development-tools.mjs --apply",
    );
  return server;
}

function textResult(result, stage) {
  const text = result.content
    ?.filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");
  if (result.isError || !text?.trim())
    throw new Error(`Graph readiness ${stage} failed or returned no evidence`);
  return text;
}

// Probe the *configured OCR bridge*, not an already-connected coding client.
// All probes are read-only and bounded; none starts a provider/model call.
/**
 * @param {{ root?: string, configurationPath?: string, config?: object,
 *   client?: {connect(transport: StdioClientTransport, options: {signal: AbortSignal, timeout: number}): Promise<void>, close(): Promise<void>, listTools(params: object, options: {signal: AbortSignal, timeout: number}): Promise<{tools: Array<{name: string}>}>, callTool(params: {name: string, arguments?: Record<string, unknown>}): Promise<object>},
 *   transportFactory?: (server: ConstructorParameters<typeof StdioClientTransport>[0]) => StdioClientTransport
 * }} [options]
 */
export async function graphReadiness({
  root = repositoryRoot,
  configurationPath = ocrConfigurationPath(),
  config,
  client = new Client({ name: "lantern-ocr-graph-preflight", version: "1" }),
  transportFactory = (server) => new StdioClientTransport(server),
} = {}) {
  const startedAt = Date.now();
  if (!config) {
    try {
      config = JSON.parse(readFileSync(configurationPath, "utf8"));
    } catch {
      // JSON parser messages can include credential-bearing source fragments.
      throw new Error(
        "Cannot read valid OCR configuration; restore or initialize it, then run configure-development-tools.mjs --apply",
      );
    }
  }
  const server = graphServerConfiguration(config);
  let report, cleanupFailure;
  let cleanupFailed = false;
  try {
    await client.connect(
      transportFactory({
        command: server.command,
        args: server.args,
        ...(server.env ? { env: { ...process.env, ...server.env } } : {}),
        cwd: root,
        stderr: "inherit",
      }),
      {
        signal: globalThis.AbortSignal.timeout(bridgeStartupTimeoutMs),
        timeout: bridgeStartupTimeoutMs,
      },
    );
    const request = {
      signal: globalThis.AbortSignal.timeout(graphQueryBudgetMs),
      timeout: graphRequestTimeoutMs,
    };
    const { tools } = await client.listTools({}, request);
    const names = tools.map((tool) => tool.name);
    if (
      !requiredTools.every((name) => names.includes(name)) ||
      names.some((name) => !requiredTools.includes(name))
    )
      throw new Error(
        "Graph readiness requires exactly the read-only Lantern tool surface",
      );
    const call = async (name, args = {}) =>
      textResult(
        await callReviewToolBounded(client, `lantern_${name}`, args, request),
        name,
      );
    const status = await call("index_status");
    if (
      !status.includes(`project: ${graphProject}\n`) ||
      !/status: ready\b/.test(status)
    )
      throw new Error(
        "Graph readiness index is not ready for the Lantern project",
      );
    const search = await call("search_graph", {
      name_pattern: "^scopedGraphArguments$",
      limit: 3,
    });
    if (!search.includes(anchor))
      throw new Error("Graph readiness anchor symbol is missing");
    const trace = await call("trace_path", {
      function_name: anchor,
      direction: "both",
      depth: 1,
    });
    if (!trace.includes(`function: ${anchor}\n`))
      throw new Error("Graph readiness trace is missing its anchor");
    const snippet = await call("get_code_snippet", { qualified_name: anchor });
    if (
      !snippet.includes(`qualified_name: ${anchor}\n`) ||
      !snippet.includes("source: |\n")
    )
      throw new Error("Graph readiness source snippet is missing");
    const coverage = await call("check_index_coverage", {
      paths: [anchorPath],
    });
    if (
      !coverage.includes(anchorPath) ||
      !coverage.includes(`project: ${graphProject}\n`) ||
      !coverage.includes("no_recorded_issue metadata_match")
    )
      throw new Error(
        "Graph readiness coverage did not resolve the anchor path",
      );
    const outline = await call("get_file_outline", { file_path: anchorPath });
    if (
      !outline.includes(`file_path: ${anchorPath}\n`) ||
      !outline.includes(anchor)
    )
      throw new Error("Graph readiness outline is missing its anchor");
    report = {
      status: "ready",
      project: graphProject,
      indexedAt: status.match(/indexed_at:\s*(\S+)/)?.[1] ?? null,
      elapsedMs: Date.now() - startedAt,
      probes: [...graphReadTools],
      // Reachability is not freshness or exhaustive coverage of a review range.
      freshness: "not_certified",
    };
  } finally {
    try {
      await closeGraphClient(client);
    } catch (error) {
      cleanupFailure = error;
      cleanupFailed = true;
      process.stderr.write(
        `Graph readiness cleanup failed: ${errorMessage(error)}\n`,
      );
    }
  }
  if (cleanupFailed) throw cleanupFailure;
  return report;
}

export async function requireGraphReadiness(root, probe = graphReadiness) {
  const report = await probe({ root });
  if (report.status !== "ready")
    throw new Error("OCR graph preflight did not establish readiness");
  return report;
}

export function assertReviewGraphAvailable(phase) {
  let unavailable = false;
  const startupFailure = /failed to start MCP server ["']lantern_graph["']/i;
  // Both markers are fixed-width; retain enough text for either split marker.
  const overlap =
    Math.max(startupFailure.source.length, graphBridgeUnavailable.length) - 1;
  try {
    const descriptor = openSync(phase.log, "r");
    try {
      const buffer = Buffer.alloc(65536);
      const decoder = new StringDecoder("utf8");
      let tail = "";
      let length;
      while ((length = readSync(descriptor, buffer, 0, buffer.length, null))) {
        const text = tail + decoder.write(buffer.subarray(0, length));
        if (
          startupFailure.test(text) ||
          text.includes(graphBridgeUnavailable)
        ) {
          unavailable = true;
          break;
        }
        // Retain split diagnostic markers without buffering the whole log.
        tail = text.slice(-overlap);
      }
    } finally {
      closeSync(descriptor);
    }
  } catch (error) {
    throw new Error(
      `Cannot verify OCR graph access: review log is missing or unreadable (${phase?.log})`,
      { cause: error },
    );
  }
  if (unavailable)
    throw new Error(
      "OCR lost graph access after preflight; inspect its review log",
    );
}

if (isMain(import.meta.url))
  graphReadiness()
    .then((report) => process.stdout.write(`${JSON.stringify(report)}\n`))
    .catch(fail);
