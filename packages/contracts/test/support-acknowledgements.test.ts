import { describe, expect, it } from "vitest";
import {
  SupportAcknowledgementActionRequestSchema,
  SupportAutomationConfigurationSchema,
  chatwootAcknowledgeText,
} from "../src/index.js";

describe("support acknowledgement contracts", () => {
  it("defaults application opt-in off and validates bounded endpoint policy", async () => {
    const { ApplicationConfigurationSchema } =
      await import("../src/operator.js");
    expect(
      ApplicationConfigurationSchema.parse({ productSummary: "Example" })
        .supportAutomation,
    ).toEqual({
      enabled: false,
      endpointIds: [],
      maxAcknowledgementsPerDay: 20,
    });
    expect(
      SupportAutomationConfigurationSchema.safeParse({
        enabled: true,
        endpointIds: [
          "00000000-0000-4000-8000-000000000001",
          "00000000-0000-4000-8000-000000000001",
        ],
        maxAcknowledgementsPerDay: 20,
      }).success,
    ).toBe(false);
    expect(
      SupportAutomationConfigurationSchema.safeParse({
        enabled: true,
        endpointIds: [
          "00000000-0000-4000-8000-000000000001",
          "00000000-0000-4000-8000-000000000001".toUpperCase(),
        ],
        maxAcknowledgementsPerDay: 20,
      }).success,
    ).toBe(false);
    expect(
      SupportAutomationConfigurationSchema.safeParse({
        enabled: true,
        endpointIds: [],
        maxAcknowledgementsPerDay: 1_001,
      }).success,
    ).toBe(false);
  });

  it("rejects caller-selected acknowledgement text", () => {
    const base = {
      applicationId: "00000000-0000-4000-8000-000000000001",
      connectionId: "00000000-0000-4000-8000-000000000002",
      endpointId: "00000000-0000-4000-8000-000000000003",
      receiptId: "00000000-0000-4000-8000-000000000004",
      evidenceId: "00000000-0000-4000-8000-000000000005",
      accountIdentity: "https://chat.example.test/1",
      inboxId: "2",
      conversationId: "3",
      messageId: "4",
      idempotencyKey: "ack:application:account:inbox:conversation",
      context: {},
      provider: "chatwoot",
      apiRevision: "4.17.1",
      policyRevision: "website-ack-v1",
      endpointRevision: 1,
      configurationSha256: "b".repeat(64),
      policySha256: "c".repeat(64),
      contextSha256: "a".repeat(64),
      content: "free-form response",
    };
    expect(
      SupportAcknowledgementActionRequestSchema.safeParse(base).success,
    ).toBe(false);
    expect(chatwootAcknowledgeText).toBe(
      "Thanks for your message. This is an automated acknowledgement.",
    );
  });
});
