import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createLogger } from "@lantern/observability";
import { GrowthOsClient, GrowthOsProcessError } from "../src/index.js";

const fixture = fileURLToPath(
  new URL("./fixtures/growth-os-fixture.mjs", import.meta.url),
);

describe("GrowthOsClient", () => {
  it("runs only allowlisted read commands without a shell", async () => {
    const client = new GrowthOsClient({
      pythonExecutable: process.execPath,
      cliModule: fixture,
      environment: {},
    });
    await expect(
      client.call("ga4", "overview", { days: 28 }),
    ).resolves.toMatchObject({
      adapter: "ga4",
      command: "overview",
      rest: ["--days", "28"],
    });
  });

  it("rejects commands and arguments outside the read-only allowlist", async () => {
    const client = new GrowthOsClient({
      pythonExecutable: process.execPath,
      cliModule: fixture,
      environment: {},
    });
    await expect(client.call("ga4", "delete_property")).rejects.toThrow(
      /not allowlisted/,
    );
    await expect(
      client.call("pagespeed", "audit", { key: "must-not-be-on-command-line" }),
    ).rejects.toThrow(/argument is not allowlisted/);
  });

  it("rejects non-scalar argument values at runtime", async () => {
    const client = new GrowthOsClient({
      pythonExecutable: process.execPath,
      cliModule: fixture,
      environment: {},
    });
    await expect(
      client.call("ga4", "overview", { days: { nested: 28 } } as never),
    ).rejects.toThrow(/must be a scalar/);
    await expect(
      client.call("gsc", "query", {
        dimensions: [["date", "query"]],
      } as never),
    ).rejects.toThrow(/array of scalar values/);
  });

  it("does not inherit unrelated process secrets", async () => {
    const previous = process.env.SHOULD_NOT_LEAK;
    process.env.SHOULD_NOT_LEAK = "secret";
    try {
      const client = new GrowthOsClient({
        pythonExecutable: process.execPath,
        cliModule: fixture,
        environment: {},
      });
      await expect(client.call("gsc", "top_queries")).resolves.toMatchObject({
        secretVisible: false,
      });
    } finally {
      if (previous === undefined) delete process.env.SHOULD_NOT_LEAK;
      else process.env.SHOULD_NOT_LEAK = previous;
    }
  });

  it("reports bounded process failures without treating stderr as data", async () => {
    const client = new GrowthOsClient({
      pythonExecutable: process.execPath,
      cliModule: fixture,
      environment: {},
    });
    const failure = client.call("ga4", "overview", {
      "property-id": "exit",
    });
    await expect(failure).rejects.toMatchObject({
      name: "GrowthOsProcessError",
      exitCode: 7,
    });
    await expect(failure).rejects.toThrow(/fixture failure/);
  });

  it("logs non-zero exits after redacting injected environment secrets", async () => {
    const capture = captureLogger();
    const client = new GrowthOsClient({
      pythonExecutable: process.execPath,
      cliModule: fixture,
      environment: { GROWTH_OS_API_KEY: "super-secret-token" },
      logger: capture.logger,
    });

    await expect(
      client.call("ga4", "overview", { "property-id": "exit" }),
    ).rejects.toMatchObject({
      name: "GrowthOsProcessError",
      exitCode: 7,
    });

    const failure = parsedLogEvents(capture.lines).find(
      (event) => event.eventType === "adapter.growth_os.process_failed",
    );
    expect(failure).toMatchObject({
      level: "error",
      adapter: "ga4",
      command: "overview",
      exitCode: 7,
      stderr: "fixture failure [REDACTED]",
      msg: "Growth OS process failed",
    });
    expect(JSON.stringify(failure)).not.toContain("super-secret-token");
  });

  it("rejects invalid JSON and provider-declared errors", async () => {
    const client = new GrowthOsClient({
      pythonExecutable: process.execPath,
      cliModule: fixture,
      environment: {},
    });
    await expect(
      client.call("ga4", "overview", { "property-id": "invalid-json" }),
    ).rejects.toBeInstanceOf(GrowthOsProcessError);
    await expect(
      client.call("ga4", "overview", { "property-id": "provider-error" }),
    ).rejects.toThrow(/upstream denied access/);
  });

  it("kills processes that exceed time or output bounds", async () => {
    const outputBounded = new GrowthOsClient({
      pythonExecutable: process.execPath,
      cliModule: fixture,
      environment: {},
      maxOutputBytes: 100,
    });
    await expect(
      outputBounded.call("ga4", "overview", { "property-id": "oversized" }),
    ).rejects.toThrow(/output exceeded/);

    const timeBounded = new GrowthOsClient({
      pythonExecutable: process.execPath,
      cliModule: fixture,
      environment: {},
      timeoutMs: 20,
    });
    await expect(
      timeBounded.call("ga4", "overview", { "property-id": "timeout" }),
    ).rejects.toThrow(/timed out/);
  });
});

function captureLogger() {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: unknown, _encoding, callback) {
      if (!Buffer.isBuffer(chunk) && typeof chunk !== "string") {
        throw new Error("Unexpected logger output type");
      }
      lines.push(Buffer.isBuffer(chunk) ? chunk.toString() : chunk);
      callback();
    },
  });
  return {
    lines,
    logger: createLogger({
      service: "test-growth-os",
      environment: "test",
      level: "trace",
      destination,
    }),
  };
}

function parsedLogEvents(lines: readonly string[]): Record<string, unknown>[] {
  return lines.flatMap((line) =>
    line
      .split("\n")
      .filter(Boolean)
      .map((entry) => JSON.parse(entry) as Record<string, unknown>),
  );
}
