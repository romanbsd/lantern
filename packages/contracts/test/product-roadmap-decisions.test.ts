import { describe, expect, it } from "vitest";
import {
  PayloadOperatorCommandSchema,
  RoadmapDecisionRequestSchema,
  RoadmapDecisionSchema,
  RoadmapItemCreateInputSchema,
} from "../src/index.js";

const requestId = "11111111-1111-4111-8111-111111111111";
const applicationId = "22222222-2222-4222-8222-222222222222";
const roadmapItemId = "33333333-3333-4333-8333-333333333333";
const evidenceId = "44444444-4444-4444-8444-444444444444";

describe("product roadmap decision contracts", () => {
  it("defaults originOpportunityId to null and rejects unknown fields", () => {
    const input = {
      requestId,
      title: "Reduce onboarding drop-off",
      problem: "Users abandon onboarding before activation",
      originEvidenceId: evidenceId,
    };
    expect(RoadmapItemCreateInputSchema.parse(input)).toMatchObject({
      ...input,
      originOpportunityId: null,
    });
    expect(() =>
      RoadmapItemCreateInputSchema.parse({ ...input, extra: "nope" }),
    ).toThrow();
  });

  it("defaults supersedesDecisionId to null on a decision request", () => {
    const input = {
      requestId,
      action: "propose",
      citedEvidenceId: evidenceId,
      rationale: "Backed by activation drop-off metric",
    };
    expect(RoadmapDecisionRequestSchema.parse(input)).toMatchObject({
      ...input,
      supersedesDecisionId: null,
    });
  });

  it("requires a reason code on a refused decision and forbids one when accepted", () => {
    const base = {
      id: "55555555-5555-4555-8555-555555555555",
      applicationId,
      roadmapItemId,
      requestId,
      requestSha256: "a".repeat(64),
      action: "propose" as const,
      citedEvidenceId: evidenceId,
      supersedesDecisionId: null,
      rationale: "Backed by activation drop-off metric",
      policyVersion: "1.0.0",
      createdBy: "operator-1",
      createdAt: "2026-09-06T10:00:00.000Z",
    };
    expect(() =>
      RoadmapDecisionSchema.parse({
        ...base,
        verdict: "refused",
        reasonCodes: [],
      }),
    ).toThrow();
    expect(() =>
      RoadmapDecisionSchema.parse({
        ...base,
        verdict: "accepted",
        reasonCodes: ["roadmap_item_already_decided"],
      }),
    ).toThrow();
    expect(
      RoadmapDecisionSchema.parse({
        ...base,
        verdict: "refused",
        reasonCodes: ["roadmap_item_already_decided"],
      }).verdict,
    ).toBe("refused");
  });

  it("exposes item creation and decision commands as strict Payload commands", () => {
    expect(
      PayloadOperatorCommandSchema.parse({
        type: "product_roadmap_item.create",
        applicationId,
        input: {
          requestId,
          title: "Reduce onboarding drop-off",
          problem: "Users abandon onboarding before activation",
          originEvidenceId: evidenceId,
          originOpportunityId: null,
        },
      }).type,
    ).toBe("product_roadmap_item.create");

    const decideCommand = PayloadOperatorCommandSchema.parse({
      type: "product_roadmap_decision.decide",
      applicationId,
      roadmapItemId,
      input: {
        requestId,
        action: "commit",
        citedEvidenceId: evidenceId,
        supersedesDecisionId: "66666666-6666-4666-8666-666666666666",
        rationale: "Backed by activation drop-off metric",
      },
    });
    expect(decideCommand.type).toBe("product_roadmap_decision.decide");
    if (decideCommand.type !== "product_roadmap_decision.decide")
      throw new Error("unreachable");
    expect(decideCommand.input.supersedesDecisionId).toBe(
      "66666666-6666-4666-8666-666666666666",
    );

    expect(() =>
      PayloadOperatorCommandSchema.parse({
        type: "product_roadmap_decision.decide",
        applicationId,
        roadmapItemId,
        input: {
          requestId,
          action: "commit",
          citedEvidenceId: evidenceId,
          supersedesDecisionId: null,
          rationale: "Backed by activation drop-off metric",
        },
        extra: "nope",
      }),
    ).toThrow();
  });
});
