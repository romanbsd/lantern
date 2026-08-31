import { describe, expect, it } from "vitest";

import {
  BudgetLimitSchema,
  CreateApplicationRequestSchema,
  EvidenceReferenceSchema,
  ExperimentSchema,
  OpportunitySchema,
  PublishRequestSchema,
  SharedPatternSchema,
  MoneyMicrosSchema,
  ProjectSchema,
} from "../src/index.js";

const projectId = "550e8400-e29b-41d4-a716-446655440000";
const experimentId = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
const approvalId = "7ba7b810-9dad-11d1-80b4-00c04fd430c8";
const assetId = "8fa7b810-9dad-11d1-80b4-00c04fd430c8";
const sharedPatternId = "a0a7b810-9dad-11d1-80b4-00c04fd430c8";
const opportunityId = "a1a7b810-9dad-11d1-80b4-00c04fd430c8";
const hypothesisId = "a2a7b810-9dad-11d1-80b4-00c04fd430c8";
const now = "2026-01-01T00:00:00.000Z";

describe("strict schema contracts", () => {
  it("rejects unknown fields", () => {
    const validProject = {
      id: projectId,
      slug: "sample-project",
      name: "Sample",
      status: "active",
      defaultMonthlyBudgetMicros: "1000",
      timezone: "UTC",
      createdAt: now,
      updatedAt: now,
    };

    const invalid = {
      ...validProject,
      unknownField: "nope",
    };

    const result = ProjectSchema.safeParse(invalid);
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
    expect(decimal.error.issues[0]?.code).toBe("invalid_string");

    const negative = MoneyMicrosSchema.safeParse("-5");
    expect(negative.success).toBe(false);
    expect(negative.error.issues[0]?.path).toEqual([]);
    expect(negative.error.issues[0]?.code).toBe("invalid_string");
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
  it("enforces portfolio versus project budget projectId rules", () => {
    const portfolioScope = BudgetLimitSchema.safeParse({
      projectId: projectId,
      scope: "portfolio",
      scopeId: "portfolio",
      monthlyLimitMicros: "1000",
      warningPercent: 80,
      enabled: true,
      updatedAt: now,
    });
    expect(portfolioScope.success).toBe(false);
    if (portfolioScope.success) return;
    expect(portfolioScope.error.issues[0]?.path).toEqual(["projectId"]);
    expect(portfolioScope.error.issues[0]?.message).toBe(
      "Portfolio limits cannot belong to a project",
    );

    const nonPortfolioScope = BudgetLimitSchema.safeParse({
      projectId: null,
      scope: "project",
      scopeId: "project",
      monthlyLimitMicros: "1000",
      warningPercent: 80,
      enabled: true,
      updatedAt: now,
    });
    expect(nonPortfolioScope.success).toBe(false);
    if (nonPortfolioScope.success) return;
    expect(nonPortfolioScope.error.issues[0]?.path).toEqual(["projectId"]);
    expect(nonPortfolioScope.error.issues[0]?.message).toBe(
      "Non-portfolio limits require a project",
    );
  });

  it("accepts matching portfolio and non-portfolio budget shapes", () => {
    const portfolio = BudgetLimitSchema.safeParse({
      projectId: null,
      scope: "portfolio",
      scopeId: "global",
      monthlyLimitMicros: "1000",
      warningPercent: 80,
      enabled: true,
      updatedAt: now,
    });
    expect(portfolio.success).toBe(true);

    const project = BudgetLimitSchema.safeParse({
      projectId,
      scope: "project",
      scopeId: projectId,
      monthlyLimitMicros: "1000",
      warningPercent: 80,
      enabled: true,
      updatedAt: now,
    });
    expect(project.success).toBe(true);
  });
});

describe("Opportunity schema", () => {
  it("requires observationIds to be non-empty", () => {
    const opportunity = OpportunitySchema.safeParse({
      id: opportunityId,
      projectId,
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
    expect(opportunity.error.issues[0]?.message).toBe(
      "Array must contain at least 1 element(s)",
    );
  });
});

describe("Experiment schema", () => {
  it("requires autonomy level to be exactly L1", () => {
    const base = {
      id: experimentId,
      projectId,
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
    expect(badAutonomy.error.issues[0]?.message).toBe(
      'Invalid literal value, expected "L1"',
    );
  });

  it("accepts only L1 experiments and known statuses", () => {
    const valid = {
      id: experimentId,
      projectId,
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
    expect(withInvalidStatus.error.issues[0]?.message).toBe(
      "Invalid enum value. Expected 'draft' | 'approved' | 'running' | 'insufficient_data' | 'won' | 'lost' | 'inconclusive' | 'scaled' | 'retired', received 'invalid'",
    );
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
      )?.message,
    ).toBe("Invalid literal value, expected true");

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
    ).toBe("invalid_string");
  });
});

describe("PublishRequest schema", () => {
  it("requires all fields and rejects missing values", () => {
    const base = {
      projectId,
      approvalId,
      assetId,
      idempotencyKey: "idem-key-001122334455",
    };

    const missingProject = PublishRequestSchema.safeParse({
      approvalId,
      assetId,
      idempotencyKey: base.idempotencyKey,
    });
    expect(missingProject.success).toBe(false);
    if (missingProject.success) return;
    expect(missingProject.error.issues[0]?.path).toEqual(["projectId"]);
    expect(missingProject.error.issues[0]?.message).toBe("Required");

    const missingAsset = PublishRequestSchema.safeParse({
      projectId,
      approvalId,
      idempotencyKey: base.idempotencyKey,
    });
    expect(missingAsset.success).toBe(false);
    if (missingAsset.success) return;
    expect(missingAsset.error.issues[0]?.path).toEqual(["assetId"]);

    const missingApproval = PublishRequestSchema.safeParse({
      projectId,
      assetId,
      idempotencyKey: base.idempotencyKey,
    });
    expect(missingApproval.success).toBe(false);
    if (missingApproval.success) return;
    expect(missingApproval.error.issues[0]?.path).toEqual(["approvalId"]);

    const missingIdempotency = PublishRequestSchema.safeParse({
      projectId,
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

describe("SharedPattern schema", () => {
  it("requires minimumSampleMet and prohibitedFieldsRemoved to be true", () => {
    const base = {
      id: sharedPatternId,
      sourceProjectId: projectId,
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
    expect(missingMinimum.error.issues[0]?.message).toBe(
      "Invalid literal value, expected true",
    );

    const missingProhibited = SharedPatternSchema.safeParse({
      ...base,
      prohibitedFieldsRemoved: false,
    });
    expect(missingProhibited.success).toBe(false);
    if (missingProhibited.success) return;
    expect(missingProhibited.error.issues[0]?.path).toEqual([
      "prohibitedFieldsRemoved",
    ]);
    expect(missingProhibited.error.issues[0]?.message).toBe(
      "Invalid literal value, expected true",
    );

    expect(SharedPatternSchema.safeParse(base).success).toBe(true);
  });
});
