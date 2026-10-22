import {
  WorkspaceSpendingCheckSchema,
  WorkspaceSpendingControlInputSchema,
} from "@lantern/contracts";
import {
  assertWorkspaceSpendingAllowed,
  WorkspaceSpendingAdmissionError,
  lockWorkspaceSpending,
  evaluateWorkspaceSpending,
  readWorkspaceReservationExposure,
  attributeWorkspaceReservation,
  PostgresWorkspaceSpendingStore,
  type WorkspaceSpendingContext,
} from "../src/workspace-spending-store.js";
import { describe, expect, it } from "vitest";
import type { Sql } from "postgres";

const allowedCheck = {
  version: 1 as const,
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  applicationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  managed: true,
  period: "2026-10",
  controlRevision: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  monthlyLimitMicros: "1000",
  committedMicros: "1000",
  allowed: true,
  reason: "within_limit" as const,
};

describe("workspace spending contracts", () => {
  it("accepts canonical nonnegative bigint amounts and rejects overflow or noncanonical strings", () => {
    expect(
      WorkspaceSpendingCheckSchema.parse(allowedCheck).committedMicros,
    ).toBe("1000");
    expect(() =>
      WorkspaceSpendingCheckSchema.parse({
        ...allowedCheck,
        committedMicros: "01",
      }),
    ).toThrow();
    expect(() =>
      WorkspaceSpendingControlInputSchema.parse({
        companyId: allowedCheck.companyId,
        monthlyLimitMicros: "9223372036854775808",
        active: true,
        reason: "operator.update",
      }),
    ).toThrow();
  });

  it("keeps denial checks typed when callers assert admission", () => {
    const denied = WorkspaceSpendingCheckSchema.parse({
      ...allowedCheck,
      allowed: false,
      reason: "limit_exceeded",
    });
    expect(() => assertWorkspaceSpendingAllowed(denied)).toThrow(
      WorkspaceSpendingAdmissionError,
    );
    try {
      assertWorkspaceSpendingAllowed(denied);
    } catch (error) {
      expect(error).toBeInstanceOf(WorkspaceSpendingAdmissionError);
      expect((error as WorkspaceSpendingAdmissionError).check.reason).toBe(
        "limit_exceeded",
      );
    }
  });
});

const companyId = allowedCheck.companyId;
const applicationId = allowedCheck.applicationId;
const runId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const reservationId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const observedAt = new Date("2026-10-22T12:00:00Z");
const context: WorkspaceSpendingContext = {
  applicationId,
  companyId,
  owned: true,
  companyStatus: "active",
  period: "2026-09",
  observedAt: "2026-09-30T23:59:59Z",
  controlRevision: allowedCheck.controlRevision,
  monthlyLimitMicros: "100",
};

/** Exact ordered DB-boundary script; unexpected queries fail rather than return
 * empty data. Real PostgreSQL tests separately prove SQL/locking semantics. */
function scriptedSql(responses: readonly (readonly unknown[])[]) {
  const pending = [...responses];
  const calls: { query: string; values: unknown[] }[] = [];
  const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({
      query: strings.join("?").replace(/\s+/g, " ").trim(),
      values,
    });
    const response = pending.shift();
    if (!response) throw new Error("Unexpected SQL call");
    return Promise.resolve(response);
  };
  const sql = Object.assign(tag, {
    json: (value: unknown) => value,
    begin: async (callback: (tx: Sql) => Promise<unknown>) =>
      callback(sql as unknown as Sql),
  }) as unknown as Sql;
  return { sql, calls, remaining: () => pending.length };
}

describe("settled workspace attribution exposure", () => {
  it("uses the immutable reservation period and exact scope, not the current clock", async () => {
    const db = scriptedSql([
      [{ period: "2000-01" }],
      [{ committed_micros: "150" }],
    ]);
    await expect(
      readWorkspaceReservationExposure(db.sql, context, reservationId),
    ).resolves.toEqual({ period: "2000-01", committedMicros: "150" });
    expect(db.calls[0]?.values).toEqual([
      companyId,
      applicationId,
      reservationId,
    ]);
    expect(db.calls[1]?.values).toEqual([companyId, "2000-01"]);
    expect(db.remaining()).toBe(0);
  });

  it("does not fabricate exposure for missing or foreign attribution", async () => {
    const db = scriptedSql([[]]);
    await expect(
      readWorkspaceReservationExposure(db.sql, context, reservationId),
    ).resolves.toBeNull();
    expect(db.calls).toHaveLength(1);
  });
});

async function evaluate(
  patch: Partial<WorkspaceSpendingContext>,
  total: string,
  input: Parameters<typeof evaluateWorkspaceSpending>[2],
  reservation?: Record<string, unknown>,
) {
  const db = scriptedSql([
    [{ period: "2026-10", observed_at: observedAt }],
    [{ company_id: companyId }],
    [{ committed_micros: total }],
    ...(reservation ? [[reservation]] : []),
  ]);
  const check = await evaluateWorkspaceSpending(
    db.sql,
    { ...context, ...patch },
    input,
  );
  expect(db.remaining()).toBe(0);
  // Current database month, not the pre-lock or caller timestamp, scopes totals.
  expect(db.calls[2]?.values).toEqual([companyId, "2026-10"]);
  return { check, calls: db.calls };
}

describe("workspace spending deterministic DB boundaries", () => {
  it("locks the canonical company before reading controls and uses only explicit application scope", async () => {
    const db = scriptedSql([
      [{ company_id: companyId }],
      [],
      [
        {
          company_id: companyId,
          company_status: "active",
          owned: true,
          period: "2026-10",
          observed_at: observedAt,
          control_revision: allowedCheck.controlRevision,
          monthly_limit_micros: "100",
        },
      ],
    ]);
    expect(await lockWorkspaceSpending(db.sql, applicationId)).toMatchObject({
      companyId,
      applicationId,
      period: "2026-10",
      monthlyLimitMicros: "100",
    });
    expect(db.calls.map((call) => call.values)).toEqual([
      [applicationId],
      [`workspace-spending:${companyId}`],
      [applicationId, companyId],
    ]);
    expect(db.calls[1]?.query).toContain("pg_advisory_xact_lock");
    expect(db.calls[2]?.query).toContain("FOR SHARE OF c");
    expect(db.remaining()).toBe(0);
  });

  it("does not turn missing application scope into legacy permission or take an unrelated lock", async () => {
    const db = scriptedSql([[]]);
    expect(await lockWorkspaceSpending(db.sql, applicationId)).toBeNull();
    expect(db.calls).toHaveLength(1);
  });

  it.each([
    ["exact ceiling", {}, "70", "30", true, "within_limit", "100"],
    ["one over ceiling", {}, "70", "31", false, "limit_exceeded", "101"],
    [
      "zero ceiling",
      { monthlyLimitMicros: "0" },
      "0",
      "1",
      false,
      "limit_exceeded",
      "1",
    ],
    [
      "paused company",
      { companyStatus: "paused" },
      "0",
      "1",
      false,
      "company_paused",
      "1",
    ],
    [
      "missing owned controls",
      { controlRevision: null, monthlyLimitMicros: null },
      "0",
      "1",
      false,
      "controls_missing",
      "1",
    ],
    [
      "explicit legacy company",
      { owned: false, controlRevision: null, monthlyLimitMicros: null },
      "1000",
      "1000",
      true,
      "legacy_uncapped",
      "2000",
    ],
    [
      "aggregate beyond one bigint",
      { monthlyLimitMicros: "9223372036854775807" },
      "9223372036854775808",
      "1",
      false,
      "limit_exceeded",
      "9223372036854775809",
    ],
  ] as const)(
    "evaluates %s without losing integer precision",
    async (_name, patch, total, estimate, allowed, reason, committedMicros) => {
      const { check, calls } = await evaluate(patch, total, {
        kind: "reserve",
        additionalEstimateMicros: estimate,
      });
      expect(check).toMatchObject({
        companyId,
        applicationId,
        period: "2026-10",
        allowed,
        reason,
        committedMicros,
      });
      expect(calls[2]?.query).toContain("WHEN r.status = 'released' THEN 0");
      expect(calls[2]?.query).toContain("r.actual_cost_micros");
      expect(calls[2]?.query).toContain("r.estimated_cost_micros");
    },
  );

  it.each([
    ["released", { status: "released" }, "reservation_not_held"],
    [
      "wrong run",
      { agent_run_id: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
      "reservation_scope_mismatch",
    ],
    [
      "expired month",
      { attributed_period: "2026-09" },
      "reservation_period_expired",
    ],
    [
      "missing attribution",
      { attributed_company_id: null, attributed_period: null },
      "reservation_scope_mismatch",
    ],
    [
      "foreign attribution",
      { attributed_company_id: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
      "reservation_scope_mismatch",
    ],
  ] as const)(
    "refuses %s while unrelated dispatch preconditions remain valid",
    async (_name, patch, reason) => {
      const { check } = await evaluate(
        {},
        "70",
        { kind: "start", reservationId, runId },
        {
          application_id: applicationId,
          agent_run_id: runId,
          status: "reserved",
          attributed_company_id: companyId,
          attributed_period: "2026-10",
          ...patch,
        },
      );
      expect(check).toMatchObject({ allowed: false, reason });
    },
  );

  it("does not add an existing hold twice at dispatch", async () => {
    const { check } = await evaluate(
      {},
      "100",
      { kind: "start", reservationId, runId },
      {
        application_id: applicationId,
        agent_run_id: runId,
        status: "reserved",
        attributed_company_id: companyId,
        attributed_period: "2026-10",
      },
    );
    expect(check).toMatchObject({ allowed: true, committedMicros: "100" });
  });

  it("refuses managed resume and missing dispatch identity before interpreting a hold", async () => {
    expect(
      (await evaluate({}, "0", { kind: "resume", reservationId, runId })).check,
    ).toMatchObject({ allowed: false, reason: "managed_resume_unsupported" });
    expect((await evaluate({}, "0", { kind: "start" })).check).toMatchObject({
      allowed: false,
      reason: "reservation_scope_mismatch",
    });
  });

  it.each(["01", "-1", "1.5", "9223372036854775808"])(
    "refuses unsafe new estimates %s",
    async (additionalEstimateMicros) => {
      await expect(
        evaluate({}, "0", { kind: "reserve", additionalEstimateMicros }),
      ).rejects.toThrow(
        /InvalidWorkspaceSpendingAmount|WorkspaceSpendingAmountOutOfRange/,
      );
    },
  );

  it("revalidates canonical application ownership after a caller's application lock", async () => {
    const db = scriptedSql([
      [{ period: "2026-10", observed_at: observedAt }],
      [{ company_id: "ffffffff-ffff-4fff-8fff-ffffffffffff" }],
    ]);
    await expect(
      evaluateWorkspaceSpending(db.sql, context, { kind: "reserve" }),
    ).rejects.toThrow("WorkspaceSpendingApplicationScopeMismatch");
    expect(db.calls).toHaveLength(2);
  });

  it("attributes only a matching canonical run and the database-observed month", async () => {
    const db = scriptedSql([
      [{ company_id: companyId, agent_run_id: runId, period: "2026-10" }],
      [],
    ]);
    await attributeWorkspaceReservation(db.sql, context, reservationId);
    expect(db.calls[0]?.query).toContain("run.company_id = a.company_id");
    expect(db.calls[1]?.values).toEqual([
      companyId,
      applicationId,
      reservationId,
      "2026-10",
    ]);
    const missing = scriptedSql([[]]);
    await expect(
      attributeWorkspaceReservation(missing.sql, context, reservationId),
    ).rejects.toThrow("WorkspaceSpendingReservationScopeMismatch");
    expect(missing.calls).toHaveLength(1);
  });

  it("projects scoped current exposure without converting a missing company to zero", async () => {
    const db = scriptedSql([
      [
        {
          company_status: "paused",
          managed: true,
          period: "2026-10",
          revision: allowedCheck.controlRevision,
          monthly_limit_micros: "100",
          committed_micros: "150",
          updated_at: observedAt,
        },
      ],
    ]);
    expect(
      await new PostgresWorkspaceSpendingStore(db.sql).getStatus(companyId),
    ).toMatchObject({
      companyId,
      companyStatus: "paused",
      committedMicros: "150",
      monthlyLimitMicros: "100",
    });
    expect(db.calls[0]?.values).toEqual([companyId]);
    const missing = scriptedSql([[]]);
    expect(
      await new PostgresWorkspaceSpendingStore(missing.sql).getStatus(
        companyId,
      ),
    ).toBeNull();
  });
});
