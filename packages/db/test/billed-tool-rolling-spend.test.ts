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
      { settled: "400", outstanding: "600", incomplete: false },
    ]);
    const result = await readBilledToolRollingSpend(
      query as unknown as TransactionSql,
      revision,
      asOf,
    );
    expect(result).toEqual({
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
  });

  it.each([
    { rows: [{ settled: "0", outstanding: "0", incomplete: true }] },
    {
      rows: [
        { settled: "9223372036854775808", outstanding: "0", incomplete: false },
      ],
    },
    { rows: [] },
  ])(
    "refuses incomplete or unrepresentable accounting (%j)",
    async ({ rows }) => {
      const query = vi.fn(async () => rows);
      expect(
        await readBilledToolRollingSpend(
          query as unknown as TransactionSql,
          revision,
          asOf,
        ),
      ).toBeNull();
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
      ).toBeNull();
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
});
