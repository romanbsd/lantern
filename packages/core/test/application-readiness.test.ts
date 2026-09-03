import { describe, expect, it } from "vitest";
import {
  ApplicationConfigurationSchema,
  type ApplicationConfiguration,
} from "@lantern/contracts";
import { evaluateApplicationReadiness } from "../src/index.js";

const activationReady: ApplicationConfiguration =
  ApplicationConfigurationSchema.parse({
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
    ],
    stores: {
      appleAppId: "123456789",
      googlePlayPackage: "com.example.forestnotes",
    },
    analytics: {
      ga4PropertyId: "G-FORESTNOTES",
      firstPartyAnalyticsId: "forestnotes-site-1",
    },
    lifecycleStage: "launched",
    goals: [
      {
        slug: "retention",
        title: "Improve weekly journaling retention",
        description:
          "Increase the share of writers who journal again within a week.",
      },
    ],
    policyVersions: { product: "product-v1" },
    rolePackVersions: { marketing: "marketing-v1" },
  });

describe("application readiness", () => {
  it("reports a complete generated third application as activation-ready", () => {
    expect(evaluateApplicationReadiness(activationReady, "activation")).toEqual(
      { target: "activation", ready: true, issues: [] },
    );
  });

  it("reports a draft with only a primary host as PageSpeed-ready but not activation-ready", () => {
    const draft: ApplicationConfiguration =
      ApplicationConfigurationSchema.parse({
        productSummary: "A draft product.",
        hosts: { primary: "draft.example.com", additional: [] },
      });

    const pagespeed = evaluateApplicationReadiness(
      draft,
      "evidence.collect.pagespeed",
    );
    expect(pagespeed.ready).toBe(true);
    expect(pagespeed.issues).toEqual([]);

    const activation = evaluateApplicationReadiness(draft, "activation");
    expect(activation.ready).toBe(false);
    const codes = activation.issues.map((issue) => issue.code);
    expect(codes).toContain("activation.platform.missing");
    expect(codes).toContain("activation.goals.missing");
    expect(codes).toContain("activation.policyVersions.productMissing");
    expect(codes).toContain("activation.rolePackVersions.marketingMissing");
    expect(codes).toContain("activation.lifecycleStage.unsupported");
  });

  it("reports separate exact issues for missing iOS and Android identifiers", () => {
    const missingIdentifiers: ApplicationConfiguration = {
      ...activationReady,
      packageIdentifiers: { iosBundleId: null, androidPackageName: null },
    };

    const result = evaluateApplicationReadiness(
      missingIdentifiers,
      "activation",
    );
    expect(result.issues).toHaveLength(2);
    const ios = result.issues.find(
      (issue) =>
        issue.code === "activation.packageIdentifiers.iosBundleIdMissing",
    );
    expect(ios?.path).toBe("packageIdentifiers.iosBundleId");
    const android = result.issues.find(
      (issue) =>
        issue.code ===
        "activation.packageIdentifiers.androidPackageNameMissing",
    );
    expect(android?.path).toBe("packageIdentifiers.androidPackageName");
  });

  it("orders issues by code then path", () => {
    const draft: ApplicationConfiguration =
      ApplicationConfigurationSchema.parse({
        productSummary: "A draft product.",
        hosts: { primary: "draft.example.com", additional: [] },
      });

    const result = evaluateApplicationReadiness(draft, "activation");
    const keys = result.issues.map((issue) => `${issue.code}:${issue.path}`);
    expect(keys).toEqual([...keys].sort());
  });

  it("keeps PageSpeed readiness independent of analytics, stores, and repositories", () => {
    const minimal: ApplicationConfiguration =
      ApplicationConfigurationSchema.parse({
        productSummary: "A minimal product.",
        hosts: { primary: "minimal.example.com", additional: [] },
      });
    const result = evaluateApplicationReadiness(
      minimal,
      "evidence.collect.pagespeed",
    );
    expect(result.ready).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("reports PageSpeed not ready without a primary host", () => {
    const hostless: ApplicationConfiguration =
      ApplicationConfigurationSchema.parse({ productSummary: "No host." });
    const result = evaluateApplicationReadiness(
      hostless,
      "evidence.collect.pagespeed",
    );
    expect(result.ready).toBe(false);
    expect(result.issues).toEqual([
      {
        code: "evidence.collect.pagespeed.primaryHostMissing",
        path: "hosts.primary",
        message: "A primary public host is required for PageSpeed collection",
      },
    ]);
  });
});
