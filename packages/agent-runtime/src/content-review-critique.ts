import type { AgentResult, Run } from "@lantern/company-model";
import {
  AssetQualityReviewTaskSchema,
  ContentReviewCritiqueSchema,
  type AssetReview,
} from "@lantern/contracts";
import {
  AssetReviewConflictError,
  AssetReviewNotFoundError,
  canonicalSha256,
  type AssetReviewStore,
} from "@lantern/db";
import {
  contentEvidenceCitations,
  evaluateContentReview,
} from "@lantern/product-policies";
import { NonRetryableAgentError } from "./execution-error.js";

export class ContentReviewCritiqueProcessor {
  constructor(private readonly reviews: AssetReviewStore) {}

  async process(
    run: Run,
    result: AgentResult,
    source: { responseId: string; model: string },
  ): Promise<AssetReview | null> {
    if (run.capability !== "marketing.quality") {
      if (result.contentReviewCritique !== null) {
        throw invalid(
          "Only marketing.quality may return contentReviewCritique",
        );
      }
      return null;
    }
    const task = AssetQualityReviewTaskSchema.safeParse(run.input);
    const critique = ContentReviewCritiqueSchema.safeParse(
      result.contentReviewCritique,
    );
    if (!task.success || !critique.success) {
      throw invalid(
        "Quality review input and output must match their typed contracts",
      );
    }
    if (
      result.proposedActions.length > 0 ||
      result.delegationCandidates.length > 0 ||
      result.memoryCandidates.length > 0 ||
      result.lifecycleCandidates.observations.length > 0 ||
      result.lifecycleCandidates.opportunities.length > 0 ||
      result.lifecycleCandidates.hypotheses.length > 0
    ) {
      throw invalid("Quality review output must be side-effect free");
    }
    if (!run.roleRevision)
      throw invalid("Quality review run has no role revision");
    const context = await this.reviews.loadContext(
      run.applicationId,
      task.data.assetId,
    );
    if (!context)
      throw new AssetReviewNotFoundError("Reviewed asset no longer exists");
    const currentPolicyRevision = canonicalSha256(
      context.configuration.contentReviewPolicy,
    );
    if (
      context.asset.contentSha256 !== task.data.contentSha256 ||
      currentPolicyRevision !== task.data.policyRevision ||
      canonicalSha256(task.data.policy) !== task.data.policyRevision
    ) {
      throw new AssetReviewConflictError(
        "Asset content or review policy changed while the model review was running",
      );
    }
    const output = critique.data;
    if (
      output.assetId !== task.data.assetId ||
      output.contentSha256 !== task.data.contentSha256 ||
      output.policyRevision !== task.data.policyRevision ||
      output.locale !== task.data.locale
    ) {
      throw invalid("Model critique is not bound to the queued asset revision");
    }
    const allowedEvidence = new Set(task.data.evidenceIds);
    const readableEvidence = await this.reviews.modelEvidenceIds(
      run.applicationId,
      task.data.evidenceIds,
    );
    if (task.data.evidenceIds.some((id) => !readableEvidence.has(id))) {
      throw invalid(
        "Quality review input includes evidence unavailable to the model",
      );
    }
    const findingEvidence = output.findings.flatMap(
      (finding) => finding.evidenceIds,
    );
    if (findingEvidence.some((id) => !allowedEvidence.has(id))) {
      throw invalid(
        "Model critique cites evidence outside the queued review scope",
      );
    }
    if (
      output.verdict === "passed" &&
      output.findings.some((finding) => finding.severity === "error")
    ) {
      throw invalid("A passing model critique cannot contain error findings");
    }
    const knownEvidenceIds = await this.reviews.knownEvidenceIds(
      run.applicationId,
      contentEvidenceCitations(task.data.asset),
    );
    const evaluation = evaluateContentReview({
      policy: context.configuration.contentReviewPolicy,
      subject: { ...task.data.asset, locale: task.data.locale },
      knownEvidenceIds,
    });
    const queuedFingerprints = task.data.deterministicIssues
      .map(({ fingerprint }) => fingerprint)
      .sort();
    const currentFingerprints = evaluation.issues
      .map(({ fingerprint }) => fingerprint)
      .sort();
    if (
      evaluation.verdict !== "passed" ||
      JSON.stringify(queuedFingerprints) !== JSON.stringify(currentFingerprints)
    ) {
      throw new AssetReviewConflictError(
        "Deterministic review no longer matches the queued review",
      );
    }
    return this.reviews.record({
      applicationId: run.applicationId,
      assetId: task.data.assetId,
      request: { requestId: task.data.requestId, locale: task.data.locale },
      reviewerId: "agent:quality-compliance-editor",
      policy: evaluation.policy,
      policyRevision: evaluation.policyRevision,
      verdict: output.verdict === "passed" ? "passed" : "failed",
      issues: evaluation.issues,
      requiredReviewers: evaluation.requiredReviewers,
      expectedContentSha256: task.data.contentSha256,
      provenance: {
        runId: run.id,
        responseId: source.responseId,
        model: source.model,
        roleRevision: run.roleRevision,
        critique: output,
      },
    });
  }
}

function invalid(message: string): NonRetryableAgentError {
  return new NonRetryableAgentError(message);
}
