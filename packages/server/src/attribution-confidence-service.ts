import { randomUUID } from "node:crypto";
import type { Evidence } from "@lantern/company-model";
import {
  ATTRIBUTION_CONFIDENCE_EVALUATOR_NAME,
  ATTRIBUTION_CONFIDENCE_EVALUATOR_VERSION,
  ATTRIBUTION_CONFIDENCE_EVIDENCE_SOURCE,
  AttributionObservationContentSchema,
  EvaluateAttributionConfidenceRequestSchema,
  type AttributionSubject,
  type EvaluateAttributionConfidenceRequest,
} from "@lantern/contracts";
import {
  ATTRIBUTION_CONFIDENCE_POLICY_VERSION,
  attributionSubjectKey,
  evaluateAttributionConfidence,
} from "@lantern/core";
import {
  canonicalSha256,
  type ApplicationStore,
  type AttributionConfidenceStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";

export class AttributionSubjectNotFoundError extends Error {
  override readonly name = "AttributionSubjectNotFoundError";
}

export class AttributionEvidenceInvalidError extends Error {
  override readonly name = "AttributionEvidenceInvalidError";
}

export interface AttributionEvidenceReader {
  get(applicationId: string, evidenceId: string): Promise<Evidence | null>;
}

export class AttributionConfidenceService {
  constructor(
    private readonly applications: Pick<ApplicationStore, "companyId">,
    private readonly evidence: AttributionEvidenceReader,
    private readonly assessments: AttributionConfidenceStore,
    private readonly audit: AuditRecorder,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async evaluate(
    applicationId: string,
    raw: EvaluateAttributionConfidenceRequest,
    actorId: string,
  ) {
    const request = EvaluateAttributionConfidenceRequestSchema.parse(raw);
    const companyId = await this.requireApplication(applicationId);
    if (!(await this.assessments.subjectExists(applicationId, request.subject)))
      throw new AttributionSubjectNotFoundError(
        "Attribution subject was not found",
      );

    const records = await Promise.all(
      request.evidenceIds.map((id) => this.evidence.get(applicationId, id)),
    );
    const resolved = records.map((record, index) => {
      if (!record)
        throw new AttributionEvidenceInvalidError(
          `Evidence ${String(request.evidenceIds[index] ?? "unknown")} is missing or unavailable`,
        );
      if (
        record.applicationId !== applicationId ||
        record.companyId !== companyId ||
        record.source !== ATTRIBUTION_CONFIDENCE_EVIDENCE_SOURCE ||
        record.createdBy.kind !== "service" ||
        !record.provenance.some(
          (item) => item.kind === "upstream" || item.kind === "tool",
        )
      )
        throw new AttributionEvidenceInvalidError(
          `Evidence ${record.id} is not an authorized attribution observation`,
        );
      const parsed = AttributionObservationContentSchema.safeParse(
        record.content,
      );
      if (!parsed.success)
        throw new AttributionEvidenceInvalidError(
          `Evidence ${record.id} has malformed attribution content`,
        );
      if (
        attributionSubjectKey(parsed.data.subject) !==
        attributionSubjectKey(request.subject)
      )
        throw new AttributionEvidenceInvalidError(
          `Evidence ${record.id} is unrelated to the requested subject`,
        );
      return {
        id: record.id,
        observedAt: record.observedAt,
        contentSha256: record.contentSha256,
        sourceKeys: [
          ...new Set(
            record.provenance
              .filter(
                (item) => item.kind === "upstream" || item.kind === "tool",
              )
              .map(
                (item) => `${item.source}@${item.revision ?? "unversioned"}`,
              ),
          ),
        ].sort(),
        content: parsed.data,
      };
    });

    const requestSha256 = canonicalSha256({
      evaluatorName: ATTRIBUTION_CONFIDENCE_EVALUATOR_NAME,
      evaluatorVersion: ATTRIBUTION_CONFIDENCE_EVALUATOR_VERSION,
      policyVersion: ATTRIBUTION_CONFIDENCE_POLICY_VERSION,
      applicationId,
      subject: request.subject,
      evidence: resolved
        .map((record) => ({
          id: record.id,
          contentSha256: record.contentSha256,
        }))
        .sort((left, right) => left.id.localeCompare(right.id)),
      supersedesAssessmentId: request.supersedesAssessmentId,
    });
    const assessment = evaluateAttributionConfidence({
      id: randomUUID(),
      companyId,
      applicationId,
      subject: request.subject,
      requestSha256,
      evidence: resolved,
      evaluatedAt: this.now().toISOString(),
      supersedesAssessmentId: request.supersedesAssessmentId,
      createdBy: actorId,
    });
    const stored = await this.assessments.create(
      assessment,
      request.idempotencyKey,
    );
    await this.audit({
      eventType: "attribution.confidence_evaluated",
      message: "Attribution confidence evaluated",
      applicationId,
      companyId,
      actor: { kind: "human", id: actorId },
      metadata: {
        assessmentId: stored.assessment.id,
        subjectType: stored.assessment.subject.kind,
        grade: stored.assessment.grade,
        evidenceCount: stored.assessment.evidenceIds.length,
        replayed: stored.replayed,
      },
    });
    return stored;
  }

  async get(applicationId: string, assessmentId: string) {
    await this.requireApplication(applicationId);
    return this.assessments.get(applicationId, assessmentId);
  }

  async list(applicationId: string, subject: AttributionSubject) {
    await this.requireApplication(applicationId);
    return this.assessments.list(applicationId, subject);
  }

  private async requireApplication(applicationId: string): Promise<string> {
    const companyId = await this.applications.companyId(applicationId as never);
    if (!companyId)
      throw new AttributionSubjectNotFoundError("Application was not found");
    return companyId;
  }
}
