import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { resolve, relative, isAbsolute } from "node:path";
import { isMain, repositoryRoot } from "./development-lib.mjs";

export const graphProject = "Users-roman-projects-lantern";
export const graphReadTools = [
  "index_status",
  "search_graph",
  "trace_path",
  "get_code_snippet",
  "get_file_outline",
  "check_index_coverage",
];
export function scopedGraphArguments(name, args = {}, root = repositoryRoot) {
  if (!graphReadTools.includes(name))
    throw new Error("Only allowlisted read-only graph tools are available");
  if (args.project && args.project !== graphProject)
    throw new Error("Cross-repository graph access refused");
  for (const key of ["qualified_name", "function_name"]) {
    if (
      typeof args[key] === "string" &&
      args[key].includes(".") &&
      !args[key].startsWith(`${graphProject}.`)
    )
      throw new Error(
        "Cross-repository symbol refused; use a Lantern qualified name",
      );
  }
  for (const path of [
    args.file_path,
    ...(args.paths ?? []),
    ...(args.scopes ?? []),
  ].filter(Boolean)) {
    if (typeof path !== "string")
      throw new Error("Graph paths must be strings");
    if (
      path
        .split(/[\\/]/)
        .some((part) => part === ".git" || part.startsWith(".env"))
    )
      throw new Error("Credential and Git-internal graph paths refused");
    const normalized = relative(root, resolve(root, path));
    if (
      normalized === ".." ||
      normalized.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
      isAbsolute(normalized)
    )
      throw new Error("Cross-repository graph path refused");
  }
  return { ...args, project: graphProject };
}
export function bridgeHandlers(client) {
  return {
    list: async () => {
      const result = await client.listTools();
      return {
        tools: result.tools
          .filter((tool) => graphReadTools.includes(tool.name))
          .map((tool) => ({
            ...tool,
            name: `lantern_${tool.name}`,
            description: `Lantern-only, read-only. Freshness and coverage are best-effort; verify stale source. ${tool.description ?? ""}`,
          })),
      };
    },
    call: async ({ name, arguments: args }) => {
      const original = name.startsWith("lantern_") ? name.slice(8) : "";
      return client.callTool({
        name: original,
        arguments: scopedGraphArguments(original, args),
      });
    },
  };
}
export async function startGraphBridge() {
  const client = new Client({ name: "lantern-graph-reader", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: "codebase-memory-mcp",
    args: ["--tool-profile=analysis"],
    cwd: repositoryRoot,
    stderr: "inherit",
  });
  await client.connect(transport);
  const server = new Server(
    { name: "lantern-development-graph", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  const handlers = bridgeHandlers(client);
  server.setRequestHandler(ListToolsRequestSchema, handlers.list);
  server.setRequestHandler(CallToolRequestSchema, (request) =>
    handlers.call(request.params),
  );
  server.onclose = () => {
    void client
      .close()
      .catch((error) =>
        process.stderr.write(`Graph client cleanup failed: ${error.message}\n`),
      );
  };
  await server.connect(new StdioServerTransport());
}
if (isMain(import.meta.url))
  startGraphBridge().catch((error) => {
    process.stderr.write(
      `Lantern graph bridge unavailable: ${error.message}\n`,
    );
    process.exitCode = 1;
  });
