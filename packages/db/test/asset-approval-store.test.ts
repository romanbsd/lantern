import { describe, expect, it, vi } from "vitest";
import type { Sql } from "postgres";
import {
  AssetApprovalStateError,
  PostgresAssetApprovalStore,
} from "../src/asset-approval-store.js";

const applicationId = "a1111111-1111-4111-8111-111111111111";
const approvalId = "b1111111-1111-4111-8111-111111111111";
const assetId = "c1111111-1111-4111-8111-111111111111";

function approvalRow(overrides: Record<string, unknown> = {}) {
  return {
    id: approvalId,
    application_id: applicationId,
    asset_id: assetId,
    status: "pending",
    requested_at: new Date("2026-09-02T00:00:00.000Z"),
    resolved_at: null,
    resolved_by: null,
    reason: null,
    asset_title: "Evidence-led launch",
    asset_channel: "learn",
    asset_format: "article",
    asset_risk: "medium",
    ...overrides,
  };
}

function database(options: {
  listed?: ReturnType<typeof approvalRow>[];
  resolved?: ReturnType<typeof approvalRow> | null;
  onAssetStatus?: (status: string) => void;
}): Sql {
  const sql = (async (strings: TemplateStringsArray) => {
    if (strings.join("").includes("FROM approvals")) {
      return options.listed ?? [];
    }
    return [];
  }) as unknown as Sql;
  sql.begin = async (callback) => {
    const transaction = (async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      const statement = strings.join("");
      if (statement.includes("UPDATE approvals")) {
        return options.resolved ? [options.resolved] : [];
      }
      if (statement.includes("UPDATE assets")) {
        options.onAssetStatus?.(String(values[0]));
      }
      return [];
    }) as unknown as Sql;
    // postgres.js uses a generic transactional callback; the fake preserves
    // the behavior exercised by this repository without emulating the client.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return callback(transaction);
  };
  return sql;
}

describe("PostgresAssetApprovalStore", () => {
  it("maps pending approvals with their asset decision context", async () => {
    const store = new PostgresAssetApprovalStore(
      database({ listed: [approvalRow()] }),
    );

    await expect(store.list(applicationId)).resolves.toEqual([
      {
        id: approvalId,
        applicationId,
        assetId,
        status: "pending",
        requestedAt: "2026-09-02T00:00:00.000Z",
        resolvedAt: null,
        resolvedBy: null,
        reason: null,
        assetTitle: "Evidence-led launch",
        assetChannel: "learn",
        assetFormat: "article",
        assetRisk: "medium",
      },
    ]);
  });

  it.each([
    ["approved", "approved"],
    ["rejected", "quality_rejected"],
  ] as const)(
    "atomically resolves %s decisions and updates the asset state",
    async (decision, expectedAssetStatus) => {
      const onAssetStatus = vi.fn();
      const store = new PostgresAssetApprovalStore(
        database({
          resolved: approvalRow({
            status: decision,
            resolved_at: new Date("2026-09-02T00:01:00.000Z"),
            resolved_by: "payload-user:7",
            reason: decision === "rejected" ? "Needs evidence" : null,
          }),
          onAssetStatus,
        }),
      );

      const result = await store.resolve(
        applicationId,
        approvalId,
        decision,
        "payload-user:7",
        decision === "rejected" ? "Needs evidence" : null,
      );

      expect(result.status).toBe(decision);
      expect(result.resolvedBy).toBe("payload-user:7");
      expect(onAssetStatus).toHaveBeenCalledWith(expectedAssetStatus);
    },
  );

  it("rejects a stale or nonexistent pending approval without updating its asset", async () => {
    const onAssetStatus = vi.fn();
    const store = new PostgresAssetApprovalStore(
      database({ resolved: null, onAssetStatus }),
    );

    await expect(
      store.resolve(
        applicationId,
        approvalId,
        "approved",
        "payload-user:7",
        null,
      ),
    ).rejects.toBeInstanceOf(AssetApprovalStateError);
    expect(onAssetStatus).not.toHaveBeenCalled();
  });
});
