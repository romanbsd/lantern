import { describe, expect, it } from "vitest";
import { ApplicationConfigurationSchema } from "@lantern/contracts";
import { createHash } from "node:crypto";
import {
  citedIds,
  prepareMarketingProductContext,
  projectPromptContent,
} from "../src/marketing-prompt.js";

const observationId = "3e764a1b-2ebc-4284-9003-5fc8f88afa1e";

describe("marketing prompt projection", () => {
  it("reads observation ids cited by a task", () => {
    expect(
      citedIds({
        objective: `Using only observation ${observationId}, write one finding.`,
      }),
    ).toEqual([observationId]);
  });

  it("keeps the market summary and drops the long app list", () => {
    const content = {
      kind: "app_store_market_map",
      keyword: "mushroom growing",
      stats: { resultCount: 200, genre: "Education" },
      topApps: Array.from({ length: 80 }, (_, index) => ({
        name: `app-${String(index)}`,
        blurb: "x".repeat(40),
      })),
    };
    expect(JSON.stringify(content).length).toBeGreaterThan(4_000);

    const projected = projectPromptContent(content);

    expect(projected).toMatchObject({
      kind: "app_store_market_map",
      keyword: "mushroom growing",
      stats: { resultCount: 200 },
      topApps: { omitted: true, itemCount: 80, reason: "prompt_limit" },
    });
    expect(JSON.stringify(projected).length).toBeLessThanOrEqual(4_000);
  });

  it("omits a value that cannot be shrunk under the limit", () => {
    expect(projectPromptContent({ note: "x".repeat(5_000) })).toEqual({
      omitted: true,
      reason: "content_exceeds_prompt_limit",
    });
  });

  it("projects only scoped operator product data and hashes that exact projection", () => {
    const configuration = ApplicationConfigurationSchema.parse({
      productSummary: "A field guide for local mushroom growers",
      locale: "en",
      platforms: ["android"],
      publicHost: "guide.example.test",
      stores: { googlePlayPackage: "test.growers" },
      lifecycleStage: "launched",
      goals: [],
      analytics: { ga4PropertyId: "secret-analytics-marker" },
      repositories: [{ kind: "source", url: "https://github.test/private" }],
    });
    const state = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      companyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      status: "active" as const,
      controls: {
        externalActionsEnabled: false,
        modelActionsEnabled: false,
        publishingEnabled: false,
      },
      configuration,
    };
    const prepared = prepareMarketingProductContext(state, {
      applicationId: state.id,
      companyId: state.companyId,
    });
    const expected = {
      source: "current_application_configuration",
      classification:
        "operator_configured_product_context_not_observed_evidence",
      applicationId: state.id,
      companyId: state.companyId,
      productSummary: configuration.productSummary,
      locale: configuration.locale,
      locales: configuration.locales,
      platforms: configuration.platforms,
      publicHost: configuration.publicHost,
      packageIdentifiers: configuration.packageIdentifiers,
      stores: configuration.stores,
      lifecycleStage: configuration.lifecycleStage,
      goals: configuration.goals,
      contentPolicy: configuration.contentPolicy,
      contentReviewPolicy: configuration.contentReviewPolicy,
    };
    expect(prepared.context).toEqual(expected);
    expect(prepared.sha256).toBe(
      createHash("sha256").update(JSON.stringify(expected)).digest("hex"),
    );
    expect(JSON.stringify(prepared.context)).not.toContain(
      "secret-analytics-marker",
    );
    expect(JSON.stringify(prepared.context)).not.toContain("private");
    expect(() =>
      prepareMarketingProductContext(state, {
        applicationId: state.id,
        companyId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      }),
    ).toThrow("scope mismatch");
    const changed = prepareMarketingProductContext(
      {
        ...state,
        configuration: ApplicationConfigurationSchema.parse({
          ...configuration,
          productSummary: "A corrected product summary",
        }),
      },
      { applicationId: state.id, companyId: state.companyId },
    );
    expect(changed.sha256).not.toBe(prepared.sha256);
  });

  it("fails closed when configured constraints exceed the bounded prompt addition", () => {
    const state = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      companyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      status: "active" as const,
      controls: {
        externalActionsEnabled: false,
        modelActionsEnabled: false,
        publishingEnabled: false,
      },
      configuration: ApplicationConfigurationSchema.parse({
        productSummary: "Bounded product",
        contentPolicy: {
          forbiddenTopics: Array.from({ length: 100 }, () => "x".repeat(200)),
        },
      }),
    };
    expect(() =>
      prepareMarketingProductContext(state, {
        applicationId: state.id,
        companyId: state.companyId,
      }),
    ).toThrow("exceeds the prompt boundary limit");
  });
});
