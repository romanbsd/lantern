import { describe, expect, it } from "vitest";
import {
  SupportHumanAssistProposalInputSchema,
  lanternSupportLabels,
} from "../src/support-actions.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const connectionId = "22222222-2222-4222-8222-222222222222";
const endpointId = "33333333-3333-4333-8333-333333333333";
const evidenceId = "44444444-4444-4444-8444-444444444444";

function proposal(
  action: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
) {
  return {
    applicationId,
    connectionId,
    endpointId,
    externalConversationId: "555",
    idempotencyKey: "human-assist-key-01",
    evidenceIds: [evidenceId],
    action,
    ...overrides,
  };
}

describe("support human-assist contracts", () => {
  it.each([
    { operation: "private_note", content: "Investigated crash on 1.4.2" },
    { operation: "add_label", label: "lantern:bug" },
    { operation: "remove_label", label: "lantern:needs-human" },
    {
      operation: "assign",
      target: { kind: "assignee", assigneeId: "9" },
    },
    {
      operation: "handoff",
      target: { kind: "team", teamId: "4" },
    },
    { operation: "set_status", status: "pending" },
  ])("accepts $operation", (action) => {
    expect(
      SupportHumanAssistProposalInputSchema.parse(proposal(action)).action,
    ).toEqual(action);
  });

  it("accepts every Lantern-owned label and rejects others", () => {
    for (const label of lanternSupportLabels) {
      expect(
        SupportHumanAssistProposalInputSchema.parse(
          proposal({ operation: "add_label", label }),
        ).action,
      ).toEqual({ operation: "add_label", label });
    }
    expect(
      SupportHumanAssistProposalInputSchema.safeParse(
        proposal({ operation: "add_label", label: "billing" }),
      ).success,
    ).toBe(false);
    expect(
      SupportHumanAssistProposalInputSchema.safeParse(
        proposal({ operation: "add_label", label: "lantern:other" }),
      ).success,
    ).toBe(false);
  });

  it("rejects unknown fields, public replies, and oversized notes", () => {
    expect(
      SupportHumanAssistProposalInputSchema.safeParse(
        proposal(
          { operation: "private_note", content: "note" },
          { unexpected: true },
        ),
      ).success,
    ).toBe(false);
    expect(
      SupportHumanAssistProposalInputSchema.safeParse(
        proposal({
          operation: "private_note",
          content: "note",
          private: false,
        }),
      ).success,
    ).toBe(false);
    expect(
      SupportHumanAssistProposalInputSchema.safeParse(
        proposal({ operation: "public_reply", content: "hello customer" }),
      ).success,
    ).toBe(false);
    expect(
      SupportHumanAssistProposalInputSchema.safeParse(
        proposal({ operation: "private_note", content: " " }),
      ).success,
    ).toBe(false);
    expect(
      SupportHumanAssistProposalInputSchema.safeParse(
        proposal({ operation: "private_note", content: "x".repeat(4_001) }),
      ).success,
    ).toBe(false);
  });

  it("rejects invalid status, ambiguous assignment, and missing scope", () => {
    expect(
      SupportHumanAssistProposalInputSchema.safeParse(
        proposal({ operation: "set_status", status: "closed" }),
      ).success,
    ).toBe(false);
    expect(
      SupportHumanAssistProposalInputSchema.safeParse(
        proposal({
          operation: "assign",
          target: { kind: "assignee", assigneeId: "9", teamId: "4" },
        }),
      ).success,
    ).toBe(false);
    expect(
      SupportHumanAssistProposalInputSchema.safeParse(
        proposal({
          operation: "assign",
          assigneeId: "9",
          teamId: "4",
        }),
      ).success,
    ).toBe(false);
    const missing = proposal({ operation: "set_status", status: "open" });
    delete (missing as { applicationId?: string }).applicationId;
    expect(
      SupportHumanAssistProposalInputSchema.safeParse(missing).success,
    ).toBe(false);
    delete (missing as { idempotencyKey?: string }).idempotencyKey;
    expect(
      SupportHumanAssistProposalInputSchema.safeParse(missing).success,
    ).toBe(false);
  });
});
