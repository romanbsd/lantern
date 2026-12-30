import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type FirepandaSearchError,
  searchWithFirepanda,
} from "../src/firepanda.js";

const successfulPayload = {
  success: true,
  data: {
    web: [
      {
        title: "Mushroom cultivation journal",
        url: "https://permies.com/t/255615/Show-fungus",
        description: "A discussion about mushroom cultivation.",
      },
    ],
  },
};

async function fixture(
  payload: unknown,
  options: {
    delayMs?: number;
    toolError?: boolean;
    pendingInitialize?: boolean;
    structuredContentOnly?: boolean;
  } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), "lantern-firepanda-test-"));
  const command = join(directory, "firepanda-fixture");
  const capture = join(directory, "capture.json");
  const pid = join(directory, "pid");
  const initializing = join(directory, "initializing");
  const source = `#!${process.execPath}
const fs = require("node:fs");
const readline = require("node:readline");
    fs.writeFileSync(${JSON.stringify(pid)}, String(process.pid));
const payload = ${JSON.stringify(payload)};
const delayMs = ${String(options.delayMs ?? 0)};
const toolError = ${String(options.toolError ?? false)};
const pendingInitialize = ${String(options.pendingInitialize ?? false)};
const structuredContentOnly = ${String(options.structuredContentOnly ?? false)};
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let request;
  try { request = JSON.parse(line); } catch { return; }
  if (!Object.hasOwn(request, "id")) return;
let result;
if (request.method === "initialize" && pendingInitialize) {
fs.writeFileSync(${JSON.stringify(initializing)}, "pending");
return;
}
  if (request.method === "initialize") result = {
    protocolVersion: "2025-03-26", capabilities: { tools: {} },
    serverInfo: { name: "fixture", version: "1" },
  };
  else if (request.method === "tools/list") result = { tools: [{
    name: "search", description: "search", inputSchema: { type: "object", properties: {} },
  }] };
  else if (request.method === "tools/call") {
    fs.writeFileSync(${JSON.stringify(capture)}, JSON.stringify({
      env: process.env, name: request.params.name, args: request.params.arguments,
    }));
result = structuredContentOnly
? { content: [], structuredContent: payload, isError: toolError }
: { content: [{ type: "text", text: JSON.stringify(payload) }], isError: toolError };
  }
  if (result) setTimeout(() => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\\n"), delayMs);
});
`;
  await writeFile(command, source, { mode: 0o700 });
  await chmod(command, 0o700);
  return { directory, command, capture, pid, initializing };
}

const search = (command: string, signal = new AbortController().signal) =>
  searchWithFirepanda({
    command,
    lightpandaCommand: "/usr/bin/true",
    query: 'site:permies.com "mushroom cultivation"',
    limit: 5,
    timeoutMs: 5_000,
    signal,
  });

describe("Firepanda bounded MCP search", () => {
  it("uses only the fixed search tool with bounded arguments and a sanitized environment", async () => {
    const server = await fixture(successfulPayload);
    const inherited = new Map(
      ["DATABASE_URL", "OPENAI_API_KEY", "FIREPANDA_SEARCH_DDG_URL"].map(
        (key) => [key, process.env[key]],
      ),
    );
    try {
      process.env.DATABASE_URL = "fixture-database-secret";
      process.env.OPENAI_API_KEY = "fixture-provider-secret";
      process.env.FIREPANDA_SEARCH_DDG_URL = "https://override.invalid/";
      await expect(search(server.command)).resolves.toEqual(
        successfulPayload.data.web,
      );
      const call = JSON.parse(await readFile(server.capture, "utf8")) as {
        env: Record<string, string>;
        name: string;
        args: Record<string, unknown>;
      };
      expect(call.name).toBe("search");
      expect(call.args).toEqual({
        query: 'site:permies.com "mushroom cultivation"',
        limit: 5,
        timeout: 5_000,
      });
      expect(call.env.PATH).toBe("/usr/bin:/bin");
      expect(call.env.HOME).toBe("/tmp");
      expect(call.env).not.toHaveProperty("DATABASE_URL");
      expect(call.env).not.toHaveProperty("OPENAI_API_KEY");
      expect(call.env).not.toHaveProperty("FIREPANDA_SEARCH_DDG_URL");
    } finally {
      for (const [key, value] of inherited)
        if (value === undefined) Reflect.deleteProperty(process.env, key);
        else process.env[key] = value;
      await rm(server.directory, { recursive: true, force: true });
    }
  });

  it("rejects malformed output and result counts above the requested limit", async () => {
    const malformed = await fixture({ success: false, data: { web: [] } });
    try {
      await expect(search(malformed.command)).rejects.toMatchObject({
        code: "invalid_response",
      });
    } finally {
      await rm(malformed.directory, { recursive: true, force: true });
    }
    const excessive = await fixture({
      success: true,
      data: {
        web: Array.from({ length: 6 }, () => successfulPayload.data.web[0]),
      },
    });
    try {
      await expect(search(excessive.command)).rejects.toMatchObject({
        code: "invalid_response",
      });
    } finally {
      await rm(excessive.directory, { recursive: true, force: true });
    }
  });

  it("reports an unavailable operator-configured executable without fallback", async () => {
    await expect(
      search(join(tmpdir(), "missing-firepanda-executable")),
    ).rejects.toMatchObject<Partial<FirepandaSearchError>>({
      code: "command_unavailable",
    });
  });
  it("rejects structuredContent-only responses when the pinned text contract is absent", async () => {
    const structuredOnly = await fixture(successfulPayload.data, {
      structuredContentOnly: true,
    });
    try {
      await expect(search(structuredOnly.command)).rejects.toMatchObject({
        code: "invalid_response",
      });
    } finally {
      await rm(structuredOnly.directory, { recursive: true, force: true });
    }
  });

  it("treats tool errors and oversized protocol messages as failures without exposing payload text", async () => {
    const toolError = await fixture(successfulPayload, { toolError: true });
    try {
      await expect(search(toolError.command)).rejects.toMatchObject({
        code: "tool_failed",
        message: "Firepanda search tool failed",
      });
    } finally {
      await rm(toolError.directory, { recursive: true, force: true });
    }
    const oversized = await fixture({
      success: true,
      data: { web: [] },
      untrusted: "x".repeat(300_000),
    });
    try {
      await expect(search(oversized.command)).rejects.toMatchObject({
        name: "FirepandaSearchError",
      });
    } finally {
      await rm(oversized.directory, { recursive: true, force: true });
    }
  });

  it("bounds tool execution time and terminates promptly on cancellation", async () => {
    const delayed = await fixture(successfulPayload, { delayMs: 1_500 });
    try {
      await expect(
        searchWithFirepanda({
          command: delayed.command,
          lightpandaCommand: "/usr/bin/true",
          query: "site:permies.com fungi",
          limit: 5,
          timeoutMs: 1_000,
          signal: new AbortController().signal,
        }),
      ).rejects.toMatchObject({ code: "timeout" });
    } finally {
      await rm(delayed.directory, { recursive: true, force: true });
    }
    const aborting = await fixture(successfulPayload, { delayMs: 1_500 });
    const controller = new AbortController();
    const running = search(aborting.command, controller.signal);
    setTimeout(() => controller.abort(), 20);
    try {
      await expect(running).rejects.toMatchObject({ code: "cancelled" });
    } finally {
      await rm(aborting.directory, { recursive: true, force: true });
    }
  });

  it("cancels a pending initialization handshake and closes the healthy stdio process", async () => {
    const pending = await fixture(successfulPayload, {
      pendingInitialize: true,
    });
    const controller = new AbortController();
    const running = search(pending.command, controller.signal);
    try {
      const startedAt = Date.now();
      let pidText: string | undefined;
      let handshakePending = false;
      while (Date.now() - startedAt < 1_000 && !handshakePending) {
        try {
          pidText = await readFile(pending.pid, "utf8");
          await readFile(pending.initializing, "utf8");
          handshakePending = true;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }
      expect(pidText).toBeDefined();
      expect(handshakePending).toBe(true);
      const abortedAt = Date.now();
      controller.abort();
      await expect(running).rejects.toMatchObject({ code: "cancelled" });
      expect(Date.now() - abortedAt).toBeLessThan(1_000);
      const pid = Number(pidText);
      let exited = false;
      for (let attempt = 0; attempt < 50; attempt += 1) {
        try {
          process.kill(pid, 0);
        } catch {
          exited = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(exited).toBe(true);
    } finally {
      await rm(pending.directory, { recursive: true, force: true });
    }
  });
});
