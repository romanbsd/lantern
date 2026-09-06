import {
  ApplicationConfigurationSchema,
  AssetReviewSchema,
  AssetSchema,
  type ApplicationConfiguration,
  type Asset,
  type AssetReview,
  type AssetReviewRequest,
  type ContentReviewIssue,
  type ContentReviewCritique,
  type ContentReviewPolicy,
} from "@lantern/contracts";
import type { Sql, TransactionSql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";

export class AssetReviewNotFoundError extends Error {
  override readonly name = "AssetReviewNotFoundError";
}

export class AssetReviewConflictError extends Error {
  override readonly name = "AssetReviewConflictError";
}

export type AssetReviewContext = {
  asset: Asset;
  authorId: string;
  configuration: ApplicationConfiguration;
};

export type RecordAssetReviewInput = {
  applicationId: string;
  assetId: string;
  request: AssetReviewRequest;
  reviewerId: string;
  policy: ContentReviewPolicy;
  policyRevision: string;
  verdict: "passed" | "failed";
  issues: readonly ContentReviewIssue[];
  requiredReviewers: number;
  expectedContentSha256: string;
  provenance?: {
    runId: string;
    responseId: string;
    model: string;
    roleRevision: string;
    critique: ContentReviewCritique;
  };
};

type ReviewRow = {
  id: string;
  application_id: string;
  asset_id: string;
  request_id: string;
  request_sha256: string;
  content_sha256: string;
  policy_revision_sha256: string;
  locale: string;
  asset_risk: string;
  verdict: string;
  issues: unknown;
  review_kind: "deterministic" | "model";
  run_id: string | null;
  response_id: string | null;
  model: string | null;
  role_revision: string | null;
  critique: unknown;
  reviewer_id: string;
  previous_review_id: string | null;
  created_at: Date;
};

export interface AssetReviewStore {
  loadContext(
    applicationId: string,
    assetId: string,
  ): Promise<AssetReviewContext | null>;
  knownEvidenceIds(
    applicationId: string,
    evidenceIds: readonly string[],
  ): Promise<ReadonlySet<string>>;
  modelEvidenceIds(
    applicationId: string,
    evidenceIds: readonly string[],
  ): Promise<ReadonlySet<string>>;
  record(input: RecordAssetReviewInput): Promise<AssetReview>;
  list(applicationId: string, assetId: string): Promise<readonly AssetReview[]>;
}

export class PostgresAssetReviewStore implements AssetReviewStore {
  constructor(private readonly sql: Sql) {}

  async loadContext(
    applicationId: string,
    assetId: string,
  ): Promise<AssetReviewContext | null> {
    const rows = await this.sql<Array<Record<string, unknown>>>`
      SELECT a.id::text, a.application_id::text, a.experiment_id::text,
             a.status, a.channel, a.format, a.title, a.content,
             a.call_to_action, a.risk, a.content_sha256, a.author_id,
             a.created_at, a.updated_at, c.configuration
        FROM assets a
        JOIN application_configurations c ON c.application_id = a.application_id
       WHERE a.application_id = ${applicationId} AND a.id = ${assetId}
    `;
    const row = rows[0];
    if (!row) return null;
    return contextFromRow(row);
  }

  async knownEvidenceIds(
    applicationId: string,
    evidenceIds: readonly string[],
  ): Promise<ReadonlySet<string>> {
    if (evidenceIds.length === 0) return new Set();
    const rows = await this.sql<Array<{ id: string }>>`
      SELECT id::text
        FROM evidence_records
       WHERE application_id = ${applicationId} AND id = ANY(${evidenceIds}::uuid[])
    `;
    return new Set(rows.map(({ id }) => id));
  }

  async modelEvidenceIds(
    applicationId: string,
    evidenceIds: readonly string[],
  ): Promise<ReadonlySet<string>> {
    if (evidenceIds.length === 0) return new Set();
    const rows = await this.sql<Array<{ id: string }>>`
      SELECT evidence.id::text
        FROM evidence_records evidence
       WHERE evidence.application_id = ${applicationId}
         AND evidence.id = ANY(${evidenceIds}::uuid[])
         AND evidence.sensitivity IN ('public', 'internal')
         AND (
           evidence.source NOT LIKE 'customer_voice:%'
           OR EXISTS (
             SELECT 1 FROM customer_voice_items item
              WHERE item.application_id = evidence.application_id
                AND item.current_evidence_id = evidence.id
                AND item.lifecycle = 'active'
           )
         )
    `;
    return new Set(rows.map(({ id }) => id));
  }

  async list(
    applicationId: string,
    assetId: string,
  ): Promise<readonly AssetReview[]> {
    const rows = await this.sql<ReviewRow[]>`
      SELECT r.id::text, r.application_id::text, r.asset_id::text,
             r.request_id::text, r.request_sha256, ar.content_sha256,
             r.policy_revision_sha256, r.locale, r.asset_risk,
             r.verdict, r.issues, r.review_kind, r.run_id::text,
             r.response_id, r.model, r.role_revision, r.critique,
             r.reviewer_id, r.previous_review_id::text, r.created_at
        FROM asset_reviews r
        JOIN asset_revisions ar
          ON ar.application_id = r.application_id AND ar.id = r.asset_revision_id
       WHERE r.application_id = ${applicationId} AND r.asset_id = ${assetId}
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT 100
    `;
    const context = await this.loadContext(applicationId, assetId);
    if (!context) return [];
    return Promise.all(
      rows.map((row) =>
        hydrateReview(
          this.sql as unknown as TransactionSql,
          row,
          context.authorId,
          context.asset.risk === "prohibited"
            ? 5
            : context.configuration.contentReviewPolicy.requiredReviewers[
                context.asset.risk
              ],
          context.asset.risk !== "prohibited" &&
            context.configuration.contentReviewPolicy.modelReviewRequiredFor.includes(
              context.asset.risk,
            ),
        ),
      ),
    );
  }

  async record(input: RecordAssetReviewInput): Promise<AssetReview> {
    return this.sql.begin(async (transaction) => {
      await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${`asset-review:${input.applicationId}:${input.assetId}`}, 0))`;
      const contextRows = await transaction<Array<Record<string, unknown>>>`
        SELECT a.id::text, a.application_id::text, a.experiment_id::text,
               a.status, a.channel, a.format, a.title, a.content,
               a.call_to_action, a.risk, a.content_sha256, a.author_id,
               a.created_at, a.updated_at, c.configuration
          FROM assets a
          JOIN application_configurations c ON c.application_id = a.application_id
         WHERE a.application_id = ${input.applicationId} AND a.id = ${input.assetId}
         FOR UPDATE OF a, c
      `;
      const contextRow = contextRows[0];
      if (!contextRow) {
        throw new AssetReviewNotFoundError(
          "Asset does not exist in the requested application",
        );
      }
      const context = contextFromRow(contextRow);
      const currentPolicyRevision = canonicalSha256(
        context.configuration.contentReviewPolicy,
      );
      if (
        context.asset.contentSha256 !== input.expectedContentSha256 ||
        currentPolicyRevision !== input.policyRevision ||
        canonicalSha256(input.policy) !== input.policyRevision
      ) {
        throw new AssetReviewConflictError(
          "Asset content or review policy changed during review",
        );
      }
      if (context.authorId === input.reviewerId) {
        throw new AssetReviewConflictError(
          "An asset author cannot independently review the same asset",
        );
      }

      const requestSha256 = canonicalSha256({
        assetId: input.assetId,
        contentSha256: input.expectedContentSha256,
        locale: input.request.locale,
        policyRevision: input.policyRevision,
        reviewerId: input.reviewerId,
      });
      const existing = await transaction<ReviewRow[]>`
        SELECT r.id::text, r.application_id::text, r.asset_id::text,
               r.request_id::text, r.request_sha256, ar.content_sha256,
               r.policy_revision_sha256, r.locale, r.asset_risk,
               r.verdict, r.issues, r.review_kind, r.run_id::text,
               r.response_id, r.model, r.role_revision, r.critique, r.reviewer_id,
               r.previous_review_id::text, r.created_at
          FROM asset_reviews r
          JOIN asset_revisions ar
            ON ar.application_id = r.application_id AND ar.id = r.asset_revision_id
         WHERE r.application_id = ${input.applicationId}
           AND r.request_id = ${input.request.requestId}
      `;
      if (existing[0]) {
        if (existing[0].request_sha256 !== requestSha256) {
          throw new AssetReviewConflictError(
            "Review request id was reused for different input",
          );
        }
        return hydrateReview(
          transaction,
          existing[0],
          context.authorId,
          input.requiredReviewers,
          input.policy.modelReviewRequiredFor.includes(
            context.asset.risk as "low" | "medium" | "high",
          ),
        );
      }

      await transaction`
        INSERT INTO content_review_policies (
          application_id, revision_sha256, policy
        ) VALUES (
          ${input.applicationId}, ${input.policyRevision},
          ${transaction.json(input.policy)}
        ) ON CONFLICT (application_id, revision_sha256) DO NOTHING
      `;
      const revisions = await transaction<Array<{ id: string }>>`
        INSERT INTO asset_revisions (
          application_id, asset_id, revision, content_sha256, snapshot, author_id
        ) VALUES (
          ${input.applicationId}, ${input.assetId},
          COALESCE((
            SELECT MAX(revision) + 1 FROM asset_revisions
             WHERE application_id = ${input.applicationId} AND asset_id = ${input.assetId}
          ), 1),
          ${input.expectedContentSha256},
          ${transaction.json(context.asset)}, ${context.authorId}
        )
        ON CONFLICT (application_id, asset_id, content_sha256)
        DO UPDATE SET content_sha256 = EXCLUDED.content_sha256
        RETURNING id::text
      `;
      const revisionId = revisions[0]?.id;
      if (!revisionId) throw new Error("Asset revision returned no id");
      const previous = await transaction<Array<{ id: string }>>`
        SELECT id::text FROM asset_reviews
         WHERE application_id = ${input.applicationId} AND asset_id = ${input.assetId}
         ORDER BY created_at DESC, id DESC LIMIT 1
      `;
      const inserted = await transaction<ReviewRow[]>`
        INSERT INTO asset_reviews (
          application_id, request_id, request_sha256, asset_id,
          asset_revision_id, policy_revision_sha256, locale, asset_risk,
          verdict, issues, review_kind, run_id, response_id, model,
          role_revision, critique, reviewer_id, previous_review_id
        ) VALUES (
          ${input.applicationId}, ${input.request.requestId}, ${requestSha256},
          ${input.assetId}, ${revisionId}, ${input.policyRevision},
          ${input.request.locale}, ${context.asset.risk}, ${input.verdict},
          ${transaction.json(input.issues)}, ${input.provenance ? "model" : "deterministic"},
          ${input.provenance?.runId ?? null}, ${input.provenance?.responseId ?? null},
          ${input.provenance?.model ?? null}, ${input.provenance?.roleRevision ?? null},
          ${input.provenance ? transaction.json(input.provenance.critique) : null},
          ${input.reviewerId},
          ${previous[0]?.id ?? null}
        )
        RETURNING id::text, application_id::text, asset_id::text,
                  request_id::text, request_sha256,
                  ${input.expectedContentSha256}::text AS content_sha256,
                  policy_revision_sha256, locale, asset_risk, verdict, issues,
                  review_kind, run_id::text, response_id, model, role_revision,
                  critique, reviewer_id, previous_review_id::text, created_at
      `;
      const review = inserted[0];
      if (!review) throw new Error("Asset review returned no record");
      return hydrateReview(
        transaction,
        review,
        context.authorId,
        input.requiredReviewers,
        input.policy.modelReviewRequiredFor.includes(
          context.asset.risk as "low" | "medium" | "high",
        ),
      );
    });
  }
}

async function hydrateReview(
  transaction: TransactionSql,
  row: ReviewRow,
  authorId: string,
  requiredReviewers: number,
  modelReviewRequired: boolean,
): Promise<AssetReview> {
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
        SELECT DISTINCT ON (r.reviewer_id) r.reviewer_id, r.verdict, r.review_kind
          FROM asset_reviews r
          JOIN asset_revisions ar
            ON ar.application_id = r.application_id AND ar.id = r.asset_revision_id
         WHERE r.application_id = ${row.application_id}
           AND r.asset_id = ${row.asset_id}
           AND ar.content_sha256 = ${row.content_sha256}
           AND r.policy_revision_sha256 = ${row.policy_revision_sha256}
           AND r.reviewer_id <> ${authorId}
         ORDER BY r.reviewer_id, r.created_at DESC, r.id DESC
      ) latest_reviews
  `;
  const passingReviewers = Number(counts[0]?.passing_reviewers ?? "0");
  const passingModelReview = counts[0]?.passing_model_review === true;
  return AssetReviewSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    assetId: row.asset_id,
    requestId: row.request_id,
    contentSha256: row.content_sha256,
    policyRevision: row.policy_revision_sha256,
    locale: row.locale,
    assetRisk: row.asset_risk,
    verdict: row.verdict,
    issues: row.issues,
    reviewKind: row.review_kind,
    runId: row.run_id,
    responseId: row.response_id,
    model: row.model,
    roleRevision: row.role_revision,
    critique: row.critique,
    reviewerId: row.reviewer_id,
    previousReviewId: row.previous_review_id,
    requiredReviewers,
    passingReviewers,
    approvalReady:
      passingReviewers >= requiredReviewers &&
      (!modelReviewRequired || passingModelReview),
    createdAt: row.created_at.toISOString(),
  });
}

function contextFromRow(row: Record<string, unknown>): AssetReviewContext {
  return {
    asset: AssetSchema.parse({
      id: row.id,
      applicationId: row.application_id,
      experimentId: row.experiment_id,
      status: row.status,
      channel: row.channel,
      format: row.format,
      title: row.title,
      content: row.content,
      callToAction: row.call_to_action,
      risk: row.risk,
      contentSha256: row.content_sha256,
      createdAt: (row.created_at as Date).toISOString(),
      updatedAt: (row.updated_at as Date).toISOString(),
    }),
    authorId: String(row.author_id),
    configuration: ApplicationConfigurationSchema.parse(row.configuration),
  };
}
