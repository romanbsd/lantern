#!/usr/bin/env node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Discovery only: auth is explicitly disabled and no tool is executed.
const directory = await mkdtemp(join(tmpdir(), "lantern-mcp-check-"));
const toolsDir = resolve(process.env.LANTERN_TOOLS_DIR ?? "var/tools");
try {
  for (const [server, profile, required] of [
    ["google-play-mcp", null, "edits_insert"],
    [
      "google-analytics-mcp",
      "analyticsdata_read",
      "analyticsdata_v1beta_properties_runReport",
    ],
    ["app-store-connect-mcp", "all", "apps_getInstance"],
  ]) {
    const config = join(directory, `${server}.toml`);
    await writeFile(
      config,
      `base_url = "http://127.0.0.1:9/"\ntransport = "stdio"\n${profile ? `profiles = ["${profile}"]\n` : ""}[auth]\ntype = "none"\n`,
      { mode: 0o600 },
    );
    const client = new Client({
      name: "lantern-discovery-check",
      version: "1",
    });
    try {
      await client.connect(
        new StdioClientTransport({
          command: join(toolsDir, server),
          env: {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            MCP_FACTORY_CONFIG: config,
          },
          stderr: "pipe",
        }),
        { timeout: 10_000 },
      );
      const { tools } = await client.listTools(undefined, { timeout: 10_000 });
      if (!tools.some((tool) => tool.name === required))
        throw new Error(`${server}: required tool missing: ${required}`);
      process.stdout.write(
        `${server}: ${tools.length} tools; required operation present; auth disabled; 0 provider calls\n`,
      );
    } finally {
      await client.close();
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
