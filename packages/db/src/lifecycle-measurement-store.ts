import { randomUUID } from "node:crypto";
import {
  LifecycleMeasurementDecisionSchema,
  LifecycleMeasurementPlanDraftSchema,
  LifecycleMeasurementSnapshotSchema,
  type LifecycleMeasurementDecision,
  type LifecycleMeasurementPlanDraft,
  type LifecycleMeasurementSnapshot,
  type LifecycleMeasurementSnapshotStatus,
} from "@lantern/contracts";
import type { Evidence } from "@lantern/company-model";
import type { Sql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";
import {
  readEvidenceInTransaction,
  recordEvidenceInTransaction,
} from "./evidence-store.js";
import {
  latestRevisionWithSql,
  type LifecycleJourneyRevision,
} from "./lifecycle-delivery-store.js";

export class LifecycleMeasurementPlanConflictError extends Error {
  override readonly name = "LifecycleMeasurementPlanConflictError";
}

export class LifecycleMeasurementSnapshotConflictError extends Error {
  override readonly name = "LifecycleMeasurementSnapshotConflictError";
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

/** Cheap projection used to detect a contradictory second snapshot. */
export type LifecycleMeasurementAdmittedSnapshot = {
  providerSnapshotId: string;
  snapshotSha256: string;
};

export interface RecordLifecycleMeasurementPlanRevisionInput {
  id?: string;
  applicationId: string;
  plan: LifecycleMeasurementPlanDraft;
  requestId: string;
  planSha256: string;
  createdBy: string;
}

/**
 * Everything a decision depends on, read inside the admission transaction
 * after the plan's advisory lock is held. The evaluator runs against this
 * state, so a verdict cannot be computed from state that another admission
 * commits over in between.
 */
export type LifecycleMeasurementAdmissionState = {
  /** Newest plan revision already recorded for the same plan key, if any. */
  latestPlanRevision: number | null;
  /** Newest journey revision for the plan journey, if any. */
  journeyRevision: LifecycleJourneyRevision | null;
  /** Snapshots already admitted for the snapshot's plan revision. */
  existingSnapshots: readonly LifecycleMeasurementAdmittedSnapshot[];
  /** Snapshot source evidence ids that rehydrate to live records. */
  resolvedSourceEvidenceIds: readonly string[];
};

export interface AdmitEvaluatedLifecycleMeasurementInput {
  applicationId: string;
  plan: RecordLifecycleMeasurementPlanRevisionInput;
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
  evidence_id: string;
  created_at: Date;
};

const PLAN_COLUMNS = `
  id, application_id, connection_id, plan_key, revision, journey_key,
  journey_revision, eligible_population_sha256, plan, request_id,
  plan_sha256, created_by, created_at
`;

const SNAPSHOT_COLUMNS = `
  id, application_id, plan_id, plan_key, plan_revision, journey_key,
  journey_revision, connection_id, provider, provider_snapshot_id,
  source_sha256, snapshot_sha256, observed_at, status, decision,
  decision_detail, snapshot, evidence_id, created_at
`;

export interface LifecycleMeasurementStore {
  listPlanRevisions(
    applicationId: string,
    limit?: number,
  ): Promise<readonly LifecycleMeasurementPlanRevision[]>;
  admitEvaluatedMeasurement(
    input: AdmitEvaluatedLifecycleMeasurementInput,
  ): Promise<LifecycleMeasurementRecord>;
  listSnapshots(
    applicationId: string,
    limit?: number,
  ): Promise<readonly LifecycleMeasurementRecord[]>;
}

export class PostgresLifecycleMeasurementStore implements LifecycleMeasurementStore {
  constructor(private readonly sql: Sql) {}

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
  ): Promise<LifecycleMeasurementRecord> {
    return this.sql.begin(async (rawTransaction) => {
      return admitEvaluatedMeasurementWithSql(
        rawTransaction as unknown as Sql,
        input,
      );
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

/** Serialises admissions that race for the same application, connection, and plan key. */
async function lockLifecycleMeasurementPlan(
  sql: Sql,
  applicationId: string,
  connectionId: string,
  planKey: string,
): Promise<void> {
  await sql`
    SELECT pg_advisory_xact_lock(
      hashtextextended(
        ${`lifecycle_measurement:${applicationId}:${connectionId}:${planKey}`},
        0
      )
    )
  `;
}

/** Newest recorded plan revision for one plan key, read through a caller's transaction. */
export async function latestPlanRevisionWithSql(
  sql: Sql,
  applicationId: string,
  connectionId: string,
  planKey: string,
): Promise<LifecycleMeasurementPlanRevision | null> {
  const rows = await sql<PlanRow[]>`
    SELECT ${sql.unsafe(PLAN_COLUMNS)}
      FROM lifecycle_measurement_plans
     WHERE application_id = ${applicationId}
       AND connection_id = ${connectionId}
       AND plan_key = ${planKey}
     ORDER BY revision DESC
     LIMIT 1
  `;
  return rows[0] ? mapPlan(rows[0]) : null;
}

/** Admitted snapshots of one plan revision, read through a caller's transaction. */
export async function listAdmittedSnapshotsWithSql(
  sql: Sql,
  applicationId: string,
  planKey: string,
  planRevision: number,
): Promise<readonly LifecycleMeasurementAdmittedSnapshot[]> {
  const rows = await sql<
    Array<{ provider_snapshot_id: string; snapshot_sha256: string }>
  >`
    SELECT provider_snapshot_id, snapshot_sha256
      FROM lifecycle_measurement_snapshots
     WHERE application_id = ${applicationId}
       AND plan_key = ${planKey}
       AND plan_revision = ${planRevision}
     ORDER BY observed_at DESC, id
     LIMIT 20
  `;
  return rows.map((row) => ({
    providerSnapshotId: row.provider_snapshot_id,
    snapshotSha256: row.snapshot_sha256,
  }));
}

export async function recordPlanRevisionWithSql(
  sql: Sql,
  input: RecordLifecycleMeasurementPlanRevisionInput,
): Promise<LifecycleMeasurementPlanRevision> {
  const plan = LifecycleMeasurementPlanDraftSchema.parse(input.plan);
  const id = input.id ?? randomUUID();
  const inserted = await sql<PlanRow[]>`
    INSERT INTO lifecycle_measurement_plans (
      application_id, id, connection_id, plan_key, revision, journey_key,
      journey_revision, eligible_population_sha256, plan, request_id,
      plan_sha256, created_by
    ) VALUES (
      ${input.applicationId}, ${id}, ${plan.connectionId}, ${plan.planKey},
      ${plan.revision}, ${plan.journeyKey}, ${plan.journeyRevision},
      ${plan.eligiblePopulationSha256}, ${sql.json(plan)}, ${input.requestId},
      ${input.planSha256}, ${input.createdBy}
    )
    ON CONFLICT DO NOTHING
    RETURNING ${sql.unsafe(PLAN_COLUMNS)}
  `;
  if (inserted[0]) return mapPlan(inserted[0]);

  const existingByRevision = await sql<PlanRow[]>`
    SELECT ${sql.unsafe(PLAN_COLUMNS)}
      FROM lifecycle_measurement_plans
     WHERE application_id = ${input.applicationId}
       AND connection_id = ${plan.connectionId}
       AND plan_key = ${plan.planKey}
       AND revision = ${plan.revision}
  `;
  const existing =
    existingByRevision[0] ??
    (
      await sql<PlanRow[]>`
        SELECT ${sql.unsafe(PLAN_COLUMNS)}
          FROM lifecycle_measurement_plans
         WHERE application_id = ${input.applicationId}
           AND request_id = ${input.requestId}
      `
    )[0];
  if (!existing) {
    throw new LifecycleMeasurementPlanConflictError(
      "Lifecycle measurement plan conflicted without a resolvable existing row",
    );
  }
  if (existing.plan_sha256 !== input.planSha256) {
    throw new LifecycleMeasurementPlanConflictError(
      "Lifecycle measurement plan revision already exists with different content",
    );
  }
  return mapPlan(existing);
}

/**
 * Admits one aggregate provider result. The plan revision, the state the
 * decision was derived from, the immutable evidence, and the snapshot all land
 * in one transaction under the plan's advisory lock, so a restart cannot leave
 * an admitted decision without its cited record and two racing admissions
 * cannot both decide from the same stale state. Repeated identical writes
 * return the original row; contradicting writes conflict instead of
 * overwriting.
 */
export async function admitEvaluatedMeasurementWithSql(
  sql: Sql,
  input: AdmitEvaluatedLifecycleMeasurementInput,
): Promise<LifecycleMeasurementRecord> {
  const plan = LifecycleMeasurementPlanDraftSchema.parse(input.plan.plan);
  const snapshot = LifecycleMeasurementSnapshotSchema.parse(input.snapshot);
  const snapshotSha256 = canonicalSha256(snapshot);
  const id = randomUUID();

  await lockLifecycleMeasurementPlan(
    sql,
    input.applicationId,
    plan.connectionId,
    plan.planKey,
  );

  const [latestPlanRevision, journeyRevision, existingSnapshots] =
    await Promise.all([
      latestPlanRevisionWithSql(
        sql,
        input.applicationId,
        plan.connectionId,
        plan.planKey,
      ),
      latestRevisionWithSql(
        sql,
        input.applicationId,
        plan.connectionId,
        plan.journeyKey,
      ),
      listAdmittedSnapshotsWithSql(
        sql,
        input.applicationId,
        plan.planKey,
        plan.revision,
      ),
    ]);

  const resolvedSourceEvidenceIds: string[] = [];
  for (const sourceEvidenceId of snapshot.sourceEvidenceIds) {
    const source = await readEvidenceInTransaction(
      sql,
      input.applicationId,
      sourceEvidenceId,
    );
    if (source) resolvedSourceEvidenceIds.push(source.id);
  }

  const { decision: rawDecision, evidence: rawEvidence } = await input.evaluate(
    {
      latestPlanRevision: latestPlanRevision?.revision ?? null,
      journeyRevision,
      existingSnapshots,
      resolvedSourceEvidenceIds,
    },
  );
  const decision = LifecycleMeasurementDecisionSchema.parse(rawDecision);

  const planRevision = await recordPlanRevisionWithSql(sql, input.plan);
  const evidence = await recordEvidenceInTransaction(sql, rawEvidence);

  const inserted = await sql<SnapshotRow[]>`
    INSERT INTO lifecycle_measurement_snapshots (
      application_id, id, plan_id, plan_key, plan_revision, journey_key,
      journey_revision, connection_id, provider, provider_snapshot_id,
      source_sha256, snapshot_sha256, observed_at, status, decision,
      decision_detail, snapshot, evidence_id
    ) VALUES (
      ${input.applicationId}, ${id}, ${planRevision.id}, ${snapshot.planKey},
      ${snapshot.planRevision}, ${snapshot.journeyKey},
      ${snapshot.journeyRevision}, ${planRevision.connectionId},
      ${snapshot.provider}, ${snapshot.providerSnapshotId},
      ${snapshot.sourceSha256}, ${snapshotSha256}, ${snapshot.observedAt},
      ${snapshot.status}, ${decision.decision}, ${sql.json(decision)},
      ${sql.json(snapshot)}, ${evidence.id}
    )
    ON CONFLICT DO NOTHING
    RETURNING ${sql.unsafe(SNAPSHOT_COLUMNS)}
  `;
  if (inserted[0]) return mapSnapshot(inserted[0]);

  // A concurrent writer won the insert. A row carrying this request's own
  // evidence id is this request's committed result, whatever state has moved
  // since the verdict; a row sharing only the provider snapshot identity must
  // agree with the content we just evaluated or it is a contradiction.
  const existingByEvidence = (
    await sql<SnapshotRow[]>`
      SELECT ${sql.unsafe(SNAPSHOT_COLUMNS)}
        FROM lifecycle_measurement_snapshots
       WHERE application_id = ${input.applicationId}
         AND evidence_id = ${evidence.id}
    `
  )[0];
  if (existingByEvidence) return mapSnapshot(existingByEvidence);

  const existingByProvider = (
    await sql<SnapshotRow[]>`
      SELECT ${sql.unsafe(SNAPSHOT_COLUMNS)}
        FROM lifecycle_measurement_snapshots
       WHERE application_id = ${input.applicationId}
         AND plan_id = ${planRevision.id}
         AND provider_snapshot_id = ${snapshot.providerSnapshotId}
    `
  )[0];
  if (!existingByProvider) {
    throw new LifecycleMeasurementSnapshotConflictError(
      "Lifecycle measurement snapshot conflicted without a resolvable existing row",
    );
  }
  return resolveAdmittedSnapshot(existingByProvider, snapshotSha256, decision);
}

/**
 * A repeated write may only return the snapshot that already committed.
 * Different content for the same identity is a contradiction, never an
 * overwrite.
 */
function resolveAdmittedSnapshot(
  row: SnapshotRow,
  snapshotSha256: string,
  decision: LifecycleMeasurementDecision,
): LifecycleMeasurementRecord {
  if (
    row.snapshot_sha256 !== snapshotSha256 ||
    canonicalSha256(row.decision_detail) !== canonicalSha256(decision)
  ) {
    throw new LifecycleMeasurementSnapshotConflictError(
      "Lifecycle measurement snapshot already exists with different content",
    );
  }
  return mapSnapshot(row);
}

function clampLimit(limit: number): number {
  return Math.min(Math.max(Math.trunc(limit), 1), 500);
}

function mapPlan(row: PlanRow): LifecycleMeasurementPlanRevision {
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
