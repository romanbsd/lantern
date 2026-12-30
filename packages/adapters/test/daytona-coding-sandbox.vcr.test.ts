import nock from "nock";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DaytonaCodingSandboxProvider } from "../src/daytona-coding-sandbox.js";
import {
  daytonaVcrApiKeyPlaceholder,
  daytonaVcrConfig,
  daytonaVcrProvenance,
  withDaytonaVcr,
} from "./support/daytona-vcr.js";

const labels = { "lantern.job": "vcr-job", "lantern.application": "vcr-app" };

describe("Daytona recorded contract", { concurrent: false }, () => {
  it("replays create, bounded execute, network block, delete and absence", async () => {
    const provider = new DaytonaCodingSandboxProvider(daytonaVcrConfig());
    const outcome = await withDaytonaVcr(async () => {
      const created = await provider.create({
        labels,
        resources: { cpu: 1, memoryGiB: 1, diskGiB: 3 },
        ttlMinutes: 30,
        autoStopMinutes: 15,
        network: { mode: "domain_allowlist", domains: ["github.com"] },
      });
      const executed = await provider.executeCommand(created.sandboxId, {
        command: "echo lantern-vcr",
        cwd: "/home/daytona",
        timeoutSeconds: 30,
        maxOutputBytes: 1024,
        env: { CI: "true" },
      });
      const blocked = await provider.configureNetwork(created.sandboxId, {
        mode: "blocked",
      });
      await provider.delete(created.sandboxId);
      const afterDelete = await provider.get(created.sandboxId);
      return { created, executed, blocked, afterDelete };
    });

    expect(outcome.created.labels).toMatchObject(labels);
    expect(outcome.created).toMatchObject({
      public: false,
      volumeCount: 0,
      networkBlockAll: false,
      domainAllowList: ["github.com"],
      cidrAllowList: [],
    });
    expect(outcome.created.autoDestroyAt).not.toBeNull();
    expect(outcome.executed).toMatchObject({
      exitCode: 0,
      timedOut: false,
      outputTruncated: false,
    });
    expect(outcome.executed.output.trim()).toBe("lantern-vcr");
    expect(outcome.blocked.networkBlockAll).toBe(true);
    expect(outcome.afterDelete).toBeNull();
  }, 120_000);

  it("keeps a custom endpoint and its credential isolated even on failure", async () => {
    const endpoint = "https://sandbox.example.invalid";
    nock.disableNetConnect();
    const cloud = nock("https://app.daytona.io").get(/.*/).reply(500);
    const custom = nock(endpoint)
      .matchHeader("authorization", `Bearer ${daytonaVcrApiKeyPlaceholder}`)
      .get("/lantern/api/sandbox/missing")
      .reply(404, { message: "Sandbox not found" });
    try {
      const provider = new DaytonaCodingSandboxProvider({
        apiKey: daytonaVcrApiKeyPlaceholder,
        apiUrl: `${endpoint}/lantern/api`,
        snapshot: "offline",
      });
      await expect(provider.get("missing")).resolves.toBeNull();
      custom.done();
      expect(cloud.isDone()).toBe(false);
    } finally {
      nock.cleanAll();
      nock.enableNetConnect();
    }
  });

  it("stores no credentials and records honest provenance", () => {
    const serialized = readFileSync(
      new URL("./recordings/daytona-sandbox-lifecycle.json", import.meta.url),
      "utf8",
    );
    expect(serialized).not.toMatch(/authorization|bearer\s/i);
    expect(serialized).not.toContain(daytonaVcrApiKeyPlaceholder);
    const provenance = daytonaVcrProvenance();
    // The fixture records the SDK that created it; replay above checks that
    // its HTTP exchange still works with the current SDK.
    expect(provenance.sdkVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(["synthetic", "recorded"]).toContain(provenance.source);
  });
});
