import { describe, expect, it } from "vitest";

import {
  BudgetLimitSchema,
  CreateApplicationRequestSchema,
  EvidenceReferenceSchema,
  ExperimentSchema,
  ExperimentOutcomeSchema,
  OpportunitySchema,
  PublishRequestSchema,
  SharedPatternSchema,
  MoneyMicrosSchema,
  ApplicationSchema,
} from "../src/index.js";

const applicationId = "550e8400-e29b-41d4-a716-446655440000";
const experimentId = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
const approvalId = "7ba7b810-9dad-11d1-80b4-00c04fd430c8";
const assetId = "8fa7b810-9dad-11d1-80b4-00c04fd430c8";
const sharedPatternId = "a0a7b810-9dad-11d1-80b4-00c04fd430c8";
const opportunityId = "a1a7b810-9dad-11d1-80b4-00c04fd430c8";
const hypothesisId = "a2a7b810-9dad-11d1-80b4-00c04fd430c8";
const now = "2026-01-01T00:00:00.000Z";

describe("strict schema contracts", () => {
  it("rejects unknown fields", () => {
    const validApplication = {
      id: applicationId,
      slug: "sample-application",
      name: "Sample",
      status: "active",
      defaultMonthlyBudgetMicros: "1000",
      timezone: "UTC",
      createdAt: now,
      updatedAt: now,
    };

    const invalid = {
      ...validApplication,
      unknownField: "nope",
    };

    const result = ApplicationSchema.safeParse(invalid);
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues[0]?.code).toBe("unrecognized_keys");
  });
});

describe("MoneyMicros schema", () => {
  it("accepts canonical micros integers as strings", () => {
    const result = MoneyMicrosSchema.safeParse("123456");
    expect(result.success).toBe(true);
  });

  it("rejects decimals and negative values", () => {
    const decimal = MoneyMicrosSchema.safeParse("12.34");
    expect(decimal.success).toBe(false);
    expect(decimal.error.issues[0]?.path).toEqual([]);
    expect(decimal.error.issues[0]?.code).toBe("invalid_format");

    const negative = MoneyMicrosSchema.safeParse("-5");
    expect(negative.success).toBe(false);
    expect(negative.error.issues[0]?.path).toEqual([]);
    expect(negative.error.issues[0]?.code).toBe("invalid_format");
  });

  it("rejects values outside PostgreSQL bigint range", () => {
    expect(MoneyMicrosSchema.safeParse("9223372036854775808").success).toBe(
      false,
    );
  });
});

describe("dynamic application contracts", () => {
  it("applies safe defaults without accepting credentials", () => {
    const parsed = CreateApplicationRequestSchema.parse({
      slug: "third-application",
      name: "Third Application",
      monthlyLimitMicros: "25000000",
      configuration: { productSummary: "A new product." },
    });
    expect(parsed).toMatchObject({
      timezone: "UTC",
      configuration: {
        publicHost: null,
        locale: "en",
        analytics: { ga4PropertyId: null, searchConsoleSiteUrl: null },
        contentPolicy: { allowedTopics: [], forbiddenTopics: [] },
      },
    });
    expect(
      CreateApplicationRequestSchema.safeParse({
        ...parsed,
        apiKey: "must-not-be-stored-here",
      }).success,
    ).toBe(false);
  });
});

describe("budget invariants", () => {
  it("enforces portfolio versus application budget applicationId rules", () => {
    const portfolioScope = BudgetLimitSchema.safeParse({
      applicationId: applicationId,
      scope: "portfolio",
      scopeId: "portfolio",
      monthlyLimitMicros: "1000",
      warningPercent: 80,
      enabled: true,
      updatedAt: now,
    });
    expect(portfolioScope.success).toBe(false);
    if (portfolioScope.success) return;
    expect(portfolioScope.error.issues[0]?.path).toEqual(["applicationId"]);
    expect(portfolioScope.error.issues[0]?.message).toBe(
      "Portfolio limits cannot belong to an application",
    );

    const nonPortfolioScope = BudgetLimitSchema.safeParse({
      applicationId: null,
      scope: "application",
      scopeId: "application",
      monthlyLimitMicros: "1000",
      warningPercent: 80,
      enabled: true,
      updatedAt: now,
    });
    expect(nonPortfolioScope.success).toBe(false);
    if (nonPortfolioScope.success) return;
    expect(nonPortfolioScope.error.issues[0]?.path).toEqual(["applicationId"]);
    expect(nonPortfolioScope.error.issues[0]?.message).toBe(
      "Non-portfolio limits require an application",
    );
  });

  it("accepts matching portfolio and non-portfolio budget shapes", () => {
    const portfolio = BudgetLimitSchema.safeParse({
      applicationId: null,
      scope: "portfolio",
      scopeId: "global",
      monthlyLimitMicros: "1000",
      warningPercent: 80,
      enabled: true,
      updatedAt: now,
    });
    expect(portfolio.success).toBe(true);

    const application = BudgetLimitSchema.safeParse({
      applicationId,
      scope: "application",
      scopeId: applicationId,
      monthlyLimitMicros: "1000",
      warningPercent: 80,
      enabled: true,
      updatedAt: now,
    });
    expect(application.success).toBe(true);
  });
});

describe("Opportunity schema", () => {
  it("requires observationIds to be non-empty", () => {
    const opportunity = OpportunitySchema.safeParse({
      id: opportunityId,
      applicationId,
      observedAt: now,
      observationIds: [],
      audience: "new users",
      topic: "Onboarding",
      whyNow: "Urgent",
      productConnection: "A/B flow",
      suggestedHypothesis: "Hypothesis text",
      estimatedHalfLifeDays: 30,
      confidence: 0.5,
      risk: "low",
    });
    expect(opportunity.success).toBe(false);
    if (opportunity.success) return;
    expect(opportunity.error.issues[0]?.path).toEqual(["observationIds"]);
    expect(opportunity.error.issues[0]?.code).toBe("too_small");
  });
});

describe("Experiment schema", () => {
  it("requires autonomy level to be exactly L1", () => {
    const base = {
      id: experimentId,
      applicationId,
      hypothesisId,
      title: "Checkout copy",
      status: "running",
      audience: "new",
      channel: "email",
      message: "message",
      mechanism: "A/B",
      assetIds: [],
      primaryMetric: "CTR",
      guardrails: ["ctr>0"],
      baseline: 1,
      target: 2,
      minimumSample: 250,
      timeboxDays: 30,
      budgetLimitMicros: "1000000",
      autonomyLevel: "L2",
      result: null,
      confidence: 0.9,
      decision: "pending",
      learning: null,
      createdAt: now,
      updatedAt: now,
    };

    const badAutonomy = ExperimentSchema.safeParse(base);
    expect(badAutonomy.success).toBe(false);
    if (badAutonomy.success) return;
    expect(badAutonomy.error.issues[0]?.path).toEqual(["autonomyLevel"]);
    expect(badAutonomy.error.issues[0]?.code).toBe("invalid_value");
  });

  it("accepts only L1 experiments and known statuses", () => {
    const valid = {
      id: experimentId,
      applicationId,
      hypothesisId,
      title: "Checkout copy",
      status: "approved",
      audience: "new",
      channel: "email",
      message: "message",
      mechanism: "A/B",
      assetIds: [],
      primaryMetric: "CTR",
      guardrails: ["ctr>0"],
      baseline: 1,
      target: 2,
      minimumSample: 250,
      timeboxDays: 30,
      budgetLimitMicros: "1000000",
      autonomyLevel: "L1",
      result: null,
      confidence: 0.9,
      decision: "pending",
      learning: null,
      createdAt: now,
      updatedAt: now,
    };

    expect(ExperimentSchema.safeParse(valid).success).toBe(true);

    const withInvalidStatus = ExperimentSchema.safeParse({
      ...valid,
      status: "invalid",
    });
    expect(withInvalidStatus.success).toBe(false);
    if (withInvalidStatus.success) return;
    expect(withInvalidStatus.error.issues[0]?.path).toEqual(["status"]);
    expect(withInvalidStatus.error.issues[0]?.code).toBe("invalid_value");
  });
});

describe("Evidence schema", () => {
  it("requires untrusted=true and sha256 content digest", () => {
    const base = {
      sourceUrl: "https://example.com/article",
      observedAt: now,
      excerpt: "Observed uplift",
      confidence: 0.7,
      contentSha256:
        "0000000000000000000000000000000000000000000000000000000000000000",
      untrusted: true,
    };

    expect(EvidenceReferenceSchema.safeParse(base).success).toBe(true);

    const requiresUntrusted = EvidenceReferenceSchema.safeParse({
      ...base,
      untrusted: false,
    });
    expect(requiresUntrusted.success).toBe(false);
    if (requiresUntrusted.success) return;
    expect(
      requiresUntrusted.error.issues.some(
        (issue) => issue.path.join(".") === "untrusted",
      ),
    ).toBe(true);
    expect(
      requiresUntrusted.error.issues.find(
        (issue) => issue.path.join(".") === "untrusted",
      )?.code,
    ).toBe("invalid_value");

    const requiresSha256 = EvidenceReferenceSchema.safeParse({
      ...base,
      contentSha256: "123",
      untrusted: true,
    });
    expect(requiresSha256.success).toBe(false);
    if (requiresSha256.success) return;
    expect(
      requiresSha256.error.issues.some(
        (issue) => issue.path.join(".") === "contentSha256",
      ),
    ).toBe(true);
    expect(
      requiresSha256.error.issues.find(
        (issue) => issue.path.join(".") === "contentSha256",
      )?.code,
    ).toBe("invalid_format");
  });
});

describe("PublishRequest schema", () => {
  it("requires all fields and rejects missing values", () => {
    const base = {
      applicationId,
      approvalId,
      assetId,
      idempotencyKey: "idem-key-001122334455",
    };

    const missingApplication = PublishRequestSchema.safeParse({
      approvalId,
      assetId,
      idempotencyKey: base.idempotencyKey,
    });
    expect(missingApplication.success).toBe(false);
    if (missingApplication.success) return;
    expect(missingApplication.error.issues[0]?.path).toEqual(["applicationId"]);
    expect(missingApplication.error.issues[0]?.code).toBe("invalid_type");

    const missingAsset = PublishRequestSchema.safeParse({
      applicationId,
      approvalId,
      idempotencyKey: base.idempotencyKey,
    });
    expect(missingAsset.success).toBe(false);
    if (missingAsset.success) return;
    expect(missingAsset.error.issues[0]?.path).toEqual(["assetId"]);

    const missingApproval = PublishRequestSchema.safeParse({
      applicationId,
      assetId,
      idempotencyKey: base.idempotencyKey,
    });
    expect(missingApproval.success).toBe(false);
    if (missingApproval.success) return;
    expect(missingApproval.error.issues[0]?.path).toEqual(["approvalId"]);

    const missingIdempotency = PublishRequestSchema.safeParse({
      applicationId,
      approvalId,
      assetId,
    });
    expect(missingIdempotency.success).toBe(false);
    if (missingIdempotency.success) return;
    expect(missingIdempotency.error.issues[0]?.path).toEqual([
      "idempotencyKey",
    ]);

    const valid = PublishRequestSchema.safeParse(base);
    expect(valid.success).toBe(true);
  });
});

describe("ExperimentOutcome schema", () => {
  const outcome = {
    toStatus: "won",
    result: 0.47,
    confidence: 0.96,
    decision: "scale",
    learning: "Activation improved without harming retention.",
    evidenceIds: ["b1a7b810-9dad-41d1-80b4-00c04fd430c8"],
  } as const;

  it("requires measured evidence and learning for terminal outcomes", () => {
    expect(ExperimentOutcomeSchema.safeParse(outcome).success).toBe(true);
    expect(
      ExperimentOutcomeSchema.safeParse({
        toStatus: "won",
        result: 0.47,
        confidence: 0.96,
        decision: "scale",
      }).success,
    ).toBe(false);
  });

  it("does not permit scaling a losing or inconclusive result", () => {
    const invalid = ExperimentOutcomeSchema.safeParse({
      ...outcome,
      toStatus: "lost",
    });
    expect(invalid.success).toBe(false);
    if (invalid.success) return;
    expect(invalid.error.issues[0]).toMatchObject({
      path: ["decision"],
      message: "Only a winning experiment can be scaled",
    });
  });
});

describe("SharedPattern schema", () => {
  it("requires minimumSampleMet and prohibitedFieldsRemoved to be true", () => {
    const base = {
      id: sharedPatternId,
      sourceApplicationId: applicationId,
      sourceExperimentIds: [experimentId],
      category: "hook",
      statement: "Pattern statement",
      confidence: 0.8,
      minimumSampleMet: true,
      lastValidatedAt: now,
      expiresAt: now,
      prohibitedFieldsRemoved: true,
    };

    const missingMinimum = SharedPatternSchema.safeParse({
      ...base,
      minimumSampleMet: false,
    });
    expect(missingMinimum.success).toBe(false);
    if (missingMinimum.success) return;
    expect(missingMinimum.error.issues[0]?.path).toEqual(["minimumSampleMet"]);
    expect(missingMinimum.error.issues[0]?.code).toBe("invalid_value");

    const missingProhibited = SharedPatternSchema.safeParse({
      ...base,
      prohibitedFieldsRemoved: false,
    });
    expect(missingProhibited.success).toBe(false);
    if (missingProhibited.success) return;
    expect(missingProhibited.error.issues[0]?.path).toEqual([
      "prohibitedFieldsRemoved",
    ]);
    expect(missingProhibited.error.issues[0]?.code).toBe("invalid_value");

    expect(SharedPatternSchema.safeParse(base).success).toBe(true);
  });
});
