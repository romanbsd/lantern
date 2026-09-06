import {
  ApprovalSchema,
  ApplicationConfigurationSchema,
  type Approval,
} from "@lantern/contracts";
import type { Sql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";

type ApprovalRow = {
  id: string;
  application_id: string;
  asset_id: string;
  status: string;
  requested_at: Date;
  resolved_at: Date | null;
  resolved_by: string | null;
  reason: string | null;
  asset_title?: string | null;
  asset_channel?: string | null;
  asset_format?: string | null;
  asset_risk?: string | null;
};

export class AssetApprovalStateError extends Error {
  override readonly name = "AssetApprovalStateError";
}

export class AssetApprovalPolicyError extends Error {
  override readonly name = "AssetApprovalPolicyError";

  constructor(
    message: string,
    readonly requiredReviewers: number | null,
    readonly passingReviewers: number,
    readonly policyRevision: string,
    readonly modelReviewRequired = false,
    readonly passingModelReview = false,
  ) {
    super(message);
  }
}

export interface AssetApprovalStore {
  list(applicationId: string): Promise<readonly Approval[]>;
  resolve(
    applicationId: string,
    approvalId: string,
    status: "approved" | "rejected",
    actorId: string,
    reason: string | null,
  ): Promise<Approval>;
}

export class PostgresAssetApprovalStore implements AssetApprovalStore {
  constructor(private readonly sql: Sql) {}

  async list(applicationId: string): Promise<readonly Approval[]> {
    const rows = await this.sql<ApprovalRow[]>`
      SELECT a.id::text, a.application_id::text, a.asset_id::text, a.status,
             a.requested_at, a.resolved_at, a.resolved_by, a.reason,
             ast.title AS asset_title, ast.channel AS asset_channel,
             ast.format AS asset_format, ast.risk::text AS asset_risk
        FROM approvals a
        JOIN assets ast ON ast.application_id = a.application_id AND ast.id = a.asset_id
       WHERE a.application_id = ${applicationId}
       ORDER BY a.requested_at DESC
    `;
    return rows.map(mapApproval);
  }

  async resolve(
    applicationId: string,
    approvalId: string,
    status: "approved" | "rejected",
    actorId: string,
    reason: string | null,
  ): Promise<Approval> {
    const resolved = await this.sql.begin(async (transaction) => {
      const contexts = await transaction<
        Array<{
          asset_id: string;
          content_sha256: string;
          author_id: string;
          risk: "low" | "medium" | "high" | "prohibited";
          configuration: unknown;
        }>
      >`
        SELECT ap.asset_id::text, a.content_sha256, a.author_id, a.risk,
               c.configuration
          FROM approvals ap
          JOIN assets a
            ON a.application_id = ap.application_id AND a.id = ap.asset_id
          JOIN application_configurations c
            ON c.application_id = ap.application_id
         WHERE ap.application_id = ${applicationId} AND ap.id = ${approvalId}
           AND ap.status = 'pending'
         FOR UPDATE OF ap, a, c
      `;
      const context = contexts[0];
      if (!context) return null;
      if (status === "approved") {
        const configuration = ApplicationConfigurationSchema.parse(
          context.configuration,
        );
        const policy = configuration.contentReviewPolicy;
        const policyRevision = canonicalSha256(policy);
        if (context.risk === "prohibited") {
          throw new AssetApprovalPolicyError(
            "A prohibited-risk asset cannot be approved",
            null,
            0,
            policyRevision,
          );
        }
        const requiredReviewers = policy.requiredReviewers[context.risk];
        const counts = await transaction<
          Array<{
            passing_reviewers: string;
            passing_model_review: boolean;
          }>
        >`
          SELECT COUNT(*) FILTER (WHERE verdict = 'passed')::text AS passing_reviewers,
                 COALESCE(bool_or(review_kind = 'model' AND verdict = 'passed'), false)
                   AS passing_model_review
            FROM (
              SELECT DISTINCT ON (r.reviewer_id) r.reviewer_id, r.verdict,
                     r.review_kind
                FROM asset_reviews r
                JOIN asset_revisions ar
                  ON ar.application_id = r.application_id AND ar.id = r.asset_revision_id
               WHERE r.application_id = ${applicationId}
                 AND r.asset_id = ${context.asset_id}
                 AND ar.content_sha256 = ${context.content_sha256}
                 AND r.policy_revision_sha256 = ${policyRevision}
                 AND r.reviewer_id <> ${context.author_id}
               ORDER BY r.reviewer_id, r.created_at DESC, r.id DESC
            ) latest_reviews
        `;
        const passingReviewers = Number(counts[0]?.passing_reviewers ?? "0");
        const modelReviewRequired = policy.modelReviewRequiredFor.includes(
          context.risk,
        );
        const passingModelReview = counts[0]?.passing_model_review === true;
        if (
          passingReviewers < requiredReviewers ||
          (modelReviewRequired && !passingModelReview)
        ) {
          throw new AssetApprovalPolicyError(
            modelReviewRequired && !passingModelReview
              ? "Asset approval requires a passing model review for the current content and policy"
              : "Asset approval requires passing independent content reviews for the current content and policy",
            requiredReviewers,
            passingReviewers,
            policyRevision,
            modelReviewRequired,
            passingModelReview,
          );
        }
      }
      const rows = await transaction<ApprovalRow[]>`
        UPDATE approvals
           SET status = ${status}, resolved_at = clock_timestamp(),
               resolved_by = ${actorId}, reason = ${reason}
         WHERE application_id = ${applicationId} AND id = ${approvalId} AND status = 'pending'
        RETURNING id::text, application_id::text, asset_id::text, status,
                  requested_at, resolved_at, resolved_by, reason
      `;
      const approval = rows[0];
      if (!approval) return null;
      await transaction`
        UPDATE assets
           SET status = ${status === "approved" ? "approved" : "quality_rejected"},
               updated_at = clock_timestamp()
         WHERE application_id = ${applicationId} AND id = ${approval.asset_id}
      `;
      return mapApproval(approval);
    });
    if (!resolved) {
      throw new AssetApprovalStateError(
        "Asset approval is no longer pending or does not exist",
      );
    }
    return resolved;
  }
}

function mapApproval(row: ApprovalRow): Approval {
  return ApprovalSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    assetId: row.asset_id,
    status: row.status,
    requestedAt: row.requested_at.toISOString(),
    resolvedAt: row.resolved_at?.toISOString() ?? null,
    resolvedBy: row.resolved_by,
    reason: row.reason,
    ...(row.asset_title
      ? {
          assetTitle: row.asset_title,
          assetChannel: row.asset_channel ?? undefined,
          assetFormat: row.asset_format ?? undefined,
          assetRisk: row.asset_risk ?? undefined,
        }
      : {}),
  });
}
