import { randomUUID } from "node:crypto";
import type { CapabilityAutonomyPolicyRevision } from "@lantern/contracts";
import type { TransactionSql } from "postgres";
import { describe, expect, it, vi } from "vitest";
import { readBilledToolRollingSpend } from "../src/billed-tool-rolling-spend.js";

const revision = {
  id: randomUUID(),
  applicationId: randomUUID(),
  policySha256: "a".repeat(64),
  policy: {
    capability: "market.research",
    actionType: "billed_tool_call",
    rollingSpendCeiling: { periodDays: 7, ceilingMicros: "1000" },
  },
} as CapabilityAutonomyPolicyRevision;
const asOf = "2026-06-01T12:00:00.000Z";

describe("canonical rolling-spend hydration", () => {
  it("pins exact money, window, scope and policy provenance", async () => {
    const query = vi.fn(async () => [
      { settled: "400", outstanding: "600", blocker_count: "0", blockers: [] },
    ]);
    const result = await readBilledToolRollingSpend(
      query as unknown as TransactionSql,
      revision,
      asOf,
    );
    expect(result.snapshot).toEqual({
      snapshotId: expect.any(String),
      source: "budget_ledger",
      applicationId: revision.applicationId,
      capability: "market.research",
      actionType: "billed_tool_call",
      policyRevisionId: revision.id,
      policySha256: revision.policySha256,
      periodDays: 7,
      windowStart: "2026-05-25T12:00:00.000Z",
      asOf,
      settledSpendMicros: "400",
      outstandingReservedMicros: "600",
    });
    expect(result.diagnostic).toMatchObject({
      status: "complete",
      blockerCount: 0,
      blockers: [],
      truncated: false,
      dispatchPermissionGranted: false,
    });
  });

  it.each([
    {
      rows: [
        {
          settled: "0",
          outstanding: "0",
          blocker_count: "1",
          blockers: [
            {
              reservationId: "11111111-1111-4111-8111-111111111111",
              status: "reserved",
              reasons: ["unclassified_exposure"],
            },
          ],
        },
      ],
    },
    {
      rows: [
        {
          settled: "9223372036854775808",
          outstanding: "0",
          blocker_count: "0",
          blockers: [],
        },
      ],
    },
  ])(
    "refuses incomplete or unrepresentable accounting (%j)",
    async ({ rows }) => {
      const query = vi.fn(async () => rows);
      const result = await readBilledToolRollingSpend(
        query as unknown as TransactionSql,
        revision,
        asOf,
      );
      expect(result.snapshot).toBeNull();
      expect(result.diagnostic?.status).toBe(
        rows[0]!.blocker_count === "1" ? "blocked" : "out_of_range",
      );
    },
  );

  it("does not query unsupported action kinds or policies without a ceiling", async () => {
    const query = vi.fn();
    for (const policy of [
      { ...revision.policy, actionType: "publish" },
      { ...revision.policy, rollingSpendCeiling: null },
    ]) {
      expect(
        await readBilledToolRollingSpend(
          query as unknown as TransactionSql,
          { ...revision, policy },
          asOf,
        ),
      ).toEqual({ snapshot: null, diagnostic: null });
    }
    expect(query).not.toHaveBeenCalled();
  });

  it("propagates database failure rather than substituting zero spend", async () => {
    const query = vi.fn(async () => {
      throw new Error("ledger unavailable");
    });
    await expect(
      readBilledToolRollingSpend(
        query as unknown as TransactionSql,
        revision,
        asOf,
      ),
    ).rejects.toThrow("ledger unavailable");
  });
  it("rejects missing or malformed aggregate diagnostics instead of claiming completeness", async () => {
    for (const rows of [
      [],
      [{ settled: "0", outstanding: "0", blocker_count: "1", blockers: [] }],
    ]) {
      const query = vi.fn(async () => rows);
      await expect(
        readBilledToolRollingSpend(
          query as unknown as TransactionSql,
          revision,
          asOf,
        ),
      ).rejects.toThrow();
    }
  });
});
