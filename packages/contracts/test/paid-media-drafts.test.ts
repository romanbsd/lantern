import { describe, expect, it } from "vitest";
import {
  PaidMediaDraftAppendRequestSchema,
  PaidMediaDraftCreateRequestSchema,
  PaidMediaDraftSpecSchema,
  PaidMediaDraftWithdrawRequestSchema,
  PaidMediaLandingUrlSchema,
  PaidMediaMicrosSchema,
  PaidMediaProviderPreviewRequestSchema,
  PayloadOperatorCommandSchema,
} from "../src/index.js";

const primary = "33333333-3333-4333-8333-333333333333";

function spec(overrides: Record<string, unknown> = {}) {
  return {
    bindingId: "11111111-1111-4111-8111-111111111111",
    campaignId: "22222222-2222-4222-8222-222222222222",
    objective: "app_install",
    audience: {
      countries: ["US"],
      languages: ["en"],
      platforms: ["ios"],
      ageMin: 18,
      ageMax: null,
      estimatedSizeMin: 1000,
      estimatedSizeMax: 50000,
    },
    creatives: [
      {
        assetId: "44444444-4444-4444-8444-444444444444",
        contentSha256: "a".repeat(64),
      },
    ],
    landingUrl: "https://example.com/start",
    tracking: { utmSource: "google", utmMedium: "cpc", utmCampaign: "launch" },
    conversionEvent: "signup_completed",
    primaryMetricSeriesId: primary,
    guardrailMetricSeriesIds: [],
    startsAt: "2026-09-11T04:00:00.000Z",
    endsAt: "2026-09-14T04:00:00.000Z",
    currency: "USD",
    dailyBudgetMicros: "10000000",
    maxAuthorizedSpendMicros: "60000000",
    bidStrategy: "maximize_conversions",
    spendSemanticsRevision: "google@2026-09-conservative",
    assumptions: ["Installs convert at the baseline rate."],
    killConditions: [],
    ...overrides,
  };
}

const audience = spec().audience;
const rejects = (overrides: Record<string, unknown>) =>
  expect(PaidMediaDraftSpecSchema.safeParse(spec(overrides)).success).toBe(
    false,
  );

describe("paid-media draft contracts", () => {
  it("binds provider validation previews to an exact saved revision", () => {
    const command = {
      type: "paid_media.draft.provider_preview",
      applicationId: "11111111-1111-4111-8111-111111111111",
      draftId: "22222222-2222-4222-8222-222222222222",
      input: { expectedRevisionId: "33333333-3333-4333-8333-333333333333" },
    };
    expect(PayloadOperatorCommandSchema.parse(command)).toEqual(command);
    expect(PaidMediaProviderPreviewRequestSchema.safeParse({}).success).toBe(
      false,
    );
    expect(
      PayloadOperatorCommandSchema.safeParse({
        ...command,
        pending_operation_id: "apply",
      }).success,
    ).toBe(false);
    expect(
      PayloadOperatorCommandSchema.safeParse({
        ...command,
        input: { ...command.input, pending_operation_id: "apply" },
      }).success,
    ).toBe(false);
  });
  it("accepts only an application-scoped read of saved provider preview history", () => {
    const command = {
      type: "paid_media.draft.provider_preview_history",
      applicationId: "11111111-1111-4111-8111-111111111111",
      draftId: "22222222-2222-4222-8222-222222222222",
    };
    expect(PayloadOperatorCommandSchema.parse(command)).toEqual(command);
    expect(
      PayloadOperatorCommandSchema.safeParse({
        ...command,
        pending_operation_id: "apply",
      }).success,
    ).toBe(false);
    expect(
      PayloadOperatorCommandSchema.safeParse({ ...command, draftId: undefined })
        .success,
    ).toBe(false);
  });
  it("accepts a valid spec and defaults optional fields to null", () => {
    const parsed = PaidMediaDraftSpecSchema.parse(spec());
    expect(parsed).toMatchObject({
      experimentId: null,
      lifetimeBudgetMicros: null,
      bidCeilingMicros: null,
      tracking: { utmContent: null, utmTerm: null },
    });
  });

  it("accepts only canonical integer micros within bigint range", () => {
    for (const value of ["0", "1", "9223372036854775807"])
      expect(PaidMediaMicrosSchema.safeParse(value).success).toBe(true);
    for (const value of [
      "9223372036854775808",
      "01",
      "-1",
      "1.5",
      "1e6",
      " 1",
      "",
    ])
      expect(PaidMediaMicrosSchema.safeParse(value).success).toBe(false);
    rejects({ dailyBudgetMicros: 10_000_000 });
    rejects({ lifetimeBudgetMicros: "0" });
  });

  it("refuses recipient identities and audience membership", () => {
    for (const leak of [
      { emails: ["a@example.com"] },
      { deviceIds: ["device-1"] },
      { advertisingIds: ["idfa"] },
      { customerList: "list-1" },
      { members: ["user-1"] },
    ])
      rejects({ audience: { ...audience, ...leak } });
    rejects({ recipients: ["a@example.com"] });
  });

  it("validates audience ranges and duplicates", () => {
    rejects({ audience: { ...audience, countries: ["US", "US"] } });
    rejects({ audience: { ...audience, languages: ["en", "en"] } });
    rejects({ audience: { ...audience, platforms: ["ios", "ios"] } });
    rejects({ audience: { ...audience, ageMin: 30, ageMax: 20 } });
    rejects({
      audience: { ...audience, estimatedSizeMin: 10, estimatedSizeMax: 5 },
    });
  });

  it("allows only bare normalized HTTPS landing URLs", () => {
    expect(
      PaidMediaLandingUrlSchema.safeParse("https://example.com/start").success,
    ).toBe(true);
    for (const url of [
      "http://example.com/start",
      "https://user:pass@example.com/",
      "https://example.com:8443/",
      "https://example.com/start?utm_source=x",
      "https://example.com/start#frag",
      "https://EXAMPLE.com/start",
      "not a url",
    ])
      expect(PaidMediaLandingUrlSchema.safeParse(url).success).toBe(false);
  });

  it("refuses credential-like tracking values", () => {
    for (const utmCampaign of [
      "session-abc",
      "api_key",
      "a".repeat(24),
      "Launch",
    ])
      rejects({ tracking: { ...spec().tracking, utmCampaign } });
  });

  it("enforces cross-field rules", () => {
    rejects({ guardrailMetricSeriesIds: [primary] });
    rejects({ bidStrategy: "target_cpa" });
    expect(
      PaidMediaDraftSpecSchema.safeParse(
        spec({ bidStrategy: "target_cpa", bidCeilingMicros: "2000000" }),
      ).success,
    ).toBe(true);
    const creative = spec().creatives[0];
    rejects({ creatives: [creative, creative] });
  });

  it("requires request ids and positive expected revisions", () => {
    const requestId = "55555555-5555-4555-8555-555555555555";
    expect(
      PaidMediaDraftCreateRequestSchema.safeParse({ spec: spec() }).success,
    ).toBe(false);
    expect(
      PaidMediaDraftAppendRequestSchema.safeParse({
        requestId,
        expectedCurrentRevision: 0,
        spec: spec(),
      }).success,
    ).toBe(false);
    expect(
      PaidMediaDraftWithdrawRequestSchema.safeParse({
        requestId,
        expectedCurrentRevision: 1,
        reason: " ",
      }).success,
    ).toBe(false);
  });
});
