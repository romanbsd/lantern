import { describe, expect, it } from "vitest";
import {
  PayloadOperatorCommandSchema,
  ProductFeedbackSubmissionInputSchema,
  ProductFeedbackTriageInputSchema,
} from "../src/index.js";

const requestId = "11111111-1111-4111-8111-111111111111";

describe("product feedback contracts", () => {
  it("accepts identity-free feedback and rejects identity fields", () => {
    const input = {
      requestId,
      text: "Please add export",
      category: "feature_request",
      platform: "ios",
      locale: "en-US",
      appVersion: "2.4.0",
      occurredAt: "2026-09-06T10:00:00Z",
    };
    expect(ProductFeedbackSubmissionInputSchema.parse(input)).toMatchObject(
      input,
    );
    expect(() =>
      ProductFeedbackSubmissionInputSchema.parse({
        ...input,
        email: "person@example.com",
      }),
    ).toThrow();
  });

  it("requires optimistic concurrency and a meaningful triage reason", () => {
    expect(() =>
      ProductFeedbackTriageInputSchema.parse({
        requestId,
        expectedVersion: 0,
        status: "planned",
        priority: "high",
        reason: " ",
      }),
    ).toThrow();
  });

  it("exposes submit and triage as strict Payload commands", () => {
    expect(
      PayloadOperatorCommandSchema.parse({
        type: "product_feedback.triage",
        applicationId: "22222222-2222-4222-8222-222222222222",
        feedbackId: "33333333-3333-4333-8333-333333333333",
        input: {
          requestId,
          expectedVersion: 1,
          status: "considering",
          priority: "normal",
          reason: "Needs product review",
        },
      }).type,
    ).toBe("product_feedback.triage");
  });
});
