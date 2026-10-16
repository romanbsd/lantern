import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readFileSync, existsSync } from "node:fs";
import { configuredReviewTools } from "./install-ocr-mcp-tools.mjs";
import {
  canonicalReviewRoot,
  parseReviewConfiguration,
} from "./review-mcp-server.mjs";
import {
  isMain,
  fail,
  repositoryRoot,
  ocrConfigurationPath,
} from "./development-lib.mjs";

export async function checkOcrTools({
  root = repositoryRoot,
  staged = false,
} = {}) {
  if (!existsSync(ocrConfigurationPath()))
    throw new Error("OCR configuration is missing; initialize OCR first");
  const configured = parseReviewConfiguration(
    readFileSync(ocrConfigurationPath(), "utf8"),
  );
  const config = staged
    ? configuredReviewTools(configured, canonicalReviewRoot(root))
    : configured;
  const probes = {
    review_serena: [
      "get_symbols_overview",
      { relative_path: "scripts/development-graph-mcp.mjs", depth: 0 },
    ],
    review_codegraph: [
      "codegraph_explore",
      { query: "scopedGraphArguments", maxFiles: 1 },
    ],
    review_memory: [
      "hindsight_search_knowledge_pages",
      { query: "development graph review" },
    ],
    review_docs: [
      "resolve-library-id",
      {
        libraryName: "@modelcontextprotocol/sdk",
        query: "TypeScript MCP SDK client transport documentation",
      },
    ],
    lantern_graph: ["lantern_index_status", {}],
    lantern_dependencies: [
      "lantern_read_dependency_source",
      {
        packageName: "@workflow/world",
        path: "package.json",
        startLine: 1,
        endLine: 8,
      },
    ],
  };
  const results = [];
  for (const [name, [tool, args]] of Object.entries(probes)) {
    const server = config.mcp_servers?.[name];
    if (!server) throw new Error(`Missing OCR server ${name}`);
    if (!Array.isArray(server.tools))
      throw new Error(`OCR ${name} requires an explicit tool allowlist`);
    const client = new Client({
      name: "ocr-readonly-conformance",
      version: "1",
    });
    const started = Date.now();
    let failed = false;
    try {
      await client.connect(
        new StdioClientTransport({
          command: server.command,
          args: server.args,
          cwd: root,
          stderr: "inherit",
        }),
        { timeout: 30000 },
      );
      const names = (await client.listTools()).tools.map((entry) => entry.name);
      if (
        !names.includes(tool) ||
        names.some((entry) => !server.tools.includes(entry))
      )
        throw new Error(`OCR ${name} tool surface is unavailable or unscoped`);
      const result = await client.callTool(
        { name: tool, arguments: args },
        undefined,
        { timeout: 90000 },
      );
      const text = result.content
        ?.filter((entry) => entry.type === "text")
        .map((entry) => entry.text)
        .join("\n");
      if (result.isError || !text?.trim())
        throw new Error(`OCR ${name} query produced no valid evidence`);
      if (name === "review_serena" && !text.includes("scopedGraphArguments"))
        throw new Error(
          "Serena did not resolve the independently expected symbol",
        );
      let extraQueries = 0;
      if (name === "review_docs") {
        const libraryId = text.match(
          /Context7-compatible library ID:\s*(\/[^\s]+)/,
        )?.[1];
        if (!libraryId)
          throw new Error("Context7 did not resolve a documentation library");
        const docs = await client.callTool(
          {
            name: "query-docs",
            arguments: {
              libraryId,
              query: "TypeScript Client StdioClientTransport connect close",
            },
          },
          undefined,
          { timeout: 90000 },
        );
        if (
          docs.isError ||
          !docs.content?.some(
            (entry) => entry.type === "text" && entry.text.trim(),
          )
        )
          throw new Error("Context7 documentation retrieval failed");
        extraQueries++;
      }
      results.push({
        server: name,
        status: "passed",
        tools: names,
        elapsedMs: Date.now() - started,
        evidenceCharacters: text.length,
        extraQueries,
      });
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      await client.close().catch((error) => {
        if (!failed) throw error;
        process.stderr.write(`OCR ${name} probe cleanup also failed\n`);
      });
    }
  }
  return {
    eventType: "development.ocr_tools.checked",
    results,
    providerCalls: 0,
  };
}

if (isMain(import.meta.url))
  checkOcrTools({
    root: process.cwd(),
    staged: process.argv.includes("--staged"),
  })
    .then((report) => process.stdout.write(`${JSON.stringify(report)}\n`))
    .catch(fail);
