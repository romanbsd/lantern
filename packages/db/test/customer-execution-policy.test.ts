import type { Sql } from "postgres";
import { describe, expect, it, vi } from "vitest";
import { readCustomerExecutionPolicy } from "../src/customer-execution-policy.js";

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const input = {
  companyId,
  applicationId,
  actor: { kind: "human" as const, id: "opaque-owner" },
  role: "researcher",
  capability: "marketing.research",
};
const ready = {
  company_id: companyId,
  application_status: "active",
  company_status: "active",
  has_controls: true,
  model_actions_enabled: true,
  platform_stopped: false,
  capability_killed: false,
  owned: true,
  staff_grant: false,
};

describe("current customer execution policy", () => {
  it.each([
    ["ready", {}, true, "ready"],
    ["foreign owner", { owned: false }, false, "authority_revoked"],
    [
      "inactive application",
      { application_status: "draft" },
      false,
      "application_inactive",
    ],
    ["paused company", { company_status: "paused" }, false, "company_paused"],
    ["missing controls", { has_controls: false }, false, "controls_missing"],
    [
      "disabled models",
      { model_actions_enabled: false },
      false,
      "models_disabled",
    ],
    [
      "unknown model flag",
      { model_actions_enabled: null },
      false,
      "models_disabled",
    ],
    ["platform stopped", { platform_stopped: true }, false, "platform_stopped"],
    [
      "missing stop singleton",
      { platform_stopped: null },
      false,
      "platform_stopped",
    ],
    [
      "capability killed",
      { capability_killed: true },
      false,
      "capability_killed",
    ],
    [
      "explicit staff grant",
      { owned: false, staff_grant: true },
      true,
      "ready",
    ],
    [
      "staff still respects stop",
      { owned: false, staff_grant: true, platform_stopped: true },
      false,
      "platform_stopped",
    ],
  ] as const)("%s", async (_name, patch, allowed, reason) => {
    const query = vi.fn().mockResolvedValue([{ ...ready, ...patch }]);
    const result = await readCustomerExecutionPolicy(
      query as unknown as Sql,
      input,
    );
    expect(result).toEqual({
      companyId,
      applicationId,
      owned: "owned" in patch ? patch.owned : true,
      allowed,
      reason,
    });
    expect(query).toHaveBeenCalledOnce();
    const [strings, ...values] = query.mock.calls[0]!;
    expect(values).toEqual([
      "opaque-owner",
      "opaque-owner",
      "marketing.research",
      applicationId,
      companyId,
    ]);
    expect((strings as TemplateStringsArray).join("?")).toContain(
      "a.company_id = ?",
    );
  });

  it("never promotes a missing or foreign application to legacy permission", async () => {
    const query = vi.fn().mockResolvedValue([]);
    expect(
      await readCustomerExecutionPolicy(query as unknown as Sql, input),
    ).toEqual({
      companyId: null,
      applicationId,
      owned: false,
      allowed: false,
      reason: "authority_revoked",
    });
  });

  it("keeps trusted service actors outside the human ownership lane", async () => {
    const query = vi.fn().mockResolvedValue([{ ...ready, owned: false }]);
    expect(
      await readCustomerExecutionPolicy(query as unknown as Sql, {
        ...input,
        actor: { kind: "service", id: "worker" },
      }),
    ).toMatchObject({ allowed: true, reason: "ready", owned: false });
  });
});
