import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClientError } from "eve/client";
import { EventEmitter } from "node:events";
import type * as EveClient from "eve/client";
import {
  assertFixtureAuthorization,
  assertRestartEvidence,
  finalizeDrill,
  signalFixtureGroup,
  runRestartDrill,
  stopFixtureHost,
  requireSessionExecution,
} from "../eve-restart-drill.mjs";

const createSession = vi.hoisted(() => vi.fn());
vi.mock("eve/client", async (importOriginal) => ({
  ...(await importOriginal<typeof EveClient>()),
  Client: class {
    sessions = { create: createSession };
  },
}));

describe("canonical session hook refusal", () => {
  it.each([null, undefined, {}, { sessionId: "" }, { sessionId: 42 }])(
    "refuses missing canonical identity before a fresh SDK creation can be selected: %s",
    (execution) => {
      expect(() => {
        requireSessionExecution(execution);
      }).toThrow("Session hook omitted");
    },
  );
  it("preserves the bound session and original drain promise", () => {
    const execution = {
      sessionId: "bound-session",
      initialDrain: Promise.resolve("completed"),
    };
    expect(requireSessionExecution(execution)).toBe(execution);
  });
});

describe("compiled fixture authorization proof", () => {
  it("requires both anonymous and wrong-password attempts to be refused", async () => {
    createSession
      .mockReset()
      .mockRejectedValue(new ClientError(401, "refused"));
    await assertFixtureAuthorization("http://127.0.0.1:12345", {
      username: "fixture",
      password: "disposable",
    });
    expect(createSession).toHaveBeenCalledTimes(2);
  });
  it("fails when an unauthorized session is admitted", async () => {
    createSession.mockReset().mockResolvedValue({});
    await expect(
      assertFixtureAuthorization("http://127.0.0.1:12345", {
        username: "fixture",
        password: "disposable",
      }),
    ).rejects.toThrow("accepted missing or incorrect credentials");
  });
  it("does not mistake an unavailable server for a refusal", async () => {
    const failure = new Error("unavailable");
    createSession.mockReset().mockRejectedValue(failure);
    await expect(
      assertFixtureAuthorization("http://127.0.0.1:12345", {
        username: "fixture",
        password: "disposable",
      }),
    ).rejects.toBe(failure);
  });
  it("also fails when anonymous access is refused but a wrong password is accepted", async () => {
    createSession
      .mockReset()
      .mockRejectedValueOnce(new ClientError(401, "refused"))
      .mockResolvedValueOnce({});
    await expect(
      assertFixtureAuthorization("http://127.0.0.1:12345", {
        username: "fixture",
        password: "disposable",
      }),
    ).rejects.toThrow("accepted missing or incorrect credentials");
    expect(createSession).toHaveBeenCalledTimes(2);
  });
  it("does not accept an unrelated error with a forged status field", async () => {
    const failure = Object.assign(new Error("not an HTTP refusal"), {
      status: 401,
    });
    createSession.mockReset().mockRejectedValue(failure);
    await expect(
      assertFixtureAuthorization("http://127.0.0.1:12345", {
        username: "fixture",
        password: "disposable",
      }),
    ).rejects.toBe(failure);
  });
});

const directories: string[] = [];

it("preserves independently collected aggregate effects during finalization", async () => {
  const directory = await mkdtemp(
    join(tmpdir(), "lantern-restart-finalize-test-"),
  );
  directories.push(directory);
  const report = { status: "passed", effectCount: 2 };
  await finalizeDrill({
    directory,
    report,
    collectEffects: false,
    stopHost: async () => undefined,
    closeLog: async () => undefined,
    emit: vi.fn(),
  });
  expect(
    JSON.parse(await readFile(join(directory, "report.json"), "utf8")),
  ).toMatchObject({ status: "passed", effectCount: 2 });
});
afterEach(() => vi.unstubAllEnvs());
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

describe("persistent-world database refusal", () => {
  it.each([
    undefined,
    "not-a-url",
    "https://example.test/test",
    "postgres://fixture:fixture@127.0.0.1/lantern_production",
  ])(
    "rejects missing or non-disposable database configuration before starting: %s",
    async (value) => {
      createSession.mockClear();
      vi.stubEnv("DATABASE_URL", value);
      await expect(runRestartDrill("control", "postgres")).rejects.toThrow(
        /DATABASE_URL/,
      );
      expect(createSession).not.toHaveBeenCalled();
    },
  );
});

describe("owned process cleanup preserves failure evidence", () => {
  it("reports absent, exited and vanished hosts explicitly", async () => {
    expect(await stopFixtureHost(undefined)).toBe("missing");
    expect(
      await stopFixtureHost({ pid: 123, exitCode: 0, signalCode: null }),
    ).toBe("already-exited");
    const child = Object.assign(new EventEmitter(), {
      pid: 123,
      exitCode: null,
      signalCode: null,
    });
    expect(await stopFixtureHost(child, 100, () => false)).toBe("missing");
  });
  it("clears its grace timer after a successful stop", async () => {
    vi.useFakeTimers();
    try {
      const child = Object.assign(new EventEmitter(), {
        pid: 123,
        exitCode: null as number | null,
        signalCode: null,
      });
      const signal = vi.fn(() => {
        child.exitCode = 0;
        child.emit("exit");
        return true;
      });
      expect(await stopFixtureHost(child, 15_000, signal)).toBe("terminated");
      expect(vi.getTimerCount()).toBe(0);
      expect(signal).toHaveBeenCalledExactlyOnceWith(123, "SIGTERM");
    } finally {
      vi.useRealTimers();
    }
  });
  it("reports escalation as forced rather than a graceful drain", async () => {
    vi.useFakeTimers();
    try {
      const child = Object.assign(new EventEmitter(), {
        pid: 123,
        exitCode: null as number | null,
        signalCode: null,
      });
      const signal = vi.fn((_pid: number, kind: string) => {
        if (kind === "SIGKILL") {
          child.exitCode = 137;
          child.emit("exit");
        }
        return true;
      });
      const stopped = stopFixtureHost(child, 100, signal);
      await vi.advanceTimersByTimeAsync(100);
      expect(await stopped).toBe("forced");
      expect(signal.mock.calls.map((call) => call[1])).toEqual([
        "SIGTERM",
        "SIGKILL",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
  it("does not certify success when runtime shutdown logged a failure", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "lantern-restart-finalize-test-"),
    );
    directories.push(directory);
    await writeFile(
      join(directory, "host.log"),
      "eve: workflow shutdown failed (Error)",
    );
    const emit = vi.fn();
    await expect(
      finalizeDrill({
        directory,
        report: { status: "passed", worldMode: "postgres" },
        stopHost: vi.fn(),
        closeLog: vi.fn(),
        emit,
      }),
    ).rejects.toThrow("drain cleanly");
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", level: "error" }),
    );
  });
  it("emits a failed fallback, not success, when the report cannot be persisted", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "lantern-restart-finalize-test-"),
    );
    directories.push(directory);
    await mkdir(join(directory, "report.json"));
    const emit = vi.fn();
    await expect(
      finalizeDrill({
        directory,
        report: { status: "passed" },
        stopHost: vi.fn(),
        closeLog: vi.fn(),
        emit,
      }),
    ).rejects.toThrow();
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        error: "Finalization failed: persist_report",
        level: "error",
      }),
    );
  });
  it("tolerates an already absent process group, but propagates permission faults", () => {
    const gone = vi.fn(() => {
      throw Object.assign(new Error("gone"), { code: "ESRCH" });
    });
    expect(signalFixtureGroup(1234, "SIGTERM", gone)).toBe(false);
    expect(gone).toHaveBeenCalledWith(-1234, "SIGTERM");
    const denied = Object.assign(new Error("denied"), { code: "EPERM" });
    expect(() =>
      signalFixtureGroup(1234, "SIGKILL", () => {
        throw denied;
      }),
    ).toThrow(denied);
  });
  it.each([true, false])(
    "persists cleanup faults without masking an existing error: %s",
    async (existingFailure) => {
      const directory = await mkdtemp(
        join(tmpdir(), "lantern-restart-finalize-test-"),
      );
      directories.push(directory);
      const report = {
        status: existingFailure ? "failed" : "passed",
        ...(existingFailure ? { error: "original timeout" } : {}),
      };
      const fault = Object.assign(new Error("stop denied"), { code: "EPERM" });
      const closeLog = vi.fn();
      const emit = vi.fn();
      const result = finalizeDrill({
        directory,
        report,
        stopHost: () => {
          throw fault;
        },
        closeLog,
        emit,
      });
      if (existingFailure) await expect(result).resolves.toBeUndefined();
      else await expect(result).rejects.toBe(fault);
      expect(closeLog).toHaveBeenCalledOnce();
      expect(emit).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "failed",
          effectCount: 0,
          cleanupFailures: [{ stage: "stop_host", code: "EPERM" }],
        }),
      );
      const persisted = await readFile(join(directory, "report.json"), "utf8");
      expect(persisted).toContain('"status": "failed"');
      if (existingFailure) expect(persisted).toContain("original timeout");
    },
  );
});

describe("restart proof does not manufacture acceptance", () => {
  const valid = {
    applicationId: "fixture-app",
    sessionId: "original-session",
    effects: [{ applicationId: "fixture-app", sessionId: "original-session" }],
    events: [
      {
        type: "message.completed",
        data: { message: "Lantern restart fixture completed" },
      },
      { type: "session.completed" },
    ],
  };
  it("accepts exactly one original-session effect and completion", () => {
    expect(() => assertRestartEvidence(valid)).not.toThrow();
  });
  it("accepts a completed message with a session ready for its next turn", () => {
    expect(() =>
      assertRestartEvidence({
        ...valid,
        events: [valid.events[0], { type: "session.waiting" }],
      }),
    ).not.toThrow();
  });
  it.each([
    { effects: [] },
    { applicationId: "" },
    {
      effects: [
        { applicationId: "another-app", sessionId: "original-session" },
      ],
    },
    { effects: [...valid.effects, ...valid.effects] },
    { effects: [{ sessionId: "another-session" }] },
    { sessionId: "" },
    { events: [{ type: "session.waiting" }] },
    { events: [{ type: "session.completed" }] },
    {
      events: [
        { type: "message.completed", data: { message: "different output" } },
        { type: "session.completed" },
      ],
    },
    { events: [{ type: "session.completed" }, { type: "session.failed" }] },
  ])("refuses missing, repeated, foreign or incomplete proof %#", (change) => {
    expect(() => assertRestartEvidence({ ...valid, ...change })).toThrow();
  });
});
