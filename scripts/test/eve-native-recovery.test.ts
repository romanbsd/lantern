import { describe, expect, it, vi } from "vitest";
import {
  assertSupervisorReplacement,
  splitFixtureEnvironment,
} from "../eve-runwisp-controller.mjs";
import {
  assertCanonicalRecovery,
  runNativeRecoveryDrill,
  finishNativeRecovery,
  recordNativeFailure,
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

describe("native caller and database cleanup", () => {
  it("uses the caller's component identity while retaining safe failure metadata", () => {
    const logger = { error: vi.fn() },
      error = new Error("private text");
    expect(
      recordNativeFailure(logger, error, {
        eventType: "eve.native_queue_worker.start_failed",
        message: "Worker startup failed",
      }),
    ).toBe(error);
    expect(logger.error).toHaveBeenCalledWith(
      {
        eventType: "eve.native_queue_worker.start_failed",
        actor: "fixture",
        errorCode: "Error",
      },
      "Worker startup failed",
    );
  });
  it.each([null, undefined, "untrusted text", 42, {}])(
    "records primitive thrown values without dereferencing or logging their content: %s",
    (error) => {
      const logger = { error: vi.fn() };
      expect(recordNativeFailure(logger, error)).toMatchObject({
        cause: error,
        message: "Native recovery threw a non-Error value",
      });
      expect(logger.error).toHaveBeenCalledWith(
        {
          eventType: "eve.native_recovery_drill.failed",
          actor: "fixture",
          errorCode: typeof error,
        },
        expect.any(String),
      );
    },
  );
  it("retains even an undefined thrown by a failed sink", () => {
    const body = new Error("proof failed");
    expect(
      recordNativeFailure(
        {
          error: vi.fn(() => {
            // eslint-disable-next-line @typescript-eslint/only-throw-error -- deliberate adversarial sink value
            throw undefined;
          }),
        },
        body,
      ),
    ).toMatchObject({ cause: body, errors: [body, undefined] });
  });
  it("preserves the body failure when its operational logger is unavailable", () => {
    const body = new Error("proof failed"),
      sink = new Error("sink failed");
    expect(
      recordNativeFailure(
        {
          error: vi.fn(() => {
            throw sink;
          }),
        },
        body,
      ),
    ).toMatchObject({ cause: body, errors: [body, sink] });
    expect(recordNativeFailure({ error: vi.fn() }, body)).toBe(body);
  });
  it("still closes the pool when recording a cleanup failure itself throws", async () => {
    const primary = new Error("proof failed"),
      caller = new Error("caller failed"),
      sink = new Error("sink failed");
    const sql = { end: vi.fn().mockResolvedValue(undefined) };
    const logger = {
      error: vi.fn(() => {
        throw sink;
      }),
    };
    await expect(
      finishNativeRecovery({
        firstAttempt: Promise.reject(caller),
        sql,
        logger,
        primaryError: primary,
      }),
    ).rejects.toMatchObject({
      cause: primary,
      errors: [primary, caller, sink],
    });
    expect(sql.end).toHaveBeenCalledOnce();
  });
  it("drains the caller before closing the pool", async () => {
    const order: string[] = [];
    const logger = { error: vi.fn() };
    const sql = {
      end: vi.fn(async () => {
        order.push("database");
      }),
    };
    await finishNativeRecovery({
      firstAttempt: Promise.resolve().then(() => {
        order.push("caller");
      }),
      sql,
      logger,
    });
    expect(order).toEqual(["caller", "database"]);
    expect(logger.error).not.toHaveBeenCalled();
  });
  it("preserves primary and cleanup errors while attempting both cleanup stages", async () => {
    const primary = new Error("proof failed"),
      caller = new Error("caller failed"),
      database = new Error("database failed");
    const logger = {
        error: vi.fn<(fields: { stage: string }, message: string) => void>(),
      },
      sql = { end: vi.fn().mockRejectedValue(database) };
    await expect(
      finishNativeRecovery({
        firstAttempt: Promise.reject(caller),
        sql,
        logger,
        primaryError: primary,
      }),
    ).rejects.toMatchObject({
      cause: primary,
      errors: [primary, caller, database],
    });
    expect(sql.end).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(logger.error.mock.calls.map(([fields]) => fields.stage)).toEqual([
      "caller",
      "database",
    ]);
  });
  it("fails cleanup without a primary error rather than swallowing a pool failure", async () => {
    const database = new Error("database failed"),
      logger = { error: vi.fn() };
    await expect(
      finishNativeRecovery({
        sql: { end: vi.fn().mockRejectedValue(database) },
        logger,
      }),
    ).rejects.toMatchObject({ cause: database, errors: [database] });
  });
});
