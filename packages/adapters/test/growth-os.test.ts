import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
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
