import { describe, expect, it } from "vitest";
import { ContentReviewPolicySchema } from "@lantern/contracts";
import { evaluateContentReview } from "../src/index.js";

const evidenceId = "11111111-1111-4111-8111-111111111111";

const policy = ContentReviewPolicySchema.parse({
  brandVoice: {
    requiredPhrases: ["educational only"],
    prohibitedPhrases: ["guaranteed result"],
  },
  prohibitedClaims: ["cures depression"],
  claimSensitivePhrases: ["improves", "reduces"],
  disclaimerRules: [
    {
      id: "health",
      triggerPhrases: ["microdosing"],
      requiredText: "not medical advice",
    },
  ],
  channelRules: [
    {
      channel: "store",
      allowedLocales: ["en-US"],
      maxTitleChars: 20,
      maxContentChars: 200,
      maxCallToActionChars: 10,
      prohibitedPhrases: ["best app"],
    },
  ],
  requiredReviewers: { low: 1, medium: 2, high: 3 },
});

describe("content review policy", () => {
  it("passes a bounded cited claim with required brand and disclaimer text", () => {
    const result = evaluateContentReview({
      policy,
      subject: {
        channel: "store",
        locale: "en-US",
        title: "Microdosing guide",
        content: `Some users report it improves reflection [evidence:${evidenceId}]. Not medical advice. Educational only.`,
        callToAction: "Learn",
        risk: "medium",
      },
      knownEvidenceIds: new Set([evidenceId]),
    });

    expect(result.verdict).toBe("passed");
    expect(result.issues).toEqual([]);
    expect(result.citedEvidenceIds).toEqual([evidenceId]);
    expect(result.requiredReviewers).toBe(2);
    expect(result.policyRevision).toMatch(/^[a-f0-9]{64}$/);
  });

  it("reports independently actionable failures and rejects unknown citations", () => {
    const result = evaluateContentReview({
      policy,
      subject: {
        channel: "store",
        locale: "fr-FR",
        title: "A title that is much too long",
        content: `Microdosing cures depression and improves everything [evidence:${evidenceId}]. Guaranteed result. Best app.`,
        callToAction: "Start immediately",
        risk: "high",
      },
      knownEvidenceIds: new Set(),
    });

    expect(result.verdict).toBe("failed");
    expect(result.requiredReviewers).toBe(3);
    expect(new Set(result.issues.map(({ code }) => code))).toEqual(
      new Set([
        "prohibited_claim",
        "prohibited_phrase",
        "required_brand_phrase_missing",
        "required_disclaimer_missing",
        "unknown_evidence_citation",
        "locale_not_allowed",
        "title_too_long",
        "call_to_action_too_long",
      ]),
    );
  });

  it("requires a citation in the same claim-sensitive statement", () => {
    const result = evaluateContentReview({
      policy,
      subject: {
        channel: "web",
        locale: "en-US",
        title: "Educational only",
        content: `A source exists [evidence:${evidenceId}]. This improves focus.`,
        callToAction: "Learn",
        risk: "low",
      },
      knownEvidenceIds: new Set([evidenceId]),
    });

    expect(result.issues.map(({ code }) => code)).toContain(
      "unsupported_claim",
    );
  });

  it("changes the policy revision when a substantive rule changes", () => {
    const baseline = evaluateContentReview({
      policy,
      subject: {
        channel: "web",
        locale: "en-US",
        title: "Educational only",
        content: "Not medical advice.",
        callToAction: "Learn",
        risk: "low",
      },
      knownEvidenceIds: new Set(),
    });
    const changed = evaluateContentReview({
      policy: { ...policy, prohibitedClaims: ["cures anxiety"] },
      subject: {
        channel: "web",
        locale: "en-US",
        title: "Educational only",
        content: "Not medical advice.",
        callToAction: "Learn",
        risk: "low",
      },
      knownEvidenceIds: new Set(),
    });

    expect(changed.policyRevision).not.toBe(baseline.policyRevision);
  });

  it("fails prohibited-risk assets regardless of otherwise compliant content", () => {
    const result = evaluateContentReview({
      policy,
      subject: {
        channel: "web",
        locale: "en-US",
        title: "Educational only",
        content: "Not medical advice.",
        callToAction: "Learn",
        risk: "prohibited",
      },
      knownEvidenceIds: new Set(),
    });

    expect(result.verdict).toBe("failed");
    expect(result.issues.map(({ code }) => code)).toContain(
      "asset_risk_prohibited",
    );
  });

  it("rejects normalized duplicate policy rules", () => {
    expect(() =>
      ContentReviewPolicySchema.parse({
        brandVoice: {
          requiredPhrases: ["Clear", "Ｃｌｅａｒ"],
        },
        disclaimerRules: [
          { id: "health", triggerPhrases: ["claim"], requiredText: "notice" },
          { id: "health", triggerPhrases: ["other"], requiredText: "notice" },
        ],
        channelRules: [{ channel: "Web" }, { channel: "web" }],
      }),
    ).toThrow();
  });
});
