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
  ApplicationConfigurationSchema,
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
    expect(decimal.error!.issues[0]?.path).toEqual([]);
    expect(decimal.error!.issues[0]?.code).toBe("invalid_format");

    const negative = MoneyMicrosSchema.safeParse("-5");
    expect(negative.success).toBe(false);
    expect(negative.error!.issues[0]?.path).toEqual([]);
    expect(negative.error!.issues[0]?.code).toBe("invalid_format");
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

function configRejected(value: unknown): boolean {
  return !ApplicationConfigurationSchema.safeParse(value).success;
}

describe("application configuration profile", () => {
  const forestNotes = {
    productSummary:
      "Forest Notes is a structured journal for garden observations.",
    contentPolicy: { allowedTopics: ["gardening"], forbiddenTopics: [] },
    platforms: ["ios", "android", "web"],
    packageIdentifiers: {
      iosBundleId: "com.example.forestnotes",
      androidPackageName: "com.example.forestnotes",
    },
    locales: { primary: "en", supported: ["en", "es"] },
    hosts: {
      primary: "forestnotes.example.com",
      additional: ["www.forestnotes.example.com"],
    },
    repositories: [
      { kind: "source", url: "https://git.example.com/forest-notes.git" },
      { kind: "website", url: "https://forestnotes.example.com" },
    ],
    stores: {
      appleAppId: "123456789",
      googlePlayPackage: "com.example.forestnotes",
    },
    analytics: {
      ga4PropertyId: "G-FORESTNOTES",
      searchConsoleSiteUrl: "https://forestnotes.example.com/",
      firstPartyAnalyticsId: "forestnotes-site-1",
    },
    lifecycleStage: "launched",
    goals: [
      {
        slug: "retention",
        title: "Improve weekly journaling retention",
        targetMetric: "week-one retention",
        description:
          "Increase the share of writers who journal again within a week.",
      },
      {
        slug: "new-writers",
        title: "Grow the writer base",
        targetMetric: "weekly signups",
        description: "Grow active journaling users each week.",
      },
    ],
    policyVersions: { product: "product-v1", safety: "safety-v1" },
    rolePackVersions: { marketing: "marketing-v1", growth: "growth-v1" },
  };

  const spore = {
    productSummary: "Spore is a privacy-first tracking product.",
    contentPolicy: { allowedTopics: ["privacy"], forbiddenTopics: [] },
    platforms: ["web"],
    packageIdentifiers: {
      iosBundleId: "com.example.spore",
      androidPackageName: "com.example.spore",
    },
    locales: { primary: "en", supported: ["en"] },
    hosts: { primary: "spore.example.com", additional: [] },
    repositories: [
      { kind: "source", url: "https://git.example.com/spore.git" },
    ],
    stores: { appleAppId: "223456789", googlePlayPackage: "com.example.spore" },
    analytics: {
      ga4PropertyId: "G-SPORE",
      searchConsoleSiteUrl: "https://spore.example.com/",
      firstPartyAnalyticsId: "spore-site-1",
    },
    lifecycleStage: "prelaunch",
    goals: [
      {
        slug: "activation",
        title: "Complete onboarding",
        description: "Drive a privacy-safe first record event.",
      },
    ],
    policyVersions: { product: "product-v1" },
    rolePackVersions: { marketing: "marketing-v1" },
  };

  const mycologist = {
    productSummary: "Mycologist is a privacy-conscious cultivation tracker.",
    contentPolicy: {
      allowedTopics: ["cultivation"],
      forbiddenTopics: [],
    },
    platforms: ["ios", "android"],
    packageIdentifiers: {
      iosBundleId: "com.example.mycologist",
      androidPackageName: "com.example.mycologist",
    },
    locales: { primary: "en", supported: ["en"] },
    hosts: { primary: "mycologist.example.com", additional: [] },
    repositories: [
      { kind: "source", url: "https://git.example.com/mycologist.git" },
      { kind: "ios", url: "https://github.com/example/mycologist-ios" },
    ],
    stores: {
      appleAppId: "323456789",
      googlePlayPackage: "com.example.mycologist",
    },
    analytics: {
      ga4PropertyId: "G-MYCOLOGIST",
      searchConsoleSiteUrl: "https://mycologist.example.com/",
      firstPartyAnalyticsId: "mycologist-site-1",
    },
    lifecycleStage: "launched",
    goals: [
      {
        slug: "batch-created",
        title: "Create first batch",
        targetMetric: "batches created",
        description: "Drive the first batch-created activation event.",
      },
    ],
    policyVersions: { product: "product-v1" },
    rolePackVersions: { marketing: "marketing-v1" },
  };

  it("parses Spore, Mycologist, and a generated third application identically", () => {
    for (const fixture of [spore, mycologist, forestNotes]) {
      expect(ApplicationConfigurationSchema.safeParse(fixture).success).toBe(
        true,
      );
    }
    const sporeParsed = ApplicationConfigurationSchema.parse(spore);
    const mycologistParsed = ApplicationConfigurationSchema.parse(mycologist);
    const forestNotesParsed = ApplicationConfigurationSchema.parse(forestNotes);
    const shape = (value: Record<string, unknown>) =>
      Object.keys(value).sort().join(",");
    expect(shape(forestNotesParsed)).toBe(shape(sporeParsed));
    expect(shape(forestNotesParsed)).toBe(shape(mycologistParsed));
  });

  it("parses a complete generated third application without product references", () => {
    const parsed = ApplicationConfigurationSchema.parse(forestNotes);
    const serialized = JSON.stringify(parsed).toLowerCase();
    expect(serialized).not.toContain("spore");
    expect(serialized).not.toContain("mycologist");
    expect(parsed.platforms).toEqual(["android", "ios", "web"]);
  });

  it("derives deterministic defaults from a minimal legacy configuration", () => {
    const parsed = ApplicationConfigurationSchema.parse({
      productSummary: "A legacy product.",
      locale: "fr",
      publicHost: "legacy.example.com",
    });
    expect(parsed).toMatchObject({
      locale: "fr",
      publicHost: "legacy.example.com",
      platforms: [],
      packageIdentifiers: { iosBundleId: null, androidPackageName: null },
      locales: { primary: "fr", supported: ["fr"] },
      hosts: { primary: "legacy.example.com", additional: [] },
      repositories: [],
      stores: { appleAppId: null, googlePlayPackage: null },
      lifecycleStage: "idea",
      goals: [],
      policyVersions: {},
      rolePackVersions: {},
    });
  });

  it("rejects conflicting legacy and normalized primary host or locale values", () => {
    const badHost = {
      ...forestNotes,
      publicHost: "conflict.example.com",
      hosts: { primary: "forestnotes.example.com", additional: [] },
    };
    expect(configRejected(badHost)).toBe(true);

    const badLocale = {
      ...forestNotes,
      locale: "de",
      locales: { primary: "en", supported: ["en"] },
    };
    expect(configRejected(badLocale)).toBe(true);
  });

  it("normalizes locale casing before comparing aliases and supported locales", () => {
    const parsed = ApplicationConfigurationSchema.parse({
      ...forestNotes,
      locale: "EN-us",
      locales: { primary: "en-US", supported: ["EN-US", "es"] },
    });
    expect(parsed.locale).toBe("en-us");
    expect(parsed.locales).toEqual({
      primary: "en-us",
      supported: ["en-us", "es"],
    });
    expect(
      configRejected({
        ...forestNotes,
        locales: { primary: "en-US", supported: ["en-US", "EN-us"] },
      }),
    ).toBe(true);
  });

  it("rejects duplicate platforms, locales, hosts, repository kinds, and goals", () => {
    const duplicatePlatforms = {
      ...forestNotes,
      platforms: ["ios", "ios"],
    };
    expect(configRejected(duplicatePlatforms)).toBe(true);

    const duplicateLocales = {
      ...forestNotes,
      locales: { primary: "en", supported: ["en", "en"] },
    };
    expect(configRejected(duplicateLocales)).toBe(true);

    const missingPrimaryLocale = {
      ...forestNotes,
      locales: { primary: "en", supported: ["es"] },
    };
    expect(configRejected(missingPrimaryLocale)).toBe(true);

    const duplicateHosts = {
      ...forestNotes,
      hosts: {
        primary: "forestnotes.example.com",
        additional: ["www.example.com", "www.example.com"],
      },
    };
    expect(configRejected(duplicateHosts)).toBe(true);

    const primaryInAdditional = {
      ...forestNotes,
      hosts: {
        primary: "forestnotes.example.com",
        additional: ["forestnotes.example.com"],
      },
    };
    expect(configRejected(primaryInAdditional)).toBe(true);

    const duplicateRepositoryKinds = {
      ...forestNotes,
      repositories: [
        { kind: "source", url: "https://git.example.com/a.git" },
        { kind: "source", url: "https://git.example.com/b.git" },
      ],
    };
    expect(configRejected(duplicateRepositoryKinds)).toBe(true);

    const duplicateGoalSlugs = {
      ...forestNotes,
      goals: [
        { slug: "retention", title: "One", description: "First" },
        { slug: "retention", title: "Two", description: "Second" },
      ],
    };
    expect(configRejected(duplicateGoalSlugs)).toBe(true);
  });

  it("rejects unsafe HTTP repository URLs", () => {
    const httpRepository = {
      ...forestNotes,
      repositories: [{ kind: "source", url: "http://git.example.com/a.git" }],
    };
    expect(configRejected(httpRepository)).toBe(true);
  });

  it("rejects repository URLs with embedded credentials", () => {
    for (const url of [
      "https://operator:password@git.example.com/repo.git",
      "https://token@git.example.com/repo.git",
    ]) {
      expect(
        configRejected({
          ...forestNotes,
          repositories: [{ kind: "source", url }],
        }),
      ).toBe(true);
    }
  });

  it("rejects empty policy/role revisions and unsupported lifecycle stages", () => {
    const emptyPolicy = {
      ...forestNotes,
      policyVersions: { product: "", safety: "safety-v1" },
    };
    expect(configRejected(emptyPolicy)).toBe(true);

    const emptyRolePack = {
      ...forestNotes,
      rolePackVersions: { marketing: "" },
    };
    expect(configRejected(emptyRolePack)).toBe(true);

    const unsupportedStage = {
      ...forestNotes,
      lifecycleStage: "unsupported",
    };
    expect(configRejected(unsupportedStage)).toBe(true);
  });

  it("serializes normalized configuration without undefined or secret-like values", () => {
    const serialized = JSON.stringify(
      ApplicationConfigurationSchema.parse(forestNotes),
    );
    expect(serialized).not.toContain("undefined");
    for (const forbidden of [
      "token",
      "password",
      "secret",
      "apiKey",
      "credential",
    ]) {
      expect(serialized.toLowerCase()).not.toContain(forbidden);
    }
  });
});
