import type { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/client/stdio";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";

export type StdioMcpFactoryOptions = {
  command: string;
  args?: readonly string[];
  timeoutMs: number;
  baseUrl: string;
  profile: string;
  bearerToken: string;
  logger?: LanternLogger;
};

export async function withStdioMcpFactory<T>(
  options: StdioMcpFactoryOptions,
  execute: (client: Client) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "lantern-mcp-"));
  const configPath = join(directory, "config.toml");
  let client: Client | undefined;
  let outcome: { value: T } | { error: Error } | undefined;
  let cleanupFailure: Error | undefined;
  try {
    await writeFile(
      configPath,
      [
        `base_url = ${tomlString(options.baseUrl)}`,
        `transport = "stdio"`,
        `server_name = "lantern-worker"`,
        `profiles = [${tomlString(options.profile)}]`,
        `[auth]`,
        `type = "bearer"`,
        `env_var = "LANTERN_MCP_BEARER_TOKEN"`,
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    const env = {
      ...getDefaultEnvironment(),
      MCP_FACTORY_CONFIG: configPath,
      LANTERN_MCP_BEARER_TOKEN: options.bearerToken,
    };
    const transport = new StdioClientTransport({
      command: options.command,
      ...(options.args ? { args: [...options.args] } : {}),
      env,
      stderr: "pipe",
    });
    const stderrHash = createHash("sha256");
    let stderrByteLength = 0;
    transport.stderr?.on("data", (chunk: Buffer) => {
      stderrHash.update(chunk);
      stderrByteLength += chunk.byteLength;
    });
    transport.stderr?.on("end", () => {
      if (stderrByteLength > 0)
        options.logger?.debug(
          {
            eventType: "adapter.mcp_factory.stderr",
            byteLength: stderrByteLength,
            sha256: stderrHash.digest("hex"),
          },
          "MCP server stderr",
        );
    });
    client = new Client({ name: "lantern-worker", version: "1.0.0" });
    await client.connect(transport, {
      timeout: options.timeoutMs,
      maxTotalTimeout: options.timeoutMs,
    });
    outcome = { value: await execute(client) };
  } catch (error) {
    outcome = { error: toError(error) };
  } finally {
    if (client) {
      try {
        await client.close();
      } catch (error) {
        cleanupFailure = toError(error);
        options.logger?.error(
          {
            err: normalizeError(error),
            eventType: "adapter.mcp_factory.client_close_failed",
          },
          "MCP client close failed",
        );
      }
    }
    try {
      await rm(directory, { recursive: true, force: true });
    } catch (error) {
      cleanupFailure ??= toError(error);
      options.logger?.error(
        {
          err: normalizeError(error),
          eventType: "adapter.mcp_factory.cleanup_failed",
        },
        "MCP temporary configuration cleanup failed",
      );
    }
  }
  if ("error" in outcome) throw outcome.error;
  if (cleanupFailure) throw cleanupFailure;
  return outcome.value;
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error("MCP session failed");
}
