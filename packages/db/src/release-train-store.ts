import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import {
  CreateReleaseTrainRequestSchema,
  ReleaseTrainCommandResultSchema,
  ReleaseTrainDetailSchema,
  ReleaseTrainIntentSchema,
  ReleaseTrainObservationAssessmentSchema,
  ReleaseTrainObservationResultSchema,
  ReleaseTrainObservationSourceSchema,
  ReleaseTrainRollbackApprovalSchema,
  ReleaseTrainSchema,
  type CreateReleaseTrainRequest,
  type ReleaseTrain,
  type ReleaseTrainCommandAction,
  type ReleaseTrainCommandResult,
  type ReleaseTrainDetail,
  type ReleaseTrainEligibility,
  type ReleaseTrainIssueCode,
  type ReleaseTrainIntent,
  type ReleaseTrainObservationAssessment,
  type ReleaseTrainObservationResult,
  type ReleaseTrainObservationSource,
  type ReleaseTrainPauseReason,
  type ReleaseTrainProviderState,
  type ReleaseTrainRollbackApproval,
  type ReleaseTrainState,
  type ReleaseTrainTransitionAction,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";
import { insertCompanyEvent } from "./company-event-store.js";
import { isReleaseTrainApprovalStatus } from "@lantern/core";

export class ReleaseTrainNotFoundError extends Error {
  override readonly name = "ReleaseTrainNotFoundError";
}

export class ReleaseTrainConflictError extends Error {
  override readonly name = "ReleaseTrainConflictError";
}

/** Fail-closed policy rejection carrying the deterministic issue codes. */
export class ReleaseTrainPolicyError extends Error {
  override readonly name = "ReleaseTrainPolicyError";
  readonly code: ReleaseTrainIssueCode;
  readonly issues: readonly { code: ReleaseTrainIssueCode; message: string }[];

  constructor(
    code: ReleaseTrainIssueCode,
    message: string,
    issues: readonly { code: ReleaseTrainIssueCode; message: string }[] = [],
  ) {
    super(message);
    this.code = code;
    this.issues = issues.length > 0 ? issues : [{ code, message }];
  }
}

type ReleaseTrainRow = {
  application_id: string;
  id: string;
  campaign_id: string;
  artifact_id: string;
  request_id: string;
  request_sha256: string;
  state: ReleaseTrainState;
  revision: number;
  stage_index: number;
  intent: unknown;
  pause_reason: ReleaseTrainPauseReason | null;
  rollback_reason: string | null;
  last_observation_at: Date | string | null;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
};

type TransitionRow = {
  sequence: number;
  from_state: ReleaseTrainState;
  to_state: ReleaseTrainState;
  action: ReleaseTrainTransitionAction;
  reason: string | null;
  pause_reason: ReleaseTrainPauseReason | null;
  stage_index: number;
  actor_id: string;
  request_id: string;
  occurred_at: Date | string;
  rollback_approval: unknown;
};

type ObservationRow = {
  observation_id: string;
  observed_at: Date | string;
  stage_key: string;
  source: unknown;
  provider_state: ReleaseTrainProviderState;
  provider_reference: string | null;
  metrics: unknown;
  assessment: unknown;
  actor_id: string;
  created_at: Date | string;
};

type MutationRow = {
  train_id: string;
  operation: ReleaseTrainTransitionAction | "create";
  request_sha256: string;
  result: unknown;
  result_revision: number;
};

type ExternalActionPinRow = {
  action_type: string;
  request_sha256: string;
};

type ArtifactRow = {
  campaign_id: string;
  platform: "apple_app_store" | "google_play";
  revision: number;
  sha256: string;
};

export type ReleaseTrainCommandStoreInput = {
  applicationId: string;
  trainId: string;
  requestId: string;
  expectedRevision: number;
  requestSha256: string;
  operation: ReleaseTrainTransitionAction;
  toState: ReleaseTrainState;
  reason: string | null;
  pauseReason: ReleaseTrainPauseReason | null;
  stageIndex: number;
  eligibility: ReleaseTrainEligibility | null;
  /**
   * Approval that authorizes a `start_rollback`. Persisted with the transition
   * so a rollback cannot enter the state machine without a durable record of
   * what approved it.
   */
  rollbackApproval: ReleaseTrainRollbackApproval | null;
  /** No-op evaluations record the decision without rewriting state. */
  recordTransition: boolean;
  actorId: string;
};

export type ReleaseTrainObservationStoreInput = {
  applicationId: string;
  trainId: string;
  requestId: string;
  expectedRevision: number;
  requestSha256: string;
  observation: {
    observationId: string;
    observedAt: string;
    stageKey: string;
    source: ReleaseTrainObservationSource;
    providerState: ReleaseTrainProviderState;
    providerReference: string | null;
    metrics: readonly { metricKey: string; value: number }[];
    assessment: ReleaseTrainObservationAssessment;
  };
  /** Resulting train fields after the observation is applied. */
  toState: ReleaseTrainState;
  stageIndex: number;
  pauseReason: ReleaseTrainPauseReason | null;
  /** Whether the observation produced lineage-worthy change. */
  transition: boolean;
  reason: string | null;
  issues: readonly { code: ReleaseTrainIssueCode; message: string }[];
  actorId: string;
};

export interface ReleaseTrainStore {
  list(applicationId: string): Promise<readonly ReleaseTrain[]>;
  get(applicationId: string, trainId: string): Promise<ReleaseTrain | null>;
  detail(
    applicationId: string,
    trainId: string,
  ): Promise<ReleaseTrainDetail | null>;
  create(
    applicationId: string,
    request: CreateReleaseTrainRequest,
    actorId: string,
  ): Promise<ReleaseTrainCommandResult>;
  /**
   * Reads the idempotency ledger before any current-state policy check. An
   * ambiguous retry of a committed command must return the recorded result
   * rather than a conflict derived from the state that command produced.
   */
  replayCommand(
    applicationId: string,
    trainId: string,
    requestId: string,
    requestSha256: string,
    action: ReleaseTrainCommandAction,
  ): Promise<ReleaseTrainCommandResult | null>;
  applyCommand(
    input: ReleaseTrainCommandStoreInput,
  ): Promise<ReleaseTrainCommandResult>;
  /**
   * The observation counterpart of `replayCommand`: an ambiguous retry of a
   * recorded observation must return the recorded result instead of failing
   * against provider state that moved after the observation was accepted.
   */
  replayObservation(
    applicationId: string,
    trainId: string,
    requestId: string,
    requestSha256: string,
  ): Promise<ReleaseTrainObservationResult | null>;
  recordObservation(
    input: ReleaseTrainObservationStoreInput,
  ): Promise<ReleaseTrainObservationResult>;
}

export class PostgresReleaseTrainStore implements ReleaseTrainStore {
  constructor(private readonly sql: Sql) {}

  async list(applicationId: string): Promise<readonly ReleaseTrain[]> {
    const rows = await this.sql<ReleaseTrainRow[]>`
      SELECT * FROM release_trains
       WHERE application_id = ${applicationId}
       ORDER BY created_at DESC, id DESC
    `;
    return rows.map(mapReleaseTrain);
  }

  async get(
    applicationId: string,
    trainId: string,
  ): Promise<ReleaseTrain | null> {
    const rows = await this.sql<ReleaseTrainRow[]>`
      SELECT * FROM release_trains
       WHERE application_id = ${applicationId} AND id = ${trainId}
       LIMIT 1
    `;
    return rows[0] ? mapReleaseTrain(rows[0]) : null;
  }

  async detail(
    applicationId: string,
    trainId: string,
  ): Promise<ReleaseTrainDetail | null> {
    const train = await this.get(applicationId, trainId);
    if (!train) return null;
    const transitions = await this.sql<TransitionRow[]>`
      SELECT sequence, from_state, to_state, action, reason, pause_reason,
             stage_index, actor_id, request_id, occurred_at, rollback_approval
        FROM release_train_transitions
       WHERE application_id = ${applicationId} AND train_id = ${trainId}
       ORDER BY sequence
    `;
    const observations = await this.sql<ObservationRow[]>`
      SELECT observation_id, observed_at, stage_key, source, provider_state,
             provider_reference, metrics, assessment, actor_id, created_at
        FROM release_train_observations
       WHERE application_id = ${applicationId} AND train_id = ${trainId}
       ORDER BY observed_at, observation_id
    `;
    return ReleaseTrainDetailSchema.parse({
      train,
      transitions: transitions.map((row) => ({
        sequence: row.sequence,
        fromState: row.from_state,
        toState: row.to_state,
        action: row.action,
        reason: row.reason,
        pauseReason: row.pause_reason,
        stageIndex: row.stage_index,
        actorId: row.actor_id,
        requestId: row.request_id,
        occurredAt: toIso(row.occurred_at),
        rollbackApproval:
          row.rollback_approval === null
            ? null
            : ReleaseTrainRollbackApprovalSchema.parse(row.rollback_approval),
      })),
      observations: observations.map((row) => ({
        observationId: row.observation_id,
        observedAt: toIso(row.observed_at),
        stageKey: row.stage_key,
        source: ReleaseTrainObservationSourceSchema.parse(row.source),
        providerState: row.provider_state,
        providerReference: row.provider_reference,
        metrics: row.metrics,
        assessment: ReleaseTrainObservationAssessmentSchema.parse(
          row.assessment,
        ),
        actorId: row.actor_id,
        createdAt: toIso(row.created_at),
      })),
    });
  }

  async create(
    applicationId: string,
    rawRequest: CreateReleaseTrainRequest,
    actorId: string,
  ): Promise<ReleaseTrainCommandResult> {
    const request = CreateReleaseTrainRequestSchema.parse(rawRequest);
    const requestSha256 = canonicalSha256({ applicationId, ...request });
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`release-train:${applicationId}:${request.requestId}`}, 0))`;
      const replayed = await replayMutation(
        tx,
        applicationId,
        request.requestId,
        requestSha256,
      );
      if (replayed) {
        return ReleaseTrainCommandResultSchema.parse({
          ...replayed.result,
          replayed: true,
        });
      }

      const artifacts = await tx<ArtifactRow[]>`
        SELECT campaign_id, platform, revision, sha256
          FROM release_artifacts
         WHERE application_id = ${applicationId} AND id = ${request.artifactId}
         LIMIT 1
      `;
      const artifact = artifacts[0];
      if (!artifact) {
        throw new ReleaseTrainNotFoundError(
          "Release artifact was not found in this application",
        );
      }
      if (artifact.campaign_id !== request.campaignId) {
        throw new ReleaseTrainPolicyError(
          "artifact_campaign_mismatch",
          "Release artifact is outside the requested campaign",
        );
      }

      const owner = await tx<Array<{ company_id: string }>>`
        SELECT company_id FROM applications WHERE id = ${applicationId} LIMIT 1
      `;
      if (!owner[0]) {
        throw new ReleaseTrainNotFoundError("Application was not found");
      }

      // The approving action is pinned from the stored row, never from the
      // request, so eligibility can re-check the exact capability and request
      // digest the approval was granted for.
      const actions = await tx<ExternalActionPinRow[]>`
        SELECT action_type, request_sha256
          FROM external_actions
         WHERE application_id = ${applicationId}
           AND id = ${request.externalActionId}
         LIMIT 1
      `;
      const action = actions[0];
      if (!action) {
        throw new ReleaseTrainPolicyError(
          "external_action_missing",
          "Approving external action was not found in this application",
        );
      }

      const intent = ReleaseTrainIntentSchema.parse({
        applicationId,
        campaignId: request.campaignId,
        artifactId: request.artifactId,
        artifactRevision: artifact.revision,
        artifactSha256: artifact.sha256,
        platform: artifact.platform,
        owner: request.owner,
        gate: request.gate,
        externalAction: {
          actionId: request.externalActionId,
          capability: action.action_type,
          requestSha256: action.request_sha256,
        },
        rolloutStages: request.rolloutStages,
        guardrails: request.guardrails,
        rollback: request.rollback,
        observationMaxAgeSeconds: request.observationMaxAgeSeconds,
      });

      const id = randomUUID();
      const now = new Date().toISOString();
      const rows = await tx<ReleaseTrainRow[]>`
        INSERT INTO release_trains (
          application_id, id, campaign_id, artifact_id, request_id,
          request_sha256, state, revision, stage_index, intent, created_by,
          created_at, updated_at
        ) VALUES (
          ${applicationId}, ${id}, ${request.campaignId}, ${request.artifactId},
          ${request.requestId}, ${requestSha256}, 'draft', 1, 0,
          ${tx.json(intent)}, ${actorId}, ${now}, ${now}
        ) RETURNING *
      `;
      const row = rows[0];
      if (!row) throw new Error("Release train insert returned no record");
      const train = mapReleaseTrain(row);
      const result = ReleaseTrainCommandResultSchema.parse({
        train,
        eligibility: null,
        replayed: false,
      });
      await tx`
        INSERT INTO release_train_mutations (
          application_id, request_id, request_sha256, train_id, operation,
          result, result_revision
        ) VALUES (
          ${applicationId}, ${request.requestId}, ${requestSha256}, ${id},
          'create', ${tx.json(result)}, 1
        )
      `;
      await insertCompanyEvent(tx, {
        companyId: owner[0].company_id,
        applicationId,
        runId: null,
        eventType: "release_train.created",
        aggregateType: "release_train",
        aggregateId: id,
        idempotencyKey: request.requestId,
        payload: {
          actorId,
          campaignId: request.campaignId,
          artifactId: request.artifactId,
          artifactRevision: artifact.revision,
          artifactSha256: artifact.sha256,
          gateEvidenceId: request.gate.evidenceId,
          ownerKind: request.owner.kind,
          ownerId: request.owner.id,
        },
        occurredAt: now,
      });
      return result;
    });
  }

  async replayCommand(
    applicationId: string,
    trainId: string,
    requestId: string,
    requestSha256: string,
    action: ReleaseTrainCommandAction,
  ): Promise<ReleaseTrainCommandResult | null> {
    const replayed = await replayMutation(
      this.sql,
      applicationId,
      requestId,
      requestSha256,
    );
    if (!replayed) return null;
    if (replayed.operation !== action || replayed.trainId !== trainId) {
      throw new ReleaseTrainConflictError(
        "Release train request ID was already used for a different command",
      );
    }
    return ReleaseTrainCommandResultSchema.parse({
      ...replayed.result,
      replayed: true,
    });
  }

  async applyCommand(
    input: ReleaseTrainCommandStoreInput,
  ): Promise<ReleaseTrainCommandResult> {
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`release-train:${input.applicationId}:${input.trainId}`}, 0))`;
      const replayed = await replayMutation(
        tx,
        input.applicationId,
        input.requestId,
        input.requestSha256,
      );
      if (replayed) {
        return ReleaseTrainCommandResultSchema.parse({
          ...replayed.result,
          replayed: true,
        });
      }

      const current = await requireTrainForUpdate(
        tx,
        input.applicationId,
        input.trainId,
      );
      if (current.revision !== input.expectedRevision) {
        throw new ReleaseTrainConflictError(
          "Release train revision changed since it was read",
        );
      }
      const now = new Date().toISOString();
      // A rollout must not start or resume behind a kill switch that was
      // engaged, an artifact that was re-verified, or a submission that stopped
      // being approved after the service evaluated the decision. Both checks
      // read their rows FOR SHARE inside this transaction, so a concurrent
      // update serialises against this write.
      if (input.recordTransition && input.toState === "rolling_out") {
        await assertReleaseTrainKillSwitchClear(tx, input.applicationId);
        await assertReleaseTrainEligibilityCurrent(
          tx,
          input.applicationId,
          mapReleaseTrain(current).intent,
        );
      }
      if (input.recordTransition) {
        await tx`
          INSERT INTO release_train_transitions (
            application_id, train_id, sequence, from_state, to_state, action,
            reason, pause_reason, stage_index, actor_id, request_id, occurred_at,
            rollback_approval
          ) VALUES (
            ${input.applicationId}, ${input.trainId}, ${await nextSequence(tx, input.applicationId, input.trainId)},
            ${current.state}, ${input.toState}, ${input.operation},
            ${input.reason}, ${input.pauseReason}, ${input.stageIndex},
            ${input.actorId}, ${input.requestId}, ${now},
            ${input.rollbackApproval === null ? null : tx.json(toJsonValue(ReleaseTrainRollbackApprovalSchema.parse(input.rollbackApproval)))}
          )
        `;
      }
      const rows = input.recordTransition
        ? await tx<ReleaseTrainRow[]>`
            UPDATE release_trains
               SET state = ${input.toState},
                   revision = revision + 1,
                   stage_index = ${input.stageIndex},
                   pause_reason = ${input.pauseReason},
                   rollback_reason = CASE
                     WHEN ${input.operation} = 'start_rollback' THEN ${input.reason}
                     ELSE rollback_reason
                   END,
                   updated_at = ${now}
             WHERE application_id = ${input.applicationId} AND id = ${input.trainId}
             RETURNING *
          `
        : await tx<ReleaseTrainRow[]>`
            UPDATE release_trains
               SET revision = revision + 1, updated_at = ${now}
             WHERE application_id = ${input.applicationId} AND id = ${input.trainId}
             RETURNING *
          `;
      const row = rows[0];
      if (!row) throw new Error("Release train update returned no record");
      const train = mapReleaseTrain(row);
      const result = ReleaseTrainCommandResultSchema.parse({
        train,
        eligibility: input.eligibility,
        replayed: false,
      });
      await insertMutation(tx, {
        applicationId: input.applicationId,
        requestId: input.requestId,
        requestSha256: input.requestSha256,
        trainId: input.trainId,
        operation: input.operation,
        result,
        resultRevision: train.revision,
      });
      await insertTrainEvent(tx, {
        applicationId: input.applicationId,
        trainId: input.trainId,
        eventType: `release_train.${input.operation}`,
        idempotencyKey: input.requestId,
        occurredAt: now,
        payload: {
          actorId: input.actorId,
          fromState: current.state,
          toState: input.toState,
          revision: train.revision,
          reason: input.reason,
          pauseReason: input.pauseReason,
          stageIndex: input.stageIndex,
          eligibility: input.eligibility,
          rollbackApproval: input.rollbackApproval,
        },
      });
      return result;
    });
  }

  async replayObservation(
    applicationId: string,
    trainId: string,
    requestId: string,
    requestSha256: string,
  ): Promise<ReleaseTrainObservationResult | null> {
    const replayed = await replayMutation(
      this.sql,
      applicationId,
      requestId,
      requestSha256,
    );
    if (!replayed) return null;
    if (replayed.operation !== "observe" || replayed.trainId !== trainId) {
      throw new ReleaseTrainConflictError(
        "Release train request ID was already used for a different observation",
      );
    }
    return ReleaseTrainObservationResultSchema.parse({
      ...replayed.result,
      replayed: true,
    });
  }

  async recordObservation(
    input: ReleaseTrainObservationStoreInput,
  ): Promise<ReleaseTrainObservationResult> {
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`release-train:${input.applicationId}:${input.trainId}`}, 0))`;
      const replayed = await replayMutation(
        tx,
        input.applicationId,
        input.requestId,
        input.requestSha256,
      );
      if (replayed) {
        return ReleaseTrainObservationResultSchema.parse({
          ...replayed.result,
          replayed: true,
        });
      }

      const current = await requireTrainForUpdate(
        tx,
        input.applicationId,
        input.trainId,
      );
      if (current.revision !== input.expectedRevision) {
        throw new ReleaseTrainConflictError(
          "Release train revision changed since it was read",
        );
      }
      const duplicate = await tx<Array<{ observation_id: string }>>`
        SELECT observation_id FROM release_train_observations
         WHERE application_id = ${input.applicationId}
           AND observation_id = ${input.observation.observationId}
      `;
      if (duplicate[0]) {
        throw new ReleaseTrainConflictError(
          "Observation ID was already recorded for this application",
        );
      }

      const now = new Date().toISOString();
      await tx`
        INSERT INTO release_train_observations (
          application_id, train_id, observation_id, request_id, observed_at,
          stage_key, source, provider_state, provider_reference, metrics,
          assessment, actor_id, created_at
        ) VALUES (
          ${input.applicationId}, ${input.trainId},
          ${input.observation.observationId}, ${input.requestId},
          ${input.observation.observedAt}, ${input.observation.stageKey},
          ${tx.json(input.observation.source)},
          ${input.observation.providerState},
          ${input.observation.providerReference},
          ${tx.json(input.observation.metrics)},
          ${tx.json(input.observation.assessment)}, ${input.actorId}, ${now}
        )
      `;

      const toState = input.toState;
      if (input.transition) {
        await tx`
          INSERT INTO release_train_transitions (
            application_id, train_id, sequence, from_state, to_state, action,
            reason, pause_reason, stage_index, actor_id, request_id, occurred_at
          ) VALUES (
            ${input.applicationId}, ${input.trainId}, ${await nextSequence(tx, input.applicationId, input.trainId)},
            ${current.state}, ${toState}, 'observe', ${input.reason},
            ${input.pauseReason}, ${input.stageIndex},
            ${input.actorId}, ${input.requestId}, ${now}
          )
        `;
      }
      const rows = await tx<ReleaseTrainRow[]>`
        UPDATE release_trains
           SET state = ${toState},
               revision = revision + 1,
               stage_index = ${input.stageIndex},
               pause_reason = ${input.pauseReason},
               last_observation_at = GREATEST(
                 COALESCE(last_observation_at, ${input.observation.observedAt}),
                 ${input.observation.observedAt}
               ),
               updated_at = ${now}
         WHERE application_id = ${input.applicationId} AND id = ${input.trainId}
         RETURNING *
      `;
      const row = rows[0];
      if (!row) throw new Error("Release train update returned no record");
      const train = mapReleaseTrain(row);
      const result = ReleaseTrainObservationResultSchema.parse({
        train,
        assessment: input.observation.assessment,
        issues: input.issues,
        replayed: false,
      });
      await insertMutation(tx, {
        applicationId: input.applicationId,
        requestId: input.requestId,
        requestSha256: input.requestSha256,
        trainId: input.trainId,
        operation: "observe",
        result,
        resultRevision: train.revision,
      });
      await insertTrainEvent(tx, {
        applicationId: input.applicationId,
        trainId: input.trainId,
        eventType: observationEventType(input),
        idempotencyKey: input.requestId,
        occurredAt: now,
        payload: {
          actorId: input.actorId,
          observationId: input.observation.observationId,
          fromState: current.state,
          toState,
          revision: train.revision,
          providerState: input.observation.providerState,
          pauseReason: input.transition ? input.pauseReason : null,
          stageIndex: input.stageIndex,
          assessment: input.observation.assessment,
        },
      });
      return result;
    });
  }
}

async function replayMutation(
  tx: Sql,
  applicationId: string,
  requestId: string,
  requestSha256: string,
): Promise<{
  operation: ReleaseTrainTransitionAction | "create";
  trainId: string;
  result: { train: ReleaseTrain; eligibility?: unknown };
} | null> {
  const rows = await tx<MutationRow[]>`
    SELECT train_id, operation, request_sha256, result, result_revision
      FROM release_train_mutations
     WHERE application_id = ${applicationId} AND request_id = ${requestId}
  `;
  const mutation = rows[0];
  if (!mutation) return null;
  if (mutation.request_sha256 !== requestSha256) {
    throw new ReleaseTrainConflictError(
      "Release train request ID was reused with different content",
    );
  }
  const result = mutation.result;
  if (result === null || typeof result !== "object" || !("train" in result)) {
    throw new Error("Release train mutation result is malformed");
  }
  return {
    operation: mutation.operation,
    trainId: mutation.train_id,
    result: result as { train: ReleaseTrain; eligibility?: unknown },
  };
}

async function requireTrainForUpdate(
  tx: Sql,
  applicationId: string,
  trainId: string,
): Promise<ReleaseTrainRow> {
  const rows = await tx<ReleaseTrainRow[]>`
    SELECT * FROM release_trains
     WHERE application_id = ${applicationId} AND id = ${trainId}
     FOR UPDATE
  `;
  const row = rows[0];
  if (!row) {
    throw new ReleaseTrainNotFoundError("Release train was not found");
  }
  return row;
}

async function nextSequence(
  tx: Sql,
  applicationId: string,
  trainId: string,
): Promise<number> {
  const rows = await tx<Array<{ next: number }>>`
    SELECT COALESCE(MAX(sequence), 0) + 1 AS next
      FROM release_train_transitions
     WHERE application_id = ${applicationId} AND train_id = ${trainId}
  `;
  return rows[0]?.next ?? 1;
}

/**
 * Re-reads the eligibility inputs that can move between the service's decision
 * and this commit: the pinned artifact revision, the pinned release submission,
 * and the delivery gate's expiry. Expired or drifted inputs fail closed rather
 * than entering a rollout on a decision that is no longer current.
 */
async function assertReleaseTrainEligibilityCurrent(
  tx: Sql,
  applicationId: string,
  intent: ReleaseTrainIntent,
): Promise<void> {
  const artifacts = await tx<
    Array<{
      campaign_id: string;
      revision: number;
      sha256: string;
      status: string;
    }>
  >`
    SELECT campaign_id, revision, sha256, status
      FROM release_artifacts
     WHERE application_id = ${applicationId} AND id = ${intent.artifactId}
     FOR SHARE
  `;
  const artifact = artifacts[0];
  if (
    artifact?.campaign_id !== intent.campaignId ||
    artifact.revision !== intent.artifactRevision ||
    artifact.sha256 !== intent.artifactSha256 ||
    artifact.status !== "verified"
  ) {
    throw new ReleaseTrainPolicyError(
      "eligibility_lost",
      "Release artifact is no longer the verified revision this train pinned",
    );
  }

  const actions = await tx<
    Array<{ action_type: string; request_sha256: string; status: string }>
  >`
    SELECT action_type, request_sha256, status
      FROM external_actions
     WHERE application_id = ${applicationId}
       AND id = ${intent.externalAction.actionId}
     FOR SHARE
  `;
  const action = actions[0];
  if (
    action?.action_type !== intent.externalAction.capability ||
    action.request_sha256 !== intent.externalAction.requestSha256 ||
    !isReleaseTrainApprovalStatus(action.status)
  ) {
    throw new ReleaseTrainPolicyError(
      "eligibility_lost",
      "Pinned release submission is no longer approved for rollout",
    );
  }

  const gates = await tx<Array<{ valid: boolean }>>`
    SELECT (expires_at IS NULL OR expires_at > clock_timestamp()) AS valid
      FROM evidence_records
     WHERE application_id = ${applicationId} AND id = ${intent.gate.evidenceId}
     FOR SHARE
  `;
  const gate = gates[0];
  if (!gate?.valid) {
    throw new ReleaseTrainPolicyError(
      "eligibility_lost",
      "Delivery gate evidence is missing or has expired",
    );
  }
}

/**
 * Re-reads the kill switch inside the transition's own transaction. The share
 * locks serialise this write against a concurrent control update, so a rollout
 * either commits while the switch was still clear or fails closed here.
 */
async function assertReleaseTrainKillSwitchClear(
  tx: Sql,
  applicationId: string,
): Promise<void> {
  const applications = await tx<Array<{ status: string }>>`
    SELECT status FROM applications WHERE id = ${applicationId} FOR SHARE
  `;
  const controls = await tx<
    Array<{
      external_actions_enabled: boolean;
      publishing_enabled: boolean;
    }>
  >`
    SELECT external_actions_enabled, publishing_enabled
      FROM application_controls
     WHERE application_id = ${applicationId}
     FOR SHARE
  `;
  const application = applications[0];
  const control = controls[0];
  if (!application || !control) {
    throw new ReleaseTrainPolicyError(
      "kill_switch_engaged",
      "Release rollout is disabled by the application kill switch",
    );
  }
  if (
    application.status !== "active" ||
    !control.external_actions_enabled ||
    !control.publishing_enabled
  ) {
    throw new ReleaseTrainPolicyError(
      "kill_switch_engaged",
      "Release rollout is disabled by the application kill switch",
    );
  }
}

async function insertMutation(
  tx: Sql,
  input: {
    applicationId: string;
    requestId: string;
    requestSha256: string;
    trainId: string;
    operation: ReleaseTrainTransitionAction | "create";
    result: unknown;
    resultRevision: number;
  },
): Promise<void> {
  await tx`
    INSERT INTO release_train_mutations (
      application_id, request_id, request_sha256, train_id, operation, result,
      result_revision
    ) VALUES (
      ${input.applicationId}, ${input.requestId}, ${input.requestSha256},
      ${input.trainId}, ${input.operation}, ${tx.json(toJsonValue(input.result))},
      ${input.resultRevision}
    )
  `;
}

async function insertTrainEvent(
  tx: Sql,
  input: {
    applicationId: string;
    trainId: string;
    eventType: string;
    idempotencyKey: string;
    occurredAt: string;
    payload: Record<string, unknown>;
  },
): Promise<void> {
  const owner = await tx<Array<{ company_id: string }>>`
    SELECT company_id FROM applications WHERE id = ${input.applicationId}
  `;
  if (!owner[0]) {
    throw new ReleaseTrainNotFoundError("Application was not found");
  }
  await insertCompanyEvent(tx, {
    companyId: owner[0].company_id,
    applicationId: input.applicationId,
    runId: null,
    eventType: input.eventType,
    aggregateType: "release_train",
    aggregateId: input.trainId,
    idempotencyKey: input.idempotencyKey,
    payload: input.payload,
    occurredAt: input.occurredAt,
  });
}

function mapReleaseTrain(row: ReleaseTrainRow): ReleaseTrain {
  return ReleaseTrainSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    state: row.state,
    revision: row.revision,
    stageIndex: row.stage_index,
    intent: row.intent,
    pauseReason: row.pause_reason,
    rollbackReason: row.rollback_reason,
    lastObservationAt:
      row.last_observation_at === null ? null : toIso(row.last_observation_at),
    createdBy: row.created_by,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  });
}

function observationEventType(
  input: ReleaseTrainObservationStoreInput,
): string {
  if (!input.transition) return "release_train.observation_recorded";
  if (input.pauseReason !== null) return "release_train.observation_paused";
  return "release_train.stage_advanced";
}

function toIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function toJsonValue(value: unknown): never {
  return JSON.parse(JSON.stringify(value)) as never;
}
