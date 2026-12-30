import {
  DaytonaBadRequestError,
  DaytonaConnectionError,
  DaytonaInternalServerError,
  DaytonaNotFoundError,
  DaytonaProcessExecutionTimeoutError,
  DaytonaTimeoutError,
} from "@daytona/sdk/v0";
import { CodingSandboxProviderError } from "@lantern/contracts";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  DaytonaCodingSandboxProvider,
  daytonaSdkVersion,
  daytonaCustomSdkVersion,
  type DaytonaClientLike,
} from "../src/daytona-coding-sandbox.js";

function fakeSandbox(overrides: Record<string, unknown> = {}) {
  return {
    id: "sb-1",
    state: "started",
    labels: { "lantern.job": "job-1", "code-toolbox-language": "python" },
    cpu: 2,
    memory: 4,
    disk: 10,
    public: false,
    networkBlockAll: false,
    networkAllowList: undefined as string | undefined,
    domainAllowList: "github.com",
    volumes: [],
    autoDeleteInterval: 0,
    autoDestroyAt: "2026-09-24T10:00:00Z",
    createdAt: "2026-09-24T09:00:00Z",
    refreshData: vi.fn(async () => {}),
    updateNetworkSettings: vi.fn(async () => {}),
    git: { clone: vi.fn(async () => {}) },
    process: {
      executeCommand: vi.fn(async () => ({ exitCode: 0, result: "ok" })),
    },
    fs: { downloadFile: vi.fn(async () => Buffer.from("patch")) },
    ...overrides,
  };
}

function fakeClient(sandbox = fakeSandbox()) {
  const client = {
    create: vi
      .fn<(params: Record<string, unknown>) => Promise<typeof sandbox>>()
      .mockResolvedValue(sandbox),
    get: vi.fn(async () => sandbox),
    list: vi.fn(async function* () {
      yield sandbox;
    }),
    stop: vi.fn(async () => {}),
    delete: vi.fn(async () => {}),
  };
  return { client, sandbox };
}

function provider(client: unknown, extra: Record<string, unknown> = {}) {
  return new DaytonaCodingSandboxProvider(
    { apiKey: "test-key", snapshot: "lantern-coding", ...extra },
    client as DaytonaClientLike,
  );
}

const spec = {
  labels: { "lantern.job": "job-1" },
  resources: { cpu: 2, memoryGiB: 4, diskGiB: 10 },
  ttlMinutes: 60,
  autoStopMinutes: 15,
  network: { mode: "domain_allowlist" as const, domains: ["github.com"] },
};

describe("DaytonaCodingSandboxProvider", () => {
  it("records the SDK dependency range declared in package.json", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { dependencies: Record<string, string> };
    expect(manifest.dependencies["@daytona/sdk"]).toBe(daytonaSdkVersion);
    expect(manifest.dependencies["@daytona/sdk-custom"]).toBe(
      `npm:@daytona/sdk@${daytonaCustomSdkVersion}`,
    );
  });

  it("refuses to construct without a key or with an ambiguous base", () => {
    expect(
      () => new DaytonaCodingSandboxProvider({ apiKey: "", snapshot: "s" }),
    ).toThrow(CodingSandboxProviderError);
    expect(
      () =>
        new DaytonaCodingSandboxProvider({
          apiKey: "k",
          snapshot: "s",
          image: "i",
        }),
    ).toThrow(/exactly one/);
    expect(() => new DaytonaCodingSandboxProvider({ apiKey: "k" })).toThrow(
      /exactly one/,
    );
  });

  it("refuses an unexpected Cloud endpoint override before creating the SDK", () => {
    vi.stubEnv("DAYTONA_V0_API_URL", "https://unconfigured.invalid/api");
    try {
      expect(
        () =>
          new DaytonaCodingSandboxProvider({
            snapshot: "lantern-coding",
            apiKey: "fixture-key",
          }),
      ).toThrow(/LANTERN_DAYTONA_API_URL/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("selects the configured target on each create", async () => {
    const { client } = fakeClient();
    await provider(client, { target: "eu" }).create(spec);
    expect(client.create).toHaveBeenCalledWith(
      expect.objectContaining({ target: "eu" }),
    );
  });

  it("creates an ephemeral, private sandbox without env, volumes or secrets", async () => {
    const { client } = fakeClient();
    const observed = await provider(client).create(spec);

    const params = client.create.mock.calls[0]![0] as Record<string, unknown>;
    expect(params).toMatchObject({
      snapshot: "lantern-coding",
      labels: spec.labels,
      ephemeral: true,
      autoDeleteInterval: 0,
      autoStopInterval: 15,
      ttlMinutes: 60,
      envVars: {},
      public: false,
      volumes: [],
      networkBlockAll: false,
      domainAllowList: "github.com",
    });
    expect(params).not.toHaveProperty("secrets");
    expect(params).not.toHaveProperty("networkAllowList");
    expect(params).not.toHaveProperty("resources");
    expect(observed).toMatchObject({
      sandboxId: "sb-1",
      memoryGiB: 4,
      domainAllowList: ["github.com"],
      cidrAllowList: [],
      volumeCount: 0,
    });
  });

  it("passes resources only for image-based sandboxes", async () => {
    const { client } = fakeClient();
    await provider(client, {
      snapshot: undefined,
      image: "node:22-bookworm",
    }).create({ ...spec, network: { mode: "blocked" } });
    expect(client.create.mock.calls[0]![0]).toMatchObject({
      image: "node:22-bookworm",
      resources: { cpu: 2, memory: 4, disk: 10 },
      networkBlockAll: true,
    });
    expect(client.create.mock.calls[0]![0]).not.toHaveProperty(
      "domainAllowList",
    );
  });

  it.each([
    [new DaytonaTimeoutError("t"), "ambiguous"],
    [new DaytonaConnectionError("c"), "ambiguous"],
    [new DaytonaInternalServerError("s", 500), "ambiguous"],
    [new Error("sdk bug"), "ambiguous"],
    [new DaytonaBadRequestError("b", 400), "rejected"],
    [new DaytonaNotFoundError("n", 404), "not_found"],
  ])("maps %s on create to %s", async (error, outcome) => {
    const { client } = fakeClient();
    client.create.mockRejectedValueOnce(error);
    const failure = await provider(client)
      .create(spec)
      .catch((caught: unknown) => caught);
    expect(failure).toBeInstanceOf(CodingSandboxProviderError);
    expect((failure as CodingSandboxProviderError).outcome).toBe(outcome);
    expect((failure as Error).message).not.toContain("test-key");
  });

  it("refreshes list results before reporting their network state", async () => {
    const { client, sandbox } = fakeClient();
    const found = await provider(client).findByLabels({ "lantern.job": "j" });
    expect(client.list).toHaveBeenCalledWith({
      labels: { "lantern.job": "j" },
    });
    expect(sandbox.refreshData).toHaveBeenCalled();
    expect(found).toHaveLength(1);
  });

  it("bounds command output and reports daemon timeouts as timed out", async () => {
    const { client, sandbox } = fakeClient();
    sandbox.process.executeCommand.mockResolvedValueOnce({
      exitCode: 1,
      result: "x".repeat(50),
    });
    const bounded = await provider(client).executeCommand("sb-1", {
      command: "npm test",
      cwd: "/workspace/repo",
      timeoutSeconds: 30,
      maxOutputBytes: 10,
      env: { CI: "true" },
    });
    expect(sandbox.process.executeCommand).toHaveBeenCalledWith(
      "npm test",
      "/workspace/repo",
      { CI: "true" },
      30,
    );
    expect(bounded).toEqual({
      exitCode: 1,
      output: "x".repeat(10),
      outputBytes: 50,
      outputTruncated: true,
      timedOut: false,
    });

    sandbox.process.executeCommand.mockRejectedValueOnce(
      new DaytonaProcessExecutionTimeoutError("timed out"),
    );
    const timedOut = await provider(client).executeCommand("sb-1", {
      command: "sleep 99",
      cwd: "/workspace/repo",
      timeoutSeconds: 1,
      maxOutputBytes: 10,
      env: {},
    });
    expect(timedOut).toMatchObject({ timedOut: true, exitCode: null });

    sandbox.process.executeCommand.mockRejectedValueOnce(
      new DaytonaConnectionError("reset"),
    );
    await expect(
      provider(client).executeCommand("sb-1", {
        command: "npm test",
        cwd: "/workspace/repo",
        timeoutSeconds: 1,
        maxOutputBytes: 10,
        env: {},
      }),
    ).rejects.toMatchObject({ outcome: "ambiguous" });
  });

  it("rejects oversized file reads", async () => {
    const { client } = fakeClient();
    await expect(
      provider(client).readFile("sb-1", "/tmp/changes.patch", 2),
    ).rejects.toMatchObject({ code: "file_too_large", outcome: "rejected" });
    await expect(
      provider(client).readFile("sb-1", "/tmp/changes.patch", 100),
    ).resolves.toEqual(new Uint8Array(Buffer.from("patch")));
  });

  it("treats a missing sandbox as already deleted and waits on delete", async () => {
    const { client, sandbox } = fakeClient();
    await provider(client).delete("sb-1");
    expect(client.delete).toHaveBeenCalledWith(sandbox, 120, true);

    client.get.mockRejectedValueOnce(new DaytonaNotFoundError("gone", 404));
    await expect(provider(client).delete("sb-1")).resolves.toBeUndefined();
    client.get.mockRejectedValueOnce(new DaytonaNotFoundError("gone", 404));
    await expect(provider(client).get("sb-1")).resolves.toBeNull();

    client.delete.mockRejectedValueOnce(new DaytonaTimeoutError("slow"));
    await expect(provider(client).delete("sb-1")).rejects.toMatchObject({
      outcome: "ambiguous",
    });
  });

  it("sends clone credentials only through the SDK call", async () => {
    const { client, sandbox } = fakeClient();
    await provider(client).cloneRepository("sb-1", {
      url: "https://github.com/acme/app.git",
      path: "/workspace/repo",
      branch: "main",
      commitSha: "a".repeat(40),
      credentials: { username: "x-access-token", password: "ghs_short" },
    });
    expect(sandbox.git.clone).toHaveBeenCalledWith(
      "https://github.com/acme/app.git",
      "/workspace/repo",
      "main",
      "a".repeat(40),
      "x-access-token",
      "ghs_short",
    );
  });
});
