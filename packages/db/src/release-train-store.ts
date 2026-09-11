import { randomUUID } from "node:crypto";
import type { Evidence } from "@lantern/company-model";
import type { Sql } from "postgres";
import {
  CreateReleaseTrainRequestSchema,
  DeliveryGateEvidenceContentSchema,
  ReleaseCiProvenanceSchema,
  ReleaseTrainCommandResultSchema,
  ReleaseTrainDetailSchema,
  ReleaseTrainGuardrailSampleEvidenceContentSchema,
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
import {
  EvidenceIdempotencyConflictError,
  readEvidenceInTransaction,
  recordEvidenceInTransaction,
} from "./evidence-store.js";
import {
  DELIVERY_GATE_EVIDENCE_SOURCE,
  RELEASE_TRAIN_GUARDRAIL_SAMPLE_SOURCE,
  evaluateReleaseTrainEligibility,
  isReleaseTrainApprovalStatus,
} from "@lantern/core";
import { lockReleaseObjectEvidence } from "./release-object-locks.js";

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
  /**
   * Set when a consequential transition rests on a cited provider record. The
   * store re-reads that record in this transaction and fails closed if a later
   * poll of the same release superseded it.
   */
  providerEvidenceGuard: ReleaseTrainProviderEvidenceGuard | null;
  /** Guardrail samples a continued rollout rests on; see the guard above. */
  guardrailEvidenceGuards: readonly ReleaseTrainGuardrailEvidenceGuard[];
  actorId: string;
};

/**
 * The release record a decision was derived from. The store re-reads the
 * newest record for the same release — identified from the cited record's own
 * content — inside the write transaction, so a provider poll that landed
 * between the decision and the commit cannot be overridden by it.
 */
export type ReleaseTrainProviderEvidenceGuard = {
  /** Evidence source whose records describe the release. */
  source: string;
  /** The record the decision cited; it must still be the newest of its release. */
  evidenceId: string;
};

/**
 * The artifact revision the caller's approval was validated against. Creation
 * pins the intent from a fresh read of the artifact row, so the store refuses
 * to pin a revision that moved between that authorization and this write.
 */
export type ReleaseTrainArtifactBinding = {
  revision: number;
  sha256: string;
};

/**
 * A guardrail sample a continued rollout rests on. The store re-reads the
 * record in the write transaction and fails closed when a later sample of the
 * same metric — a breach included — superseded the citation.
 */
export type ReleaseTrainGuardrailEvidenceGuard = {
  metricKey: string;
  evidenceId: string;
};

/**
 * One captured guardrail sample to store. The record carries the sample's own
 * identity: it is derived from the request ID, so a retried request addresses
 * the same row instead of recording the metric twice.
 */
export type ReleaseTrainGuardrailSampleStoreInput = {
  applicationId: string;
  trainId: string;
  evidence: Evidence;
  /** Metric the sample reports; the train must actually guard it. */
  metricKey: string;
  /** Track the sample was captured on; the train must roll out on it. */
  track: string;
};

export type ReleaseTrainGuardrailSampleStoreResult = {
  evidence: Evidence;
  /** False when this call replayed a sample an earlier call stored. */
  recorded: boolean;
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
  /**
   * Set when the recorded transition rests on a cited provider record. The
   * store re-reads that record in this transaction and fails closed if a later
   * poll of the same release superseded it.
   */
  providerEvidenceGuard: ReleaseTrainProviderEvidenceGuard | null;
  /**
   * Guardrail samples a continued rollout rests on. Each cited record must
   * still be the newest unexpired sample of its metric for this release.
   */
  guardrailEvidenceGuards: readonly ReleaseTrainGuardrailEvidenceGuard[];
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
    /**
     * Artifact revision the approving action was validated against, or null
     * when the caller could not read the artifact to validate one. A row that
     * moved since must not be pinned as if it had been authorized.
     */
    artifactBinding: ReleaseTrainArtifactBinding | null,
  ): Promise<ReleaseTrainCommandResult>;
  /**
   * The create counterpart of `replayCommand`: an ambiguous retry of a
   * committed create must return the recorded result rather than an error
   * derived from an artifact or approval binding that moved after the create.
   */
  replayCreate(
    applicationId: string,
    requestId: string,
    requestSha256: string,
  ): Promise<ReleaseTrainCommandResult | null>;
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
  /**
   * Stores one captured guardrail sample. The check-then-insert runs under the
   * sample's own lock, so two identical retries cannot both report that they
   * recorded it.
   */
  recordGuardrailSample(
    input: ReleaseTrainGuardrailSampleStoreInput,
  ): Promise<ReleaseTrainGuardrailSampleStoreResult>;
  /**
   * Re-reads a paused train inside a caller's transaction, locking it until
   * that transaction ends, so the pause a caller validated cannot be left
   * between the check and the caller's own write.
   */
  assertPauseCurrent(
    transaction: Sql,
    applicationId: string,
    trainId: string,
    revision: number,
  ): Promise<void>;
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
    return readReleaseTrain(this.sql, applicationId, trainId);
  }

  async assertPauseCurrent(
    transaction: Sql,
    applicationId: string,
    trainId: string,
    revision: number,
  ): Promise<void> {
    const rows = await transaction<Array<{ state: string; revision: number }>>`
      SELECT state, revision
        FROM release_trains
       WHERE application_id = ${applicationId} AND id = ${trainId}
       FOR SHARE
    `;
    const train = rows[0];
    if (train?.state !== "paused" || train.revision !== revision) {
      throw new ReleaseTrainConflictError(
        "Release train pause changed before the write it authorized",
      );
    }
  }

  async detail(
    applicationId: string,
    trainId: string,
  ): Promise<ReleaseTrainDetail | null> {
    // One snapshot for the aggregate and its history: a command committing
    // between the reads must not produce a train state that disagrees with the
    // transitions and observations reported alongside it.
    return this.sql.begin(
      "isolation level repeatable read read only",
      async (transaction) => {
        const tx = transaction as unknown as Sql;
        const train = await readReleaseTrain(tx, applicationId, trainId);
        if (!train) return null;
        const transitions = await readTransitions(tx, applicationId, trainId);
        const observations = await readObservations(tx, applicationId, trainId);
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
                : ReleaseTrainRollbackApprovalSchema.parse(
                    row.rollback_approval,
                  ),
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
      },
    );
  }

  async create(
    applicationId: string,
    rawRequest: CreateReleaseTrainRequest,
    actorId: string,
    artifactBinding: ReleaseTrainArtifactBinding | null,
  ): Promise<ReleaseTrainCommandResult> {
    const request = CreateReleaseTrainRequestSchema.parse(rawRequest);
    const requestSha256 = canonicalSha256({ applicationId, ...request });
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await lockReleaseTrainRequest(tx, applicationId, request.requestId);
      const replayed = await replayMutation(
        tx,
        applicationId,
        request.requestId,
        requestSha256,
      );
      if (replayed) {
        if (replayed.operation !== "create") {
          throw new ReleaseTrainConflictError(
            "Release train request ID was already used for a different operation",
          );
        }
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
         FOR SHARE
      `;
      const artifact = artifacts[0];
      if (!artifact) {
        throw new ReleaseTrainNotFoundError(
          "Release artifact was not found in this application",
        );
      }
      // The approval authorizes one revision of this artifact. A re-verification
      // that landed since would otherwise be pinned as if it were authorized.
      if (artifactBinding !== null) {
        if (artifact.revision !== artifactBinding.revision) {
          throw new ReleaseTrainPolicyError(
            "artifact_revision_changed",
            "Release artifact revision changed after its approval was validated",
          );
        }
        if (artifact.sha256 !== artifactBinding.sha256) {
          throw new ReleaseTrainPolicyError(
            "artifact_checksum_changed",
            "Release artifact checksum changed after its approval was validated",
          );
        }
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

  async replayCreate(
    applicationId: string,
    requestId: string,
    requestSha256: string,
  ): Promise<ReleaseTrainCommandResult | null> {
    const replayed = await replayMutation(
      this.sql,
      applicationId,
      requestId,
      requestSha256,
    );
    if (!replayed) return null;
    if (replayed.operation !== "create") {
      throw new ReleaseTrainConflictError(
        "Release train request ID was already used for a different operation",
      );
    }
    return ReleaseTrainCommandResultSchema.parse({
      ...replayed.result,
      replayed: true,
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
      // The ledger is unique per application, not per train, so the request ID
      // is the lock that makes the replay check exclusive. It is taken first so
      // every path acquires request before train and cannot deadlock.
      await lockReleaseTrainRequest(tx, input.applicationId, input.requestId);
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
      const intent = mapReleaseTrain(current).intent;
      // A rollout must not start or resume behind a kill switch that was
      // engaged after the service evaluated the decision. The check reads its
      // rows FOR SHARE inside this transaction, so a concurrent update
      // serialises against this write.
      if (input.recordTransition && input.toState === "rolling_out") {
        await assertReleaseTrainKillSwitchClear(tx, input.applicationId);
      }
      // Eligibility rests on an artifact, a submission, and a gate that can all
      // move between the decision and this commit, and `eligible` is a claim
      // about exactly those inputs. Both targets therefore re-read them FOR
      // SHARE and hand them to the evaluator the service used, so a rollout
      // never starts — and a train is never marked eligible — on a decision
      // this transaction would not reach itself.
      if (
        input.recordTransition &&
        (input.toState === "rolling_out" || input.toState === "eligible")
      ) {
        await assertReleaseTrainEligibilityCurrent(
          tx,
          input.applicationId,
          intent,
        );
      }
      if (input.rollbackApproval !== null) {
        await assertReleaseTrainRollbackApprovalCurrent(
          tx,
          input.applicationId,
          current.revision,
          input.rollbackApproval,
        );
      }
      // A consequential transition decided from provider evidence re-reads the
      // record it cited here, in the transaction that makes it durable.
      if (input.providerEvidenceGuard !== null) {
        await assertReleaseTrainProviderEvidenceCurrent(
          tx,
          input.applicationId,
          current.artifact_id,
          input.providerEvidenceGuard,
          intent.observationMaxAgeSeconds,
        );
      }
      // The same holds for the guardrail samples a continued rollout rests on:
      // a newer sample of the released metric must not be overridden by one the
      // decision read before it landed.
      if (input.guardrailEvidenceGuards.length > 0) {
        await assertReleaseTrainGuardrailSamplesCurrent(
          tx,
          input.applicationId,
          input.trainId,
          current.artifact_id,
          input.guardrailEvidenceGuards,
          intent.observationMaxAgeSeconds,
        );
      }
      // Every window above is judged against the database's clock, and the
      // transition is stamped with the same clock: a command that waited on
      // those locks records the instant it committed.
      const now = await transactionNow(tx);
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
      await lockReleaseTrainRequest(tx, input.applicationId, input.requestId);
      // Observation IDs are unique for the application, but observations for
      // different trains lock different rows. Holding the ID itself makes the
      // duplicate check below exclusive, so a second command claiming an ID in
      // use is refused as a conflict instead of failing the insert on the key.
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`release-train-observation:${input.applicationId}:${input.observation.observationId}`}, 0))`;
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
      // A stage-advancing observation re-reads the provider record it cited,
      // and the guardrail samples it rested on, inside this transaction, so an
      // advance is never committed on evidence that has since been replaced or
      // fallen out of the train's freshness window.
      const intent = mapReleaseTrain(current).intent;
      // Moving to the next stage widens the rollout, so it passes the same
      // kill switch a start or resume does. The control rows are read FOR SHARE
      // here, so a rollout cannot step forward behind a switch that was engaged
      // after the decision, and a refusal writes nothing for the caller to
      // retry against once the switch clears.
      if (input.stageIndex > current.stage_index) {
        await assertReleaseTrainKillSwitchClear(tx, input.applicationId);
      }
      if (input.providerEvidenceGuard !== null) {
        await assertReleaseTrainProviderEvidenceCurrent(
          tx,
          input.applicationId,
          current.artifact_id,
          input.providerEvidenceGuard,
          intent.observationMaxAgeSeconds,
        );
      }
      if (input.guardrailEvidenceGuards.length > 0) {
        await assertReleaseTrainGuardrailSamplesCurrent(
          tx,
          input.applicationId,
          input.trainId,
          current.artifact_id,
          input.guardrailEvidenceGuards,
          intent.observationMaxAgeSeconds,
        );
      }

      // Stamped after those guards, so the record carries the instant the
      // advance was authorized rather than the instant the command arrived.
      const now = await transactionNow(tx);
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

  async recordGuardrailSample(
    input: ReleaseTrainGuardrailSampleStoreInput,
  ): Promise<ReleaseTrainGuardrailSampleStoreResult> {
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      // The record ID is derived from the request ID, so retries address the
      // same row. The lock makes the check-then-insert exclusive: exactly one
      // caller creates the sample and reports that it did, and the others
      // replay it instead of duplicating the audit trail.
      await tx`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`release-train-guardrail-sample:${input.applicationId}:${input.evidence.id}`}, 0)
        )
      `;
      const train = await readReleaseTrain(
        tx,
        input.applicationId,
        input.trainId,
      );
      if (!train) {
        throw new ReleaseTrainNotFoundError("Release train was not found");
      }
      // Readers resolve a sample from the record's own content, so the identity
      // validated here has to be the identity the record carries: a caller must
      // not be able to file a record that reads as another release, metric, or
      // track than the one this check cleared.
      const content =
        ReleaseTrainGuardrailSampleEvidenceContentSchema.safeParse(
          input.evidence.content,
        );
      if (
        !content.success ||
        content.data.applicationId !== input.applicationId ||
        content.data.trainId !== input.trainId ||
        content.data.artifactId !== train.intent.artifactId ||
        content.data.metricKey !== input.metricKey ||
        content.data.track !== input.track
      ) {
        throw new ReleaseTrainPolicyError(
          "guardrail_evidence_mismatch",
          "Guardrail sample content does not describe the sample it is filed as",
        );
      }
      // A sample is only ever captured for a metric the train guards and on a
      // track it rolls out on, read here so a sample cannot be filed against a
      // train from the caller's description of it.
      if (
        !train.intent.guardrails.some(
          (guardrail) => guardrail.metricKey === input.metricKey,
        )
      ) {
        throw new ReleaseTrainPolicyError(
          "guardrail_evidence_mismatch",
          "Guardrail sample reports a metric this train does not guard",
        );
      }
      if (
        !train.intent.rolloutStages.some((stage) => stage.track === input.track)
      ) {
        throw new ReleaseTrainPolicyError(
          "guardrail_evidence_mismatch",
          "Guardrail sample reports a track this train does not roll out on",
        );
      }
      const existing = await readEvidenceInTransaction(
        tx,
        input.applicationId,
        input.evidence.id,
      );
      if (existing) {
        if (existing.contentSha256 !== input.evidence.contentSha256) {
          throw new EvidenceIdempotencyConflictError(
            `Evidence ${input.evidence.id} already exists with different content`,
          );
        }
        return { evidence: existing, recorded: false };
      }
      return {
        evidence: await recordEvidenceInTransaction(tx, input.evidence),
        recorded: true,
      };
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

/**
 * Serialises every mutation that competes for one request ID. The mutation
 * ledger is unique per application rather than per train, so two commands that
 * reuse an ID for different trains must still queue behind each other instead
 * of racing to insert the same key.
 */
async function lockReleaseTrainRequest(
  tx: Sql,
  applicationId: string,
  requestId: string,
): Promise<void> {
  await tx`
    SELECT pg_advisory_xact_lock(
      hashtextextended(${`release-train-request:${applicationId}:${requestId}`}, 0)
    )
  `;
}

/**
 * The database's clock, read as a command reaches the write it is about to
 * commit. Freshness windows are compared against this instead of a host clock
 * captured before the transaction's waits, so a command that queued behind a
 * lock cannot authorize a rollout from a window that closed while it waited.
 */
async function transactionNow(tx: Sql): Promise<string> {
  const rows = await tx<Array<{ now: Date | string }>>`
    SELECT clock_timestamp() AS now
  `;
  const now = rows[0]?.now;
  if (now === undefined) {
    throw new Error("Transaction clock read returned no row");
  }
  return toIso(now);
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
 * and the delivery gate's decision, age, and expiry. The rows are locked and
 * then handed to the same evaluator the service uses, so a rollout can never
 * start or resume on a decision this transaction would not reach itself.
 */
async function assertReleaseTrainEligibilityCurrent(
  tx: Sql,
  applicationId: string,
  intent: ReleaseTrainIntent,
): Promise<void> {
  const artifacts = await tx<
    Array<{
      id: string;
      campaign_id: string;
      platform: ReleaseTrainIntent["platform"];
      revision: number;
      sha256: string;
      status: "unverified" | "verified" | "rejected";
      ci_provenance: unknown;
    }>
  >`
    SELECT id, campaign_id, platform, revision, sha256, status, ci_provenance
      FROM release_artifacts
     WHERE application_id = ${applicationId} AND id = ${intent.artifactId}
     FOR SHARE
  `;
  const artifact = artifacts[0];
  // An unreadable provenance cannot be matched against the gate's commit, so
  // it fails closed instead of being skipped.
  const provenance = artifact
    ? ReleaseCiProvenanceSchema.safeParse(artifact.ci_provenance)
    : null;
  if (artifact && !provenance?.success) {
    throw new ReleaseTrainPolicyError(
      "eligibility_lost",
      "Release artifact provenance is unreadable",
    );
  }

  const actions = await tx<
    Array<{
      id: string;
      action_type: string;
      request_sha256: string;
      status: string;
    }>
  >`
    SELECT id, action_type, request_sha256, status
      FROM external_actions
     WHERE application_id = ${applicationId}
       AND id = ${intent.externalAction.actionId}
     FOR SHARE
  `;
  const action = actions[0];

  const gates = await tx<
    Array<{
      id: string;
      source: string;
      content: unknown;
      expires_at: Date | string | null;
    }>
  >`
    SELECT id, source, content, expires_at
      FROM evidence_records
     WHERE application_id = ${applicationId} AND id = ${intent.gate.evidenceId}
     FOR SHARE
  `;
  const gateRow = gates[0];
  const gateContent =
    gateRow?.source === DELIVERY_GATE_EVIDENCE_SOURCE
      ? DeliveryGateEvidenceContentSchema.safeParse(gateRow.content)
      : null;

  // The clock is read after the locked reads above, so a command that queued
  // behind any of them judges the gate's age at the instant it commits rather
  // than at the instant it started.
  const now = await transactionNow(tx);
  const evaluation = evaluateReleaseTrainEligibility({
    intent,
    artifact:
      artifact && provenance?.success
        ? {
            id: artifact.id,
            applicationId,
            campaignId: artifact.campaign_id,
            platform: artifact.platform,
            revision: artifact.revision,
            sha256: artifact.sha256,
            status: artifact.status,
            ciCommitSha: provenance.data.commitSha,
          }
        : null,
    gate:
      gateRow && gateContent?.success
        ? {
            evidenceId: gateRow.id,
            decisionSha256: canonicalSha256(gateContent.data.decision),
            decisionStatus: gateContent.data.decision.status,
            evaluatedAt: gateContent.data.decision.evaluatedAt,
            expiresAt:
              gateRow.expires_at === null ? null : toIso(gateRow.expires_at),
            reportCommitSha: gateContent.data.report.commitSha,
          }
        : null,
    externalAction: action
      ? {
          id: action.id,
          capability: action.action_type,
          requestSha256: action.request_sha256,
          status: action.status,
        }
      : null,
    now,
  });
  if (!evaluation.eligible) {
    throw new ReleaseTrainPolicyError(
      "eligibility_lost",
      "Release train is no longer eligible to roll out",
      evaluation.issues,
    );
  }
}

/**
 * Re-reads the provider record a decision cited inside the transition's own
 * transaction. The record must describe the artifact the train pinned, and the
 * newest unexpired record for that release object — the identity read from the
 * record itself, never from the caller — must still be the cited one. A
 * citation that names no such record, or that a later provider poll superseded
 * with a rejection or an absence, fails closed instead of transitioning the
 * train on evidence that no longer holds.
 */
async function assertReleaseTrainProviderEvidenceCurrent(
  tx: Sql,
  applicationId: string,
  artifactId: string,
  guard: ReleaseTrainProviderEvidenceGuard,
  maxAgeSeconds: number,
): Promise<void> {
  const cited = await tx<
    Array<{ id: string; track: string | null; version_code: string | null }>
  >`
    SELECT id,
           content ->> 'track' AS track,
           content ->> 'versionCode' AS version_code
      FROM evidence_records
     WHERE application_id = ${applicationId}
       AND id = ${guard.evidenceId}
       AND source = ${guard.source}
       AND content ->> 'artifactId' = ${artifactId}
     LIMIT 1
  `;
  const record = cited[0];
  if (!record) {
    throw new ReleaseTrainPolicyError(
      "provider_evidence_missing",
      "Cited provider record is not a record of this train's release",
    );
  }
  // Recording a record of this release queues behind this transaction, so the
  // "newest" read below cannot be overtaken before the transition commits.
  const release = {
    artifactId,
    track: record.track ?? "",
    versionCode: record.version_code ?? "",
  };
  await lockReleaseObjectEvidence(tx, applicationId, release);
  // A record the database's clock has not reached yet is not fresh, so it can
  // never be cited; it must not supersede one that can, or a future timestamp
  // would wedge the rollout until it arrived. Capture order breaks an
  // observation-time tie, and a conflicting record sharing the observation time
  // is refused below rather than ordered arbitrarily.
  const rows = await tx<
    Array<{ id: string; fresh: boolean; ambiguous: boolean }>
  >`
    SELECT e.id,
           e.observed_at <= clock_timestamp()
             AND e.observed_at
               >= clock_timestamp() - make_interval(secs => ${maxAgeSeconds})
             AS fresh,
           EXISTS (
             SELECT 1
               FROM evidence_records other
              WHERE other.application_id = e.application_id
                AND other.source = e.source
                AND other.id <> e.id
                AND other.observed_at = e.observed_at
                AND other.content_sha256 <> e.content_sha256
                AND other.content ->> 'artifactId' = ${release.artifactId}
                AND other.content ->> 'track' = ${release.track}
                AND other.content ->> 'versionCode' = ${release.versionCode}
                AND (other.expires_at IS NULL
                     OR other.expires_at > clock_timestamp())
           ) AS ambiguous
      FROM evidence_records e
     WHERE e.application_id = ${applicationId}
       AND e.source = ${guard.source}
       AND e.content ->> 'artifactId' = ${release.artifactId}
       AND e.content ->> 'track' = ${release.track}
       AND e.content ->> 'versionCode' = ${release.versionCode}
       AND e.observed_at <= clock_timestamp()
       AND (e.expires_at IS NULL OR e.expires_at > clock_timestamp())
     ORDER BY e.observed_at DESC, e.created_at DESC, e.id DESC
     LIMIT 1
  `;
  const newest = rows[0];
  // Two live records of one release at one observation time could describe
  // different states, so neither can be shown to be the current one.
  if (newest?.ambiguous) {
    throw new ReleaseTrainPolicyError(
      "provider_evidence_ambiguous",
      "Cited provider record shares its observation time with a conflicting record of the release",
    );
  }
  if (newest?.id !== guard.evidenceId) {
    throw new ReleaseTrainPolicyError(
      "provider_evidence_superseded",
      "Cited provider record is no longer the newest observation of its release",
    );
  }
  // The decision was taken on the service's clock; the record has to still be
  // inside the train's window at the instant this transaction commits it.
  if (!newest.fresh) {
    throw new ReleaseTrainPolicyError(
      "observation_stale",
      "Cited provider record is older than the train allows",
    );
  }
}

/**
 * Re-reads each guardrail sample a continued rollout rests on. A cited sample
 * must describe this train's release and be the newest unexpired sample of its
 * metric, so a breach sampled after the decision cannot be cleared by the
 * healthier reading the decision was computed from. It must also still be
 * inside the train's freshness window: a sample that ages out between the
 * decision and this commit no longer confirms the guardrail it did then.
 */
async function assertReleaseTrainGuardrailSamplesCurrent(
  tx: Sql,
  applicationId: string,
  trainId: string,
  artifactId: string,
  guards: readonly ReleaseTrainGuardrailEvidenceGuard[],
  maxAgeSeconds: number,
): Promise<void> {
  for (const guard of guards) {
    const cited = await tx<
      Array<{
        id: string;
        track: string | null;
        version_code: string | null;
        metric_key: string | null;
        captured_by_train: string | null;
      }>
    >`
      SELECT id,
             content ->> 'track' AS track,
             content ->> 'versionCode' AS version_code,
             content ->> 'metricKey' AS metric_key,
             content ->> 'trainId' AS captured_by_train
        FROM evidence_records
       WHERE application_id = ${applicationId}
         AND id = ${guard.evidenceId}
         AND source = ${RELEASE_TRAIN_GUARDRAIL_SAMPLE_SOURCE}
         AND content ->> 'artifactId' = ${artifactId}
       LIMIT 1
    `;
    const record = cited[0];
    // A sample belongs to the train that captured it — that is the only train
    // whose metrics it reports — so another train's sample can neither be cited
    // nor supersede this train's citation.
    if (
      record?.metric_key !== guard.metricKey ||
      record.captured_by_train !== trainId
    ) {
      throw new ReleaseTrainPolicyError(
        "guardrail_evidence_missing",
        "Cited guardrail sample is not a sample of this train's release",
      );
    }
    const release = {
      artifactId,
      track: record.track ?? "",
      versionCode: record.version_code ?? "",
    };
    await lockReleaseObjectEvidence(tx, applicationId, release);
    // As with the provider record, a sample the database's clock has not
    // reached yet is not fresh and cannot confirm a guardrail, so it is not
    // allowed to supersede the sample that can; capture order breaks a tie, and
    // a conflicting sample sharing the observation time is refused below.
    const rows = await tx<
      Array<{ id: string; fresh: boolean; ambiguous: boolean }>
    >`
      SELECT e.id,
             e.observed_at <= clock_timestamp()
               AND e.observed_at
                 >= clock_timestamp() - make_interval(secs => ${maxAgeSeconds})
               AS fresh,
             EXISTS (
               SELECT 1
                 FROM evidence_records other
                WHERE other.application_id = e.application_id
                  AND other.source = e.source
                  AND other.id <> e.id
                  AND other.observed_at = e.observed_at
                  AND other.content_sha256 <> e.content_sha256
                  AND other.content ->> 'artifactId' = ${release.artifactId}
                  AND other.content ->> 'track' = ${release.track}
                  AND other.content ->> 'versionCode' = ${release.versionCode}
                  AND other.content ->> 'metricKey' = ${guard.metricKey}
                  AND other.content ->> 'trainId' = ${trainId}
                  AND (other.expires_at IS NULL
                       OR other.expires_at > clock_timestamp())
             ) AS ambiguous
        FROM evidence_records e
       WHERE e.application_id = ${applicationId}
         AND e.source = ${RELEASE_TRAIN_GUARDRAIL_SAMPLE_SOURCE}
         AND e.content ->> 'artifactId' = ${release.artifactId}
         AND e.content ->> 'track' = ${release.track}
         AND e.content ->> 'versionCode' = ${release.versionCode}
         AND e.content ->> 'metricKey' = ${guard.metricKey}
         AND e.content ->> 'trainId' = ${trainId}
         AND e.observed_at <= clock_timestamp()
         AND (e.expires_at IS NULL OR e.expires_at > clock_timestamp())
       ORDER BY e.observed_at DESC, e.created_at DESC, e.id DESC
       LIMIT 1
    `;
    const newest = rows[0];
    // A breach reported at the same instant as a healthier reading cannot be
    // ordered after it, so the rollout must not continue on either.
    if (newest?.ambiguous) {
      throw new ReleaseTrainPolicyError(
        "guardrail_evidence_ambiguous",
        `Cited guardrail sample for ${guard.metricKey} shares its observation time with a conflicting sample`,
      );
    }
    if (newest?.id !== guard.evidenceId) {
      throw new ReleaseTrainPolicyError(
        "guardrail_evidence_superseded",
        `Cited guardrail sample for ${guard.metricKey} is no longer the newest sample of this release`,
      );
    }
    // The sample confirmed the guardrail when the decision was taken; it has to
    // still be inside the train's window when the decision becomes durable.
    if (!newest.fresh) {
      throw new ReleaseTrainPolicyError(
        "guardrail_evidence_stale",
        `Cited guardrail sample for ${guard.metricKey} is older than the train allows`,
      );
    }
  }
}

/**
 * Re-reads the action that authorizes a rollback inside the transition's own
 * transaction. The approval was validated before this transaction, so the row
 * is locked and re-checked here: an action that left its approved status in
 * between must not leave a durable rollback on the audit trail. The revision it
 * was minted for is re-checked for the same reason, so the approval cannot
 * authorize a pause other than the one it was granted for.
 */
async function assertReleaseTrainRollbackApprovalCurrent(
  tx: Sql,
  applicationId: string,
  revision: number,
  approval: ReleaseTrainRollbackApproval,
): Promise<void> {
  if (approval.authorization.trainRevision !== revision) {
    throw new ReleaseTrainPolicyError(
      "rollback_approval_binding_mismatch",
      "Approving external action was not minted for the pause being rolled back",
    );
  }
  const actions = await tx<
    Array<{ action_type: string; request_sha256: string; status: string }>
  >`
    SELECT action_type, request_sha256, status
      FROM external_actions
     WHERE application_id = ${applicationId} AND id = ${approval.actionId}
     FOR SHARE
  `;
  const action = actions[0];
  if (
    action?.action_type !== approval.capability ||
    action.request_sha256 !== approval.requestSha256 ||
    !isReleaseTrainApprovalStatus(action.status)
  ) {
    throw new ReleaseTrainPolicyError(
      "rollback_approval_not_approved",
      "Approving external action is no longer approved for this rollback",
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

async function readReleaseTrain(
  sql: Sql,
  applicationId: string,
  trainId: string,
): Promise<ReleaseTrain | null> {
  const rows = await sql<ReleaseTrainRow[]>`
    SELECT * FROM release_trains
     WHERE application_id = ${applicationId} AND id = ${trainId}
     LIMIT 1
  `;
  return rows[0] ? mapReleaseTrain(rows[0]) : null;
}

function readTransitions(
  sql: Sql,
  applicationId: string,
  trainId: string,
): Promise<TransitionRow[]> {
  return sql<TransitionRow[]>`
    SELECT sequence, from_state, to_state, action, reason, pause_reason,
           stage_index, actor_id, request_id, occurred_at, rollback_approval
      FROM release_train_transitions
     WHERE application_id = ${applicationId} AND train_id = ${trainId}
     ORDER BY sequence
  `;
}

function readObservations(
  sql: Sql,
  applicationId: string,
  trainId: string,
): Promise<ObservationRow[]> {
  return sql<ObservationRow[]>`
    SELECT observation_id, observed_at, stage_key, source, provider_state,
           provider_reference, metrics, assessment, actor_id, created_at
      FROM release_train_observations
     WHERE application_id = ${applicationId} AND train_id = ${trainId}
     -- A caller supplies both the observation ID and the instant it cites, so
     -- observations can tie on observed_at. The record written last is the one
     -- that answers for that instant, and only created_at is server-stamped.
     ORDER BY observed_at, created_at, observation_id
  `;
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
