import {
  CustomerVoiceEvidenceContentSchema,
  SupportEventEvidenceContentSchema,
  SupportInvestigationConversationEvidenceContentSchema,
  SupportInvestigationEvidenceContentSchema,
  type ProductFeedbackCategory,
  type SupportProductMaterializeInput,
  type SupportProductSignalKind,
  type SupportProductSignalProposeInput,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";

export class SupportProductSignalPolicyError extends Error {
  override readonly name = "SupportProductSignalPolicyError";
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const supportLabelProposals = {
  bug: {
    label: "chatwoot:product-bug",
    statement:
      "Support case carries the product-bug label; a bug remains unverified.",
  },
  feature_request: {
    label: "chatwoot:product-feature-request",
    statement:
      "Support case carries the product-feature-request label; a feature request remains unverified.",
  },
  pain: {
    label: "chatwoot:product-pain",
    statement:
      "Support case carries the product-pain label; user pain remains unverified.",
  },
} as const;

export function supportLabelProposal(
  signalKind: keyof typeof supportLabelProposals,
  rawContent: unknown,
): { statement: string; revision: "support-label-v1" } {
  const parsed = SupportEventEvidenceContentSchema.safeParse(rawContent);
  if (
    !parsed.success ||
    parsed.data.eventKind !== "conversation_updated" ||
    parsed.data.direction !== "unknown" ||
    parsed.data.isPrivate ||
    parsed.data.contentState !== "not_applicable" ||
    parsed.data.text !== null ||
    parsed.data.attachmentCount !== 0 ||
    parsed.data.attachmentTypes.length !== 0 ||
    parsed.data.attachmentBytes !== 0 ||
    !parsed.data.providerUpdatedAt ||
    !Number.isFinite(Date.parse(parsed.data.providerUpdatedAt)) ||
    Date.parse(parsed.data.providerUpdatedAt) > Date.now() ||
    Date.parse(parsed.data.providerUpdatedAt) < Date.now() - 30 * 86400_000 ||
    !parsed.data.providerConversationId
  ) {
    throw new SupportProductSignalPolicyError(
      "support_label_source_ineligible",
      "Source is not an eligible metadata-only conversation update",
    );
  }
  const mapping = supportLabelProposals[signalKind];
  if (!parsed.data.labels.includes(mapping.label)) {
    throw new SupportProductSignalPolicyError(
      "support_label_missing",
      "Source case does not carry the selected product label",
    );
  }
  return { statement: mapping.statement, revision: "support-label-v1" };
}

const allowedEvidenceKinds = new Set([
  "support_event",
  "support_investigation",
  "support_investigation_conversation",
  "customer_voice",
]);

export type HydratedSupportSource = {
  id: string;
  applicationId: string;
  observedAt: string;
  expiresAt: string | null;
  contentSha256: string;
  content: unknown;
  invalidated: boolean;
};

export type AcceptedSupportSource = {
  id: string;
  observedAt: string;
  contentSha256: string;
};

export function supportSignalCanonicalSha256(
  input: Pick<
    SupportProductSignalProposeInput,
    | "signalKind"
    | "statement"
    | "sourceEvidenceIds"
    | "confidence"
    | "extractor"
    | "locale"
    | "appVersion"
    | "occurredAt"
    | "releaseId"
  >,
): string {
  return canonicalSha256({
    signalKind: input.signalKind,
    statement: input.statement,
    sourceEvidenceIds: [...input.sourceEvidenceIds].sort(),
    confidence: input.confidence,
    extractor: input.extractor,
    locale: input.locale,
    appVersion: input.appVersion,
    occurredAt: input.occurredAt,
    releaseId: input.releaseId,
  });
}

export function acceptSupportSources(input: {
  applicationId: string;
  sourceEvidenceIds: readonly string[];
  occurredAt: { start: string; end: string };
  sources: readonly HydratedSupportSource[];
  now: string;
}): AcceptedSupportSource[] {
  const byId = new Map(input.sources.map((source) => [source.id, source]));
  const uniqueIds = [...new Set(input.sourceEvidenceIds)];
  if (uniqueIds.length !== input.sourceEvidenceIds.length) {
    throw new SupportProductSignalPolicyError(
      "duplicate_evidence",
      "Duplicate evidence ids do not increase the source count",
    );
  }
  return uniqueIds.map((id) => {
    const source = byId.get(id);
    if (!source) {
      throw new SupportProductSignalPolicyError(
        "missing_evidence",
        "Source evidence does not exist",
      );
    }
    if (source.applicationId !== input.applicationId) {
      throw new SupportProductSignalPolicyError(
        "cross_application_evidence",
        "Source evidence belongs to another application",
      );
    }
    if (source.expiresAt !== null && source.expiresAt <= input.now) {
      throw new SupportProductSignalPolicyError(
        "expired_evidence",
        "Source evidence has expired",
      );
    }
    if (source.invalidated) {
      throw new SupportProductSignalPolicyError(
        "invalidated_evidence",
        "Source evidence has been deleted or invalidated",
      );
    }
    const accepted = acceptEvidenceContent(source);
    const observedAt = Date.parse(accepted.observedAt);
    if (
      observedAt < Date.parse(input.occurredAt.start) ||
      observedAt > Date.parse(input.occurredAt.end)
    ) {
      throw new SupportProductSignalPolicyError(
        "occurrence_range",
        "Source timestamp is outside the proposed occurrence range",
      );
    }
    return accepted;
  });
}

function acceptEvidenceContent(
  source: HydratedSupportSource,
): AcceptedSupportSource {
  const content = source.content;
  if (!content || typeof content !== "object" || Array.isArray(content)) {
    throw new SupportProductSignalPolicyError(
      "unsupported_evidence",
      "Source evidence content is not a support record",
    );
  }
  const kind = "kind" in content ? content.kind : null;
  if (typeof kind !== "string" || !allowedEvidenceKinds.has(kind)) {
    throw new SupportProductSignalPolicyError(
      "unsupported_evidence",
      "Source evidence kind is not support or authorized customer voice",
    );
  }
  const attachmentPath = attachmentPayloadPath(content);
  if (attachmentPath) {
    throw new SupportProductSignalPolicyError(
      "attachment_content",
      `Source evidence references raw attachment content at ${attachmentPath}`,
    );
  }
  if (kind === "support_event") {
    const parsed = SupportEventEvidenceContentSchema.parse(content);
    requireRedactedText(parsed.contentState, parsed.text);
    return accepted(source);
  }
  if (kind === "support_investigation") {
    const parsed = SupportInvestigationEvidenceContentSchema.parse(content);
    requireRedactedText(parsed.contentState, parsed.text);
    return accepted(source);
  }
  if (kind === "support_investigation_conversation") {
    SupportInvestigationConversationEvidenceContentSchema.parse(content);
    return accepted(source);
  }
  const parsed = CustomerVoiceEvidenceContentSchema.parse(content);
  if (
    parsed.sourceKind !== "support_summary" ||
    parsed.lifecycle !== "active"
  ) {
    throw new SupportProductSignalPolicyError(
      "unsupported_evidence",
      "Customer voice evidence must be an active support summary",
    );
  }
  return accepted(source);
}

function requireRedactedText(contentState: string, text: string | null): void {
  if (text !== null && contentState !== "redacted") {
    throw new SupportProductSignalPolicyError(
      "unredacted_evidence",
      "Retained support text must already be redacted",
    );
  }
}

function accepted(source: HydratedSupportSource): AcceptedSupportSource {
  return {
    id: source.id,
    observedAt: source.observedAt,
    contentSha256: source.contentSha256,
  };
}

function attachmentPayloadPath(value: unknown, path = "$"): string | null {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const found = attachmentPayloadPath(item, `${path}[${String(index)}]`);
      if (found) return found;
    }
    return null;
  }
  if (!value || typeof value !== "object") {
    if (typeof value !== "string") return null;
    return /^(?:https?:\/\/|data:|attachment:\/\/)/iu.test(value) ? path : null;
  }
  for (const [key, nested] of Object.entries(value)) {
    if (
      /^(?:attachment(?:url|href|content|data)|fileUrl|downloadUrl)$/iu.test(
        key,
      )
    ) {
      if (nested !== null && nested !== undefined) return `${path}.${key}`;
    }
    const found = attachmentPayloadPath(nested, `${path}.${key}`);
    if (found) return found;
  }
  return null;
}

export function feedbackCategoryForSignal(input: {
  signalKind: SupportProductSignalKind;
  mapping: Pick<
    SupportProductMaterializeInput,
    "painCategory" | "languageCategory" | "satisfactionCategory"
  >;
}): ProductFeedbackCategory {
  switch (input.signalKind) {
    case "bug":
    case "release_regression":
      return "bug_report";
    case "feature_request":
      return "feature_request";
    case "pain":
      if (!input.mapping.painCategory) {
        throw new SupportProductSignalPolicyError(
          "mapping_required",
          "Pain signals require an explicit usability or other mapping",
        );
      }
      return input.mapping.painCategory;
    case "language":
      if (!input.mapping.languageCategory) {
        throw new SupportProductSignalPolicyError(
          "mapping_required",
          "Language signals require an explicit content or other mapping",
        );
      }
      return input.mapping.languageCategory;
    case "satisfaction":
      if (!input.mapping.satisfactionCategory) {
        throw new SupportProductSignalPolicyError(
          "mapping_required",
          "Satisfaction signals require an explicit other mapping",
        );
      }
      return input.mapping.satisfactionCategory;
    default:
      throw new Error("Unsupported support signal kind", {
        cause: input.signalKind satisfies never,
      });
  }
}

export function clusterWindow(observedAt: readonly string[]): {
  firstSeenAt: string;
  lastSeenAt: string;
} {
  const sorted = [...observedAt].sort();
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (!first || !last) {
    throw new SupportProductSignalPolicyError(
      "empty_sources",
      "A cluster needs at least one source timestamp",
    );
  }
  return { firstSeenAt: first, lastSeenAt: last };
}
