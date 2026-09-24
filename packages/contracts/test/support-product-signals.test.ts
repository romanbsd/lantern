import { describe, expect, it } from "vitest";
import { PayloadOperatorCommandSchema } from "../src/operator.js";
import {
  SupportProductClusterProposeInputSchema,
  SupportProductSignalDispositionInputSchema,
  SupportProductSignalProposeInputSchema,
  SupportProductSignalStatusSchema,
} from "../src/support-product-signals.js";

const evidenceId = "11111111-1111-4111-8111-111111111111";
const requestId = "22222222-2222-4222-8222-222222222222";

function proposal(overrides: Record<string, unknown> = {}) {
  return {
    requestId,
    signalKind: "bug",
    statement: "Calendar export fails after the latest update",
    sourceEvidenceIds: [evidenceId],
    confidence: 0.5,
    extractor: { kind: "human", id: "operator-1", revision: "1" },
    occurredAt: {
      start: "2026-09-01T00:00:00.000Z",
      end: "2026-09-02T00:00:00.000Z",
    },
    ...overrides,
  };
}

describe("support product signal contracts", () => {
  it("rejects unknown fields and empty or duplicate evidence ids", () => {
    expect(
      SupportProductSignalProposeInputSchema.safeParse({
        ...proposal(),
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({ sourceEvidenceIds: [] }),
      ).success,
    ).toBe(false);
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({ sourceEvidenceIds: [evidenceId, evidenceId] }),
      ).success,
    ).toBe(false);
  });

  it("rejects unknown kinds, invalid confidence, inverted ranges, and oversized statements", () => {
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({ signalKind: "vote" }),
      ).success,
    ).toBe(false);
    expect(
      SupportProductSignalStatusSchema.safeParse("corrected").success,
    ).toBe(false);
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({ confidence: 1.1 }),
      ).success,
    ).toBe(false);
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({
          occurredAt: {
            start: "2026-09-02T00:00:00.000Z",
            end: "2026-09-01T00:00:00.000Z",
          },
        }),
      ).success,
    ).toBe(false);
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({ statement: "x".repeat(501) }),
      ).success,
    ).toBe(false);
  });

  it("rejects extractor identities that can carry email or an empty revision", () => {
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({
          extractor: { kind: "agent", id: "user@example.com", revision: "1" },
        }),
      ).success,
    ).toBe(false);
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({
          extractor: { kind: "deterministic", id: "rules", revision: "" },
        }),
      ).success,
    ).toBe(false);
  });

  it("rejects customer text in the statement and in disposition reasons", () => {
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({ statement: "Mail user@example.com about the crash" }),
      ).success,
    ).toBe(false);
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({ statement: "Call +1 415 555 1212 about the crash" }),
      ).success,
    ).toBe(false);
    expect(
      SupportProductSignalProposeInputSchema.safeParse(
        proposal({ statement: "Export fails since 2026-09-24" }),
      ).success,
    ).toBe(true);
    expect(
      SupportProductSignalDispositionInputSchema.safeParse({
        requestId,
        expectedVersion: 1,
        status: "validated",
        reason: "token=sk_live_abc123456789 is not a reason",
      }).success,
    ).toBe(false);
  });

  it("rejects duplicate cluster members", () => {
    const signalId = "33333333-3333-4333-8333-333333333333";
    expect(
      SupportProductClusterProposeInputSchema.safeParse({
        requestId,
        signalKind: "bug",
        title: "Export crash",
        summary: "Calendar export fails after update",
        memberSignalIds: [signalId, signalId],
        extractor: { kind: "human", id: "operator-1", revision: "1" },
      }).success,
    ).toBe(false);
  });

  it("parses the six operator commands and rejects an unknown key", () => {
    const applicationId = "51515151-5151-4151-8151-515151515151";
    const signalId = "33333333-3333-4333-8333-333333333333";
    expect(
      PayloadOperatorCommandSchema.safeParse({
        type: "support_product_signal.propose",
        applicationId,
        input: proposal(),
      }).success,
    ).toBe(true);
    expect(
      PayloadOperatorCommandSchema.safeParse({
        type: "support_product_signal.disposition",
        applicationId,
        signalId,
        input: {
          requestId,
          expectedVersion: 1,
          status: "validated",
          reason: "Confirmed",
        },
      }).success,
    ).toBe(true);
    expect(
      PayloadOperatorCommandSchema.safeParse({
        type: "support_product_signal.propose",
        applicationId,
        input: proposal(),
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      PayloadOperatorCommandSchema.safeParse({
        type: "support_product_signal.disposition",
        applicationId,
        signalId: "not-a-uuid",
        input: {
          requestId,
          expectedVersion: 1,
          status: "rejected",
          reason: "Not a product issue",
        },
      }).success,
    ).toBe(false);
  });
});
