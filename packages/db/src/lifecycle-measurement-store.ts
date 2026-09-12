import { randomUUID } from "node:crypto";
import type { Evidence, IntegrationConnection } from "@lantern/company-model";
import {
  LIFECYCLE_MEASUREMENT_CLOCK_SKEW_MS,
  LIFECYCLE_MEASUREMENT_PLAN_SCHEMA_VERSION,
  LIFECYCLE_MEASUREMENT_SNAPSHOT_SCHEMA_VERSION,
  LifecycleMeasurementDecisionSchema,
  LifecycleMeasurementPlanDraftSchema,
  LifecycleMeasurementSnapshotSchema,
  type LifecycleMeasurementDecision,
  type LifecycleMeasurementPlanDraft,
  type LifecycleMeasurementSnapshot,
  type LifecycleMeasurementSnapshotStatus,
} from "@lantern/contracts";
import {
  isProviderProvenanceKind,
  type LifecycleMeasurementExistingSnapshot,
  type LifecycleMeasurementSourceState,
} from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";
import {
  readEvidenceInTransaction,
  recordEvidenceInTransaction,
} from "./evidence-store.js";
import {
  IntegrationConnectionNotFoundError,
  readConnectionForShareWithSql,
} from "./integration-connection-store.js";
import {
  latestRevisionWithSql,
  lockLifecycleJourney,
  type LifecycleJourneyRevision,
} from "./lifecycle-delivery-store.js";

export class LifecycleMeasurementPlanConflictError extends Error {
  override readonly name = "LifecycleMeasurementPlanConflictError";
}

export class LifecycleMeasurementSnapshotConflictError extends Error {
  override readonly name = "LifecycleMeasurementSnapshotConflictError";
}

/**
 * One request key was used for two different payloads. Idempotency keys are
 * minted once per logical operation, so a key that names new content is a
 * caller bug and is refused rather than silently writing a second result.
 */
export class LifecycleMeasurementRequestConflictError extends Error {
  override readonly name = "LifecycleMeasurementRequestConflictError";
}

/**
 * A result arrived for a plan revision that was never committed, or for a
 * revision that does not belong to the plan key it names. The plan is the
 * prediction the verdict is derived from, so it cannot be supplied alongside
 * the result it predicts.
 */
export class LifecycleMeasurementPlanNotFoundError extends Error {
  override readonly name = "LifecycleMeasurementPlanNotFoundError";
}

/**
 * A persisted plan revision was written under a schema version this build does
 * not implement. Plan revisions are immutable and their digest is part of every
 * verdict derived from them, so a row that cannot be read the way it was
 * written is refused rather than reinterpreted.
 */
export class LifecycleMeasurementPlanVersionError extends Error {
  override readonly name = "LifecycleMeasurementPlanVersionError";
}

/**
 * A persisted snapshot was written under a schema version this build does not
 * implement. A snapshot is immutable evidence: a newer build may add fields the
 * evaluator grades, so reading an older row with the current parser would grade
 * a result against fields its author never wrote.
 */
export class LifecycleMeasurementSnapshotVersionError extends Error {
  override readonly name = "LifecycleMeasurementSnapshotVersionError";
}

/**
 * A plan whose own exposure window had already opened when it was declared. The
 * plan is the prediction a result is graded against, so a post-hoc plan is
 * refused at the mutation boundary rather than persisted as a committed
 * revision: it can never produce a verdict, and durably recording it as a
 * precommitted prediction would misrepresent what was known when. A replay of a
 * revision admitted before its window opened is resolved before this check, so
 * re-recording a legitimate plan stays stable.
 */
export class LifecycleMeasurementPlanPostHocError extends Error {
  override readonly name = "LifecycleMeasurementPlanPostHocError";
}

export type LifecycleMeasurementPlanRevision = {
  id: string;
  applicationId: string;
  connectionId: string;
  planKey: string;
  revision: number;
  journeyKey: string;
  journeyRevision: number;
  eligiblePopulationSha256: string;
  plan: LifecycleMeasurementPlanDraft;
  /** The request that first admitted this revision. */
  requestId: string;
  /** Canonical digest of the plan itself; the content identity of the revision. */
  planSha256: string;
  createdBy: string;
  createdAt: string;
};

export type LifecycleMeasurementRecord = {
  id: string;
  applicationId: string;
  planId: string;
  planKey: string;
  planRevision: number;
  journeyKey: string;
  journeyRevision: number;
  connectionId: string;
  provider: string;
  providerSnapshotId: string;
  sourceSha256: string;
  snapshotSha256: string;
  observedAt: string;
  status: LifecycleMeasurementSnapshotStatus;
  snapshot: LifecycleMeasurementSnapshot;
  decision: LifecycleMeasurementDecision;
  evidenceId: string;
  createdAt: string;
};

/**
 * A readout already admitted for the plan revision. The identity of the
 * provider result, when it was observed, and the verdict it reached are what
 * constrain a later readout, so each is projected and the decision policy is
 * applied in the evaluator rather than in SQL.
 */
export type LifecycleMeasurementAdmittedSnapshot =
  LifecycleMeasurementExistingSnapshot;

export interface RecordLifecycleMeasurementPlanRevisionInput {
  id?: string;
  applicationId: string;
  plan: LifecycleMeasurementPlanDraft;
  requestId: string;
  planSha256: string;
  createdBy: string;
}

export type RecordLifecycleMeasurementPlanRevisionOutcome = {
  revision: LifecycleMeasurementPlanRevision;
  /** True when the revision was already committed under this request. */
  replayed: boolean;
};

/**
 * A readout admission. `admitted` is true only for the call that wrote the
 * snapshot: a replay of one request key, a repeated provider result, and a
 * concurrent loser all answer with the row that already committed, and must not
 * report themselves as the admission.
 */
export type AdmitEvaluatedLifecycleMeasurementOutcome = {
  record: LifecycleMeasurementRecord;
  admitted: boolean;
};

/**
 * Everything a decision depends on, read inside the admission transaction
 * after the plan's advisory lock is held: the persisted plan revision the
 * verdict is derived from, the connection state that authorizes the ingest,
 * the current journey revision, the snapshots already admitted, and the cited
 * source records. The evaluator runs against this state, so a verdict cannot
 * be computed from state another admission commits over in between.
 */
export type LifecycleMeasurementAdmissionState = {
  /** The committed plan revision the result is measured against. */
  planRevision: LifecycleMeasurementPlanRevision;
  /** Connection that owns the plan, locked for the transaction. */
  connection: IntegrationConnection | null;
  /** Newest journey revision for the plan journey, if any. */
  journeyRevision: LifecycleJourneyRevision | null;
  /** Newest plan revision recorded for the plan key, if any. */
  latestPlanRevision: number | null;
  /** Snapshots already admitted for the snapshot's plan revision. */
  existingSnapshots: readonly LifecycleMeasurementAdmittedSnapshot[];
  /** Cited source records that rehydrate to live records. */
  resolvedSources: readonly LifecycleMeasurementSourceState[];
};

export interface AdmitEvaluatedLifecycleMeasurementInput {
  applicationId: string;
  /**
   * Idempotency key of the logical ingest, already namespaced by the caller.
   * Bound to the payload it first admitted so the same key cannot later carry
   * a different snapshot.
   */
  requestId: string;
  snapshot: LifecycleMeasurementSnapshot;
  /**
   * Produces the decision and its evidence from state read under the lock. Runs
   * inside the admission transaction; throwing rolls the whole admission back.
   */
  evaluate: (state: LifecycleMeasurementAdmissionState) =>
    | {
        decision: LifecycleMeasurementDecision;
        evidence: Evidence;
      }
    | Promise<{
        decision: LifecycleMeasurementDecision;
        evidence: Evidence;
      }>;
}

type PlanRow = {
  id: string;
  application_id: string;
  connection_id: string;
  plan_key: string;
  revision: number;
  journey_key: string;
  journey_revision: number;
  eligible_population_sha256: string;
  plan: unknown;
  plan_schema_version: string;
  request_id: string;
  plan_sha256: string;
  created_by: string;
  created_at: Date;
};

type SnapshotRow = {
  id: string;
  application_id: string;
  plan_id: string;
  plan_key: string;
  plan_revision: number;
  journey_key: string;
  journey_revision: number;
  connection_id: string;
  provider: string;
  provider_snapshot_id: string;
  source_sha256: string;
  snapshot_sha256: string;
  observed_at: Date;
  status: LifecycleMeasurementSnapshotStatus;
  decision: LifecycleMeasurementDecision["decision"];
  decision_detail: unknown;
  snapshot: unknown;
  snapshot_schema_version: string;
  evidence_id: string;
  created_at: Date;
};

const PLAN_COLUMNS = `
  id, application_id, connection_id, plan_key, revision, journey_key,
  journey_revision, eligible_population_sha256, plan, plan_schema_version,
  request_id, plan_sha256, created_by, created_at
`;

const SNAPSHOT_COLUMNS = `
  id, application_id, plan_id, plan_key, plan_revision, journey_key,
  journey_revision, connection_id, provider, provider_snapshot_id,
  source_sha256, snapshot_sha256, observed_at, status, decision,
  decision_detail, snapshot, snapshot_schema_version, evidence_id, created_at
`;

export interface LifecycleMeasurementStore {
  recordPlanRevision(
    input: RecordLifecycleMeasurementPlanRevisionInput,
  ): Promise<RecordLifecycleMeasurementPlanRevisionOutcome>;
  listPlanRevisions(
    applicationId: string,
    limit?: number,
  ): Promise<readonly LifecycleMeasurementPlanRevision[]>;
  admitEvaluatedMeasurement(
    input: AdmitEvaluatedLifecycleMeasurementInput,
  ): Promise<AdmitEvaluatedLifecycleMeasurementOutcome>;
  listSnapshots(
    applicationId: string,
    limit?: number,
  ): Promise<readonly LifecycleMeasurementRecord[]>;
}

export class PostgresLifecycleMeasurementStore implements LifecycleMeasurementStore {
  constructor(private readonly sql: Sql) {}

  async recordPlanRevision(
    input: RecordLifecycleMeasurementPlanRevisionInput,
  ): Promise<RecordLifecycleMeasurementPlanRevisionOutcome> {
    return this.sql.begin(async (rawTransaction) => {
      return recordPlanRevisionWithSql(rawTransaction, input);
    });
  }

  async listPlanRevisions(
    applicationId: string,
    limit = 100,
  ): Promise<readonly LifecycleMeasurementPlanRevision[]> {
    const rows = await this.sql<PlanRow[]>`
      SELECT ${this.sql.unsafe(PLAN_COLUMNS)}
        FROM lifecycle_measurement_plans
       WHERE application_id = ${applicationId}
       ORDER BY created_at DESC, plan_key, revision DESC
       LIMIT ${clampLimit(limit)}
    `;
    return rows.map(mapPlan);
  }

  async admitEvaluatedMeasurement(
    input: AdmitEvaluatedLifecycleMeasurementInput,
  ): Promise<AdmitEvaluatedLifecycleMeasurementOutcome> {
    return this.sql.begin(async (rawTransaction) => {
      return admitEvaluatedMeasurementWithSql(rawTransaction, input);
    });
  }

  async listSnapshots(
    applicationId: string,
    limit = 100,
  ): Promise<readonly LifecycleMeasurementRecord[]> {
    const rows = await this.sql<SnapshotRow[]>`
      SELECT ${this.sql.unsafe(SNAPSHOT_COLUMNS)}
        FROM lifecycle_measurement_snapshots
       WHERE application_id = ${applicationId}
       ORDER BY observed_at DESC, id
       LIMIT ${clampLimit(limit)}
    `;
    return rows.map(mapSnapshot);
  }
}

/**
 * Serialises everything that decides or records one plan key's revisions.
 * Revisions are ordered within a key and a result is graded against one of
 * them, so plan recording and result admission must not interleave. The key
 * deliberately excludes the connection: a plan revision is an
 * application-scoped identity, and two connections naming the same revision
 * still describe one experiment.
 */
async function lockLifecycleMeasurementPlan(
  sql: TransactionSql,
  applicationId: string,
  planKey: string,
): Promise<void> {
  await sql`
    SELECT pg_advisory_xact_lock(
      hashtextextended(${`lifecycle_measurement:${applicationId}:${planKey}`}, 0)
    )
  `;
}

type MeasurementRequestRow = {
  target_id: string;
  request_sha256: string;
};

/** The payload a request key already named, read through a caller's transaction. */
async function readMeasurementRequest(
  sql: Sql | TransactionSql,
  applicationId: string,
  requestId: string,
): Promise<{ targetId: string; requestSha256: string } | null> {
  const rows = await sql<MeasurementRequestRow[]>`
    SELECT target_id, request_sha256
      FROM lifecycle_measurement_requests
     WHERE application_id = ${applicationId}
       AND request_id = ${requestId}
  `;
  const row = rows[0];
  return row
    ? { targetId: row.target_id, requestSha256: row.request_sha256 }
    : null;
}

/**
 * Binds a request key to the payload it admitted, refusing a key that already
 * named different content. Called for every accepted request, including one
 * answered by replay, so the key is spent on exactly one payload.
 */
async function bindMeasurementRequest(
  sql: Sql | TransactionSql,
  input: {
    applicationId: string;
    requestId: string;
    targetId: string;
    requestSha256: string;
  },
): Promise<void> {
  const claimed = await sql<Array<{ request_id: string }>>`
    INSERT INTO lifecycle_measurement_requests (
      application_id, request_id, target_id, request_sha256
    ) VALUES (
      ${input.applicationId}, ${input.requestId}, ${input.targetId},
      ${input.requestSha256}
    )
    ON CONFLICT (application_id, request_id) DO NOTHING
    RETURNING request_id
  `;
  if (claimed.length > 0) return;
  // A concurrent writer bound this key first; it must name the same payload.
  const existing = await readMeasurementRequest(
    sql,
    input.applicationId,
    input.requestId,
  );
  if (existing?.requestSha256 !== input.requestSha256) {
    throw new LifecycleMeasurementRequestConflictError(
      `Measurement request ${input.requestId} was already used with different content`,
    );
  }
}

/** One committed plan revision, read through a caller's transaction. */
export async function loadPlanRevisionWithSql(
  sql: Sql | TransactionSql,
  applicationId: string,
  planKey: string,
  revision: number,
): Promise<LifecycleMeasurementPlanRevision | null> {
  const rows = await sql<PlanRow[]>`
    SELECT ${sql.unsafe(PLAN_COLUMNS)}
      FROM lifecycle_measurement_plans
     WHERE application_id = ${applicationId}
       AND plan_key = ${planKey}
       AND revision = ${revision}
  `;
  return rows[0] ? mapPlan(rows[0]) : null;
}

/** Newest recorded plan revision for one plan key, read through a caller's transaction. */
export async function latestPlanRevisionWithSql(
  sql: Sql | TransactionSql,
  applicationId: string,
  planKey: string,
): Promise<LifecycleMeasurementPlanRevision | null> {
  const rows = await sql<PlanRow[]>`
    SELECT ${sql.unsafe(PLAN_COLUMNS)}
      FROM lifecycle_measurement_plans
     WHERE application_id = ${applicationId}
       AND plan_key = ${planKey}
     ORDER BY revision DESC
     LIMIT 1
  `;
  return rows[0] ? mapPlan(rows[0]) : null;
}

/** One plan revision by its own id, read through a caller's transaction. */
async function loadPlanRevisionByIdWithSql(
  sql: Sql | TransactionSql,
  applicationId: string,
  id: string,
): Promise<LifecycleMeasurementPlanRevision | null> {
  const rows = await sql<PlanRow[]>`
    SELECT ${sql.unsafe(PLAN_COLUMNS)}
      FROM lifecycle_measurement_plans
     WHERE application_id = ${applicationId}
       AND id = ${id}
  `;
  return rows[0] ? mapPlan(rows[0]) : null;
}

/** One admitted snapshot by its own id, read through a caller's transaction. */
async function loadSnapshotByIdWithSql(
  sql: Sql | TransactionSql,
  applicationId: string,
  id: string,
): Promise<LifecycleMeasurementRecord | null> {
  const rows = await sql<SnapshotRow[]>`
    SELECT ${sql.unsafe(SNAPSHOT_COLUMNS)}
      FROM lifecycle_measurement_snapshots
     WHERE application_id = ${applicationId}
       AND id = ${id}
  `;
  return rows[0] ? mapSnapshot(rows[0]) : null;
}

/** Admitted snapshots of one plan revision, read through a caller's transaction. */
export async function listAdmittedSnapshotsWithSql(
  sql: Sql | TransactionSql,
  applicationId: string,
  planKey: string,
  planRevision: number,
): Promise<readonly LifecycleMeasurementAdmittedSnapshot[]> {
  // Every readout is read, not just the newest few: whether one of them already
  // settled the experiment is a question about all of them, and a settled
  // readout is exactly the one a bound would hide.
  const rows = await sql<
    Array<{
      provider_snapshot_id: string;
      snapshot_sha256: string;
      observed_at: Date;
      exposure_window_start: string;
      conversion_window_end: string;
      decision_detail: unknown;
    }>
  >`
    SELECT provider_snapshot_id, snapshot_sha256, observed_at,
           snapshot->>'exposureWindowStart' AS exposure_window_start,
           snapshot->>'conversionWindowEnd' AS conversion_window_end,
           decision_detail
      FROM lifecycle_measurement_snapshots
     WHERE application_id = ${applicationId}
       AND plan_key = ${planKey}
       AND plan_revision = ${planRevision}
     ORDER BY observed_at DESC, id
  `;
  return rows.map((row) => {
    const decision = LifecycleMeasurementDecisionSchema.parse(
      row.decision_detail,
    );
    return {
      providerSnapshotId: row.provider_snapshot_id,
      snapshotSha256: row.snapshot_sha256,
      observedAt: row.observed_at.toISOString(),
      exposureWindowStart: row.exposure_window_start,
      conversionWindowEnd: row.conversion_window_end,
      verdict: {
        decision: decision.decision,
        issueCodes: decision.issues.map((entry) => entry.code),
      },
    };
  });
}

/** One admitted snapshot by its provider identity, read through a caller's transaction. */
async function findSnapshotByProviderWithSql(
  sql: Sql | TransactionSql,
  applicationId: string,
  planKey: string,
  planRevision: number,
  providerSnapshotId: string,
): Promise<LifecycleMeasurementRecord | null> {
  const rows = await sql<SnapshotRow[]>`
    SELECT ${sql.unsafe(SNAPSHOT_COLUMNS)}
      FROM lifecycle_measurement_snapshots
     WHERE application_id = ${applicationId}
       AND plan_key = ${planKey}
       AND plan_revision = ${planRevision}
       AND provider_snapshot_id = ${providerSnapshotId}
  `;
  return rows[0] ? mapSnapshot(rows[0]) : null;
}

/**
 * The database's own instant inside a transaction. It is the declaration
 * instant the row about to be written inherits from `created_at`, so a plan
 * graded later against its persisted declaration is graded against the same
 * clock this check reads.
 */
async function transactionNow(sql: TransactionSql): Promise<number> {
  const rows = await sql<{ now: Date }[]>`SELECT now() AS now`;
  const row = rows[0];
  if (!row) {
    throw new LifecycleMeasurementPlanConflictError(
      "The database clock could not be read",
    );
  }
  return row.now.getTime();
}

/**
 * Commits one plan revision. The revision is the prediction a later result is
 * graded against, so it is recorded on its own before any result exists; a
 * result can never carry the plan that judges it.
 */
export async function recordPlanRevisionWithSql(
  sql: TransactionSql,
  input: RecordLifecycleMeasurementPlanRevisionInput,
): Promise<RecordLifecycleMeasurementPlanRevisionOutcome> {
  const plan = LifecycleMeasurementPlanDraftSchema.parse(input.plan);
  await lockLifecycleMeasurementPlan(sql, input.applicationId, plan.planKey);

  // A request key names one payload. Resolved before anything the payload
  // asserts about current state, so a key that is already spent answers with
  // what it admitted — or refuses the new content as the conflict it is — even
  // if the connection it named has since been disabled or removed.
  const recorded = await readMeasurementRequest(
    sql,
    input.applicationId,
    input.requestId,
  );
  if (recorded) {
    assertSameRequest(
      recorded.requestSha256,
      input.planSha256,
      input.requestId,
    );
    const target = await loadPlanRevisionByIdWithSql(
      sql,
      input.applicationId,
      recorded.targetId,
    );
    if (target) return { revision: target, replayed: true };
  }

  // A plan is only meaningful against a connection this application can see.
  const connection = await readConnectionForShareWithSql(
    sql,
    input.applicationId,
    plan.connectionId,
  );
  if (!connection) {
    throw new IntegrationConnectionNotFoundError(
      `Integration connection ${plan.connectionId} was not found for application ${input.applicationId}`,
    );
  }

  const existingByRevision = await loadPlanRevisionWithSql(
    sql,
    input.applicationId,
    plan.planKey,
    plan.revision,
  );
  if (existingByRevision) {
    assertSameRequest(
      existingByRevision.planSha256,
      input.planSha256,
      input.requestId,
    );
    await bindMeasurementRequest(sql, {
      applicationId: input.applicationId,
      requestId: input.requestId,
      targetId: existingByRevision.id,
      requestSha256: input.planSha256,
    });
    return { revision: existingByRevision, replayed: true };
  }

  // A prediction exists before the experiment it predicts. A plan declared
  // after its own exposure window opened is post-hoc and can never produce a
  // verdict, so it is refused here rather than committed as a revision someone
  // could later read as a precommitted prediction. Both replay paths above have
  // already resolved, so re-recording a plan whose window has since opened
  // stays stable.
  const declaredAtMs = await transactionNow(sql);
  if (
    declaredAtMs >
    Date.parse(plan.firstExposureWindowStart) +
      LIFECYCLE_MEASUREMENT_CLOCK_SKEW_MS
  ) {
    throw new LifecycleMeasurementPlanPostHocError(
      `Lifecycle measurement plan ${plan.planKey} revision ${String(plan.revision)} was declared after its exposure window opened`,
    );
  }

  // Revisions of one key are ordered: a revision recorded after a newer one
  // would make "the newest revision" depend on writes that never happened.
  const latest = await latestPlanRevisionWithSql(
    sql,
    input.applicationId,
    plan.planKey,
  );
  if (latest && plan.revision <= latest.revision) {
    throw new LifecycleMeasurementPlanConflictError(
      `Lifecycle measurement plan ${plan.planKey} revision ${String(plan.revision)} was recorded after revision ${String(latest.revision)}`,
    );
  }

  const id = input.id ?? randomUUID();
  // Two requests carrying one key but different plan keys take different
  // plan-key locks, so neither serialises the other and both reach this insert.
  // The request-key unique index is what decides, and the loser has to read the
  // row that won rather than surface a raw unique violation: the caller is
  // owed the typed conflict, not a generic 500.
  const inserted = await sql<PlanRow[]>`
    INSERT INTO lifecycle_measurement_plans (
      application_id, id, connection_id, plan_key, revision, journey_key,
      journey_revision, eligible_population_sha256, plan, plan_schema_version,
      request_id, plan_sha256, created_by
    ) VALUES (
      ${input.applicationId}, ${id}, ${plan.connectionId}, ${plan.planKey},
      ${plan.revision}, ${plan.journeyKey}, ${plan.journeyRevision},
      ${plan.eligiblePopulationSha256}, ${sql.json(plan)},
      ${LIFECYCLE_MEASUREMENT_PLAN_SCHEMA_VERSION}, ${input.requestId},
      ${input.planSha256}, ${input.createdBy}
    )
    ON CONFLICT DO NOTHING
    RETURNING ${sql.unsafe(PLAN_COLUMNS)}
  `;
  const row = inserted[0];
  if (!row) {
    const recordedAfterInsert = await readMeasurementRequest(
      sql,
      input.applicationId,
      input.requestId,
    );
    if (recordedAfterInsert) {
      assertSameRequest(
        recordedAfterInsert.requestSha256,
        input.planSha256,
        input.requestId,
      );
      const target = await loadPlanRevisionByIdWithSql(
        sql,
        input.applicationId,
        recordedAfterInsert.targetId,
      );
      if (target) return { revision: target, replayed: true };
    }
    const revisionTaken = await loadPlanRevisionWithSql(
      sql,
      input.applicationId,
      plan.planKey,
      plan.revision,
    );
    if (revisionTaken) {
      assertSameRequest(
        revisionTaken.planSha256,
        input.planSha256,
        input.requestId,
      );
      await bindMeasurementRequest(sql, {
        applicationId: input.applicationId,
        requestId: input.requestId,
        targetId: revisionTaken.id,
        requestSha256: input.planSha256,
      });
      return { revision: revisionTaken, replayed: true };
    }
    throw new LifecycleMeasurementPlanConflictError(
      "Lifecycle measurement plan conflicted without a resolvable existing row",
    );
  }
  await bindMeasurementRequest(sql, {
    applicationId: input.applicationId,
    requestId: input.requestId,
    targetId: row.id,
    requestSha256: input.planSha256,
  });
  return { revision: mapPlan(row), replayed: false };
}

/** A request key already spent must name the same payload it first admitted. */
function assertSameRequest(
  existingSha256: string,
  requestSha256: string,
  requestId: string,
): void {
  if (existingSha256 !== requestSha256) {
    throw new LifecycleMeasurementRequestConflictError(
      `Measurement request ${requestId} was already used with different content`,
    );
  }
}

/**
 * Admits one aggregate provider result. The plan revision is loaded — never
 * supplied — and the state the decision was derived from, the immutable
 * evidence, and the snapshot all land in one transaction under the plan's
 * advisory lock, so a restart cannot leave an admitted decision without its
 * cited record and two racing admissions cannot both decide from the same
 * stale state. Repeated identical writes return the original row; a second
 * provider result under one provider snapshot identity is recorded as a
 * contradiction rather than overwriting the first.
 */
export async function admitEvaluatedMeasurementWithSql(
  sql: TransactionSql,
  input: AdmitEvaluatedLifecycleMeasurementInput,
): Promise<AdmitEvaluatedLifecycleMeasurementOutcome> {
  const snapshot = LifecycleMeasurementSnapshotSchema.parse(input.snapshot);
  const snapshotSha256 = canonicalSha256(snapshot);

  await lockLifecycleMeasurementPlan(
    sql,
    input.applicationId,
    snapshot.planKey,
  );

  const planRevision = await loadPlanRevisionWithSql(
    sql,
    input.applicationId,
    snapshot.planKey,
    snapshot.planRevision,
  );
  if (!planRevision) {
    throw new LifecycleMeasurementPlanNotFoundError(
      `Lifecycle measurement plan ${snapshot.planKey} revision ${String(snapshot.planRevision)} is not committed for application ${input.applicationId}`,
    );
  }

  // A replay of an already-admitted request answers with what it admitted, and
  // a key that names different content than it did before is refused. Resolved
  // before the natural key, so a key whose first use was absorbed by another
  // key's row is spent on that payload rather than free to carry a new one.
  const recorded = await readMeasurementRequest(
    sql,
    input.applicationId,
    input.requestId,
  );
  if (recorded) {
    assertSameRequest(recorded.requestSha256, snapshotSha256, input.requestId);
    const target = await loadSnapshotByIdWithSql(
      sql,
      input.applicationId,
      recorded.targetId,
    );
    if (target) {
      return {
        record: resolveAdmittedSnapshot(target, snapshotSha256),
        admitted: false,
      };
    }
  }

  // A provider result that is already admitted is the committed answer for its
  // revision. Resolve it before anything is written, so a repeat cannot append
  // a second evidence record for one provider snapshot.
  const alreadyAdmitted = await findSnapshotByProviderWithSql(
    sql,
    input.applicationId,
    snapshot.planKey,
    snapshot.planRevision,
    snapshot.providerSnapshotId,
  );
  if (alreadyAdmitted) {
    await bindMeasurementRequest(sql, {
      applicationId: input.applicationId,
      requestId: input.requestId,
      targetId: alreadyAdmitted.id,
      requestSha256: snapshotSha256,
    });
    return {
      record: resolveAdmittedSnapshot(alreadyAdmitted, snapshotSha256),
      admitted: false,
    };
  }

  await lockLifecycleJourney(sql, input.applicationId, planRevision.journeyKey);
  const [journeyRevision, connection, latestPlan, existingSnapshots] =
    await Promise.all([
      latestRevisionWithSql(
        sql,
        input.applicationId,
        planRevision.connectionId,
        planRevision.journeyKey,
      ),
      readConnectionForShareWithSql(
        sql,
        input.applicationId,
        planRevision.connectionId,
      ),
      latestPlanRevisionWithSql(sql, input.applicationId, snapshot.planKey),
      listAdmittedSnapshotsWithSql(
        sql,
        input.applicationId,
        snapshot.planKey,
        snapshot.planRevision,
      ),
    ]);

  const resolvedSources: LifecycleMeasurementSourceState[] = [];
  for (const sourceEvidenceId of snapshot.sourceEvidenceIds) {
    const source = await readEvidenceInTransaction(
      sql,
      input.applicationId,
      sourceEvidenceId,
    );
    if (!source) continue;
    // Only provider observations are projected: an operator-authored or
    // Lantern-derived record must not be able to vouch for a provider payload.
    // Each observation keeps its own instant, so a stale export cannot be
    // relabeled with a fresh record timestamp.
    const providerProvenance = source.provenance
      .filter((entry) => isProviderProvenanceKind(entry.kind))
      .map((entry) => ({
        source: entry.source,
        contentSha256: entry.contentSha256,
        observedAt: entry.observedAt,
      }));
    resolvedSources.push({
      id: source.id,
      source: source.source,
      observedAt: source.observedAt,
      contentSha256: source.contentSha256,
      authorKind: source.createdBy.kind,
      content: source.content,
      providerProvenance,
    });
  }

  const { decision: rawDecision, evidence: rawEvidence } = await input.evaluate(
    {
      planRevision,
      connection,
      journeyRevision,
      latestPlanRevision: latestPlan?.revision ?? planRevision.revision,
      existingSnapshots,
      resolvedSources,
    },
  );
  const decision = LifecycleMeasurementDecisionSchema.parse(rawDecision);

  const evidence = await recordEvidenceInTransaction(sql, rawEvidence);

  const id = randomUUID();
  const inserted = await sql<SnapshotRow[]>`
    INSERT INTO lifecycle_measurement_snapshots (
      application_id, id, plan_id, plan_key, plan_revision, journey_key,
      journey_revision, connection_id, provider, provider_snapshot_id,
      source_sha256, snapshot_sha256, observed_at, status, decision,
      decision_detail, snapshot, snapshot_schema_version, evidence_id
    ) VALUES (
      ${input.applicationId}, ${id}, ${planRevision.id}, ${snapshot.planKey},
      ${snapshot.planRevision}, ${snapshot.journeyKey},
      ${snapshot.journeyRevision}, ${planRevision.connectionId},
      ${snapshot.provider}, ${snapshot.providerSnapshotId},
      ${snapshot.sourceSha256}, ${snapshotSha256}, ${snapshot.observedAt},
      ${snapshot.status}, ${decision.decision}, ${sql.json(decision)},
      ${sql.json(snapshot)}, ${LIFECYCLE_MEASUREMENT_SNAPSHOT_SCHEMA_VERSION},
      ${evidence.id}
    )
    ON CONFLICT DO NOTHING
    RETURNING ${sql.unsafe(SNAPSHOT_COLUMNS)}
  `;
  const insertedRow = inserted[0];
  if (insertedRow) {
    await bindMeasurementRequest(sql, {
      applicationId: input.applicationId,
      requestId: input.requestId,
      targetId: insertedRow.id,
      requestSha256: snapshotSha256,
    });
    return { record: mapSnapshot(insertedRow), admitted: true };
  }

  // A concurrent writer won the insert. A row carrying this request's own
  // evidence id is this request's committed result, whatever state has moved
  // since the verdict; anything else must agree with the snapshot we evaluated.
  const existingByEvidence = (
    await sql<SnapshotRow[]>`
      SELECT ${sql.unsafe(SNAPSHOT_COLUMNS)}
        FROM lifecycle_measurement_snapshots
       WHERE application_id = ${input.applicationId}
         AND evidence_id = ${evidence.id}
    `
  )[0];
  if (existingByEvidence) {
    await bindMeasurementRequest(sql, {
      applicationId: input.applicationId,
      requestId: input.requestId,
      targetId: existingByEvidence.id,
      requestSha256: snapshotSha256,
    });
    return { record: mapSnapshot(existingByEvidence), admitted: false };
  }

  const raced = await findSnapshotByProviderWithSql(
    sql,
    input.applicationId,
    snapshot.planKey,
    snapshot.planRevision,
    snapshot.providerSnapshotId,
  );
  if (!raced) {
    throw new LifecycleMeasurementSnapshotConflictError(
      "Lifecycle measurement snapshot conflicted without a resolvable existing row",
    );
  }
  await bindMeasurementRequest(sql, {
    applicationId: input.applicationId,
    requestId: input.requestId,
    targetId: raced.id,
    requestSha256: snapshotSha256,
  });
  return {
    record: resolveAdmittedSnapshot(raced, snapshotSha256),
    admitted: false,
  };
}

/**
 * A repeated write may only return the snapshot that already committed.
 * Different content for the same provider identity is a contradiction, never
 * an overwrite.
 */
function resolveAdmittedSnapshot(
  row: LifecycleMeasurementRecord,
  snapshotSha256: string,
): LifecycleMeasurementRecord {
  if (row.snapshotSha256 !== snapshotSha256) {
    throw new LifecycleMeasurementSnapshotConflictError(
      "Lifecycle measurement snapshot already exists with different content",
    );
  }
  return row;
}

function clampLimit(limit: number): number {
  return Math.min(Math.max(Math.trunc(limit), 1), 500);
}

function mapPlan(row: PlanRow): LifecycleMeasurementPlanRevision {
  // A plan is read back under the shape its author wrote. Schema versions are
  // not forward/backward compatible: an older build would drop fields that the
  // digest covers, so a revision this build cannot read is refused outright.
  if (row.plan_schema_version !== LIFECYCLE_MEASUREMENT_PLAN_SCHEMA_VERSION) {
    throw new LifecycleMeasurementPlanVersionError(
      `Lifecycle measurement plan ${row.plan_key} revision ${String(row.revision)} was recorded under schema version ${row.plan_schema_version}, not ${LIFECYCLE_MEASUREMENT_PLAN_SCHEMA_VERSION}`,
    );
  }
  return {
    id: row.id,
    applicationId: row.application_id,
    connectionId: row.connection_id,
    planKey: row.plan_key,
    revision: row.revision,
    journeyKey: row.journey_key,
    journeyRevision: row.journey_revision,
    eligiblePopulationSha256: row.eligible_population_sha256,
    plan: LifecycleMeasurementPlanDraftSchema.parse(row.plan),
    requestId: row.request_id,
    planSha256: row.plan_sha256,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  };
}

function mapSnapshot(row: SnapshotRow): LifecycleMeasurementRecord {
  // Same rule as a plan: a snapshot is read back under the shape it was written
  // in, never reinterpreted under the current one.
  if (
    row.snapshot_schema_version !==
    LIFECYCLE_MEASUREMENT_SNAPSHOT_SCHEMA_VERSION
  ) {
    throw new LifecycleMeasurementSnapshotVersionError(
      `Lifecycle measurement snapshot ${row.provider_snapshot_id} was recorded under schema version ${row.snapshot_schema_version}, not ${LIFECYCLE_MEASUREMENT_SNAPSHOT_SCHEMA_VERSION}`,
    );
  }
  return {
    id: row.id,
    applicationId: row.application_id,
    planId: row.plan_id,
    planKey: row.plan_key,
    planRevision: row.plan_revision,
    journeyKey: row.journey_key,
    journeyRevision: row.journey_revision,
    connectionId: row.connection_id,
    provider: row.provider,
    providerSnapshotId: row.provider_snapshot_id,
    sourceSha256: row.source_sha256,
    snapshotSha256: row.snapshot_sha256,
    observedAt: row.observed_at.toISOString(),
    status: row.status,
    snapshot: LifecycleMeasurementSnapshotSchema.parse(row.snapshot),
    decision: LifecycleMeasurementDecisionSchema.parse(row.decision_detail),
    evidenceId: row.evidence_id,
    createdAt: row.created_at.toISOString(),
  };
}
