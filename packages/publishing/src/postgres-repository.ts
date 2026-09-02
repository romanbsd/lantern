import { createHash, randomUUID } from "node:crypto";
import {
  AssetSchema,
  PublicationSchema,
  type Asset,
  type Publication,
  type PublishRequest,
} from "@lantern/contracts";
import type { Sql, TransactionSql } from "postgres";
import {
  PublicationPolicyError,
  type PublicationRepository,
  type PublishClaim,
  type PublishProviderResult,
} from "./coordinator.js";

type ClaimRow = {
  action_status: string | null;
  response: unknown;
  approval_status: string;
  approval_asset_id: string;
  external_actions_enabled: boolean;
  publishing_enabled: boolean;
  company_id: string;
  id: string;
  application_id: string;
  experiment_id: string;
  asset_status: Asset["status"];
  channel: string;
  format: string;
  title: string;
  content: string;
  call_to_action: string;
  risk: Asset["risk"];
  content_sha256: string;
  created_at: Date;
  updated_at: Date;
};

function digest(request: PublishRequest): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        applicationId: request.applicationId,
        approvalId: request.approvalId,
        assetId: request.assetId,
        idempotencyKey: request.idempotencyKey,
      }),
    )
    .digest("hex");
}

function mapAsset(row: ClaimRow): Asset {
  return AssetSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    experimentId: row.experiment_id,
    status: row.asset_status,
    channel: row.channel,
    format: row.format,
    title: row.title,
    content: row.content,
    callToAction: row.call_to_action,
    risk: row.risk,
    contentSha256: row.content_sha256,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

const publicationColumns = (sql: Sql | TransactionSql) => sql`
  id::text, application_id::text, approval_id::text, asset_id::text,
  idempotency_key, provider, provider_publication_id, canonical_url, published_at
`;

function mapPublication(row: Record<string, unknown>): Publication {
  return PublicationSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    approvalId: row.approval_id,
    assetId: row.asset_id,
    idempotencyKey: row.idempotency_key,
    provider: row.provider,
    providerPublicationId: row.provider_publication_id,
    canonicalUrl: row.canonical_url,
    publishedAt: (row.published_at as Date).toISOString(),
  });
}

export class PostgresPublicationRepository implements PublicationRepository {
  constructor(private readonly sql: Sql) {}

  async claim(request: PublishRequest): Promise<PublishClaim> {
    return this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`publish:${request.applicationId}:${request.idempotencyKey}`}, 0))`;
      const rows = await tx<ClaimRow[]>`
        SELECT ea.status AS action_status, ea.response, app.company_id::text,
               ap.status AS approval_status, ap.asset_id::text AS approval_asset_id,
               pc.external_actions_enabled, pc.publishing_enabled,
               a.id::text, a.application_id::text, a.experiment_id::text,
               a.status AS asset_status, a.channel, a.format, a.title, a.content,
               a.call_to_action, a.risk, a.content_sha256, a.created_at, a.updated_at
          FROM approvals ap
          JOIN assets a ON a.application_id = ap.application_id AND a.id = ap.asset_id
          JOIN application_controls pc ON pc.application_id = ap.application_id
          JOIN applications app ON app.id = ap.application_id
          LEFT JOIN external_actions ea
            ON ea.application_id = ap.application_id
           AND ea.action_type = 'payload_publish'
           AND ea.idempotency_key = ${request.idempotencyKey}
         WHERE ap.application_id = ${request.applicationId}
           AND ap.id = ${request.approvalId}
           AND a.id = ${request.assetId}
         FOR UPDATE OF ap, a, pc
      `;
      const row = rows[0];
      if (!row)
        throw new PublicationPolicyError(
          "Approval and asset were not found in the requested application",
        );
      if (
        row.approval_status !== "approved" ||
        row.approval_asset_id !== request.assetId
      ) {
        throw new PublicationPolicyError(
          "Publication requires an approved matching asset",
        );
      }
      if (!row.external_actions_enabled || !row.publishing_enabled) {
        throw new PublicationPolicyError("Publishing kill switch is disabled");
      }

      if (row.action_status === "succeeded") {
        const publications = await tx<Record<string, unknown>[]>`
          SELECT ${publicationColumns(tx)}
            FROM publications
           WHERE application_id = ${request.applicationId} AND idempotency_key = ${request.idempotencyKey}
        `;
        if (!publications[0])
          throw new Error(
            "Completed external action has no publication record",
          );
        return {
          status: "completed",
          publication: mapPublication(publications[0]),
        };
      }

      const requestSha256 = digest(request);
      const executionLeaseId = randomUUID();
      const existing = await tx<Array<{ request_sha256: string }>>`
        SELECT request_sha256 FROM external_actions
         WHERE application_id = ${request.applicationId}
           AND action_type = 'payload_publish'
           AND idempotency_key = ${request.idempotencyKey}
      `;
      if (existing[0] && existing[0].request_sha256 !== requestSha256) {
        throw new PublicationPolicyError(
          "Idempotency key was used for a different publish request",
        );
      }

      await tx`
        INSERT INTO external_actions (
          application_id, company_id, action_type, idempotency_key,
          request_sha256, approved_request_sha256, request, status, risk_class,
          trace_id, created_by_kind, created_by_id, execution_lease_id,
          execution_lease_expires_at, execution_attempt_count
        ) VALUES (
          ${request.applicationId}, ${row.company_id}, 'payload_publish',
          ${request.idempotencyKey}, ${requestSha256}, ${requestSha256},
          ${tx.json(request)}, 'executing', 2, ${randomUUID()}, 'service',
          'payload-publication', ${executionLeaseId}, now() + interval '60 seconds', 1
        )
        ON CONFLICT ON CONSTRAINT external_actions_idempotency_unique
        DO UPDATE SET status = 'executing', last_error_code = NULL,
          execution_lease_id = ${executionLeaseId},
          execution_lease_expires_at = now() + interval '60 seconds',
          execution_attempt_count = external_actions.execution_attempt_count + 1
      `;
      return {
        status: row.action_status === null ? "claimed" : "retry",
        asset: mapAsset(row),
      };
    });
  }

  async complete(
    request: PublishRequest,
    result: PublishProviderResult,
  ): Promise<Publication> {
    return this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`publish:${request.applicationId}:${request.idempotencyKey}`}, 0))`;
      const rows = await tx<Record<string, unknown>[]>`
        INSERT INTO publications (
          application_id, id, approval_id, asset_id, idempotency_key, provider,
          provider_publication_id, canonical_url, published_at
        ) VALUES (
          ${request.applicationId}, ${randomUUID()}, ${request.approvalId}, ${request.assetId},
          ${request.idempotencyKey}, ${result.provider}, ${result.providerPublicationId},
          ${result.canonicalUrl}, ${result.publishedAt}
        )
        ON CONFLICT ON CONSTRAINT publications_idempotency_unique
        DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
        RETURNING ${publicationColumns(tx)}
      `;
      await tx`
        UPDATE assets SET status = 'published', updated_at = clock_timestamp()
         WHERE application_id = ${request.applicationId} AND id = ${request.assetId}
      `;
      await tx`
        UPDATE external_actions
           SET status = 'succeeded', response = ${tx.json(result)},
               provider_reference = ${result.providerPublicationId},
               completed_at = clock_timestamp(), last_error_code = NULL,
               execution_lease_id = NULL, execution_lease_expires_at = NULL
         WHERE application_id = ${request.applicationId}
           AND action_type = 'payload_publish'
           AND idempotency_key = ${request.idempotencyKey}
      `;
      if (!rows[0])
        throw new Error("Publication completion returned no record");
      return mapPublication(rows[0]);
    });
  }

  async fail(request: PublishRequest, errorCode: string): Promise<void> {
    await this.sql`
      UPDATE external_actions
         SET status = 'failed', last_error_code = ${errorCode},
             completed_at = clock_timestamp(), execution_lease_id = NULL,
             execution_lease_expires_at = NULL
       WHERE application_id = ${request.applicationId}
         AND action_type = 'payload_publish'
         AND idempotency_key = ${request.idempotencyKey}
         AND status <> 'succeeded'
    `;
  }
}
