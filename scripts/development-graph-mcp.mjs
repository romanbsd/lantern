import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { resolve, relative, isAbsolute, sep } from "node:path";
import { existsSync, realpathSync } from "node:fs";
import { setTimeout, clearTimeout } from "node:timers";
import {
  isMain,
  repositoryRoot,
  graphProject,
  graphReadTools,
  errorMessage,
} from "./development-lib.mjs";

export { graphProject, graphReadTools };
export const graphBridgeUnavailable = "Lantern graph bridge unavailable:";
export const graphBackendStartupTimeoutMs = 15000;

export async function closeGraphClient(client, timeoutMs = 5000) {
  let timer;
  try {
    await Promise.race([
      client.close(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Graph client cleanup timed out")),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export function scopedGraphArguments(name, args = {}, root = repositoryRoot) {
  if (!graphReadTools.includes(name))
    throw new Error("Only allowlisted read-only graph tools are available");
  if (args.project && args.project !== graphProject)
    throw new Error("Cross-repository graph access refused");
  for (const key of ["paths", "scopes"])
    if (args[key] !== undefined && !Array.isArray(args[key]))
      throw new Error("Graph path collections must be arrays");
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
      normalized.startsWith(`..${sep}`) ||
      isAbsolute(normalized)
    )
      throw new Error("Cross-repository graph path refused");
    const absolute = resolve(root, path);
    if (existsSync(absolute)) {
      const canonical = relative(realpathSync(root), realpathSync(absolute));
      if (
        canonical === ".." ||
        canonical.startsWith(`..${sep}`) ||
        isAbsolute(canonical)
      )
        throw new Error("Cross-repository symbolic graph path refused");
    }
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
            inputSchema: {
              ...tool.inputSchema,
              properties: {
                ...tool.inputSchema.properties,
                project: {
                  type: "string",
                  const: graphProject,
                  description:
                    "Automatically bound to this project; omit or use the exact canonical value",
                },
              },
              required: (tool.inputSchema.required ?? []).filter(
                (key) => key !== "project",
              ),
            },
            description: `Bound to project ${graphProject}; do not guess project aliases. Discover qualified symbols through lantern_search_graph. Read-only; verify stale source. ${tool.description ?? ""}`,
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
/**
 * @param {{client?: { connect(transport: object, options: {timeout: number}): Promise<void>, close(): Promise<void> }, transport?: object}} [options]
 */
export async function connectGraphBackend({
  client = new Client({ name: "lantern-graph-reader", version: "1.0.0" }),
  transport = new StdioClientTransport({
    command: "codebase-memory-mcp",
    args: ["--tool-profile=analysis"],
    cwd: repositoryRoot,
    stderr: "inherit",
  }),
} = {}) {
  try {
    // Fail before OCR's startup deadline and reap our own child on failure.
    await client.connect(transport, { timeout: graphBackendStartupTimeoutMs });
    return client;
  } catch (error) {
    await closeGraphClient(client).catch((cleanupError) =>
      process.stderr.write(
        `Graph startup cleanup failed: ${errorMessage(cleanupError)}\n`,
      ),
    );
    throw new Error(`Graph backend startup failed: ${errorMessage(error)}`, {
      cause: error,
    });
  }
}

export async function startGraphBridge() {
  const client = await connectGraphBackend();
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
    void closeGraphClient(client).catch((error) =>
      process.stderr.write(
        `Graph client cleanup failed: ${errorMessage(error)}\n`,
      ),
    );
  };
  await server.connect(new StdioServerTransport());
}
if (isMain(import.meta.url))
  startGraphBridge().catch((error) => {
    process.stderr.write(`${graphBridgeUnavailable} ${errorMessage(error)}\n`);
    process.exitCode = 1;
  });
