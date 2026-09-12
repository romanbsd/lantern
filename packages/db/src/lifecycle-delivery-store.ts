import { randomUUID } from "node:crypto";
import type { Sql, TransactionSql } from "postgres";
import {
  LifecycleDeliveryObservationSchema,
  LifecycleJourneyDraftSchema,
  type LifecycleDeliveryCommandKind,
  type LifecycleDeliveryObservation,
  type LifecycleJourneyDraft,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";

export class LifecycleDeliveryRevisionConflictError extends Error {
  override readonly name = "LifecycleDeliveryRevisionConflictError";
}

export class LifecycleDeliveryObservationConflictError extends Error {
  override readonly name = "LifecycleDeliveryObservationConflictError";
}

export type LifecycleJourneyRevision = {
  id: string;
  applicationId: string;
  connectionId: string;
  journeyKey: string;
  revision: number;
  selectionPolicySha256: string;
  audienceEvidenceId: string;
  journey: LifecycleJourneyDraft;
  requestId: string;
  requestSha256: string;
  createdBy: string;
  createdAt: string;
};

export type LifecycleDeliveryObservationRecord = {
  id: string;
  applicationId: string;
  actionId: string;
  journeyKey: string;
  journeyRevision: number;
  commandKind: LifecycleDeliveryCommandKind;
  observation: LifecycleDeliveryObservation;
  evidenceId: string;
  createdAt: string;
};

export type LifecycleDeliveryCommandClaim = {
  applicationId: string;
  connectionId: string;
  journeyKey: string;
  revision: number;
  commandKind: LifecycleDeliveryCommandKind;
  operationKey: string;
  idempotencyKey: string;
  requestSha256: string;
  actionId: string | null;
  createdAt: string;
};

export interface ClaimLifecycleDeliveryCommandInput {
  applicationId: string;
  connectionId: string;
  journeyKey: string;
  revision: number;
  commandKind: LifecycleDeliveryCommandKind;
  operationKey: string;
  idempotencyKey: string;
  requestSha256: string;
}

export interface RecordLifecycleJourneyRevisionInput {
  id?: string;
  applicationId: string;
  connectionId: string;
  journeyKey: string;
  revision: number;
  selectionPolicySha256: string;
  audienceEvidenceId: string;
  journey: LifecycleJourneyDraft;
  requestId: string;
  requestSha256: string;
  createdBy: string;
}

export interface RecordLifecycleDeliveryObservationInput {
  id?: string;
  applicationId: string;
  actionId: string;
  journeyKey: string;
  journeyRevision: number;
  commandKind: LifecycleDeliveryCommandKind;
  observation: LifecycleDeliveryObservation;
  evidenceId: string;
}

type RevisionRow = {
  id: string;
  application_id: string;
  connection_id: string;
  journey_key: string;
  revision: number;
  selection_policy_sha256: string;
  audience_evidence_id: string;
  journey: unknown;
  request_id: string;
  request_sha256: string;
  created_by: string;
  created_at: Date;
};

type ClaimRow = {
  application_id: string;
  connection_id: string;
  journey_key: string;
  revision: number;
  command_kind: LifecycleDeliveryCommandKind;
  operation_key: string;
  idempotency_key: string;
  request_sha256: string;
  action_id: string | null;
  created_at: Date;
};

type ObservationRow = {
  id: string;
  application_id: string;
  action_id: string;
  journey_key: string;
  journey_revision: number;
  command_kind: LifecycleDeliveryCommandKind;
  provider: string;
  provider_reference: string;
  provider_snapshot_id: string;
  source_sha256: string;
  observed_at: Date;
  status: "observed" | "no_data";
  accepted: number;
  delivered: number;
  failed: number;
  unsubscribed: number;
  suppressed: number;
  paused: number;
  evidence_id: string;
  created_at: Date;
};

export interface LifecycleDeliveryStore {
  recordRevision(
    input: RecordLifecycleJourneyRevisionInput,
  ): Promise<LifecycleJourneyRevision>;
  recordRevisionInTransaction(
    transaction: TransactionSql,
    input: RecordLifecycleJourneyRevisionInput,
  ): Promise<LifecycleJourneyRevision>;
  getRevision(
    applicationId: string,
    revisionId: string,
  ): Promise<LifecycleJourneyRevision | null>;
  latestRevision(
    applicationId: string,
    connectionId: string,
    journeyKey: string,
  ): Promise<LifecycleJourneyRevision | null>;
  latestRevisionInTransaction(
    transaction: TransactionSql,
    applicationId: string,
    connectionId: string,
    journeyKey: string,
  ): Promise<LifecycleJourneyRevision | null>;
  recordObservation(
    input: RecordLifecycleDeliveryObservationInput,
  ): Promise<LifecycleDeliveryObservationRecord>;
  listObservations(
    applicationId: string,
    limit?: number,
  ): Promise<readonly LifecycleDeliveryObservationRecord[]>;
  claimCommand(input: ClaimLifecycleDeliveryCommandInput): Promise<{
    claimed: boolean;
    claim: LifecycleDeliveryCommandClaim | null;
  }>;
  actionClaimExists(applicationId: string, actionId: string): Promise<boolean>;
  attachCommandAction(
    input: ClaimLifecycleDeliveryCommandInput & { actionId: string },
  ): Promise<void>;
  releaseCommand(input: ClaimLifecycleDeliveryCommandInput): Promise<void>;
  releaseCommandInTransaction(
    transaction: TransactionSql,
    input: ClaimLifecycleDeliveryCommandInput,
  ): Promise<void>;
}

export class PostgresLifecycleDeliveryStore implements LifecycleDeliveryStore {
  constructor(private readonly sql: Sql) {}

  async recordRevision(
    input: RecordLifecycleJourneyRevisionInput,
  ): Promise<LifecycleJourneyRevision> {
    // The journey lock has to outlive the insert it serialises. Its own
    // statement alone autocommits and releases the lock immediately, so the
    // insert runs in a transaction that holds the lock until the revision is
    // committed — otherwise a measurement admission could read revision N under
    // the lock and commit a win after revision N + 1 lands.
    return this.sql.begin(async (transaction) =>
      recordRevisionWithSql(transaction, input),
    );
  }

  async recordRevisionInTransaction(
    transaction: TransactionSql,
    input: RecordLifecycleJourneyRevisionInput,
  ): Promise<LifecycleJourneyRevision> {
    return recordRevisionWithSql(transaction, input);
  }

  async getRevision(
    applicationId: string,
    revisionId: string,
  ): Promise<LifecycleJourneyRevision | null> {
    const rows = await this.sql<RevisionRow[]>`
      SELECT id, application_id, connection_id, journey_key, revision,
             selection_policy_sha256, audience_evidence_id, journey,
             request_id, request_sha256, created_by, created_at
        FROM lifecycle_journey_revisions
       WHERE application_id = ${applicationId} AND id = ${revisionId}
    `;
    return rows[0] ? mapRevision(rows[0]) : null;
  }

  async latestRevision(
    applicationId: string,
    connectionId: string,
    journeyKey: string,
  ): Promise<LifecycleJourneyRevision | null> {
    return latestRevisionWithSql(
      this.sql,
      applicationId,
      connectionId,
      journeyKey,
    );
  }

  async latestRevisionInTransaction(
    transaction: TransactionSql,
    applicationId: string,
    connectionId: string,
    journeyKey: string,
  ): Promise<LifecycleJourneyRevision | null> {
    return latestRevisionWithSql(
      transaction,
      applicationId,
      connectionId,
      journeyKey,
    );
  }

  async recordObservation(
    input: RecordLifecycleDeliveryObservationInput,
  ): Promise<LifecycleDeliveryObservationRecord> {
    const id = input.id ?? randomUUID();
    const observation = LifecycleDeliveryObservationSchema.parse(
      input.observation,
    );
    const inserted = await this.sql<ObservationRow[]>`
      INSERT INTO lifecycle_delivery_observations (
        application_id, id, action_id, journey_key, journey_revision,
        command_kind, provider, provider_reference, provider_snapshot_id,
        source_sha256, observed_at, status, accepted, delivered, failed,
        unsubscribed, suppressed, paused, evidence_id
      ) VALUES (
        ${input.applicationId}, ${id}, ${input.actionId}, ${input.journeyKey},
        ${input.journeyRevision}, ${input.commandKind}, ${observation.provider},
        ${observation.providerReference}, ${observation.providerSnapshotId},
        ${observation.sourceSha256}, ${observation.observedAt},
        ${observation.status}, ${observation.counts.accepted},
        ${observation.counts.delivered}, ${observation.counts.failed},
        ${observation.counts.unsubscribed}, ${observation.counts.suppressed},
        ${observation.counts.paused}, ${input.evidenceId}
      )
      ON CONFLICT (application_id, action_id, provider_snapshot_id)
        DO NOTHING
      RETURNING id, application_id, action_id, journey_key, journey_revision,
                command_kind, provider, provider_reference,
                provider_snapshot_id, source_sha256, observed_at, status,
                accepted, delivered, failed, unsubscribed, suppressed, paused,
                evidence_id, created_at
    `;
    const stored =
      inserted[0] ??
      (
        await this.sql<ObservationRow[]>`
          SELECT id, application_id, action_id, journey_key, journey_revision,
                 command_kind, provider, provider_reference,
                 provider_snapshot_id, source_sha256, observed_at, status,
                 accepted, delivered, failed, unsubscribed, suppressed, paused,
                 evidence_id, created_at
            FROM lifecycle_delivery_observations
           WHERE application_id = ${input.applicationId}
             AND action_id = ${input.actionId}
             AND provider_snapshot_id = ${observation.providerSnapshotId}
        `
      )[0];
    if (!stored) {
      throw new LifecycleDeliveryObservationConflictError(
        "Lifecycle delivery observation conflicted without an existing row",
      );
    }
    if (
      !inserted[0] &&
      !isEquivalentObservation(mapObservation(stored).observation, observation)
    ) {
      throw new LifecycleDeliveryObservationConflictError(
        "Lifecycle delivery observation already exists with different content",
      );
    }
    return mapObservation(stored);
  }

  async listObservations(
    applicationId: string,
    limit = 100,
  ): Promise<readonly LifecycleDeliveryObservationRecord[]> {
    const rows = await this.sql<ObservationRow[]>`
      SELECT id, application_id, action_id, journey_key, journey_revision,
             command_kind, provider, provider_reference, provider_snapshot_id,
             source_sha256, observed_at, status, accepted, delivered, failed,
             unsubscribed, suppressed, paused, evidence_id, created_at
        FROM lifecycle_delivery_observations
       WHERE application_id = ${applicationId}
       ORDER BY observed_at DESC, id
       LIMIT ${Math.min(Math.max(limit, 1), 500)}
    `;
    return rows.map(mapObservation);
  }

  async claimCommand(input: ClaimLifecycleDeliveryCommandInput): Promise<{
    claimed: boolean;
    claim: LifecycleDeliveryCommandClaim | null;
  }> {
    const inserted = await this.sql<ClaimRow[]>`
      INSERT INTO lifecycle_delivery_command_claims (
        application_id, connection_id, journey_key, revision, command_kind,
        operation_key, idempotency_key, request_sha256
      ) VALUES (
        ${input.applicationId}, ${input.connectionId}, ${input.journeyKey},
        ${input.revision}, ${input.commandKind}, ${input.operationKey},
        ${input.idempotencyKey}, ${input.requestSha256}
      )
      ON CONFLICT DO NOTHING
      RETURNING application_id, connection_id, journey_key, revision,
                command_kind, operation_key, idempotency_key, request_sha256,
                action_id, created_at
    `;
    if (inserted[0]) {
      return { claimed: true, claim: mapClaim(inserted[0]) };
    }
    const byTuple = await this.sql<ClaimRow[]>`
      SELECT application_id, connection_id, journey_key, revision,
             command_kind, operation_key, idempotency_key, request_sha256,
             action_id, created_at
        FROM lifecycle_delivery_command_claims
       WHERE application_id = ${input.applicationId}
         AND connection_id = ${input.connectionId}
         AND journey_key = ${input.journeyKey}
         AND revision = ${input.revision}
         AND operation_key = ${input.operationKey}
    `;
    if (byTuple[0]) {
      return { claimed: false, claim: mapClaim(byTuple[0]) };
    }
    const byKey = await this.sql<ClaimRow[]>`
      SELECT application_id, connection_id, journey_key, revision,
             command_kind, operation_key, idempotency_key, request_sha256,
             action_id, created_at
        FROM lifecycle_delivery_command_claims
       WHERE application_id = ${input.applicationId}
         AND idempotency_key = ${input.idempotencyKey}
    `;
    return {
      claimed: false,
      claim: byKey[0] ? mapClaim(byKey[0]) : null,
    };
  }

  async actionClaimExists(
    applicationId: string,
    actionId: string,
  ): Promise<boolean> {
    const rows = await this.sql<Array<{ action_id: string | null }>>`
      SELECT action_id FROM lifecycle_delivery_command_claims
       WHERE application_id = ${applicationId} AND action_id = ${actionId}
       LIMIT 1
    `;
    return rows.length > 0;
  }

  async attachCommandAction(
    input: ClaimLifecycleDeliveryCommandInput & { actionId: string },
  ): Promise<void> {
    await this.sql`
      UPDATE lifecycle_delivery_command_claims
         SET action_id = ${input.actionId}
       WHERE application_id = ${input.applicationId}
         AND connection_id = ${input.connectionId}
         AND journey_key = ${input.journeyKey}
         AND revision = ${input.revision}
         AND operation_key = ${input.operationKey}
    `;
  }

  async releaseCommand(
    input: ClaimLifecycleDeliveryCommandInput,
  ): Promise<void> {
    await releaseCommandWithSql(this.sql, input);
  }

  async releaseCommandInTransaction(
    transaction: TransactionSql,
    input: ClaimLifecycleDeliveryCommandInput,
  ): Promise<void> {
    await releaseCommandWithSql(transaction, input);
  }
}

export async function releaseCommandWithSql(
  sql: Sql | TransactionSql,
  input: ClaimLifecycleDeliveryCommandInput,
): Promise<void> {
  await sql`
    DELETE FROM lifecycle_delivery_command_claims
     WHERE application_id = ${input.applicationId}
       AND connection_id = ${input.connectionId}
       AND journey_key = ${input.journeyKey}
       AND revision = ${input.revision}
       AND operation_key = ${input.operationKey}
       AND idempotency_key = ${input.idempotencyKey}
       AND request_sha256 = ${input.requestSha256}
  `;
}

/**
 * Serialises the publishers of one journey against the readers that have to
 * commit against the revision they read. A reader that holds this for its
 * transaction cannot observe revision N and then commit while revision N + 1
 * is published in between. The lock is transaction-scoped, so it is taken on a
 * caller's transaction only: over a pool connection the lock would be released
 * as soon as its own statement committed, before the work it guards.
 */
export async function lockLifecycleJourney(
  sql: TransactionSql,
  applicationId: string,
  journeyKey: string,
): Promise<void> {
  await sql`
    SELECT pg_advisory_xact_lock(
      hashtextextended(${`lifecycle_journey:${applicationId}:${journeyKey}`}, 0)
    )
  `;
}

export async function recordRevisionWithSql(
  sql: TransactionSql,
  input: RecordLifecycleJourneyRevisionInput,
): Promise<LifecycleJourneyRevision> {
  await lockLifecycleJourney(sql, input.applicationId, input.journeyKey);
  const id = input.id ?? randomUUID();
  const journey = LifecycleJourneyDraftSchema.parse(input.journey);
  const inserted = await sql<RevisionRow[]>`
      INSERT INTO lifecycle_journey_revisions (
        application_id, id, connection_id, journey_key, revision,
        selection_policy_sha256, audience_evidence_id, journey, request_id,
        request_sha256, created_by
      ) VALUES (
        ${input.applicationId}, ${id}, ${input.connectionId},
        ${input.journeyKey}, ${input.revision},
        ${input.selectionPolicySha256}, ${input.audienceEvidenceId},
        ${sql.json(journey)}, ${input.requestId},
        ${input.requestSha256}, ${input.createdBy}
      )
      ON CONFLICT DO NOTHING
      RETURNING id, application_id, connection_id, journey_key, revision,
                selection_policy_sha256, audience_evidence_id, journey,
                request_id, request_sha256, created_by, created_at
    `;
  if (inserted[0]) return mapRevision(inserted[0]);

  const existingByRevision = await sql<RevisionRow[]>`
      SELECT id, application_id, connection_id, journey_key, revision,
             selection_policy_sha256, audience_evidence_id, journey,
             request_id, request_sha256, created_by, created_at
        FROM lifecycle_journey_revisions
       WHERE application_id = ${input.applicationId}
         AND connection_id = ${input.connectionId}
         AND journey_key = ${input.journeyKey}
         AND revision = ${input.revision}
    `;
  const existing =
    existingByRevision[0] ??
    (
      await sql<RevisionRow[]>`
          SELECT id, application_id, connection_id, journey_key, revision,
                 selection_policy_sha256, audience_evidence_id, journey,
                 request_id, request_sha256, created_by, created_at
            FROM lifecycle_journey_revisions
           WHERE application_id = ${input.applicationId}
             AND request_id = ${input.requestId}
        `
    )[0];
  if (!existing) {
    throw new LifecycleDeliveryRevisionConflictError(
      "Lifecycle journey revision conflicted without a resolvable existing row",
    );
  }
  if (existing.request_sha256 !== input.requestSha256) {
    throw new LifecycleDeliveryRevisionConflictError(
      "Lifecycle journey revision already exists with different content",
    );
  }
  return mapRevision(existing);
}

/**
 * Newest journey revision for one journey, read through a caller's transaction
 * so a reader that must commit against the current revision sees it under the
 * same lock as the writer that publishes the next one.
 */
export async function latestRevisionWithSql(
  sql: Sql | TransactionSql,
  applicationId: string,
  connectionId: string,
  journeyKey: string,
): Promise<LifecycleJourneyRevision | null> {
  const rows = await sql<RevisionRow[]>`
    SELECT id, application_id, connection_id, journey_key, revision,
           selection_policy_sha256, audience_evidence_id, journey,
           request_id, request_sha256, created_by, created_at
      FROM lifecycle_journey_revisions
     WHERE application_id = ${applicationId}
       AND connection_id = ${connectionId}
       AND journey_key = ${journeyKey}
     ORDER BY revision DESC
     LIMIT 1
  `;
  return rows[0] ? mapRevision(rows[0]) : null;
}

function mapRevision(row: RevisionRow): LifecycleJourneyRevision {
  return {
    id: row.id,
    applicationId: row.application_id,
    connectionId: row.connection_id,
    journeyKey: row.journey_key,
    revision: row.revision,
    selectionPolicySha256: row.selection_policy_sha256,
    audienceEvidenceId: row.audience_evidence_id,
    journey: LifecycleJourneyDraftSchema.parse(row.journey),
    requestId: row.request_id,
    requestSha256: row.request_sha256,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  };
}

function mapObservation(
  row: ObservationRow,
): LifecycleDeliveryObservationRecord {
  return {
    id: row.id,
    applicationId: row.application_id,
    actionId: row.action_id,
    journeyKey: row.journey_key,
    journeyRevision: row.journey_revision,
    commandKind: row.command_kind,
    observation: LifecycleDeliveryObservationSchema.parse({
      provider: row.provider,
      providerReference: row.provider_reference,
      providerSnapshotId: row.provider_snapshot_id,
      observedAt: row.observed_at.toISOString(),
      sourceSha256: row.source_sha256,
      status: row.status,
      counts: {
        accepted: row.accepted,
        delivered: row.delivered,
        failed: row.failed,
        unsubscribed: row.unsubscribed,
        suppressed: row.suppressed,
        paused: row.paused,
      },
    }),
    evidenceId: row.evidence_id,
    createdAt: row.created_at.toISOString(),
  };
}

/**
 * No-data observations are semantically identical regardless of read time, so
 * they remain idempotent across retries; observed snapshots must match exactly.
 */
function isEquivalentObservation(
  stored: LifecycleDeliveryObservation,
  incoming: LifecycleDeliveryObservation,
): boolean {
  if (stored.status === "no_data" && incoming.status === "no_data") {
    return true;
  }
  return canonicalSha256(stored) === canonicalSha256(incoming);
}

function mapClaim(row: ClaimRow): LifecycleDeliveryCommandClaim {
  return {
    applicationId: row.application_id,
    connectionId: row.connection_id,
    journeyKey: row.journey_key,
    revision: row.revision,
    commandKind: row.command_kind,
    operationKey: row.operation_key,
    idempotencyKey: row.idempotency_key,
    requestSha256: row.request_sha256,
    actionId: row.action_id,
    createdAt: row.created_at.toISOString(),
  };
}
