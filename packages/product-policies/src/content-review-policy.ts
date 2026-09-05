import {
  ContentReviewIssueSchema,
  ContentReviewPolicySchema,
  type ContentReviewIssue,
  type ContentReviewPolicy,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";

const evidenceCitationPattern =
  /\[evidence:([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\]/gi;
const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

export type ContentReviewSubject = {
  channel: string;
  locale: string;
  title: string;
  content: string;
  callToAction: string;
  risk: "low" | "medium" | "high" | "prohibited";
};

export type ContentReviewEvaluation = {
  policy: ContentReviewPolicy;
  policyRevision: string;
  verdict: "passed" | "failed";
  issues: readonly ContentReviewIssue[];
  citedEvidenceIds: readonly string[];
  requiredReviewers: number;
};

export function evaluateContentReview(input: {
  policy: ContentReviewPolicy;
  subject: ContentReviewSubject;
  knownEvidenceIds: ReadonlySet<string>;
}): ContentReviewEvaluation {
  const policy = ContentReviewPolicySchema.parse(input.policy);
  const issues: ContentReviewIssue[] = [];
  const combined = [
    input.subject.title,
    input.subject.content,
    input.subject.callToAction,
  ].join("\n");
  const normalizedCombined = normalize(combined);
  const citedEvidenceIds = contentEvidenceCitations(input.subject);

  for (const phrase of policy.prohibitedClaims) {
    if (normalizedCombined.includes(normalize(phrase))) {
      issues.push(
        issue(
          "prohibited_claim",
          "content",
          phrase,
          `Prohibited claim: ${phrase}`,
        ),
      );
    }
  }
  for (const phrase of policy.brandVoice.prohibitedPhrases) {
    if (normalizedCombined.includes(normalize(phrase))) {
      issues.push(
        issue(
          "prohibited_phrase",
          "content",
          phrase,
          `Prohibited brand phrase: ${phrase}`,
        ),
      );
    }
  }
  for (const phrase of policy.brandVoice.requiredPhrases) {
    if (!normalizedCombined.includes(normalize(phrase))) {
      issues.push(
        issue(
          "required_brand_phrase_missing",
          "content",
          phrase,
          `Required brand phrase is missing: ${phrase}`,
        ),
      );
    }
  }
  for (const rule of policy.disclaimerRules) {
    if (
      rule.triggerPhrases.some((phrase) =>
        normalizedCombined.includes(normalize(phrase)),
      ) &&
      !normalizedCombined.includes(normalize(rule.requiredText))
    ) {
      issues.push(
        issue(
          "required_disclaimer_missing",
          "content",
          rule.id,
          `Required disclaimer is missing for rule ${rule.id}`,
        ),
      );
    }
  }

  const channelRule = policy.channelRules.find(
    (rule) => normalize(rule.channel) === normalize(input.subject.channel),
  );
  if (channelRule) {
    if (
      channelRule.allowedLocales.length > 0 &&
      !channelRule.allowedLocales.includes(input.subject.locale)
    ) {
      issues.push(
        issue(
          "locale_not_allowed",
          "locale",
          channelRule.channel,
          `Locale ${input.subject.locale} is not allowed for ${channelRule.channel}`,
        ),
      );
    }
    addLengthIssue(
      issues,
      "title",
      input.subject.title,
      channelRule.maxTitleChars,
    );
    addLengthIssue(
      issues,
      "content",
      input.subject.content,
      channelRule.maxContentChars,
    );
    addLengthIssue(
      issues,
      "callToAction",
      input.subject.callToAction,
      channelRule.maxCallToActionChars,
    );
    for (const phrase of channelRule.prohibitedPhrases) {
      if (normalizedCombined.includes(normalize(phrase))) {
        issues.push(
          issue(
            "prohibited_phrase",
            "content",
            `${channelRule.channel}:${phrase}`,
            `Phrase is prohibited for ${channelRule.channel}: ${phrase}`,
          ),
        );
      }
    }
  }

  for (const sentence of sentences(combined)) {
    if (
      policy.claimSensitivePhrases.some((phrase) =>
        normalize(sentence).includes(normalize(phrase)),
      ) &&
      extractEvidenceIds(sentence).length === 0
    ) {
      issues.push(
        issue(
          "unsupported_claim",
          "content",
          canonicalSha256(sentence),
          "A claim-sensitive statement has no inline evidence citation",
        ),
      );
    }
  }
  for (const evidenceId of citedEvidenceIds) {
    if (!input.knownEvidenceIds.has(evidenceId)) {
      issues.push(
        issue(
          "unknown_evidence_citation",
          "content",
          evidenceId,
          `Evidence citation is not available in this application: ${evidenceId}`,
        ),
      );
    }
  }
  if (input.subject.risk === "prohibited") {
    issues.push(
      issue(
        "asset_risk_prohibited",
        "risk",
        "prohibited",
        "Assets classified as prohibited cannot pass review",
      ),
    );
  }

  const uniqueIssues = [
    ...new Map(issues.map((value) => [value.fingerprint, value])).values(),
  ].sort((left, right) => left.fingerprint.localeCompare(right.fingerprint));
  return {
    policy,
    policyRevision: canonicalSha256(policy),
    verdict: uniqueIssues.length === 0 ? "passed" : "failed",
    issues: uniqueIssues,
    citedEvidenceIds,
    requiredReviewers:
      input.subject.risk === "prohibited"
        ? 5
        : policy.requiredReviewers[input.subject.risk],
  };
}

export function contentEvidenceCitations(
  subject: Pick<ContentReviewSubject, "title" | "content" | "callToAction">,
): readonly string[] {
  return extractEvidenceIds(
    [subject.title, subject.content, subject.callToAction].join("\n"),
  );
}

function extractEvidenceIds(value: string): string[] {
  return [
    ...new Set(
      [...value.matchAll(evidenceCitationPattern)].map((match) =>
        String(match[1]).toLowerCase(),
      ),
    ),
  ].sort();
}

function sentences(value: string): string[] {
  return value
    .split(/(?<=[.!?])\s+|\n+/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function normalize(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("en-US");
}

function issue(
  code: ContentReviewIssue["code"],
  field: ContentReviewIssue["field"],
  ruleId: string,
  message: string,
): ContentReviewIssue {
  return ContentReviewIssueSchema.parse({
    fingerprint: canonicalSha256({ code, field, ruleId }),
    code,
    severity: "error",
    field,
    message,
    ruleId,
  });
}

function addLengthIssue(
  issues: ContentReviewIssue[],
  field: "title" | "content" | "callToAction",
  value: string,
  maximum: number | undefined,
): void {
  if (
    maximum === undefined ||
    Array.from(graphemeSegmenter.segment(value)).length <= maximum
  )
    return;
  const code =
    field === "title"
      ? "title_too_long"
      : field === "content"
        ? "content_too_long"
        : "call_to_action_too_long";
  issues.push(
    issue(
      code,
      field,
      String(maximum),
      `${field} exceeds ${String(maximum)} characters`,
    ),
  );
}
