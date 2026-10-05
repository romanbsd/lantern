import { describe, expect, it } from "vitest";
import {
  BudgetReservationRequestSchema,
  OperatorBudgetReservationRequestSchema,
  BilledToolBudgetAttributionSchema,
} from "../src/budgets.js";

const attribution = {
  billedToolCallId: "11111111-1111-4111-8111-111111111111",
  capability: "market.research.public_data",
  actionType: "billed_tool_call",
};
const request = {
  applicationId: "22222222-2222-4222-8222-222222222222",
  agentRunId: "33333333-3333-4333-8333-333333333333",
  agentId: "researcher",
  toolId: "unifapi.public_data",
  estimatedCostMicros: "600",
  occurredAt: "2026-10-05T12:00:00Z",
};

describe("server-owned budget attribution", () => {
  it("keeps unattributed reservations valid without inventing identity", () => {
    expect(BudgetReservationRequestSchema.parse(request)).not.toHaveProperty(
      "billedToolAttribution",
    );
    expect(OperatorBudgetReservationRequestSchema.parse(request)).toEqual(
      request,
    );
  });
  it("accepts trusted internal identity but rejects it at the operator boundary", () => {
    expect(
      BudgetReservationRequestSchema.parse({
        ...request,
        billedToolAttribution: attribution,
      }).billedToolAttribution,
    ).toEqual(attribution);
    expect(
      OperatorBudgetReservationRequestSchema.safeParse({
        ...request,
        billedToolAttribution: attribution,
      }).success,
    ).toBe(false);
  });
  it.each([
    { capability: "*" },
    { actionType: "external_action" },
    { billedToolCallId: "invalid" },
    { externalActionId: attribution.billedToolCallId },
  ])("refuses malformed or invented scope %j", (extra) => {
    expect(
      BilledToolBudgetAttributionSchema.safeParse({
        ...attribution,
        ...extra,
      }).success,
    ).toBe(false);
  });
  it("accepts one trusted model identity and refuses operator injection or mixed identities", () => {
    const modelAttribution = { executor: "eve", model: "gpt-5-mini" };
    expect(
      BudgetReservationRequestSchema.parse({ ...request, modelAttribution })
        .modelAttribution,
    ).toEqual(modelAttribution);
    expect(
      OperatorBudgetReservationRequestSchema.safeParse({
        ...request,
        modelAttribution,
      }).success,
    ).toBe(false);
    expect(
      BudgetReservationRequestSchema.safeParse({
        ...request,
        modelAttribution,
        billedToolAttribution: attribution,
      }).success,
    ).toBe(false);
    for (const invalid of [
      { executor: "unknown", model: "x" },
      { executor: "eve", model: "" },
      { ...modelAttribution, capability: "research" },
    ]) {
      expect(
        BudgetReservationRequestSchema.safeParse({
          ...request,
          modelAttribution: invalid,
        }).success,
      ).toBe(false);
    }
  });
});
