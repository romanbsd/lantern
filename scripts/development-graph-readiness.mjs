import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  graphProject,
  graphReadTools,
  repositoryRoot,
  isMain,
  fail,
} from "./development-lib.mjs";

const anchor = `${graphProject}.scripts.development-graph-mcp.scopedGraphArguments`;
const anchorPath = "scripts/development-graph-mcp.mjs";
const requiredTools = graphReadTools.map((name) => `lantern_${name}`);

export function graphServerConfiguration(config) {
  const server = config.mcp_servers?.lantern_graph;
  if (
    !server ||
    typeof server.command !== "string" ||
    !Array.isArray(server.args) ||
    !server.args.every((arg) => typeof arg === "string") ||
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
export async function graphReadiness({
  root = repositoryRoot,
  configurationPath = join(homedir(), ".opencodereview/config.json"),
  config,
  client = new Client({ name: "lantern-ocr-graph-preflight", version: "1" }),
  transportFactory = (server) => new StdioClientTransport(server),
} = {}) {
  const startedAt = Date.now();
  const server = graphServerConfiguration(
    config ?? JSON.parse(readFileSync(configurationPath, "utf8")),
  );
  const signal = globalThis.AbortSignal.timeout(15000);
  const request = { signal, timeout: 5000 };
  try {
    await client.connect(
      transportFactory({
        command: server.command,
        args: server.args,
        ...(server.env ? { env: { ...process.env, ...server.env } } : {}),
        cwd: root,
        stderr: "inherit",
      }),
      request,
    );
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
        await client.callTool(
          { name: `lantern_${name}`, arguments: args },
          undefined,
          request,
        ),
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
    return {
      status: "ready",
      project: graphProject,
      indexedAt: status.match(/indexed_at:\s*(\S+)/)?.[1] ?? null,
      elapsedMs: Date.now() - startedAt,
      probes: [
        "index_status",
        "search_graph",
        "trace_path",
        "get_code_snippet",
        "check_index_coverage",
      ],
      // Reachability is not freshness or exhaustive coverage of a review range.
      freshness: "not_certified",
    };
  } finally {
    await client.close();
  }
}

if (isMain(import.meta.url))
  graphReadiness()
    .then((report) => process.stdout.write(`${JSON.stringify(report)}\n`))
    .catch(fail);
