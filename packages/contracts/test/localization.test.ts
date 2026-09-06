import { describe, expect, it } from "vitest";
import { CreativeVariantUpsertInputSchema } from "../src/index.js";

const content = {
  payload: {
    locale: "de-DE",
    slug: "pilze-sicher-zuechten",
    title: "Pilze sicher zuechten",
    excerpt: null,
    body: "Ein lokalisierter Leitfaden.",
    seo: {
      title: "Pilze sicher zuechten",
      description:
        "Ein praktischer Leitfaden fuer die sichere Pilzzucht zu Hause.",
      canonicalPath: "/learn/pilze-sicher-zuechten",
      noIndex: false,
    },
    media: [
      {
        providerMediaId: "hero-1",
        altText: "Pilzzucht",
        placement: "hero" as const,
      },
    ],
  },
  links: [{ href: "https://example.test/safety", label: "Sicherheit" }],
};

const base = {
  variantId: "11111111-1111-4111-8111-111111111111",
  sourceAssetId: "22222222-2222-4222-8222-222222222222",
  locale: "de-DE",
  expectedSourceContentSha256: "a".repeat(64),
  expectedVariantContentSha256: null,
  content,
  terminology: [{ source: "grow", target: "zuechten", caseSensitive: false }],
  fallbackLocale: null,
};

describe("localized creative contracts", () => {
  it("keeps translation, transcreation, and market claims explicit", () => {
    expect(
      CreativeVariantUpsertInputSchema.parse({
        ...base,
        mode: "translation",
        marketClaimEvidenceIds: [],
      }),
    ).toMatchObject({ locale: "de-DE", mode: "translation" });
    expect(() =>
      CreativeVariantUpsertInputSchema.parse({
        ...base,
        mode: "market_claim",
        marketClaimEvidenceIds: [],
      }),
    ).toThrow(/require evidence/);
    expect(() =>
      CreativeVariantUpsertInputSchema.parse({
        ...base,
        mode: "translation",
        marketClaimEvidenceIds: ["33333333-3333-4333-8333-333333333333"],
      }),
    ).toThrow(/must not use/);
  });

  it("rejects locale drift, unsafe links, malformed Unicode, and cyclic fallback", () => {
    expect(() =>
      CreativeVariantUpsertInputSchema.parse({
        ...base,
        mode: "transcreation",
        marketClaimEvidenceIds: [],
        content: { ...content, payload: { ...content.payload, locale: "fr" } },
      }),
    ).toThrow(/locale must match/);
    expect(() =>
      CreativeVariantUpsertInputSchema.parse({
        ...base,
        mode: "transcreation",
        marketClaimEvidenceIds: [],
        fallbackLocale: "de-DE",
      }),
    ).toThrow(/must differ/);
    expect(() =>
      CreativeVariantUpsertInputSchema.parse({
        ...base,
        mode: "transcreation",
        marketClaimEvidenceIds: [],
        content: { ...content, links: [{ href: "file:///tmp/x", label: "x" }] },
      }),
    ).toThrow(/HTTP or HTTPS/);
    expect(() =>
      CreativeVariantUpsertInputSchema.parse({
        ...base,
        mode: "transcreation",
        marketClaimEvidenceIds: [],
        content: {
          ...content,
          links: [{ href: "https://example.test", label: "bad\ud800" }],
        },
      }),
    ).toThrow(/well-formed Unicode/);
  });
});
