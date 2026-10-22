import {
  AccountResearchActivitySchema,
  AccountResearchRequestSchema,
  AccountResearchRunSchema,
  AccountResearchReadinessSchema,
  AccountResearchSpendingSchema,
} from "@lantern/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Sql } from "postgres";
import {
  PostgresAccountRunStore,
  AccountResearchNotFoundError,
} from "../src/account-run-store.js";
import { PostgresWorkspaceSpendingStore } from "../src/workspace-spending-store.js";

describe("customer research DTOs", () => {
  it("rejects contradictory readiness and invalid spending periods or revisions", () => {
    expect(
      AccountResearchReadinessSchema.safeParse({
        allowed: true,
        reason: "unfunded",
      }).success,
    ).toBe(false);
    expect(
      AccountResearchReadinessSchema.safeParse({
        allowed: false,
        reason: "ready",
      }).success,
    ).toBe(false);
    const spending = {
      period: "2026-10",
      controlRevision: null,
      monthlyLimitMicros: null,
      committedMicros: "0",
      remainingMicros: null,
    };
    expect(AccountResearchSpendingSchema.parse(spending)).toEqual(spending);
    expect(
      AccountResearchSpendingSchema.safeParse({
        ...spending,
        period: "2026-99",
      }).success,
    ).toBe(false);
    expect(
      AccountResearchSpendingSchema.safeParse({
        ...spending,
        controlRevision: "invalid",
      }).success,
    ).toBe(false);
  });
  const applicationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const runId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  it("accepts only the bounded request identity and objective", () => {
    expect(
      AccountResearchRequestSchema.parse({
        requestId: runId,
        objective: "  Compare onboarding friction  ",
      }),
    ).toEqual({
      requestId: runId,
      objective: "Compare onboarding friction",
    });
    expect(() =>
      AccountResearchRequestSchema.parse({
        requestId: runId,
        objective: "Research",
        applicationId,
        role: "director",
        apiKey: "secret",
      }),
    ).toThrow();
    expect(() =>
      AccountResearchRequestSchema.parse({ requestId: runId, objective: " " }),
    ).toThrow();
  });

  it("rejects extra canonical run fields and bounds the safe summary", () => {
    const run = {
      id: runId,
      applicationId,
      status: "completed",
      objective: "Compare onboarding friction",
      summary: "A bounded plain text summary",
      summaryTruncated: false,
      createdAt: "2026-10-22T00:00:00.000Z",
      startedAt: null,
      completedAt: "2026-10-22T00:01:00.000Z",
    };
    expect(AccountResearchRunSchema.parse(run)).toEqual(run);
    expect(() =>
      AccountResearchRunSchema.parse({ ...run, providerSessionId: "private" }),
    ).toThrow();
    expect(() =>
      AccountResearchRunSchema.parse({ ...run, summary: "s".repeat(4_001) }),
    ).toThrow();
  });

  it("keeps activity versioned and rejects more than 25 runs", () => {
    const run = AccountResearchRunSchema.parse({
      id: runId,
      applicationId,
      status: "queued",
      objective: "Research",
      summary: null,
      summaryTruncated: false,
      createdAt: "2026-10-22T00:00:00.000Z",
      startedAt: null,
      completedAt: null,
    });
    const activity = {
      schemaVersion: "1.0.0",
      applicationId,
      readiness: { allowed: true, reason: "ready" },
      spending: {
        period: "2026-10",
        controlRevision: null,
        monthlyLimitMicros: null,
        committedMicros: "0",
        remainingMicros: null,
      },
      runs: [run],
      hasMore: false,
    };
    expect(AccountResearchActivitySchema.parse(activity)).toEqual(activity);
    expect(() =>
      AccountResearchActivitySchema.parse({
        ...activity,
        runs: Array(26).fill(run),
      }),
    ).toThrow();
  });
});

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const runId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const owner = "opaque-owner";
const created = new Date("2026-10-22T12:00:00Z");
const safeOutput = {
  summary: "Research complete",
  artifacts: [],
  proposedActions: [],
  delegationCandidates: [],
  memoryCitations: [],
  memoryCandidates: [],
  lifecycleCandidates: { observations: [], opportunities: [], hypotheses: [] },
  contentReviewCritique: null,
};
const row = {
  id: runId,
  application_id: applicationId,
  status: "completed",
  input: { objective: "Compare opportunities", privateField: "hidden" },
  output: safeOutput,
  created_at: created,
  started_at: created,
  completed_at: created,
  queue_job_id: runId,
  private_field: "hidden",
};

function script(responses: readonly (readonly unknown[])[]) {
  const pending = [...responses];
  const tag = vi.fn((...args: [TemplateStringsArray, ...unknown[]]) => {
    const response = pending.shift();
    if (!response)
      throw new Error(`Unexpected SQL query: ${args[0].join("?")}`);
    return Promise.resolve(response);
  });
  const sql = Object.assign(tag, {
    begin: async (callback: (tx: Sql) => Promise<unknown>) =>
      callback(sql as unknown as Sql),
  }) as unknown as Sql;
  return { sql, tag, remaining: () => pending.length };
}

afterEach(() => vi.restoreAllMocks());

describe("customer run safe projections", () => {
  it.each([
    [safeOutput, "Research complete", false],
    [{ secret: "raw provider body", summary: "Unvalidated" }, null, false],
    [null, null, false],
    [
      { ...safeOutput, summary: "x".repeat(5000) },
      "x".repeat(3987) + "… [truncated]",
      true,
    ],
  ])(
    "exposes only validated bounded result summaries",
    async (output, summary, truncated) => {
      const db = script([[{ company_id: companyId }], [{ ...row, output }]]);
      const result = await new PostgresAccountRunStore(db.sql).get(
        owner,
        applicationId,
        runId,
      );
      expect(result).toEqual({
        id: runId,
        applicationId,
        status: "completed",
        objective: "Compare opportunities",
        summary,
        summaryTruncated: truncated,
        createdAt: created.toISOString(),
        startedAt: created.toISOString(),
        completedAt: created.toISOString(),
      });
      expect(db.tag.mock.calls[1]?.slice(1)).toEqual([
        owner,
        runId,
        companyId,
        applicationId,
        owner,
      ]);
      expect(db.remaining()).toBe(0);
    },
  );

  it.each([
    { responses: [[]] },
    { responses: [[{ company_id: companyId }], []] },
  ])("hides missing ownership and foreign run rows", async ({ responses }) => {
    const db = script(responses);
    await expect(
      new PostgresAccountRunStore(db.sql).get(owner, applicationId, runId),
    ).rejects.toBeInstanceOf(AccountResearchNotFoundError);
    expect(db.remaining()).toBe(0);
  });

  it.each([
    {
      limit: "100",
      busy: true,
      reason: "research_in_progress",
      remaining: "80",
      allowed: false,
    },
    {
      limit: "100",
      busy: false,
      reason: "ready",
      remaining: "80",
      allowed: true,
    },
    {
      limit: null,
      busy: false,
      reason: "controls_missing",
      remaining: null,
      allowed: false,
    },
  ])(
    "reports readiness from canonical controls and workspace-wide work: $reason",
    async ({ limit, busy, reason, remaining, allowed }) => {
      const scope = { company_id: companyId };
      const db = script([
        [scope],
        [scope],
        [],
        [
          {
            ...scope,
            company_status: "active",
            owned: true,
            period: "2026-10",
            observed_at: created,
            control_revision: runId,
            monthly_limit_micros: "100",
          },
        ],
        [scope],
        [
          {
            ...scope,
            application_status: "active",
            company_status: "active",
            has_controls: true,
            model_actions_enabled: true,
            platform_stopped: false,
            capability_killed: false,
            owned: true,
            staff_grant: false,
          },
        ],
        [],
        ...(limit === null ? [] : [[{ exists: busy }]]),
      ]);
      const spending = vi
        .spyOn(
          PostgresWorkspaceSpendingStore.prototype,
          "getStatusInTransaction",
        )
        .mockResolvedValue({
          companyId,
          companyStatus: "active",
          managed: limit !== null,
          updatedAt: created.toISOString(),
          period: "2026-10",
          controlRevision: limit === null ? null : runId,
          monthlyLimitMicros: limit,
          committedMicros: "20",
        });
      expect(
        await new PostgresAccountRunStore(db.sql).getActivity(
          owner,
          applicationId,
        ),
      ).toMatchObject({
        applicationId,
        readiness: { allowed, reason },
        spending: { remainingMicros: remaining },
        runs: [],
        hasMore: false,
      });
      expect(spending).toHaveBeenCalledExactlyOnceWith(db.sql, companyId);
      expect(db.remaining()).toBe(0);
    },
  );
});
