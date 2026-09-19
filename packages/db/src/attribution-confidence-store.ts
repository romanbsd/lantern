import type {
  AttributionConfidenceAssessment,
  AttributionSubject,
  IdempotencyKey,
} from "@lantern/contracts";
import { AttributionConfidenceAssessmentSchema } from "@lantern/contracts";
import { attributionSubjectKey } from "@lantern/core";
import type { Sql } from "postgres";

type AssessmentRow = {
  id: string;
  company_id: string;
  application_id: string;
  subject: unknown;
  evaluator_name: string;
  evaluator_version: string;
  request_sha256: string;
  grade: string;
  dimensions: unknown;
  reason_codes: string[];
  authorized_uses: string[];
  evidence_ids: string[];
  evaluated_at: Date;
  supersedes_assessment_id: string | null;
  created_by: string;
};

export class AttributionConfidenceRequestConflictError extends Error {
  override readonly name = "AttributionConfidenceRequestConflictError";
}

export class AttributionConfidenceSupersessionError extends Error {
  override readonly name = "AttributionConfidenceSupersessionError";
}

export interface AttributionConfidenceStore {
  subjectExists(
    applicationId: string,
    subject: AttributionSubject,
  ): Promise<boolean>;
  create(
    assessment: AttributionConfidenceAssessment,
    idempotencyKey: IdempotencyKey,
  ): Promise<{
    assessment: AttributionConfidenceAssessment;
    replayed: boolean;
  }>;
  get(
    applicationId: string,
    id: string,
  ): Promise<AttributionConfidenceAssessment | null>;
  list(
    applicationId: string,
    subject: AttributionSubject,
  ): Promise<readonly AttributionConfidenceAssessment[]>;
}

export class PostgresAttributionConfidenceStore implements AttributionConfidenceStore {
  constructor(private readonly sql: Sql) {}

  async subjectExists(
    applicationId: string,
    subject: AttributionSubject,
  ): Promise<boolean> {
    switch (subject.kind) {
      case "lifecycle_measurement_plan":
        return this.exists(
          applicationId,
          "lifecycle_measurement_plans",
          "id",
          subject.planId,
        );
      case "external_action":
        return this.exists(
          applicationId,
          "external_actions",
          "id",
          subject.actionId,
        );
      case "experiment":
        return this.exists(
          applicationId,
          "experiments",
          "id",
          subject.experimentId,
        );
      case "publication":
        return this.exists(
          applicationId,
          "publications",
          "id",
          subject.publicationId,
        );
      case "release_train_transition": {
        const rows = await this.sql<Array<{ exists: boolean }>>`
          SELECT EXISTS (
            SELECT 1 FROM release_train_transitions
             WHERE application_id = ${applicationId}
               AND train_id = ${subject.trainId}
               AND sequence = ${subject.sequence}
          ) AS exists
        `;
        return rows[0]?.exists ?? false;
      }
    }
  }

  private async exists(
    applicationId: string,
    table:
      | "lifecycle_measurement_plans"
      | "external_actions"
      | "experiments"
      | "publications",
    _column: "id",
    id: string,
  ): Promise<boolean> {
    const rows =
      table === "lifecycle_measurement_plans"
        ? await this.sql<Array<{ exists: boolean }>>`
            SELECT EXISTS (SELECT 1 FROM lifecycle_measurement_plans WHERE application_id = ${applicationId} AND id = ${id}) AS exists
          `
        : table === "external_actions"
          ? await this.sql<Array<{ exists: boolean }>>`
              SELECT EXISTS (SELECT 1 FROM external_actions WHERE application_id = ${applicationId} AND id = ${id}) AS exists
            `
          : table === "experiments"
            ? await this.sql<Array<{ exists: boolean }>>`
                SELECT EXISTS (SELECT 1 FROM experiments WHERE application_id = ${applicationId} AND id = ${id}) AS exists
              `
            : await this.sql<Array<{ exists: boolean }>>`
                SELECT EXISTS (SELECT 1 FROM publications WHERE application_id = ${applicationId} AND id = ${id}) AS exists
              `;
    return rows[0]?.exists ?? false;
  }

  async create(
    assessment: AttributionConfidenceAssessment,
    idempotencyKey: IdempotencyKey,
  ): Promise<{
    assessment: AttributionConfidenceAssessment;
    replayed: boolean;
  }> {
    return this.sql.begin(async (transaction) => {
      await transaction`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${assessment.applicationId}:attribution:${idempotencyKey}`}, 0)
        )
      `;
      const priorByKey = await transaction<AssessmentRow[]>`
        SELECT id::text, company_id::text, application_id::text, subject,
               evaluator_name, evaluator_version, request_sha256, grade,
               dimensions, reason_codes, authorized_uses,
               evidence_ids::text[], evaluated_at,
               supersedes_assessment_id::text, created_by
          FROM attribution_confidence_assessments
         WHERE application_id = ${assessment.applicationId}
           AND idempotency_key = ${idempotencyKey}
         FOR UPDATE
      `;
      if (priorByKey[0]) {
        if (priorByKey[0].request_sha256 !== assessment.requestSha256)
          throw new AttributionConfidenceRequestConflictError(
            "Idempotency key is already bound to a different attribution request",
          );
        return { assessment: mapAssessment(priorByKey[0]), replayed: true };
      }

      if (assessment.supersedesAssessmentId) {
        const previous = await transaction<AssessmentRow[]>`
          SELECT id::text, company_id::text, application_id::text, subject,
                 evaluator_name, evaluator_version, request_sha256, grade,
                 dimensions, reason_codes, authorized_uses,
                 evidence_ids::text[], evaluated_at,
                 supersedes_assessment_id::text, created_by
            FROM attribution_confidence_assessments
           WHERE application_id = ${assessment.applicationId}
             AND id = ${assessment.supersedesAssessmentId}
           FOR SHARE
        `;
        if (
          !previous[0] ||
          attributionSubjectKey(mapAssessment(previous[0]).subject) !==
            attributionSubjectKey(assessment.subject)
        )
          throw new AttributionConfidenceSupersessionError(
            "Superseded assessment must exist in the application and have the same subject",
          );
      }

      const rows = await transaction<AssessmentRow[]>`
        INSERT INTO attribution_confidence_assessments (
          application_id, id, company_id, subject_type, subject_key, subject,
          evaluator_name, evaluator_version, idempotency_key, request_sha256,
          grade, dimensions, reason_codes, authorized_uses, evidence_ids,
          evaluated_at, supersedes_assessment_id, created_by
        ) VALUES (
          ${assessment.applicationId}, ${assessment.id}, ${assessment.companyId},
          ${assessment.subject.kind}, ${attributionSubjectKey(assessment.subject)},
          ${transaction.json(assessment.subject)}, ${assessment.evaluatorName},
          ${assessment.evaluatorVersion}, ${idempotencyKey}, ${assessment.requestSha256},
          ${assessment.grade}, ${transaction.json(assessment.dimensions)},
          ${transaction.array(assessment.reasonCodes)},
          ${transaction.array(assessment.authorizedUses)},
          ${transaction.array(assessment.evidenceIds)}::uuid[], ${assessment.evaluatedAt},
          ${assessment.supersedesAssessmentId}, ${assessment.createdBy}
        )
        ON CONFLICT (application_id, request_sha256) DO NOTHING
        RETURNING id::text, company_id::text, application_id::text, subject,
                  evaluator_name, evaluator_version, request_sha256, grade,
                  dimensions, reason_codes, authorized_uses,
                  evidence_ids::text[], evaluated_at,
                  supersedes_assessment_id::text, created_by
      `;
      if (rows[0])
        return { assessment: mapAssessment(rows[0]), replayed: false };
      const equivalent = await transaction<AssessmentRow[]>`
        SELECT id::text, company_id::text, application_id::text, subject,
               evaluator_name, evaluator_version, request_sha256, grade,
               dimensions, reason_codes, authorized_uses,
               evidence_ids::text[], evaluated_at,
               supersedes_assessment_id::text, created_by
          FROM attribution_confidence_assessments
         WHERE application_id = ${assessment.applicationId}
           AND request_sha256 = ${assessment.requestSha256}
      `;
      if (!equivalent[0])
        throw new Error("Equivalent attribution assessment disappeared");
      return { assessment: mapAssessment(equivalent[0]), replayed: true };
    });
  }

  async get(applicationId: string, id: string) {
    const rows = await this.sql<AssessmentRow[]>`
      SELECT id::text, company_id::text, application_id::text, subject,
             evaluator_name, evaluator_version, request_sha256, grade,
             dimensions, reason_codes, authorized_uses,
             evidence_ids::text[], evaluated_at,
             supersedes_assessment_id::text, created_by
        FROM attribution_confidence_assessments
       WHERE application_id = ${applicationId} AND id = ${id}
    `;
    return rows[0] ? mapAssessment(rows[0]) : null;
  }

  async list(applicationId: string, subject: AttributionSubject) {
    const rows = await this.sql<AssessmentRow[]>`
      SELECT id::text, company_id::text, application_id::text, subject,
             evaluator_name, evaluator_version, request_sha256, grade,
             dimensions, reason_codes, authorized_uses,
             evidence_ids::text[], evaluated_at,
             supersedes_assessment_id::text, created_by
        FROM attribution_confidence_assessments
       WHERE application_id = ${applicationId}
         AND subject_type = ${subject.kind}
         AND subject_key = ${attributionSubjectKey(subject)}
       ORDER BY evaluated_at DESC, id DESC
       LIMIT 100
    `;
    return rows.map(mapAssessment);
  }
}

function mapAssessment(row: AssessmentRow): AttributionConfidenceAssessment {
  return AttributionConfidenceAssessmentSchema.parse({
    id: row.id,
    companyId: row.company_id,
    applicationId: row.application_id,
    subject: row.subject,
    evaluatorName: row.evaluator_name,
    evaluatorVersion: row.evaluator_version,
    requestSha256: row.request_sha256,
    grade: row.grade,
    dimensions: row.dimensions,
    reasonCodes: row.reason_codes,
    authorizedUses: row.authorized_uses,
    evidenceIds: row.evidence_ids,
    evaluatedAt: row.evaluated_at.toISOString(),
    supersedesAssessmentId: row.supersedes_assessment_id,
    createdBy: row.created_by,
  });
}
