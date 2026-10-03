import {
  CapabilityReliabilityConfigRevisionSchema,
  CapabilityReliabilityDecisionSchema,
  CapabilityReliabilitySafetyReceiptSchema,
  CapabilityReliabilityScorecardSchema,
  ReliabilityEvaluationSchema,
  type CapabilityAutonomyActor,
  type CapabilityReliabilityConfigBody,
  type CapabilityReliabilityConfigRevision,
  type CapabilityReliabilityDecision,
  type CapabilityReliabilitySafetyReceipt,
  type CapabilityReliabilityScorecard,
  type ReliabilityActionFact,
  type ReliabilityIncidentFact,
  type ReliabilityEvaluation,
  type ReliabilitySourceFacts,
} from "@lantern/contracts";
import {
  classifyReliabilityAction,
  evaluateCapabilityReliability,
  normalizeReliabilityFacts,
  reliabilityDigests,
  reliabilityMapping,
} from "@lantern/core";
import { randomUUID } from "node:crypto";
import type { Sql, TransactionSql } from "postgres";

export class CapabilityReliabilityNotFoundError extends Error {
  override readonly name = "CapabilityReliabilityNotFoundError";
}

export class CapabilityReliabilityRequestConflictError extends Error {
  override readonly name = "CapabilityReliabilityRequestConflictError";
}

/** The caller's expected active config is no longer current. */
export class CapabilityReliabilityStaleConfigError extends Error {
  override readonly name = "CapabilityReliabilityStaleConfigError";

  constructor(readonly currentActiveConfigId: string | null) {
    super("Expected active reliability config is stale");
  }
}

export class CapabilityReliabilityRefusedError extends Error {
  override readonly name = "CapabilityReliabilityRefusedError";

  constructor(
    readonly reason:
      | "kill_requires_accepted_downgrade"
      | "source_record_limit_exceeded"
      | "cutoff_in_future",
  ) {
    super(`Capability reliability request refused: ${reason}`);
  }
}

/** Fail closed rather than score a truncated sample. */
const MAX_SOURCE_RECORDS = 10_000;
const CAPABILITY_PATTERN = "^[a-z][a-z0-9]*([._-][a-z0-9]+)*$";
const DAY_MS = 86_400_000;

type Actor = CapabilityAutonomyActor;

export type CreateReliabilityConfigCommand = {
  applicationId: string;
  requestId: string;
  requestSha256: string;
  expectedActiveConfigId: string | null;
  config: CapabilityReliabilityConfigBody;
  configSha256: string;
  actor: Actor;
  reason: string;
  now: string;
};

export type RecomputeReliabilityCommand = {
  applicationId: string;
  capability: string;
  actionType: string;
  cutoff: string;
  trigger: "operator" | "safety_receipt";
  actor: Actor;
  now: string;
};

export type RecordReliabilityDecisionCommand = {
  applicationId: string;
  requestId: string;
  requestSha256: string;
  scorecardId: string;
  decision: "accept" | "decline";
  applyKill: boolean;
  reason: string;
  actor: Actor;
  now: string;
};

export type UnclassifiedCriticalAlert = {
  alertId: string;
  fingerprint: string;
  occurrence: number;
  kind: string;
  applicationId: string | null;
};

type ConfigRow = {
  application_id: string;
  id: string;
  version: number;
  status: string;
  config: unknown;
  config_sha256: string;
  request_id: string;
  request_sha256: string;
  supersedes_config_id: string | null;
  created_by_kind: string;
  created_by: string;
  reason: string;
  created_at: Date;
  superseded_at: Date | null;
};

const mapConfig = (row: ConfigRow): CapabilityReliabilityConfigRevision =>
  CapabilityReliabilityConfigRevisionSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    version: row.version,
    status: row.status,
    config: row.config,
    configSha256: row.config_sha256,
    requestId: row.request_id,
    requestSha256: row.request_sha256,
    supersedesConfigId: row.supersedes_config_id,
    createdBy: { kind: row.created_by_kind, id: row.created_by },
    reason: row.reason,
    createdAt: row.created_at.toISOString(),
    supersededAt: row.superseded_at?.toISOString() ?? null,
  });

export type CapabilityReliabilityOverviewItem = {
  config: CapabilityReliabilityConfigRevision;
  latestScorecard: {
    id: string;
    windowEnd: string;
    evaluation: ReliabilityEvaluation;
  } | null;
  latestDecision: {
    id: string;
    decision: "accept" | "decline";
    applyKill: boolean;
    reason: string;
    decidedAt: string;
  } | null;
  capabilityKill: {
    killed: boolean;
    reason: string;
    updatedAt: string;
  } | null;
};

type ScorecardRow = {
  application_id: string;
  id: string;
  capability: string;
  action_type: string;
  version: number;
  config_id: string;
  config_sha256: string;
  window_start: Date;
  window_end: Date;
  source_watermarks: unknown;
  source_facts: unknown;
  source_records_sha256: string;
  evaluation: unknown;
  evaluation_sha256: string;
  trigger: string;
  created_by_kind: string;
  created_by: string;
  created_at: Date;
};

const mapScorecard = (row: ScorecardRow): CapabilityReliabilityScorecard =>
  CapabilityReliabilityScorecardSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    capability: row.capability,
    actionType: row.action_type,
    version: row.version,
    configRevisionId: row.config_id,
    configSha256: row.config_sha256,
    windowStart: row.window_start.toISOString(),
    windowEnd: row.window_end.toISOString(),
    sourceWatermarks: row.source_watermarks,
    sourceFacts: row.source_facts,
    sourceRecordsSha256: row.source_records_sha256,
    evaluation: row.evaluation,
    evaluationSha256: row.evaluation_sha256,
    trigger: row.trigger,
    createdBy: { kind: row.created_by_kind, id: row.created_by },
    createdAt: row.created_at.toISOString(),
  });

type DecisionRow = {
  application_id: string;
  id: string;
  scorecard_id: string;
  recommendation: string;
  decision: string;
  apply_kill: boolean;
  kill_request_id: string | null;
  request_id: string;
  request_sha256: string;
  reason: string;
  decided_by_kind: string;
  decided_by: string;
  decided_at: Date;
};

const mapDecision = (row: DecisionRow): CapabilityReliabilityDecision =>
  CapabilityReliabilityDecisionSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    scorecardId: row.scorecard_id,
    recommendation: row.recommendation,
    decision: row.decision,
    applyKill: row.apply_kill,
    killRequestId: row.kill_request_id,
    requestId: row.request_id,
    requestSha256: row.request_sha256,
    reason: row.reason,
    decidedBy: { kind: row.decided_by_kind, id: row.decided_by },
    decidedAt: row.decided_at.toISOString(),
  });

type ReceiptRow = {
  application_id: string;
  id: string;
  capability: string;
  alert_id: string;
  alert_fingerprint: string;
  alert_occurrence: number;
  severity: string;
  kill_request_id: string;
  status: string;
  attempt_count: number;
  last_error_code: string | null;
  detected_at: Date;
  applied_at: Date | null;
};

const mapReceipt = (row: ReceiptRow): CapabilityReliabilitySafetyReceipt =>
  CapabilityReliabilitySafetyReceiptSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    capability: row.capability,
    alertId: row.alert_id,
    alertFingerprint: row.alert_fingerprint,
    alertOccurrence: row.alert_occurrence,
    severity: row.severity,
    killRequestId: row.kill_request_id,
    status: row.status,
    attemptCount: row.attempt_count,
    lastErrorCode: row.last_error_code,
    detectedAt: row.detected_at.toISOString(),
    appliedAt: row.applied_at?.toISOString() ?? null,
  });

export class PostgresCapabilityReliabilityStore {
  constructor(private readonly sql: Sql) {}

  createConfig(input: CreateReliabilityConfigCommand): Promise<{
    config: CapabilityReliabilityConfigRevision;
    replayed: boolean;
  }> {
    const { capability, actionType } = input.config;
    return this.sql.begin(async (transaction) => {
      await lock(
        transaction,
        `${input.applicationId}:capability-reliability-request:${input.requestId}`,
      );
      const [prior] = await transaction<ConfigRow[]>`
        SELECT * FROM capability_reliability_configs
        WHERE application_id = ${input.applicationId} AND request_id = ${input.requestId}
      `;
      if (prior) {
        if (prior.request_sha256 !== input.requestSha256)
          throw new CapabilityReliabilityRequestConflictError(
            "Request id is already attached to different content",
          );
        return { config: mapConfig(prior), replayed: true };
      }
      await requireApplication(transaction, input.applicationId);
      await lockTuple(transaction, input.applicationId, capability, actionType);
      const [active] = await transaction<{ id: string }[]>`
        SELECT id FROM capability_reliability_configs
        WHERE application_id = ${input.applicationId}
          AND capability = ${capability} AND action_type = ${actionType}
          AND status = 'active'
      `;
      if ((active?.id ?? null) !== input.expectedActiveConfigId)
        throw new CapabilityReliabilityStaleConfigError(active?.id ?? null);
      if (active)
        await transaction`
          UPDATE capability_reliability_configs
          SET status = 'superseded', superseded_at = ${input.now}
          WHERE application_id = ${input.applicationId} AND id = ${active.id}
        `;
      const [row] = await transaction<ConfigRow[]>`
        INSERT INTO capability_reliability_configs (
          application_id, id, capability, action_type, version, status,
          window_days, min_completed_actions, max_failure_rate_bps,
          max_unresolved_reconciliation_rate_bps, max_serious_incidents,
          min_evidence_coverage_bps, config, config_sha256, request_id,
          request_sha256, supersedes_config_id, created_by_kind, created_by,
          reason, created_at
        )
        SELECT
          ${input.applicationId}, ${randomUUID()}, ${capability}, ${actionType},
          COALESCE(max(version), 0) + 1, 'active', ${input.config.windowDays},
          ${input.config.minCompletedActions}, ${input.config.maxFailureRateBps},
          ${input.config.maxUnresolvedReconciliationRateBps},
          ${input.config.maxSeriousIncidents}, ${input.config.minEvidenceCoverageBps},
          ${transaction.json(input.config)}, ${input.configSha256},
          ${input.requestId}, ${input.requestSha256}, ${active?.id ?? null},
          ${input.actor.kind}, ${input.actor.id}, ${input.reason}, ${input.now}
        FROM capability_reliability_configs
        WHERE application_id = ${input.applicationId}
          AND capability = ${capability} AND action_type = ${actionType}
        RETURNING *
      `;
      if (!row) throw new Error("Reliability config insert returned no row");
      return { config: mapConfig(row), replayed: false };
    });
  }

  async activeConfig(
    applicationId: string,
    capability: string,
    actionType: string,
  ): Promise<CapabilityReliabilityConfigRevision | null> {
    const [row] = await this.sql<ConfigRow[]>`
      SELECT * FROM capability_reliability_configs
      WHERE application_id = ${applicationId}
        AND capability = ${capability} AND action_type = ${actionType}
        AND status = 'active'
    `;
    return row ? mapConfig(row) : null;
  }

  /** One application-scoped snapshot: active tuples, latest result, and kill state. */
  async listActiveOverview(
    applicationId: string,
    limit: number,
  ): Promise<CapabilityReliabilityOverviewItem[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 201)
      throw new RangeError("Reliability overview limit must be 1–201");
    const rows = await this.sql<
      Array<
        ConfigRow & {
          latest_scorecard_id: string | null;
          latest_window_end: Date | null;
          latest_evaluation: unknown;
          latest_decision_id: string | null;
          latest_decision: "accept" | "decline" | null;
          latest_decision_apply_kill: boolean | null;
          latest_decision_reason: string | null;
          latest_decided_at: Date | null;
          kill_state: boolean | null;
          kill_reason: string | null;
          kill_updated_at: Date | null;
        }
      >
    >`
      SELECT c.*, s.id AS latest_scorecard_id,
             s.window_end AS latest_window_end,
             s.evaluation AS latest_evaluation,
             d.id AS latest_decision_id,
             d.decision AS latest_decision,
             d.apply_kill AS latest_decision_apply_kill,
             d.reason AS latest_decision_reason,
             d.decided_at AS latest_decided_at,
             k.killed AS kill_state, k.reason AS kill_reason,
             k.updated_at AS kill_updated_at
        FROM capability_reliability_configs c
        LEFT JOIN LATERAL (
          SELECT id, window_end, evaluation
            FROM capability_reliability_scorecards
           WHERE application_id = c.application_id
             AND capability = c.capability
             AND action_type = c.action_type
             AND config_id = c.id
           ORDER BY window_end DESC, version DESC
           LIMIT 1
        ) s ON true
        LEFT JOIN LATERAL (
          SELECT id, decision, apply_kill, reason, decided_at
            FROM capability_reliability_decisions
           WHERE application_id = c.application_id
             AND scorecard_id = s.id
           ORDER BY decided_at DESC, id DESC
           LIMIT 1
        ) d ON true
        LEFT JOIN capability_autonomy_kill_controls k
          ON k.application_id = c.application_id
         AND k.capability = c.capability
       WHERE c.application_id = ${applicationId}
         AND c.status = 'active'
       ORDER BY c.capability, c.action_type
       LIMIT ${limit}
    `;
    return rows.map((row) => ({
      config: mapConfig(row),
      latestScorecard:
        row.latest_scorecard_id && row.latest_window_end
          ? {
              id: row.latest_scorecard_id,
              windowEnd: row.latest_window_end.toISOString(),
              evaluation: ReliabilityEvaluationSchema.parse(
                row.latest_evaluation,
              ),
            }
          : null,
      latestDecision:
        row.latest_decision_id &&
        row.latest_decision &&
        row.latest_decision_apply_kill !== null &&
        row.latest_decision_reason &&
        row.latest_decided_at
          ? {
              id: row.latest_decision_id,
              decision: row.latest_decision,
              applyKill: row.latest_decision_apply_kill,
              reason: row.latest_decision_reason,
              decidedAt: row.latest_decided_at.toISOString(),
            }
          : null,
      capabilityKill:
        row.kill_state !== null && row.kill_updated_at && row.kill_reason
          ? {
              killed: row.kill_state,
              reason: row.kill_reason,
              updatedAt: row.kill_updated_at.toISOString(),
            }
          : null,
    }));
  }

  async activeActionTypes(applicationId: string, capability: string) {
    const rows = await this.sql<{ action_type: string }[]>`
      SELECT action_type FROM capability_reliability_configs
      WHERE application_id = ${applicationId} AND capability = ${capability}
        AND status = 'active'
      ORDER BY action_type
    `;
    return rows.map((row) => row.action_type);
  }

  /**
   * Scores the active config at an explicit cutoff. The same (config, cutoff)
   * always returns the first stored revision; a new cutoff appends one.
   */
  recompute(
    input: RecomputeReliabilityCommand,
  ): Promise<{ scorecard: CapabilityReliabilityScorecard; created: boolean }> {
    return this.sql.begin(async (transaction) => {
      await requireApplication(transaction, input.applicationId);
      await lockTuple(
        transaction,
        input.applicationId,
        input.capability,
        input.actionType,
      );
      const [configRow] = await transaction<ConfigRow[]>`
        SELECT * FROM capability_reliability_configs
        WHERE application_id = ${input.applicationId}
          AND capability = ${input.capability} AND action_type = ${input.actionType}
          AND status = 'active'
      `;
      if (!configRow)
        throw new CapabilityReliabilityNotFoundError(
          "No active reliability config for this capability and action type",
        );
      const config = mapConfig(configRow);
      const [existing] = await transaction<ScorecardRow[]>`
        SELECT * FROM capability_reliability_scorecards
        WHERE application_id = ${input.applicationId}
          AND config_id = ${config.id} AND window_end = ${input.cutoff}
      `;
      if (existing)
        return { scorecard: mapScorecard(existing), created: false };
      const windowStart = new Date(
        Date.parse(input.cutoff) - config.config.windowDays * DAY_MS,
      ).toISOString();
      const facts = normalizeReliabilityFacts(
        await readFacts(transaction, input, windowStart),
      );
      const evaluation = evaluateCapabilityReliability(config.config, facts);
      const digests = reliabilityDigests(facts, evaluation);
      const latest = (values: string[]) =>
        values.length ? values.reduce((a, b) => (a > b ? a : b)) : null;
      const watermarks = {
        cutoff: new Date(input.cutoff).toISOString(),
        externalActions: {
          count: facts.actions.length,
          latestCreatedAt: latest(
            facts.actions.map((action) => action.createdAt),
          ),
        },
        incidents: {
          count: facts.incidents.length,
          latestFirstSeenAt: latest(
            facts.incidents.map((incident) => incident.firstSeenAt),
          ),
        },
      };
      const counts = evaluation.sampleCounts;
      const [row] = await transaction<ScorecardRow[]>`
        INSERT INTO capability_reliability_scorecards (
          application_id, id, capability, action_type, version, config_id,
          config_sha256, window_start, window_end, source_watermarks,
          source_facts, source_records_sha256, evaluation, evaluation_sha256,
          recommendation, record_count, completed_count, failed_count,
          unresolved_reconciliation_count, serious_incident_count,
          critical_incident_count, trigger, created_by_kind, created_by,
          created_at
        )
        SELECT
          ${input.applicationId}, ${randomUUID()}, ${input.capability},
          ${input.actionType}, COALESCE(max(version), 0) + 1, ${config.id},
          ${config.configSha256}, ${windowStart}, ${input.cutoff},
          ${transaction.json(watermarks)}, ${transaction.json(facts)},
          ${digests.sourceRecordsSha256}, ${transaction.json(evaluation)},
          ${digests.evaluationSha256}, ${evaluation.recommendation},
          ${counts.records}, ${counts.completed}, ${counts.failed},
          ${counts.unresolvedReconciliations}, ${counts.seriousIncidents},
          ${counts.criticalIncidents}, ${input.trigger}, ${input.actor.kind},
          ${input.actor.id}, ${input.now}
        FROM capability_reliability_scorecards
        WHERE application_id = ${input.applicationId}
          AND capability = ${input.capability} AND action_type = ${input.actionType}
        RETURNING *
      `;
      if (!row) throw new Error("Reliability scorecard insert returned no row");
      return { scorecard: mapScorecard(row), created: true };
    });
  }

  async currentScorecard(
    applicationId: string,
    capability: string,
    actionType: string,
  ): Promise<CapabilityReliabilityScorecard | null> {
    const [row] = await this.history(applicationId, capability, actionType, 1);
    return row ?? null;
  }

  async history(
    applicationId: string,
    capability: string,
    actionType: string,
    limit: number,
  ): Promise<CapabilityReliabilityScorecard[]> {
    const rows = await this.sql<ScorecardRow[]>`
      SELECT * FROM capability_reliability_scorecards
      WHERE application_id = ${applicationId}
        AND capability = ${capability} AND action_type = ${actionType}
      ORDER BY window_end DESC, version DESC
      LIMIT ${limit}
    `;
    return rows.map(mapScorecard);
  }

  /**
   * Records an operator decision. Only an accepted downgrade may carry a
   * kill; the kill itself goes through the capability-autonomy seam with the
   * stored kill request id, so a replay retries the same kill idempotently.
   */
  recordDecision(input: RecordReliabilityDecisionCommand): Promise<{
    decision: CapabilityReliabilityDecision;
    scorecard: CapabilityReliabilityScorecard;
    replayed: boolean;
  }> {
    return this.sql.begin(async (transaction) => {
      await lock(
        transaction,
        `${input.applicationId}:capability-reliability-request:${input.requestId}`,
      );
      const [prior] = await transaction<DecisionRow[]>`
        SELECT * FROM capability_reliability_decisions
        WHERE application_id = ${input.applicationId} AND request_id = ${input.requestId}
      `;
      if (prior && prior.request_sha256 !== input.requestSha256)
        throw new CapabilityReliabilityRequestConflictError(
          "Request id is already attached to different content",
        );
      if (!prior) await requireApplication(transaction, input.applicationId);
      const [scorecardRow] = await transaction<ScorecardRow[]>`
        SELECT * FROM capability_reliability_scorecards
        WHERE application_id = ${input.applicationId} AND id = ${input.scorecardId}
      `;
      if (!scorecardRow)
        throw new CapabilityReliabilityNotFoundError("Scorecard was not found");
      const scorecard = mapScorecard(scorecardRow);
      if (prior)
        return { decision: mapDecision(prior), scorecard, replayed: true };
      if (
        input.applyKill &&
        (input.decision !== "accept" ||
          scorecard.evaluation.recommendation !== "downgrade")
      )
        throw new CapabilityReliabilityRefusedError(
          "kill_requires_accepted_downgrade",
        );
      const [row] = await transaction<DecisionRow[]>`
        INSERT INTO capability_reliability_decisions (
          application_id, id, scorecard_id, recommendation, decision,
          apply_kill, kill_request_id, request_id, request_sha256, reason,
          decided_by_kind, decided_by, decided_at
        ) VALUES (
          ${input.applicationId}, ${randomUUID()}, ${scorecard.id},
          ${scorecard.evaluation.recommendation}, ${input.decision},
          ${input.applyKill}, ${input.applyKill ? randomUUID() : null},
          ${input.requestId}, ${input.requestSha256}, ${input.reason},
          ${input.actor.kind}, ${input.actor.id}, ${input.now}
        )
        RETURNING *
      `;
      if (!row) throw new Error("Reliability decision insert returned no row");
      return { decision: mapDecision(row), scorecard, replayed: false };
    });
  }

  /**
   * Portfolio scan: one receipt per (application, alert, occurrence) for new
   * critical alerts that name both an application and a well-formed exact
   * capability. The receipt carries the alert's own application only.
   */
  async detectCriticalIncidents(input: { since: string; now: string }) {
    const rows = await this.sql<ReceiptRow[]>`
      INSERT INTO capability_reliability_safety_receipts (
        application_id, id, capability, alert_id, alert_fingerprint,
        alert_occurrence, severity, kill_request_id, status, next_attempt_at,
        detected_at
      )
      SELECT
        alert.application_id, gen_random_uuid(), alert.details->>'capability',
        alert.id, alert.fingerprint, alert.occurrence_count, 'critical',
        gen_random_uuid(), 'pending', ${input.now}, ${input.now}
      FROM operational_alerts alert
      JOIN applications application ON application.id = alert.application_id
      WHERE alert.severity = 'critical'
        AND alert.last_seen_at >= ${input.since}
        AND alert.details->>'capability' ~ ${CAPABILITY_PATTERN}
        AND length(alert.details->>'capability') <= 200
      ORDER BY alert.last_seen_at, alert.id
      ON CONFLICT (application_id, alert_id, alert_occurrence) DO NOTHING
      RETURNING *
    `;
    return rows.map(mapReceipt);
  }

  /**
   * Critical alerts that look capability-scoped (they name an application or
   * a capability) but cannot be attributed to an exact one, and have not yet
   * been reported. They must never kill a guessed capability.
   */
  async unclassifiedCriticalAlerts(input: {
    since: string;
    fingerprintPrefix: string;
    limit: number;
  }): Promise<UnclassifiedCriticalAlert[]> {
    const rows = await this.sql<
      {
        id: string;
        fingerprint: string;
        occurrence_count: number;
        kind: string;
        application_id: string | null;
      }[]
    >`
      SELECT alert.id, alert.fingerprint, alert.occurrence_count, alert.kind,
             alert.application_id
      FROM operational_alerts alert
      WHERE alert.severity = 'critical'
        AND alert.last_seen_at >= ${input.since}
        AND (alert.application_id IS NOT NULL OR alert.details ? 'capability')
        AND NOT (
          alert.application_id IS NOT NULL
          AND COALESCE(alert.details->>'capability', '') ~ ${CAPABILITY_PATTERN}
          AND length(alert.details->>'capability') <= 200
        )
        AND NOT EXISTS (
          SELECT 1 FROM operational_alerts reported
          WHERE reported.fingerprint =
            ${input.fingerprintPrefix} || alert.id::text || ':' || alert.occurrence_count::text
        )
      ORDER BY alert.last_seen_at, alert.id
      LIMIT ${input.limit}
    `;
    return rows.map((row) => ({
      alertId: row.id,
      fingerprint: row.fingerprint,
      occurrence: row.occurrence_count,
      kind: row.kind,
      applicationId: row.application_id,
    }));
  }

  /** Leases due receipts so concurrent workers never apply one twice at once. */
  async claimDueReceipts(input: {
    now: string;
    leaseUntil: string;
    limit: number;
  }) {
    const rows = await this.sql<ReceiptRow[]>`
      UPDATE capability_reliability_safety_receipts receipt
      SET next_attempt_at = ${input.leaseUntil}
      FROM (
        SELECT application_id, id FROM capability_reliability_safety_receipts
        WHERE status = 'pending' AND next_attempt_at <= ${input.now}
        ORDER BY next_attempt_at, id
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      ) due
      WHERE receipt.application_id = due.application_id AND receipt.id = due.id
      RETURNING receipt.*
    `;
    return rows.map(mapReceipt);
  }

  async markReceiptApplied(applicationId: string, id: string, now: string) {
    await this.sql`
      UPDATE capability_reliability_safety_receipts
      SET status = 'applied', applied_at = ${now},
          attempt_count = attempt_count + 1, last_error_code = NULL
      WHERE application_id = ${applicationId} AND id = ${id} AND status = 'pending'
    `;
  }

  async markReceiptFailed(input: {
    applicationId: string;
    id: string;
    errorCode: string;
    nextAttemptAt: string;
  }) {
    const [row] = await this.sql<{ attempt_count: number }[]>`
      UPDATE capability_reliability_safety_receipts
      SET attempt_count = attempt_count + 1,
          last_error_code = ${input.errorCode.slice(0, 200)},
          next_attempt_at = ${input.nextAttemptAt}
      WHERE application_id = ${input.applicationId} AND id = ${input.id}
        AND status = 'pending'
      RETURNING attempt_count
    `;
    return row?.attempt_count ?? null;
  }

  async safetyReceipts(
    applicationId: string,
    capability: string,
    limit: number,
  ): Promise<CapabilityReliabilitySafetyReceipt[]> {
    const rows = await this.sql<ReceiptRow[]>`
      SELECT * FROM capability_reliability_safety_receipts
      WHERE application_id = ${applicationId} AND capability = ${capability}
      ORDER BY detected_at DESC, id DESC
      LIMIT ${limit}
    `;
    return rows.map(mapReceipt);
  }

  async applicationExists(applicationId: string) {
    const rows = await this
      .sql`SELECT 1 FROM applications WHERE id = ${applicationId}`;
    return rows.length > 0;
  }
}

async function lock(transaction: TransactionSql, key: string) {
  await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

const lockTuple = (
  transaction: TransactionSql,
  applicationId: string,
  capability: string,
  actionType: string,
) =>
  lock(
    transaction,
    `${applicationId}:capability-reliability:${capability}:${actionType}`,
  );

async function requireApplication(
  transaction: TransactionSql,
  applicationId: string,
) {
  const [application] = await transaction`
    SELECT 1 FROM applications WHERE id = ${applicationId}
  `;
  if (!application)
    throw new CapabilityReliabilityNotFoundError("Application was not found");
}

type ActionRow = {
  id: string;
  created_at: Date;
  status: string;
  completed_at: Date | null;
  request: unknown;
  approval: "approved" | "rejected" | null;
  assessment_id: string | null;
  grade: "unusable" | "weak" | "moderate" | "strong" | null;
};

/**
 * Reads canonical, application-scoped records only. external_actions stores
 * the capability in action_type; the exact actionType comes solely from the
 * classifier registry. Approvals, assessments, evidence, and alert state are
 * taken as of the cutoff where the source records when a change happened.
 */
async function readFacts(
  transaction: TransactionSql,
  input: {
    applicationId: string;
    capability: string;
    actionType: string;
    cutoff: string;
  },
  windowStart: string,
): Promise<ReliabilitySourceFacts> {
  const mapping = reliabilityMapping(input.capability, input.actionType);
  const rows =
    mapping.actionType === "supported"
      ? await transaction<ActionRow[]>`
        SELECT action.id, action.created_at, action.status::text AS status,
               action.completed_at, action.request,
               CASE WHEN approval.status::text IN ('approved', 'rejected')
                     AND approval.resolved_at < ${input.cutoff}
                    THEN approval.status::text END AS approval,
               assessment.id AS assessment_id, assessment.grade
        FROM external_actions action
        LEFT JOIN external_action_approvals approval
          ON approval.application_id = action.application_id
         AND approval.external_action_id = action.id
        LEFT JOIN LATERAL (
          SELECT id, grade FROM attribution_confidence_assessments
          WHERE application_id = action.application_id
            AND subject_type = 'external_action'
            AND subject_key = 'external_action:' || action.id::text
            AND evaluated_at < ${input.cutoff}
          ORDER BY evaluated_at DESC, id DESC
          LIMIT 1
        ) assessment ON true
        WHERE action.application_id = ${input.applicationId}
          AND action.action_type = ${input.capability}
          AND action.created_at >= ${windowStart}
          AND action.created_at < ${input.cutoff}
        ORDER BY action.id
        LIMIT ${MAX_SOURCE_RECORDS + 1}
      `
      : [];
  if (rows.length > MAX_SOURCE_RECORDS)
    throw new CapabilityReliabilityRefusedError("source_record_limit_exceeded");

  const classified = rows.flatMap((row) => {
    const result = classifyReliabilityAction(
      input.capability,
      input.actionType,
      row.request,
    );
    return result.kind === "other" ? [] : [{ row, result }];
  });
  const evidenceIds = [
    ...new Set(
      classified.flatMap(({ result }) =>
        result.kind === "matched" ? (result.evidenceIds ?? []) : [],
      ),
    ),
  ];
  const resolved = new Set(
    evidenceIds.length
      ? (
          await transaction<{ id: string }[]>`
            SELECT id FROM evidence_records
            WHERE application_id = ${input.applicationId}
              AND id = ANY(${transaction.array(evidenceIds)}::uuid[])
              AND observed_at < ${input.cutoff}
          `
        ).map((row) => row.id)
      : [],
  );

  const actions = classified.map(({ row, result }): ReliabilityActionFact => {
    const base = { id: row.id, createdAt: row.created_at.toISOString() };
    if (result.kind === "invalid")
      return {
        ...base,
        classification: "invalid",
        status: "not_completed",
        approval: null,
        evidence: null,
        outcome: null,
        cost: null,
      };
    const completed =
      row.completed_at !== null && row.completed_at < new Date(input.cutoff);
    const linked = result.evidenceIds ? [...new Set(result.evidenceIds)] : null;
    return {
      ...base,
      classification: "matched",
      status:
        (row.status === "succeeded" || row.status === "failed") && completed
          ? row.status
          : row.status === "reconciling"
            ? "reconciling"
            : "not_completed",
      approval: row.approval,
      evidence:
        mapping.evidence && linked
          ? {
              linked: linked.length,
              resolved: linked.filter((id) => resolved.has(id)).length,
            }
          : null,
      outcome:
        row.assessment_id && row.grade
          ? { assessmentId: row.assessment_id, grade: row.grade }
          : null,
      cost: null,
    };
  });

  const incidentRows = await transaction<
    {
      id: string;
      occurrence_count: number;
      severity: "error" | "critical";
      status: "open" | "resolved";
      first_seen_at: Date;
    }[]
  >`
    SELECT id, occurrence_count, severity, first_seen_at,
           CASE WHEN status = 'resolved' AND resolved_at < ${input.cutoff}
                THEN 'resolved' ELSE 'open' END AS status
    FROM operational_alerts
    WHERE application_id = ${input.applicationId}
      AND details->>'capability' = ${input.capability}
      AND severity IN ('error', 'critical')
      AND first_seen_at < ${input.cutoff}
      AND last_seen_at >= ${windowStart}
    ORDER BY id
    LIMIT ${MAX_SOURCE_RECORDS + 1}
  `;
  if (incidentRows.length > MAX_SOURCE_RECORDS)
    throw new CapabilityReliabilityRefusedError("source_record_limit_exceeded");
  const incidents = incidentRows.map((row): ReliabilityIncidentFact => ({
    alertId: row.id,
    occurrence: row.occurrence_count,
    severity: row.severity,
    status: row.status,
    firstSeenAt: row.first_seen_at.toISOString(),
  }));
  return { mapping, actions, incidents };
}
