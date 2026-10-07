import { randomUUID } from "node:crypto";
import type { Sql, TransactionSql } from "postgres";
import {
  ApplicationConfigurationSchema,
  ApplicationIdSchema,
  SOCIAL_MANUAL_PUBLICATION_SOURCE,
  SocialExportMediaContextSchema,
  SocialExportPackageInputSchema,
  SocialExportPackageRevisionSchema,
  SocialExportPackageSchema,
  SocialExportPackageRequestSchema,
  SocialManualPublicationRequestSchema,
  SocialManualPublicationSchema,
  type SocialExportIssue,
  type SocialExportMediaContext,
  type SocialExportPackage,
  type SocialExportPackageRequest,
  type SocialExportPackageRevision,
  type SocialManualPublication,
  type SocialManualPublicationRequest,
} from "@lantern/contracts";
import {
  isSecretLike,
  resolveSocialDestination,
  socialConstraintPack,
  socialExportPackageSha256,
  socialUrlIssues,
  validateSocialExportPackage,
  type SocialExportDigestSubject,
} from "@lantern/core";
import type { Evidence } from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import { canonicalSha256 } from "./canonical-json.js";
import { insertCompanyEvent } from "./company-event-store.js";
import { recordEvidenceInTransaction } from "./evidence-store.js";

export class SocialExportNotFoundError extends Error {
  override readonly name = "SocialExportNotFoundError";
}

export class SocialExportConflictError extends Error {
  override readonly name = "SocialExportConflictError";
}

export class SocialConstraintPackNotFoundError extends Error {
  override readonly name = "SocialConstraintPackNotFoundError";
}

export class SocialExportValidationError extends Error {
  override readonly name = "SocialExportValidationError";
  constructor(readonly issues: readonly SocialExportIssue[]) {
    super(
      `Social export validation failed with ${String(issues.length)} issue(s)`,
    );
  }
}

type PackageBaseRow = {
  application_id: string;
  id: string;
  campaign_id: string;
  deliverable_id: string;
  request_id: string;
  request_sha256: string;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
};

type PackageListRow = PackageBaseRow & {
  revision: number | null;
  package_sha256: string | null;
};

type RevisionRow = {
  application_id: string;
  package_id: string;
  campaign_id: string;
  deliverable_id: string;
  revision: number;
  package_sha256: string;
  campaign_revision: number;
  deliverable_revision: number;
  constraint_pack_key: string;
  constraint_pack_revision: number;
  constraint_pack_platform: string;
  constraint_pack_placement: string;
  account_ref: string | null;
  locale: string;
  copy: string;
  thread: unknown;
  media: unknown;
  destination: unknown;
  scheduled_at: Date | string | null;
  checklist: unknown;
  source_evidence_ids: string[];
  request_id: string;
  request_sha256: string;
  created_by: string;
  created_at: Date | string;
};

type PublicationRow = {
  application_id: string;
  id: string;
  package_id: string;
  revision: number;
  package_sha256: string;
  remote_url: string;
  published_at: Date | string;
  remote_post_id: string | null;
  evidence_id: string;
  request_id: string;
  request_sha256: string;
  archived_by: string;
  archived_at: Date | string;
};

type CampaignRow = {
  id: string;
  version: number;
  status: string;
  starts_at: Date | null;
  ends_at: Date | null;
};

type DeliverableRow = {
  id: string;
  version: number;
  channel: string;
  due_at: Date | null;
  distribution: unknown;
};

type MediaContextRow = {
  asset_revision_id: string;
  asset_id: string;
  content_sha256: string;
  risk: "low" | "medium" | "high" | "prohibited";
  approval_status: "pending" | "approved" | "rejected" | null;
  passing_reviewers: number;
  passing_model_review: boolean;
};

type ApplicationConfiguration = ReturnType<
  typeof ApplicationConfigurationSchema.parse
>;

export interface SocialExportStore {
  listByCampaign(
    applicationId: string,
    campaignId: string,
  ): Promise<readonly SocialExportPackage[]>;
  getRevision(
    applicationId: string,
    packageId: string,
    revision: number,
  ): Promise<SocialExportPackageRevision>;
  create(
    applicationId: string,
    request: SocialExportPackageRequest,
    actorId: string,
  ): Promise<SocialExportPackageRevision>;
  archiveManualPublication(
    applicationId: string,
    packageId: string,
    revision: number,
    request: SocialManualPublicationRequest,
    actorId: string,
  ): Promise<SocialManualPublication>;
  getManualPublication(
    applicationId: string,
    packageId: string,
    revision: number,
  ): Promise<SocialManualPublication | null>;
}

export class PostgresSocialExportStore implements SocialExportStore {
  constructor(private readonly sql: Sql) {}

  async listByCampaign(
    applicationId: string,
    campaignId: string,
  ): Promise<readonly SocialExportPackage[]> {
    const rows = await this.sql<PackageListRow[]>`
      SELECT packages.application_id, packages.id, packages.campaign_id,
             packages.deliverable_id, packages.request_id,
             packages.request_sha256, packages.created_by, packages.created_at,
             packages.updated_at, latest.revision, latest.package_sha256
        FROM social_export_packages packages
        JOIN LATERAL (
          SELECT revisions.revision, revisions.package_sha256
            FROM social_export_package_revisions revisions
           WHERE revisions.application_id = packages.application_id
             AND revisions.package_id = packages.id
           ORDER BY revisions.revision DESC
           LIMIT 1
        ) latest ON true
       WHERE packages.application_id = ${applicationId}
         AND packages.campaign_id = ${campaignId}
       ORDER BY packages.created_at DESC, packages.id DESC
    `;
    return rows.map(mapPackage);
  }

  async getRevision(
    applicationId: string,
    packageId: string,
    revision: number,
  ): Promise<SocialExportPackageRevision> {
    return readSocialExportRevision(
      this.sql,
      applicationId,
      packageId,
      revision,
    );
  }

  async getManualPublication(
    applicationId: string,
    packageId: string,
    revision: number,
  ): Promise<SocialManualPublication | null> {
    const rows = await this.sql<PublicationRow[]>`
      SELECT * FROM social_manual_publications
       WHERE application_id = ${applicationId}
         AND package_id = ${packageId}
         AND revision = ${revision}
       LIMIT 1
    `;
    return rows[0] ? mapPublication(rows[0]) : null;
  }

  async create(
    rawApplicationId: string,
    rawRequest: SocialExportPackageRequest,
    actorId: string,
  ): Promise<SocialExportPackageRevision> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const request = SocialExportPackageRequestSchema.parse(rawRequest);
    normalizeLineEndings(request);
    const pack = socialConstraintPack(
      request.constraintPack.key,
      request.constraintPack.revision,
    );
    if (!pack) {
      throw new SocialConstraintPackNotFoundError(
        `Social constraint pack ${request.constraintPack.key}@${String(request.constraintPack.revision)} is not registered`,
      );
    }
    const requestSha256 = canonicalSha256(request);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`social-export:${applicationId}:${request.requestId}`}, 0))`;
      const repeated = await tx<RevisionRow[]>`
        SELECT * FROM social_export_package_revisions
         WHERE application_id = ${applicationId} AND request_id = ${request.requestId}
      `;
      if (repeated[0]) {
        if (repeated[0].request_sha256 !== requestSha256) {
          throw new SocialExportConflictError(
            "Social export request ID was reused with different content",
          );
        }
        return mapRevision(repeated[0]);
      }

      const owner = await tx<
        Array<{ company_id: string; configuration: unknown }>
      >`
        SELECT app.company_id::text AS company_id, config.configuration
          FROM applications app
          JOIN application_configurations config
            ON config.application_id = app.id
         WHERE app.id = ${applicationId}
         LIMIT 1
      `;
      if (!owner[0]) {
        throw new SocialExportNotFoundError("Application was not found");
      }
      const configuration = parseConfiguration(owner[0].configuration);

      const campaigns = await tx<CampaignRow[]>`
        SELECT id::text AS id, version, status, starts_at, ends_at
          FROM campaigns
         WHERE application_id = ${applicationId} AND id = ${request.campaignId}
         FOR UPDATE
      `;
      const campaignRow = campaigns[0];
      if (!campaignRow) {
        throw new SocialExportNotFoundError(
          "Campaign was not found in the requested application",
        );
      }
      const deliverables = await tx<DeliverableRow[]>`
        SELECT id::text AS id, version, channel, due_at, distribution
          FROM campaign_deliverables
         WHERE application_id = ${applicationId}
           AND campaign_id = ${request.campaignId}
           AND id = ${request.deliverableId}
         FOR UPDATE
      `;
      const deliverableRow = deliverables[0];
      if (!deliverableRow) {
        throw new SocialExportNotFoundError(
          "Deliverable was not found in the requested campaign",
        );
      }

      const mediaRevisionIds = [
        ...new Set(request.media.map((item) => item.assetRevisionId)),
      ];
      const mediaContexts = await this.loadMediaContexts(
        tx,
        applicationId,
        mediaRevisionIds,
        configuration,
      );
      const evidenceIds =
        request.sourceEvidenceIds.length === 0
          ? []
          : await tx<Array<{ id: string }>>`
              SELECT id::text AS id FROM evidence_records
               WHERE application_id = ${applicationId}
                 AND id = ANY(${request.sourceEvidenceIds}::uuid[])
            `;

      const input = SocialExportPackageInputSchema.parse({
        ...request,
        context: {
          campaign: {
            id: campaignRow.id,
            revision: campaignRow.version,
            status: campaignRow.status,
            startsAt: toIsoOrNull(campaignRow.starts_at),
            endsAt: toIsoOrNull(campaignRow.ends_at),
          },
          deliverable: {
            id: deliverableRow.id,
            revision: deliverableRow.version,
            channel: deliverableRow.channel,
            dueAt: toIsoOrNull(deliverableRow.due_at),
            scheduledAt: toIsoOrNull(
              distributionScheduledAt(deliverableRow.distribution),
            ),
          },
          media: mediaContexts,
          knownSourceEvidenceIds: evidenceIds.map((item) => item.id),
          supportedLocales: supportedLocales(configuration),
        },
      });
      const validation = validateSocialExportPackage(input, pack);
      if (!validation.valid) {
        throw new SocialExportValidationError(validation.issues);
      }

      const destination =
        request.destination === null
          ? null
          : resolveSocialDestination(request.destination);

      const packages = await tx<PackageBaseRow[]>`
        INSERT INTO social_export_packages (
          application_id, id, campaign_id, deliverable_id,
          request_id, request_sha256, created_by
        ) VALUES (
          ${applicationId}, ${randomUUID()}, ${request.campaignId},
          ${request.deliverableId}, ${request.requestId}, ${requestSha256},
          ${actorId}
        )
        ON CONFLICT (application_id, campaign_id, deliverable_id)
        DO UPDATE SET updated_at = now(), request_id = EXCLUDED.request_id,
                      request_sha256 = EXCLUDED.request_sha256
        RETURNING *
      `;
      const packageRow = packages[0];
      if (!packageRow) {
        throw new Error("Social export package insert returned no record");
      }
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`social-export-package:${applicationId}:${packageRow.id}`}, 0))`;
      const latest = await tx<Array<{ revision: number }>>`
        SELECT revision FROM social_export_package_revisions
         WHERE application_id = ${applicationId} AND package_id = ${packageRow.id}
         ORDER BY revision DESC LIMIT 1
      `;
      const revision = (latest[0]?.revision ?? 0) + 1;
      const now = new Date().toISOString();
      const digestSubject: SocialExportDigestSubject = {
        applicationId,
        packageId: packageRow.id,
        revision,
        campaignId: request.campaignId,
        campaignRevision: campaignRow.version,
        deliverableId: request.deliverableId,
        deliverableRevision: deliverableRow.version,
        constraintPack: {
          key: pack.key,
          revision: pack.revision,
          platform: pack.platform,
          placement: pack.placement,
        },
        accountRef: request.accountRef,
        locale: request.locale,
        copy: request.copy,
        thread: request.thread,
        media: request.media,
        destination,
        scheduledAt: request.scheduledAt,
        checklist: request.checklist,
        sourceEvidenceIds: request.sourceEvidenceIds,
      };
      const sha256 = socialExportPackageSha256(digestSubject);
      const inserted = await tx<RevisionRow[]>`
        INSERT INTO social_export_package_revisions (
          application_id, package_id, campaign_id, deliverable_id, revision,
          package_sha256, campaign_revision, deliverable_revision,
          constraint_pack_key, constraint_pack_revision,
          constraint_pack_platform, constraint_pack_placement,
          account_ref, locale, copy, thread, media, destination, scheduled_at,
          checklist, source_evidence_ids, request_id, request_sha256,
          created_by, created_at
        ) VALUES (
          ${applicationId}, ${packageRow.id}, ${request.campaignId},
          ${request.deliverableId}, ${revision}, ${sha256},
          ${digestSubject.campaignRevision}, ${digestSubject.deliverableRevision},
          ${pack.key}, ${pack.revision}, ${pack.platform}, ${pack.placement},
          ${request.accountRef}, ${request.locale}, ${request.copy},
          ${tx.json(request.thread)}, ${tx.json(request.media)},
          ${destination === null ? null : tx.json(destination)},
          ${request.scheduledAt}, ${tx.json(request.checklist)},
          ${request.sourceEvidenceIds}::uuid[],
          ${request.requestId}, ${requestSha256}, ${actorId}, ${now}
        ) RETURNING *
      `;
      const stored = inserted[0];
      if (!stored) {
        throw new Error("Social export revision insert returned no record");
      }
      await insertCompanyEvent(tx, {
        companyId: owner[0].company_id,
        applicationId,
        runId: null,
        eventType: "social_export.revision_created",
        aggregateType: "social_export_package",
        aggregateId: packageRow.id,
        idempotencyKey: request.requestId,
        payload: {
          actorId,
          campaignId: request.campaignId,
          deliverableId: request.deliverableId,
          constraintPackKey: pack.key,
          constraintPackRevision: pack.revision,
          revision,
          sha256,
        },
        occurredAt: now,
      });
      return mapRevision(stored);
    });
  }

  private async loadMediaContexts(
    tx: Sql,
    applicationId: string,
    revisionIds: readonly string[],
    configuration: ApplicationConfiguration,
  ): Promise<readonly SocialExportMediaContext[]> {
    if (revisionIds.length === 0) return [];
    const policy = configuration.contentReviewPolicy;
    const policyRevision = canonicalSha256(policy);
    const rows = await tx<MediaContextRow[]>`
      SELECT ar.id::text AS asset_revision_id, ar.asset_id::text,
             ar.content_sha256, a.risk, approval.status AS approval_status,
             COALESCE(review_counts.passing_reviewers, 0)::int AS passing_reviewers,
             COALESCE(review_counts.passing_model_review, false)
               AS passing_model_review
        FROM asset_revisions ar
        JOIN assets a
          ON a.application_id = ar.application_id AND a.id = ar.asset_id
        LEFT JOIN LATERAL (
          -- Approvals carry no content digest, so an approval only covers a
          -- revision when it was resolved after that revision was created.
          SELECT status FROM approvals
           WHERE application_id = ar.application_id AND asset_id = ar.asset_id
             AND a.content_sha256 = ar.content_sha256
             AND resolved_at >= ar.created_at
           ORDER BY requested_at DESC, id DESC LIMIT 1
        ) approval ON true
        LEFT JOIN LATERAL (
          SELECT COUNT(*) FILTER (WHERE latest.verdict = 'passed')::int
                   AS passing_reviewers,
                 COALESCE(
                   bool_or(latest.review_kind = 'model'
                           AND latest.verdict = 'passed'),
                   false
                 ) AS passing_model_review
            FROM (
              SELECT DISTINCT ON (reviews.reviewer_id)
                     reviews.reviewer_id, reviews.verdict, reviews.review_kind
                FROM asset_reviews reviews
               WHERE reviews.application_id = ar.application_id
                 AND reviews.asset_revision_id = ar.id
                 AND reviews.policy_revision_sha256 = ${policyRevision}
                 AND reviews.reviewer_id <> a.author_id
               ORDER BY reviews.reviewer_id, reviews.created_at DESC, reviews.id DESC
            ) latest
        ) review_counts ON true
       WHERE ar.application_id = ${applicationId}
         AND ar.id = ANY(${revisionIds}::uuid[])
       FOR UPDATE OF ar, a
    `;
    return rows.map((row) => {
      const requiredReviewers =
        row.risk === "prohibited" ? 5 : policy.requiredReviewers[row.risk];
      const modelReviewRequired =
        row.risk !== "prohibited" &&
        policy.modelReviewRequiredFor.includes(row.risk);
      return SocialExportMediaContextSchema.parse({
        assetId: row.asset_id,
        assetRevisionId: row.asset_revision_id,
        contentSha256: row.content_sha256,
        risk: row.risk,
        approvalStatus: row.approval_status,
        passingReviewers: row.passing_reviewers,
        requiredReviewers,
        modelReviewRequired,
        passingModelReview: row.passing_model_review,
      });
    });
  }

  async archiveManualPublication(
    rawApplicationId: string,
    packageId: string,
    revision: number,
    rawRequest: SocialManualPublicationRequest,
    actorId: string,
  ): Promise<SocialManualPublication> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const request = SocialManualPublicationRequestSchema.parse(rawRequest);
    if (request.remotePostId !== null && isSecretLike(request.remotePostId)) {
      throw new SocialExportValidationError([
        {
          code: "remote_post_id_secret_shaped",
          path: ["remotePostId"],
          message: "Remote post ID must not look like a credential",
        },
      ]);
    }
    const requestSha256 = canonicalSha256({ packageId, revision, ...request });
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`social-export-publication:${applicationId}:${request.requestId}`}, 0))`;
      const repeated = await tx<PublicationRow[]>`
        SELECT * FROM social_manual_publications
         WHERE application_id = ${applicationId} AND request_id = ${request.requestId}
      `;
      if (repeated[0]) {
        if (repeated[0].request_sha256 !== requestSha256) {
          throw new SocialExportConflictError(
            "Social export publication request ID was reused with different content",
          );
        }
        return mapPublication(repeated[0]);
      }

      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`social-export-package:${applicationId}:${packageId}:${String(revision)}`}, 0))`;
      const archived = await tx<PublicationRow[]>`
        SELECT * FROM social_manual_publications
         WHERE application_id = ${applicationId}
           AND package_id = ${packageId} AND revision = ${revision}
      `;
      if (archived[0]) {
        throw new SocialExportConflictError(
          "This package revision is already archived as published",
        );
      }

      const revisions = await tx<RevisionRow[]>`
        SELECT * FROM social_export_package_revisions
         WHERE application_id = ${applicationId}
           AND package_id = ${packageId} AND revision = ${revision}
      `;
      const stored = revisions[0];
      if (!stored) {
        throw new SocialExportNotFoundError(
          "Social export package revision was not found",
        );
      }
      if (stored.package_sha256 !== request.packageSha256) {
        throw new SocialExportConflictError(
          "Requested package digest does not match the exact revision",
        );
      }

      const publishedAtMs = Date.parse(request.publishedAt);
      const revisionCreatedAtMs = new Date(stored.created_at).getTime();
      const nowMs = Date.now();
      if (publishedAtMs < revisionCreatedAtMs) {
        throw new SocialExportValidationError([
          {
            code: "published_before_package_revision",
            path: ["publishedAt"],
            message: "Publication cannot predate the exported package revision",
          },
        ]);
      }
      if (publishedAtMs > nowMs + 5 * 60 * 1_000) {
        throw new SocialExportValidationError([
          {
            code: "published_in_future",
            path: ["publishedAt"],
            message: "Publication is beyond the allowed clock-skew window",
          },
        ]);
      }

      const issues = socialUrlIssues(
        request.remoteUrl,
        ["remoteUrl"],
        false,
      ).map((item) => ({ ...item, code: `remote_url_${item.code}` }));
      if (issues.length > 0) {
        throw new SocialExportValidationError(issues);
      }

      const owner = await tx<Array<{ company_id: string }>>`
        SELECT company_id::text AS company_id FROM applications WHERE id = ${applicationId}
      `;
      if (!owner[0]) {
        throw new SocialExportNotFoundError("Application was not found");
      }

      const now = new Date().toISOString();
      const content = {
        kind: "social_manual_publication",
        packageId,
        revision,
        packageSha256: stored.package_sha256,
        campaignId: stored.campaign_id,
        deliverableId: stored.deliverable_id,
        remoteUrl: request.remoteUrl,
        publishedAt: request.publishedAt,
        remotePostId: request.remotePostId,
      };
      const contentSha256 = canonicalSha256(content);
      const evidence = parseCompanyDefinition<Evidence>("Evidence", {
        id: randomUUID(),
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId: owner[0].company_id,
        applicationId,
        createdAt: now,
        createdBy: { kind: "human", id: actorId },
        traceId: randomUUID(),
        causationId: null,
        correlationId: null,
        provenance: [
          {
            kind: "human",
            source: SOCIAL_MANUAL_PUBLICATION_SOURCE,
            observedAt: request.publishedAt,
            contentSha256,
          },
        ],
        source: SOCIAL_MANUAL_PUBLICATION_SOURCE,
        observedAt: request.publishedAt,
        content,
        contentSha256,
        confidence: 1,
        sensitivity: "internal",
        artifactId: null,
        expiresAt: null,
      });
      const recorded = await recordEvidenceInTransaction(tx, evidence);

      const inserted = await tx<PublicationRow[]>`
        INSERT INTO social_manual_publications (
          application_id, id, package_id, revision, package_sha256,
          remote_url, published_at, remote_post_id, evidence_id,
          request_id, request_sha256, archived_by, archived_at
        ) VALUES (
          ${applicationId}, ${randomUUID()}, ${packageId}, ${revision},
          ${stored.package_sha256}, ${request.remoteUrl},
          ${request.publishedAt}, ${request.remotePostId}, ${recorded.id},
          ${request.requestId}, ${requestSha256}, ${actorId}, ${now}
        ) RETURNING *
      `;
      const publication = inserted[0];
      if (!publication) {
        throw new Error("Social manual publication insert returned no record");
      }
      await insertCompanyEvent(tx, {
        companyId: owner[0].company_id,
        applicationId,
        runId: null,
        eventType: "social_export.manual_publication_archived",
        aggregateType: "social_export_package",
        aggregateId: packageId,
        idempotencyKey: request.requestId,
        payload: {
          actorId,
          revision,
          packageSha256: stored.package_sha256,
          evidenceId: recorded.id,
          publishedAt: request.publishedAt,
        },
        occurredAt: now,
      });
      return mapPublication(publication);
    });
  }
}

function parseConfiguration(value: unknown): ApplicationConfiguration {
  return ApplicationConfigurationSchema.parse(value);
}

/**
 * Normalize operator-supplied copy to LF before the request digest is
 * computed, so identical content with different line endings packages once.
 */
function normalizeLineEndings(request: SocialExportPackageRequest): void {
  const toLf = (value: string): string =>
    value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  request.copy = toLf(request.copy);
  for (const item of request.thread) {
    item.text = toLf(item.text);
  }
  for (const item of request.media) {
    if (item.altText !== null) {
      item.altText = toLf(item.altText);
    }
  }
  for (const entry of request.checklist) {
    if (entry.reason !== null) {
      entry.reason = toLf(entry.reason);
    }
  }
  if (request.destination !== null) {
    request.destination.url = toLf(request.destination.url);
    const utm = request.destination.utm;
    utm.source = toLf(utm.source);
    utm.medium = toLf(utm.medium);
    utm.campaign = toLf(utm.campaign);
    if (utm.content !== null) utm.content = toLf(utm.content);
    if (utm.term !== null) utm.term = toLf(utm.term);
  }
}

function supportedLocales(
  configuration: ApplicationConfiguration,
): readonly string[] {
  return configuration.locales.supported;
}

function distributionScheduledAt(distribution: unknown): unknown {
  if (
    distribution !== null &&
    typeof distribution === "object" &&
    "scheduledAt" in distribution
  ) {
    return distribution.scheduledAt;
  }
  return null;
}

function toIsoOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return new Date(value).toISOString();
  throw new Error(`Cannot derive a timestamp from ${typeof value}`);
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

function mapPackage(row: PackageListRow): SocialExportPackage {
  if (row.revision === null || row.package_sha256 === null) {
    throw new Error("Social export package has no stored revisions");
  }
  return SocialExportPackageSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    campaignId: row.campaign_id,
    deliverableId: row.deliverable_id,
    revision: row.revision,
    sha256: row.package_sha256,
    createdBy: row.created_by,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  });
}

export async function readSocialExportRevision(
  sql: Sql | TransactionSql,
  applicationId: string,
  packageId: string,
  revision: number,
): Promise<SocialExportPackageRevision> {
  const rows = await sql<RevisionRow[]>`
    SELECT * FROM social_export_package_revisions
    WHERE application_id = ${applicationId} AND package_id = ${packageId} AND revision = ${revision} LIMIT 1`;
  if (!rows[0])
    throw new SocialExportNotFoundError(
      "Social export package revision was not found",
    );
  return mapRevision(rows[0]);
}

function mapRevision(row: RevisionRow): SocialExportPackageRevision {
  return SocialExportPackageRevisionSchema.parse({
    packageId: row.package_id,
    applicationId: row.application_id,
    revision: row.revision,
    sha256: row.package_sha256,
    campaignId: row.campaign_id,
    campaignRevision: row.campaign_revision,
    deliverableId: row.deliverable_id,
    deliverableRevision: row.deliverable_revision,
    constraintPack: {
      key: row.constraint_pack_key,
      revision: row.constraint_pack_revision,
      platform: row.constraint_pack_platform,
      placement: row.constraint_pack_placement,
    },
    accountRef: row.account_ref,
    locale: row.locale,
    copy: row.copy,
    thread: row.thread,
    media: row.media,
    destination: row.destination,
    scheduledAt: toIsoOrNull(row.scheduled_at),
    checklist: row.checklist,
    sourceEvidenceIds: row.source_evidence_ids,
    createdBy: row.created_by,
    createdAt: toIso(row.created_at),
  });
}

function mapPublication(row: PublicationRow): SocialManualPublication {
  return SocialManualPublicationSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    packageId: row.package_id,
    revision: row.revision,
    packageSha256: row.package_sha256,
    remoteUrl: row.remote_url,
    publishedAt: toIso(row.published_at),
    remotePostId: row.remote_post_id,
    evidenceId: row.evidence_id,
    requestId: row.request_id,
    archivedBy: row.archived_by,
    archivedAt: toIso(row.archived_at),
  });
}
