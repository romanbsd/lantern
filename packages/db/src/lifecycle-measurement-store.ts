import { randomUUID } from "node:crypto";
import type { Evidence, IntegrationConnection } from "@lantern/company-model";
import {
  LIFECYCLE_MEASUREMENT_PLAN_SCHEMA_VERSION,
  LIFECYCLE_MEASUREMENT_SNAPSHOT_SCHEMA_VERSION,
  LifecycleMeasurementDecisionSchema,
  LifecycleMeasurementEvidenceContentSchema,
  LifecycleMeasurementExperimentReferenceSchema,
  LifecycleMeasurementPlanDeclarationSchema,
  LifecycleMeasurementPlanDraftSchema,
  LifecycleMeasurementSnapshotSchema,
  type LifecycleMeasurementDecision,
  type LifecycleMeasurementPlanDeclaration,
  type LifecycleMeasurementPlanDraft,
  type LifecycleMeasurementSnapshot,
  type LifecycleMeasurementSnapshotStatus,
} from "@lantern/contracts";
import {
  isProviderProvenanceKind,
  lifecycleMeasurementExperimentSha256,
  lifecycleMeasurementJourneyMetricCatalogue,
  lifecycleMeasurementOmittedGuardrails,
  lifecycleMeasurementPlanMetricCatalogue,
  lifecycleMeasurementPlanSha256,
  lifecycleMeasurementResultMetricCatalogue,
  lifecycleMeasurementUncataloguedMetrics,
  type LifecycleMeasurementExistingSnapshot,
  type LifecycleMeasurementSourceState,
} from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";
import { ApplicationNotFoundError } from "./budget-store.js";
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
 * A persisted plan revision does not hash to the digest stored beside it. The
 * digest identifies the revision every verdict derived from it was graded
 * against, so a row that no longer hashes to its own identity is refused rather
 * than handed back as a prediction nobody made.
 */
export class LifecycleMeasurementPlanIntegrityError extends Error {
  override readonly name = "LifecycleMeasurementPlanIntegrityError";
}

/**
 * A persisted snapshot does not match what it says about itself: it no longer
 * hashes to the digest stored beside it, or the verdict it reports is not the
 * verdict of the evidence record it cites. The digest is the identity a
 * repeated write is answered from and the one a citation resolves to, and the
 * cited record is where the verdict came from, so a row that disagrees with
 * either is refused rather than answered as a committed verdict.
 */
export class LifecycleMeasurementSnapshotIntegrityError extends Error {
  override readonly name = "LifecycleMeasurementSnapshotIntegrityError";
}

/**
 * The journey revision a plan measures is not recorded. The journey revision is
 * the catalogue a plan's metric identity is resolved against, so a plan naming
 * a revision nobody wrote cannot be resolved and is refused rather than
 * committed with keys no catalogue declares.
 */
export class LifecycleMeasurementJourneyNotFoundError extends Error {
  override readonly name = "LifecycleMeasurementJourneyNotFoundError";
}

/**
 * The journey revision a plan measures has been superseded. A result is graded
 * against the revision the delivery port currently owns, so a plan that
 * measures an older one resolves its metric identity against a catalogue the
 * evaluator will not use: the plan is refused at the mutation boundary rather
 * than persisted as a prediction that can never be graded.
 */
export class LifecycleMeasurementJourneySupersededError extends Error {
  override readonly name = "LifecycleMeasurementJourneySupersededError";
}

/**
 * A plan or result names a metric key its catalogue does not declare. Metric
 * identity is resolved against the revision that declares it rather than
 * guessed from the spelling: `customer_voice_followup` and
 * `customer_alice_smith` are the same shape, so the only sound test is whether
 * a catalogue declares the key. A key nothing declares is refused before it is
 * persisted, because the name would otherwise become part of an immutable plan
 * revision or evidence record with nothing vouching for it.
 */
export class LifecycleMeasurementMetricNotCataloguedError extends Error {
  override readonly name = "LifecycleMeasurementMetricNotCataloguedError";
}

/**
 * The connection a plan is recorded against names no experiment reference, so
 * there is no experiment for the plan to predict about. A plan precommits the
 * identity of the experiment it will be measured against, and an identity that
 * is an address, a telephone number, or an account number has no experiment to
 * read: recording the plan would commit a prediction that can never be graded.
 */
export class LifecycleMeasurementExperimentReferenceError extends Error {
  override readonly name = "LifecycleMeasurementExperimentReferenceError";
}

/**
 * The connection a plan is measured through names a different experiment than
 * the one the revision pinned. A connection's identity can be updated in place
 * and the plan precommits the digest of the identity it was written about, so
 * admitting a result read from the substituted experiment would grade it
 * against a prediction made about another one. Refused at the mutation
 * boundary rather than reported as a verdict, and a new plan is required.
 */
export class LifecycleMeasurementExperimentMismatchError extends Error {
  override readonly name = "LifecycleMeasurementExperimentMismatchError";
}

/**
 * A record a caller asked to be admitted with a result is not one of the
 * records the snapshot cites, or belongs to another application. The admission
 * writes citations the verdict rests on; it is not a way to append a record no
 * verdict names, so a record the snapshot does not cite is refused rather than
 * written.
 */
export class LifecycleMeasurementSourceRecordError extends Error {
  override readonly name = "LifecycleMeasurementSourceRecordError";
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

/**
 * A plan recorded against a connection this application does not own
 * exclusively. The collection worker reads a result only through a connection
 * scoped to the selected application, so a plan measured through a
 * portfolio-scoped connection can never be collected: recording it would commit
 * a prediction that no readout can reach, and neither the plan nor its revision
 * can be changed afterwards. Refused at the mutation boundary rather than
 * persisted as an uncollectable precommitment.
 */
export class LifecycleMeasurementConnectionOwnershipError extends Error {
  override readonly name = "LifecycleMeasurementConnectionOwnershipError";
}

/**
 * A plan whose measurement contract disagrees with the journey revision it
 * measures. The revision owns the attribution window its audiences are measured
 * over and the audience selection it was published under, and a plan is graded
 * against those values: a plan that states a different window or population is
 * refused by the evaluator, and since both records are immutable the revision
 * could never produce a verdict. Refused here rather than persisted as a
 * prediction nothing can grade.
 */
export class LifecycleMeasurementJourneyMismatchError extends Error {
  override readonly name = "LifecycleMeasurementJourneyMismatchError";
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
  /**
   * What the caller declares. The experiment identity the revision pins is
   * derived from the connection by this service rather than submitted, so it is
   * not part of the shape a caller hands over.
   */
  plan: LifecycleMeasurementPlanDeclaration;
  requestId: string;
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
  /**
   * Company the application belongs to, read from the application row inside
   * this transaction rather than accepted from the caller. Every record the
   * admission writes is scoped to it.
   */
  companyId: string;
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
   * Records the snapshot cites, written in this transaction before the
   * evaluation that resolves them. A reader produces the export and its
   * attestation and a verdict rests on both, so they are one write with the
   * snapshot: a failure to admit cannot leave evidence behind that no verdict
   * ever cited, and a verdict cannot cite a record this transaction did not
   * commit. Each has to be one of the records the snapshot names, in this
   * application, and a replay writes none of them.
   */
  sourceRecords?: readonly Evidence[];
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

/**
 * The four fields that identify one plan revision: the document, the schema
 * version it was written under, the digest stored beside it, and the instant it
 * was declared. Every read of a revision hydrates from these — a plan read, and
 * a snapshot's citation of the revision its verdict was derived from — because a
 * citation is a claim about the revision, and three fields agreeing while the
 * fourth is rewritten describes a revision nobody recorded.
 */
type PlanIdentityRow = {
  plan: unknown;
  plan_schema_version: string;
  plan_sha256: string;
  created_at: Date;
};

type PlanRow = PlanIdentityRow & {
  id: string;
  application_id: string;
  connection_id: string;
  plan_key: string;
  revision: number;
  journey_key: string;
  journey_revision: number;
  eligible_population_sha256: string;
  request_id: string;
  created_by: string;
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
  evidence_content: unknown;
  evidence_content_sha256: string;
  plan_document: unknown;
  plan_schema_version: string;
  plan_sha256: string;
  plan_declared_at: Date;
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

/**
 * What a snapshot row is a copy of, read back beside it: the evidence record it
 * cites, and the plan revision it names. A snapshot's own columns are what a
 * reader resolves it by, but the verdict was derived from the cited record and
 * the plan identity it copies belongs to the plan row, so both are read with the
 * row rather than trusted to agree with it. The evidence is read whole, with
 * its stored digest, because the verdict is only as trustworthy as the record
 * that carries it: a copy checked against a record that is itself unchecked
 * proves nothing. The revision is read as the four fields that identify it —
 * document, schema version, digest, and declaration instant — because a citation
 * is a claim about a revision, and a row checked against the digest beside that
 * revision is checked against a value rather than against the revision it names.
 * The subqueries name the table from the outside rather than aliasing it because
 * the same list is used for a read and for the `RETURNING` of the write that
 * creates the pair.
 */
const SNAPSHOT_CITED_COLUMNS = `(
  SELECT evidence.content
    FROM evidence_records evidence
   WHERE
    evidence.application_id = lifecycle_measurement_snapshots.application_id
    AND evidence.id = lifecycle_measurement_snapshots.evidence_id
) AS evidence_content,
(
  SELECT evidence.content_sha256
    FROM evidence_records evidence
   WHERE
    evidence.application_id = lifecycle_measurement_snapshots.application_id
    AND evidence.id = lifecycle_measurement_snapshots.evidence_id
) AS evidence_content_sha256,
${citedPlanColumn("plan", "plan_document")},
${citedPlanColumn("plan_schema_version", "plan_schema_version")},
${citedPlanColumn("plan_sha256", "plan_sha256")},
${citedPlanColumn("created_at", "plan_declared_at")}`;

/**
 * One field of the plan revision a snapshot cites, read beside the row through
 * the revision the row names. The binding is written once so the four reads
 * cannot drift apart: each is the same revision, resolved the same way, and a
 * single reader of the wrong column would silently identify a different one.
 */
function citedPlanColumn(column: string, alias: string): string {
  return `(
  SELECT cited_plan.${column}
    FROM lifecycle_measurement_plans cited_plan
   WHERE
    cited_plan.application_id = lifecycle_measurement_snapshots.application_id
    AND cited_plan.id = lifecycle_measurement_snapshots.plan_id
) AS ${alias}`;
}

const SNAPSHOT_COLUMNS = `
  id, application_id, plan_id, plan_key, plan_revision, journey_key,
  journey_revision, connection_id, provider, provider_snapshot_id,
  source_sha256, snapshot_sha256, observed_at, status, decision,
  decision_detail, snapshot, snapshot_schema_version, evidence_id, created_at,
  ${SNAPSHOT_CITED_COLUMNS}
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
  /**
   * The admitted snapshot one evidence record is the verdict of, when a
   * snapshot cites it. A request key resolves to the evidence record it would
   * have written, so this is how a repeated submission finds the result that
   * already committed — read as a row, through the same hydration as any other
   * read, rather than answered from the evidence record alone.
   */
  findAdmittedSnapshotByEvidence(
    applicationId: string,
    evidenceId: string,
  ): Promise<LifecycleMeasurementRecord | null>;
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

  async findAdmittedSnapshotByEvidence(
    applicationId: string,
    evidenceId: string,
  ): Promise<LifecycleMeasurementRecord | null> {
    return loadAdmittedSnapshotByEvidenceWithSql(
      this.sql,
      applicationId,
      evidenceId,
    );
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

/**
 * Writes one citation the snapshot names, refusing a record that belongs to
 * another application or company, or that the snapshot does not cite. The
 * admission is what makes a result's citations durable; a record no verdict
 * names would be evidence nothing rests on, and one written into another
 * application's or company's scope would be a cross-scope write.
 */
async function writeAdmittedSourceRecord(
  sql: TransactionSql,
  applicationId: string,
  companyId: string,
  snapshot: LifecycleMeasurementSnapshot,
  source: Evidence,
): Promise<void> {
  if (source.applicationId !== applicationId) {
    throw new LifecycleMeasurementSourceRecordError(
      `Lifecycle measurement source record ${source.id} belongs to another application`,
    );
  }
  if (source.companyId !== companyId) {
    throw new LifecycleMeasurementSourceRecordError(
      `Lifecycle measurement source record ${source.id} belongs to another company`,
    );
  }
  if (!snapshot.sourceEvidenceIds.includes(source.id)) {
    throw new LifecycleMeasurementSourceRecordError(
      `Lifecycle measurement source record ${source.id} is not cited by the snapshot it was submitted with`,
    );
  }
  await recordEvidenceInTransaction(sql, source);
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

/**
 * The admitted snapshot one evidence record is the verdict of, when a snapshot
 * cites it. The evidence a request would write is identified by the request key
 * before anything is written, so this is how a repeated submission resolves to
 * the row that committed under it — or to nothing, when the key was spent on a
 * payload another key's row already carries.
 */
async function loadAdmittedSnapshotByEvidenceWithSql(
  sql: Sql | TransactionSql,
  applicationId: string,
  evidenceId: string,
): Promise<LifecycleMeasurementRecord | null> {
  const rows = await sql<SnapshotRow[]>`
    SELECT ${sql.unsafe(SNAPSHOT_COLUMNS)}
      FROM lifecycle_measurement_snapshots
     WHERE application_id = ${applicationId}
       AND evidence_id = ${evidenceId}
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
  const rows = await sql<SnapshotRow[]>`
    SELECT ${sql.unsafe(SNAPSHOT_COLUMNS)}
      FROM lifecycle_measurement_snapshots
     WHERE application_id = ${applicationId}
       AND plan_key = ${planKey}
       AND plan_revision = ${planRevision}
     ORDER BY observed_at DESC, id
  `;
  return rows.map((row) => {
    // Read through the same hydration as every other read, not projected
    // straight out of the columns: this path asks whether the experiment is
    // already settled, and the answer it gets has to be a row this build can
    // stand behind. A row whose schema version it cannot read is not a prior
    // look, and neither is one whose retained identity or cited verdict
    // disagrees with what it reports — counting either would let a stale or
    // rewritten row close the experiment or turn a fresh readout into a later
    // look.
    const record = mapSnapshot(row);
    return {
      providerSnapshotId: record.providerSnapshotId,
      snapshotSha256: record.snapshotSha256,
      observedAt: record.observedAt,
      exposureWindowStart: record.snapshot.exposureWindowStart,
      conversionWindowEnd: record.snapshot.conversionWindowEnd,
      verdict: {
        decision: record.decision.decision,
        issueCodes: record.decision.issues.map((entry) => entry.code),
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
 * The database's own clock at the instant it is read, not the instant the
 * transaction began, which is what `now()` returns and what a session that
 * waited on a lock would report long after it started. The instant a plan is
 * declared is the one thing that makes it a precommitment rather than a
 * post-hoc reading, so it is read after every lock this admission takes and the
 * same value is written as the revision's `created_at` — the column default
 * would otherwise stamp the row with the transaction's start.
 */
async function declarationInstant(sql: TransactionSql): Promise<Date> {
  const rows = await sql<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  const row = rows[0];
  if (!row) {
    throw new LifecycleMeasurementPlanConflictError(
      "The database clock could not be read",
    );
  }
  return row.now;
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
  const declaration = LifecycleMeasurementPlanDeclarationSchema.parse(
    input.plan,
  );
  // Both replays are resolved before anything the payload asserts about current
  // state: the request ledger below, and the revision the natural key names.
  // A request key is bound to the payload the caller submitted, which is the
  // declaration: the experiment the revision pins is not something a caller
  // states, so it cannot be part of the content a key identifies. A key that is
  // already spent therefore answers with what it admitted even if the
  // connection it named has since been disabled or removed.
  const declarationSha256 = canonicalSha256(declaration);
  await lockLifecycleMeasurementPlan(
    sql,
    input.applicationId,
    declaration.planKey,
  );

  const recorded = await readMeasurementRequest(
    sql,
    input.applicationId,
    input.requestId,
  );
  if (recorded) {
    assertSameRequest(
      recorded.requestSha256,
      declarationSha256,
      input.requestId,
    );
    const target = await loadPlanRevisionByIdWithSql(
      sql,
      input.applicationId,
      recorded.targetId,
    );
    if (target) return { revision: target, replayed: true };
  }

  // A key that is spent on this declaration is not the only replay. The natural
  // key is resolved here, before anything the payload asserts about current
  // state, for the same reason the ledger is: a recorded revision is immutable
  // and nothing about it is resolved from the connection at read time, so a
  // fresh key carrying the same declaration answers with what was recorded even
  // if the connection it named has since been removed or re-scoped. The
  // comparison is over the declarations, because the experiment the stored
  // revision pins is derived rather than declared: a revision recorded before
  // the connection's identity changed is still the same prediction.
  const existingByRevision = await loadPlanRevisionWithSql(
    sql,
    input.applicationId,
    declaration.planKey,
    declaration.revision,
  );
  if (existingByRevision) {
    if (planDeclarationSha256(existingByRevision.plan) !== declarationSha256) {
      throw new LifecycleMeasurementPlanConflictError(
        `Lifecycle measurement plan ${declaration.planKey} revision ${String(declaration.revision)} is already recorded with different content`,
      );
    }
    await bindMeasurementRequest(sql, {
      applicationId: input.applicationId,
      requestId: input.requestId,
      targetId: existingByRevision.id,
      requestSha256: declarationSha256,
    });
    return { revision: existingByRevision, replayed: true };
  }

  // A plan is only meaningful against a connection this application can see.
  const connection = await readConnectionForShareWithSql(
    sql,
    input.applicationId,
    declaration.connectionId,
  );
  if (!connection) {
    throw new IntegrationConnectionNotFoundError(
      `Integration connection ${declaration.connectionId} was not found for application ${input.applicationId}`,
    );
  }

  // A measurement connection is one this application owns exclusively. The
  // share read admits the whole company's connections, portfolio-scoped ones
  // included, because other callers legitimately read those; collection is not
  // one of them — the worker reads a result only through a connection scoped to
  // the selected application and owned by it — so a plan recorded against a
  // portfolio-scoped connection is a prediction nothing could ever collect.
  // Scope and ownership are both asserted here rather than inferred from the
  // reader's predicate, which lives in another module and grades visibility
  // rather than collection. Resolved after the replay paths above, so
  // re-recording a revision whose connection was re-scoped afterwards stays
  // stable.
  if (
    connection.scope !== "application" ||
    connection.applicationId !== input.applicationId
  ) {
    throw new LifecycleMeasurementConnectionOwnershipError(
      `Lifecycle measurement plan ${declaration.planKey} revision ${String(declaration.revision)} names integration connection ${connection.id}, which is portfolio-scoped or owned by another application, so a result read through it could never be admitted`,
    );
  }

  // The experiment a plan predicts about is the identity its connection names,
  // and only the recording service reads it: a caller cannot declare an
  // identity it does not own, and cannot declare a digest that is not the one
  // the provider will be asked for. The connection's identity has to be an
  // experiment reference at all, or there is no experiment to read and the plan
  // is a prediction nothing could ever measure. Resolved after the replay paths
  // above, so re-recording a revision stays stable across an identity change.
  const experiment = LifecycleMeasurementExperimentReferenceSchema.safeParse(
    connection.accountIdentity,
  );
  if (!experiment.success) {
    throw new LifecycleMeasurementExperimentReferenceError(
      `Integration connection ${connection.id} does not name an experiment reference, so a plan measured through it has no experiment to predict about`,
    );
  }
  const plan = LifecycleMeasurementPlanDraftSchema.parse({
    ...declaration,
    experimentSha256: lifecycleMeasurementExperimentSha256(experiment.data),
  });

  // Every lock this admission waits on is taken before the declaration instant
  // is read, because a lock wait is time the transaction spends alive: an
  // instant read before it would describe when the session began rather than
  // when the plan was written, and a plan declared before its exposure window
  // could be committed after it opened. The plan lock is taken first, the same
  // order result admission takes them in.
  await lockLifecycleJourney(sql, input.applicationId, plan.journeyKey);

  // A prediction exists strictly before the experiment it predicts. A plan
  // declared at or after its own exposure window opened is post-hoc and can
  // never produce a verdict, so it is refused here rather than committed as a
  // revision someone could later read as a precommitted prediction. Both replay
  // paths above have already resolved, so re-recording a plan whose window has
  // since opened stays stable. No skew allowance is subtracted: the declaration
  // instant is the database's clock read here, after every lock, and the window
  // opening is the plan's own committed instant, so a tolerance would only
  // admit a precommitment written at or after the exposure it claims to
  // predict.
  const declaredAt = await declarationInstant(sql);
  if (declaredAt.getTime() >= Date.parse(plan.firstExposureWindowStart)) {
    throw new LifecycleMeasurementPlanPostHocError(
      `Lifecycle measurement plan ${plan.planKey} revision ${String(plan.revision)} was declared at or after its exposure window opened`,
    );
  }

  // Metric identity is resolved against the journey revision the plan measures
  // rather than accepted as written, because a metric name and a recipient
  // handle are the same shape: the revision declares the metric its plans read
  // and the guardrails they watch, so a key it does not declare is refused here
  // rather than committed as a metric name. The revision has to be the one the
  // delivery port currently owns, since that is the catalogue a readout is
  // graded against; resolving against a superseded one would admit a key
  // nothing would then catalogue.
  //
  // Resolving and the write that depends on it are one critical section: the
  // journey is read under the same lock the delivery port publishes revisions
  // under, so a revision cannot be superseded between the resolution and the
  // commit. Without it a plan can name a revision that is already superseded by
  // the time its row lands, and the verdict it could never reach is discovered
  // later by the evaluator instead of at the mutation boundary. The plan lock is
  // taken before this one, the same order admission takes them in.
  const journeyRevision = await latestRevisionWithSql(
    sql,
    input.applicationId,
    plan.connectionId,
    plan.journeyKey,
  );
  if (!journeyRevision) {
    throw new LifecycleMeasurementJourneyNotFoundError(
      `No journey revision is recorded for journey ${plan.journeyKey} on connection ${plan.connectionId}`,
    );
  }
  if (journeyRevision.revision !== plan.journeyRevision) {
    throw new LifecycleMeasurementJourneySupersededError(
      `Lifecycle measurement plan ${plan.planKey} revision ${String(plan.revision)} measures journey revision ${String(plan.journeyRevision)}, but revision ${String(journeyRevision.revision)} is current`,
    );
  }
  const journeyCatalogue = lifecycleMeasurementJourneyMetricCatalogue(
    journeyRevision.journey.measurement,
  );
  const uncatalogued = lifecycleMeasurementUncataloguedMetrics(
    lifecycleMeasurementPlanMetricCatalogue(plan),
    journeyCatalogue,
  );
  if (uncatalogued.primaryMetricKey !== null) {
    throw new LifecycleMeasurementMetricNotCataloguedError(
      `Primary metric ${uncatalogued.primaryMetricKey} is not the metric journey revision ${String(journeyRevision.revision)} declares`,
    );
  }
  if (uncatalogued.guardrailKeys.length > 0) {
    throw new LifecycleMeasurementMetricNotCataloguedError(
      `Guardrail ${uncatalogued.guardrailKeys.join(", ")} is not declared by journey revision ${String(journeyRevision.revision)}`,
    );
  }
  // Resolution is one-way, so a plan that watches none of the guardrails its
  // journey revision declares would be committed and then draw the same verdict
  // as one that watched them and saw no movement. The revision declares what
  // the experiment has to watch, and a plan is a prediction about that revision.
  const omittedGuardrails = lifecycleMeasurementOmittedGuardrails(
    plan,
    journeyCatalogue,
  );
  if (omittedGuardrails.length > 0) {
    throw new LifecycleMeasurementMetricNotCataloguedError(
      `Plan does not guard the metric ${omittedGuardrails.join(", ")} journey revision ${String(journeyRevision.revision)} declares`,
    );
  }
  // Two more values the revision owns, and the plan has to adopt rather than
  // state: the attribution window the revision measures its audiences over, and
  // the audience selection it was published under. Both are graded against the
  // plan at admission, so a plan that states either differently is a revision
  // the evaluator refuses forever — and the plan and its journey revision are
  // both immutable, so there is no later write that could repair it. Checked
  // under the journey lock beside the catalogue, so the values the plan is
  // graded against cannot move between this read and the insert.
  if (
    plan.conversionWindowHours !==
    journeyRevision.journey.measurement.attributionWindowHours
  ) {
    throw new LifecycleMeasurementJourneyMismatchError(
      `Lifecycle measurement plan ${plan.planKey} revision ${String(plan.revision)} converts over ${String(plan.conversionWindowHours)} hours, but journey revision ${String(journeyRevision.revision)} attributes over ${String(journeyRevision.journey.measurement.attributionWindowHours)}`,
    );
  }
  if (plan.eligiblePopulationSha256 !== journeyRevision.selectionPolicySha256) {
    throw new LifecycleMeasurementJourneyMismatchError(
      `Lifecycle measurement plan ${plan.planKey} revision ${String(plan.revision)} measures eligible population ${plan.eligiblePopulationSha256}, but journey revision ${String(journeyRevision.revision)} was recorded under audience selection ${journeyRevision.selectionPolicySha256}`,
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

  // The revision's own digest covers the document as stored, experiment and
  // all, and is derived here rather than taken from the caller: the experiment
  // digest is resolved from the connection in this transaction, so a caller
  // could not compute it, and a digest taken over the declaration alone would
  // not identify the revision it is stored beside.
  const planSha256 = lifecycleMeasurementPlanSha256(plan);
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
      request_id, plan_sha256, created_by, created_at
    ) VALUES (
      ${input.applicationId}, ${id}, ${plan.connectionId}, ${plan.planKey},
      ${plan.revision}, ${plan.journeyKey}, ${plan.journeyRevision},
      ${plan.eligiblePopulationSha256}, ${sql.json(plan)},
      ${LIFECYCLE_MEASUREMENT_PLAN_SCHEMA_VERSION}, ${input.requestId},
      ${planSha256}, ${input.createdBy}, ${declaredAt}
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
        declarationSha256,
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
      // The loser of a race compares the same pair the winner would have: the
      // declaration the caller submitted, so a differing document that only
      // differs in the derived experiment still answers as one revision rather
      // than as a conflict.
      assertSameRequest(
        planDeclarationSha256(revisionTaken.plan),
        declarationSha256,
        input.requestId,
      );
      await bindMeasurementRequest(sql, {
        applicationId: input.applicationId,
        requestId: input.requestId,
        targetId: revisionTaken.id,
        requestSha256: declarationSha256,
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
    requestSha256: declarationSha256,
  });
  return { revision: mapPlan(row), replayed: false };
}

/**
 * The digest of the declaration a stored plan revision was composed from: the
 * document without the experiment the recording service resolved for it. A
 * caller cannot state that field, so it is not part of what a re-recording is
 * compared against, and two revisions of one plan key that differ only in the
 * experiment their connection happened to name are one declaration.
 */
function planDeclarationSha256(plan: LifecycleMeasurementPlanDraft): string {
  // Bound only to be dropped from the projection, which the rule cannot read
  // as a use.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { experimentSha256, ...declaration } = plan;
  return canonicalSha256(declaration);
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

  // The readout's metric identity is resolved against the plan revision that
  // precommits it, before any part of the request is written. A result naming a
  // metric the plan does not declare is refused here rather than recorded as an
  // undecided readout: the name would otherwise land in immutable evidence with
  // nothing vouching for it, and metric names are the one identity a catalogue
  // resolves rather than a shape that can tell a metric from a handle.
  const uncatalogued = lifecycleMeasurementUncataloguedMetrics(
    lifecycleMeasurementResultMetricCatalogue(snapshot),
    lifecycleMeasurementPlanMetricCatalogue(planRevision.plan),
  );
  if (uncatalogued.primaryMetricKey !== null) {
    throw new LifecycleMeasurementMetricNotCataloguedError(
      `Provider result names primary metric ${uncatalogued.primaryMetricKey}, which plan ${snapshot.planKey} revision ${String(snapshot.planRevision)} does not precommit`,
    );
  }
  if (uncatalogued.guardrailKeys.length > 0) {
    throw new LifecycleMeasurementMetricNotCataloguedError(
      `Provider result names guardrail ${uncatalogued.guardrailKeys.join(", ")}, which plan ${snapshot.planKey} revision ${String(snapshot.planRevision)} does not precommit`,
    );
  }

  // Company scope is derived from the application this admission is scoped to,
  // never taken from the caller: the verdict, its evidence, and the company
  // event all land here, and an internal caller that supplied a company of its
  // own would attribute one application's records to another. Read for share so
  // the association cannot move while the records commit.
  const applicationRows = await sql<{ company_id: string }[]>`
    SELECT company_id FROM applications WHERE id = ${input.applicationId} FOR SHARE
  `;
  const companyId = applicationRows[0]?.company_id;
  if (!companyId) {
    throw new ApplicationNotFoundError(
      `Application ${input.applicationId} was not found`,
    );
  }

  await lockLifecycleJourney(sql, input.applicationId, planRevision.journeyKey);
  // The citations are written here, under the same locks and inside the same
  // transaction as the verdict that resolves them. Writing them outside would
  // leave committed evidence for a result that was never admitted, and writing
  // them after the evaluation would grade citations that are not yet in the
  // transaction's view.
  for (const source of input.sourceRecords ?? []) {
    await writeAdmittedSourceRecord(
      sql,
      input.applicationId,
      companyId,
      snapshot,
      source,
    );
  }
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

  // The experiment the plan predicted about is the identity the connection
  // named when the revision was recorded, and a connection's identity can be
  // updated in place. Comparing the digest the revision pinned against the one
  // the connection names now, under this transaction's own read of it, is what
  // keeps the plan a prediction about a specific experiment: the worker's
  // pre-dispatch comparison cannot cover a caller that submits a readout
  // directly, and cannot cover a connection updated between that check and
  // this admission.
  if (connection) {
    const currentExperiment =
      LifecycleMeasurementExperimentReferenceSchema.safeParse(
        connection.accountIdentity,
      );
    const currentExperimentSha256 = currentExperiment.success
      ? lifecycleMeasurementExperimentSha256(currentExperiment.data)
      : null;
    if (currentExperimentSha256 !== planRevision.plan.experimentSha256) {
      throw new LifecycleMeasurementExperimentMismatchError(
        `Lifecycle measurement plan ${planRevision.planKey} revision ${String(planRevision.revision)} precommits experiment ${planRevision.plan.experimentSha256}, but connection ${connection.id} now names ${currentExperimentSha256 ?? "no experiment reference"}`,
      );
    }
  }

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
    // Derived edges are projected too, and kept apart from the observations: a
    // record Lantern wrote from a provider answer attests the readout by naming
    // the record it was normalized out of, and grading has to resolve that
    // citation rather than read the record's own digest as a provider's.
    const derivedProvenance = source.provenance
      .filter((entry) => entry.kind === "evidence" || entry.kind === "model")
      .map((entry) => ({
        sourceRecordId: entry.source,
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
      derivedProvenance,
    });
  }

  const { decision: rawDecision, evidence: rawEvidence } = await input.evaluate(
    {
      companyId,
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
  const existingByEvidence = await loadAdmittedSnapshotByEvidenceWithSql(
    sql,
    input.applicationId,
    evidence.id,
  );
  if (existingByEvidence) {
    await bindMeasurementRequest(sql, {
      applicationId: input.applicationId,
      requestId: input.requestId,
      targetId: existingByEvidence.id,
      requestSha256: snapshotSha256,
    });
    return { record: existingByEvidence, admitted: false };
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

/**
 * One plan revision read back under the shape it was recorded in, with the
 * digest recomputed from the document rather than taken from the column beside
 * it. Both rules govern every read of a revision, whoever is reading it: schema
 * versions are not forward/backward compatible, so an older build would drop
 * fields the digest covers and reinterpret a prediction nobody made, and the
 * digest is an identity rather than a copy of one, so a row that no longer
 * hashes to its own identity is refused instead of returned as the revision
 * every verdict derived from it was graded against. `label` names the row the
 * way the reader reached it, so a refusal says which reader found it.
 */
function hydratePlanRevision(
  row: PlanIdentityRow,
  label: string,
): {
  plan: LifecycleMeasurementPlanDraft;
  planSha256: string;
  declaredAt: string;
} {
  if (row.plan_schema_version !== LIFECYCLE_MEASUREMENT_PLAN_SCHEMA_VERSION) {
    throw new LifecycleMeasurementPlanVersionError(
      `${label} was recorded under schema version ${row.plan_schema_version}, not ${LIFECYCLE_MEASUREMENT_PLAN_SCHEMA_VERSION}`,
    );
  }
  const plan = LifecycleMeasurementPlanDraftSchema.parse(row.plan);
  const planSha256 = lifecycleMeasurementPlanSha256(plan);
  if (planSha256 !== row.plan_sha256) {
    throw new LifecycleMeasurementPlanIntegrityError(
      `${label} does not hash to the digest it was stored under`,
    );
  }
  return { plan, planSha256, declaredAt: row.created_at.toISOString() };
}

function mapPlan(row: PlanRow): LifecycleMeasurementPlanRevision {
  const { plan, planSha256, declaredAt } = hydratePlanRevision(
    row,
    `Lifecycle measurement plan ${row.plan_key} revision ${String(row.revision)}`,
  );
  return {
    id: row.id,
    applicationId: row.application_id,
    connectionId: row.connection_id,
    planKey: row.plan_key,
    revision: row.revision,
    journeyKey: row.journey_key,
    journeyRevision: row.journey_revision,
    eligiblePopulationSha256: row.eligible_population_sha256,
    plan,
    requestId: row.request_id,
    planSha256,
    createdBy: row.created_by,
    createdAt: declaredAt,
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
  // The same rule as a plan, and the reason the argument is stored at all: a
  // repeated write is answered from the digest, not from the row, so the digest
  // is recomputed from the document the row retains and a row that no longer
  // hashes to its own identity is refused rather than answered as a verdict.
  const storedSnapshot = LifecycleMeasurementSnapshotSchema.parse(row.snapshot);
  const snapshotSha256 = canonicalSha256(storedSnapshot);
  if (snapshotSha256 !== row.snapshot_sha256) {
    throw new LifecycleMeasurementSnapshotIntegrityError(
      `Lifecycle measurement snapshot ${row.provider_snapshot_id} does not hash to the digest it was stored under`,
    );
  }
  // The cited record is read back whole, with the digest it was stored under,
  // and the plan revision it names is hydrated beside it — the document, the
  // schema version, the digest, and the declaration instant it claims. A row's
  // verdict is a copy of what that record concluded and its plan identity is a
  // copy of that row's columns, so a copy rewritten to a verdict nothing
  // concluded — an open experiment reported as settled, or a settled one as open
  // — would report an outcome of its own while the snapshot and the evidence
  // both stayed untouched. A record that no longer hashes to its own digest is
  // not evidence for anything the row says either, so it is refused before it is
  // read as the original: the copy is checked against a record that is itself
  // checked.
  if (canonicalSha256(row.evidence_content) !== row.evidence_content_sha256) {
    throw new LifecycleMeasurementSnapshotIntegrityError(
      `Lifecycle measurement snapshot ${row.provider_snapshot_id} cites evidence ${row.evidence_id}, which does not hash to the digest it was stored under`,
    );
  }
  const cited = LifecycleMeasurementEvidenceContentSchema.parse(
    row.evidence_content,
  );
  if (cited.planRevisionId !== row.plan_id) {
    throw new LifecycleMeasurementSnapshotIntegrityError(
      `Lifecycle measurement snapshot ${row.provider_snapshot_id} cites evidence ${row.evidence_id}, which was derived from plan revision ${cited.planRevisionId} rather than ${row.plan_id}`,
    );
  }
  // What the verdict was graded against is the revision, not a digest the row
  // agrees with: the citation is checked against the hydrated revision, so a
  // record rewritten to carry another plan — or to claim another digest,
  // declaration instant, or evaluator than the revision and verdict beside it
  // hold — is refused rather than reported as a verdict that revision produced.
  const citedPlan = hydratePlanRevision(
    {
      plan: row.plan_document,
      plan_schema_version: row.plan_schema_version,
      plan_sha256: row.plan_sha256,
      created_at: row.plan_declared_at,
    },
    `Lifecycle measurement snapshot ${row.provider_snapshot_id} cites plan revision ${row.plan_id}, which`,
  );
  if (canonicalSha256(cited.plan) !== citedPlan.planSha256) {
    throw new LifecycleMeasurementSnapshotIntegrityError(
      `Lifecycle measurement snapshot ${row.provider_snapshot_id} cites evidence ${row.evidence_id}, which carries a plan other than plan revision ${row.plan_id}`,
    );
  }
  if (cited.planSha256 !== citedPlan.planSha256) {
    throw new LifecycleMeasurementSnapshotIntegrityError(
      `Lifecycle measurement snapshot ${row.provider_snapshot_id} cites evidence ${row.evidence_id}, which was graded against plan digest ${cited.planSha256} rather than ${citedPlan.planSha256}`,
    );
  }
  if (cited.planDeclaredAt !== citedPlan.declaredAt) {
    throw new LifecycleMeasurementSnapshotIntegrityError(
      `Lifecycle measurement snapshot ${row.provider_snapshot_id} cites evidence ${row.evidence_id}, which declares plan revision ${row.plan_id} at ${cited.planDeclaredAt} rather than ${citedPlan.declaredAt}`,
    );
  }
  // The verdict and the record carrying it name one evaluator, since both were
  // written by the evaluation that derived the one from the other; a record
  // whose two disagree describes an evaluation that never ran.
  if (cited.evaluatorVersion !== cited.decision.evaluatorVersion) {
    throw new LifecycleMeasurementSnapshotIntegrityError(
      `Lifecycle measurement snapshot ${row.provider_snapshot_id} cites evidence ${row.evidence_id}, whose verdict was evaluated by ${cited.decision.evaluatorVersion} while the record names evaluator ${cited.evaluatorVersion}`,
    );
  }
  if (canonicalSha256(cited.snapshot) !== snapshotSha256) {
    throw new LifecycleMeasurementSnapshotIntegrityError(
      `Lifecycle measurement snapshot ${row.provider_snapshot_id} reports a provider snapshot its cited evidence ${row.evidence_id} does not carry`,
    );
  }
  // The two verdicts are compared as the documents they are, before either is
  // read as one: a row whose verdict was rewritten beside the evidence it cites
  // is a disagreement about the record, and reporting it as a malformed verdict
  // would describe the tamper as a parse failure.
  if (
    canonicalSha256(cited.decision) !== canonicalSha256(row.decision_detail)
  ) {
    throw new LifecycleMeasurementSnapshotIntegrityError(
      `Lifecycle measurement snapshot ${row.provider_snapshot_id} reports a verdict its cited evidence ${row.evidence_id} does not carry`,
    );
  }
  const decision = LifecycleMeasurementDecisionSchema.parse(
    row.decision_detail,
  );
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
    snapshotSha256,
    observedAt: row.observed_at.toISOString(),
    status: row.status,
    snapshot: storedSnapshot,
    decision,
    evidenceId: row.evidence_id,
    createdAt: row.created_at.toISOString(),
  };
}
