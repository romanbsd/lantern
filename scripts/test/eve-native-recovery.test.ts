import { describe, expect, it } from "vitest";
import {
  assertSupervisorReplacement,
  splitFixtureEnvironment,
} from "../eve-runwisp-controller.mjs";
import {
  assertCanonicalRecovery,
  runNativeRecoveryDrill,
} from "../eve-native-recovery-drill.mjs";

describe("native fixture control boundaries", () => {
  it("keeps credentials in the private secret file, never the ordinary env file", () => {
    const { plain, secrets } = splitFixtureEnvironment({
      PATH: "/usr/bin",
      PORT: "20200",
      DATABASE_URL: "postgres://fixture:private@localhost/test",
      LANTERN_PASSWORD: "private-password",
      OPENAI_API_KEY: "private-key",
      TOKEN: "private-token",
      AWS_ACCESS_KEY_ID: "private-access-id",
      PROVIDER_CREDENTIAL: "private-credential",
    });
    expect(plain).toContain('PORT="20200"');
    expect(plain).not.toContain("private");
    expect(secrets).toContain("DATABASE_URL=");
    expect(secrets).toContain("OPENAI_API_KEY=");
    expect(secrets).not.toContain("PATH=");
  });
  it.each([
    { "bad-key": "value" },
    { PORT: "20200\nINJECTED=1" },
    { PORT: 20200 },
  ])("rejects malformed environment before generation", (env) => {
    expect(() => splitFixtureEnvironment(env)).toThrow(
      "Invalid fixture environment",
    );
  });
  const first = { id: "original", status: "running" },
    replacement = { id: "replacement", status: "running" };
  const stopped = { id: "original", endReason: "stopped", exitCode: 143 };
  it("requires a distinct running process and independently graceful original stop", () => {
    expect(() =>
      assertSupervisorReplacement(first, replacement, stopped),
    ).not.toThrow();
    for (const bad of [
      { ...replacement, id: "original" },
      { ...replacement, status: "failed" },
      null,
    ])
      expect(() => assertSupervisorReplacement(first, bad, stopped)).toThrow(
        "evidence incomplete",
      );
    for (const bad of [
      { ...stopped, id: "other" },
      { ...stopped, exitCode: null },
      { ...stopped, exitCode: -1 },
      { ...stopped, exitCode: 0 },
      { ...stopped, endReason: "crashed" },
    ])
      expect(() =>
        assertSupervisorReplacement(first, replacement, bad),
      ).toThrow("evidence incomplete");
  });
  it("refuses a non-Linux host without opening a database", async () => {
    if (process.platform === "linux") return;
    await expect(runNativeRecoveryDrill()).rejects.toThrow("disposable Ubuntu");
  });
});

describe("canonical recovery evidence", () => {
  function proof() {
    return {
      run: {
        id: "run",
        applicationId: "application",
        status: "completed",
        output: {
          output: "Lantern restart fixture completed",
          sessionId: "session",
        },
      },
      binding: {
        sessionId: "session",
        applicationId: "application",
        runId: "run",
        status: "completed",
        output: "Lantern restart fixture completed",
        usage: { costMicros: 1250 },
      },
      reservations: [
        { status: "settled", agent_run_id: "run", actual_cost_micros: "1250" },
      ],
      results: [{ payload: { output: "Lantern restart fixture completed" } }],
      audits: [
        {
          event_type: "run.completed",
          application_id: "application",
          run_id: "run",
        },
      ],
      sessionId: "session",
    };
  }
  it("requires durable output, settlement, one result and scoped audit together", () => {
    expect(() => assertCanonicalRecovery(proof())).not.toThrow();
    for (const field of ["reservations", "results", "audits"])
      expect(() =>
        assertCanonicalRecovery({ ...proof(), [field]: [] }),
      ).toThrow("evidence incomplete");
    const duplicate = proof();
    duplicate.reservations.push(duplicate.reservations[0]!);
    expect(() => assertCanonicalRecovery(duplicate)).toThrow(
      "evidence incomplete",
    );
    const foreign = proof();
    foreign.binding.applicationId = "foreign";
    expect(() => assertCanonicalRecovery(foreign)).toThrow(
      "evidence incomplete",
    );
    const unsettled = proof();
    unsettled.reservations[0]!.status = "reserved";
    expect(() => assertCanonicalRecovery(unsettled)).toThrow(
      "evidence incomplete",
    );
  });
});
