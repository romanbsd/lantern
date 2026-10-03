import { PaidMediaDraftSpecSchema } from "@lantern/contracts";
import { describe, expect, it } from "vitest";
import { assessPaidMediaProviderDraft } from "../src/paid-media-provider-readiness.js";

const base = PaidMediaDraftSpecSchema.parse({
  bindingId: "11111111-1111-4111-8111-111111111111",
  campaignId: "22222222-2222-4222-8222-222222222222",
  objective: "web_conversion",
  audience: {
    countries: ["US"],
    languages: ["en"],
    platforms: ["web"],
    ageMin: 18,
    ageMax: null,
    estimatedSizeMin: 1000,
    estimatedSizeMax: 50000,
  },
  creatives: [
    {
      assetId: "33333333-3333-4333-8333-333333333333",
      contentSha256: "a".repeat(64),
    },
  ],
  landingUrl: "https://example.com/start",
  tracking: { utmSource: "google", utmMedium: "cpc", utmCampaign: "launch" },
  conversionEvent: "signup_completed",
  primaryMetricSeriesId: "44444444-4444-4444-8444-444444444444",
  guardrailMetricSeriesIds: [],
  startsAt: "2026-10-05T00:00:00.000Z",
  endsAt: "2026-10-08T00:00:00.000Z",
  currency: "USD",
  dailyBudgetMicros: "1000000",
  maxAuthorizedSpendMicros: "6000000",
  bidStrategy: "maximize_conversions",
  spendSemanticsRevision: "google@2026-09-conservative",
  assumptions: ["Baseline holds"],
  killConditions: ["Stop on tracking loss"],
});

describe("paid-media provider draft readiness", () => {
  it("describes a paused Google campaign shell but refuses complete-draft equivalence", () => {
    const assessment = assessPaidMediaProviderDraft({
      provider: "google",
      accountId: "1234567890",
      campaignName: "Launch",
      appleAppId: null,
      localDraftEligible: true,
      spec: base,
    });
    expect(assessment).toMatchObject({
      adapterVersion: "adport@0.6.1+lantern.1",
      completeDraftRepresentable: false,
      campaignShell: {
        tool: "google_create_campaign",
        input: {
          account_id: "1234567890",
          name: "Launch",
          daily_budget_micros: 1_000_000,
          channel_type: "SEARCH",
          status: "PAUSED",
        },
      },
      mappedFields: ["dailyBudgetMicros"],
      blockers: ["full_draft_mapping_incomplete"],
    });
    expect(assessment.unmappedFields).toContain("creatives");
    expect(assessment.unmappedFields).toContain("audience.countries");
    expect(assessment.unmappedFields).toContain("lifetimeBudgetMicros");
    expect(assessment.unmappedFields).toContain("maxAuthorizedSpendMicros");
    expect(assessment.campaignShell?.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("refuses to coerce app installs into a Google Search campaign", () => {
    const assessment = assessPaidMediaProviderDraft({
      provider: "google",
      accountId: "1234567890",
      campaignName: "Launch",
      appleAppId: null,
      localDraftEligible: true,
      spec: {
        ...base,
        objective: "app_install",
        audience: { ...base.audience, platforms: ["android"] },
      },
    });
    expect(assessment.campaignShell).toBeNull();
    expect(assessment.blockers).toContain(
      "campaign_shell_objective_unsupported",
    );
  });

  it("never offers even a partial shell after local policy rejects the draft", () => {
    const assessment = assessPaidMediaProviderDraft({
      provider: "google",
      accountId: "1234567890",
      campaignName: "Launch",
      appleAppId: null,
      localDraftEligible: false,
      spec: base,
    });
    expect(assessment.campaignShell).toBeNull();
    expect(assessment.blockers).toContain("local_draft_ineligible");
  });

  it("maps only a paused Apple shell when the app id and whole-unit budget are safe", () => {
    const spec = {
      ...base,
      objective: "app_install" as const,
      audience: { ...base.audience, platforms: ["ios"] as ["ios"] },
    };
    const request = {
      provider: "apple" as const,
      accountId: "apple-account",
      campaignName: "Launch",
      appleAppId: "123456789",
      localDraftEligible: true,
      spec,
    };
    const assessment = assessPaidMediaProviderDraft(request);
    expect(assessment.campaignShell).toMatchObject({
      tool: "apple_create_campaign",
      input: {
        account_id: "apple-account",
        adam_id: 123456789,
        countries_or_regions: ["US"],
        daily_budget: 1,
        currency: "USD",
        status: "PAUSED",
      },
    });
    expect(assessment.unmappedFields).not.toContain("audience.countries");
    expect(
      assessPaidMediaProviderDraft({ ...request, appleAppId: null }).blockers,
    ).toContain("apple_app_id_missing_or_invalid");
    expect(
      assessPaidMediaProviderDraft({
        ...request,
        spec: { ...spec, dailyBudgetMicros: "1250000" },
      }).campaignShell,
    ).toBeNull();
  });

  it("keeps Microsoft paused and rejects budgets that cannot round-trip safely", () => {
    const request = {
      provider: "microsoft" as const,
      accountId: "ms-account",
      campaignName: "Launch",
      appleAppId: null,
      localDraftEligible: true,
      spec: base,
    };
    const assessment = assessPaidMediaProviderDraft(request);
    expect(assessment.campaignShell).toBeNull();
    expect(assessment.mappedFields).toContain("dailyBudgetMicros");
    expect(assessment.blockers).toContain(
      "microsoft_time_zone_mapping_missing",
    );
    const unsafe = assessPaidMediaProviderDraft({
      ...request,
      spec: { ...base, dailyBudgetMicros: "9007199254740992" },
    });
    expect(unsafe.campaignShell).toBeNull();
    expect(unsafe.blockers).toContain("campaign_shell_budget_unrepresentable");
    const malformed = assessPaidMediaProviderDraft({
      ...request,
      spec: { ...base, dailyBudgetMicros: "not-micros" },
    });
    expect(malformed.campaignShell).toBeNull();
    expect(malformed.blockers).toContain(
      "campaign_shell_budget_unrepresentable",
    );
  });
});
