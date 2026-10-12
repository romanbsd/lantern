import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClientError } from "eve/client";
import type * as EveClient from "eve/client";
import {
  assertFixtureAuthorization,
  assertRestartEvidence,
  finalizeDrill,
  signalFixtureGroup,
} from "../eve-restart-drill.mjs";

const createSession = vi.hoisted(() => vi.fn());
vi.mock("eve/client", async (importOriginal) => ({
  ...(await importOriginal<typeof EveClient>()),
  Client: class {
    sessions = { create: createSession };
  },
}));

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
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

describe("owned process cleanup preserves failure evidence", () => {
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
