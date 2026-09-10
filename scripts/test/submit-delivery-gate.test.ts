import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const scriptPath = new URL("../submit-delivery-gate.mjs", import.meta.url)
  .pathname;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "delivery-gate-cli-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writeFixtures() {
  const policyPath = join(dir, "policy.json");
  const testsPath = join(dir, "tests.json");
  writeFileSync(
    policyPath,
    JSON.stringify({
      policyKey: "cli-smoke",
      revision: 1,
      maxReportAgeSeconds: 86_400,
      requiredSourceKinds: ["tests"],
      requireIndependentReview: false,
      minTestCount: 1,
      minLineCoverageBps: 0,
      minBranchCoverageBps: 0,
      maxNewFindingsBySeverity: {
        critical: 0,
        high: 0,
        medium: 0,
        low: 0,
        unknown: 0,
      },
      alwaysBlockSeverities: [],
      nonPassingSourceHandling: {
        skipped: "inconclusive",
        cancelled: "inconclusive",
        error: "inconclusive",
        unsupported: "inconclusive",
      },
      baselineEvidenceId: null,
      baselineContentSha256: null,
      allowedTools: [],
    }),
  );
  writeFileSync(
    testsPath,
    JSON.stringify({
      status: "passed",
      passed: 10,
      failed: 0,
      skipped: 0,
      errored: 0,
      durationMs: 1_000,
      suiteCount: 2,
    }),
  );
  return { policyPath, testsPath };
}

const now = new Date().toISOString();

function baseArgs(policyPath: string, testsPath: string): string[] {
  return [
    scriptPath,
    "--application-id",
    "11111111-1111-4111-8111-111111111111",
    "--policy",
    policyPath,
    "--tests",
    testsPath,
    "--request-id",
    "22222222-2222-4222-8222-222222222222",
    "--repo-url",
    "https://github.com/example/repo",
    "--commit-sha",
    "a".repeat(40),
    "--ref",
    "refs/heads/main",
    "--ci-provider",
    "github",
    "--ci-run-id",
    "123",
    "--ci-run-url",
    "https://github.com/example/repo/actions/runs/123",
    "--ci-workflow",
    "ci",
    "--ci-started-at",
    now,
    "--ci-completed-at",
    now,
    "--producer-id",
    "ci-bot",
  ];
}

describe("submit-delivery-gate CLI", () => {
  it("makes no network request in dry-run mode", async () => {
    const { policyPath, testsPath } = writeFixtures();
    const { stdout } = await execFileAsync("node", [
      ...baseArgs(policyPath, testsPath),
      "--dry-run",
    ]);
    const parsed = JSON.parse(stdout);
    expect(parsed).toMatchObject({
      dryRun: true,
      status: "passed",
      issues: [],
    });
  });

  it("sends the exact same normalized request body across repeated submissions", async () => {
    const { policyPath, testsPath } = writeFixtures();
    const bodies: string[] = [];
    const server: Server = createServer(
      (request: IncomingMessage, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          bodies.push(Buffer.concat(chunks).toString("utf8"));
          response.writeHead(201, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              evidenceId: "33333333-3333-4333-8333-333333333333",
              decision: { status: "passed" },
            }),
          );
        });
      },
    );
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const baseUrl = `http://127.0.0.1:${String(address.port)}`;

    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const { stdout } = await execFileAsync("node", [
          ...baseArgs(policyPath, testsPath),
          "--base-url",
          baseUrl,
          "--cookie",
          "session=test-cookie",
        ]);
        expect(JSON.parse(stdout)).toMatchObject({
          status: "passed",
          evidenceId: "33333333-3333-4333-8333-333333333333",
        });
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toBe(bodies[1]);
  });

  it("fails loudly rather than swallowing a non-success response", async () => {
    const { policyPath, testsPath } = writeFixtures();
    const server: Server = createServer((_request, response) => {
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "internal_error" }));
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const baseUrl = `http://127.0.0.1:${String(address.port)}`;

    try {
      await expect(
        execFileAsync("node", [
          ...baseArgs(policyPath, testsPath),
          "--base-url",
          baseUrl,
          "--cookie",
          "session=test-cookie",
        ]),
      ).rejects.toThrow(/Delivery gate submission failed: 500/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
