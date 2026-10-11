import { randomUUID } from "node:crypto";
import {
  parseCompanyDefinition,
  type Evidence,
  type JsonValue,
} from "@lantern/company-model";
import {
  deriveIdempotentEvidenceId,
  recordEvidenceInTransaction,
} from "./evidence-store.js";
import type { Sql, TransactionSql } from "postgres";
import {
  ExternalActionAdmissionSchema,
  MastodonDispatchBeginInputSchema,
  MastodonDispatchStartedSchema,
  MastodonDispatchResultSchema,
  MastodonDispatchFinishInputSchema,
  MastodonDispatchCheckpointSchema,
  MastodonInvocationSettlementSchema,
  maxMastodonDispatchCheckpoints,
  mastodonPublicationCapability,
  type MastodonDispatchBeginInput,
  type MastodonDispatchFinishInput,
  type MastodonDispatchCheckpoint,
  type MastodonDispatchStarted,
  MastodonReconciliationInputSchema,
  MastodonReconciliationRecordSchema,
  maxMastodonReconciliationObservations,
  type MastodonReconciliationInput,
  MastodonDispatchGapReceiptSchema,
  mastodonDispatchGapSource,
  MastodonRecoveryAttributionInputSchema,
  MastodonRecoveryAttributionReceiptSchema,
  mastodonRecoveryAttributionSource,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
export class MastodonDispatchStateError extends Error {
  override readonly name = "MastodonDispatchStateError";
}
type Row = {
  id: string;
  application_id: string;
  action_id: string;
  admission_id: string;
  phase: string;
  record: unknown;
  recorded_at: Date;
};

export class PostgresMastodonDispatchStore {
  constructor(private readonly sql: Sql) {}
  /** Called only after invoke settles and its result cannot be confirmed. */
  async recordInvocationSettlement(raw: MastodonDispatchStarted) {
    const expected = MastodonDispatchStartedSchema.parse(raw);
    return this.sql.begin(async (tx) => {
      const [row] = await tx<Row[]>`SELECT * FROM mastodon_dispatch_checkpoints
        WHERE application_id=${expected.applicationId} AND id=${expected.id}
          AND phase='dispatch_started' FOR UPDATE`;
      if (!row)
        throw new MastodonDispatchStateError(
          "Scoped dispatch intent unavailable",
        );
      const started = readMastodonDispatchCheckpoint(row);
      if (canonicalSha256(started) !== canonicalSha256(expected))
        throw new MastodonDispatchStateError(
          "Dispatch settlement identity mismatch",
        );
      const [prior] = await tx<
        Row[]
      >`SELECT * FROM mastodon_dispatch_checkpoints
        WHERE application_id=${expected.applicationId} AND admission_id=${expected.admissionId}
          AND phase='invocation_settled'`;
      if (prior)
        return MastodonInvocationSettlementSchema.parse(
          readMastodonDispatchCheckpoint(prior),
        );
      const record = MastodonInvocationSettlementSchema.parse({
        ...expected,
        id: randomUUID(),
        startedId: expected.id,
        phase: "invocation_settled",
        recordedAt: await readClock(tx),
        invocationState: "settled",
        scope: "local_invocation_only",
        providerResultConfirmation: "unconfirmed",
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      });
      await insertCheckpoint(tx, record);
      return record;
    });
  }
  /** Record human judgment, never publication success or execution permission. */
  async recordAttribution(
    applicationId: string,
    raw: unknown,
    actorId: string,
  ) {
    const input = MastodonRecoveryAttributionInputSchema.parse(raw);
    const evidenceId = deriveIdempotentEvidenceId(
      applicationId,
      mastodonRecoveryAttributionSource,
      input.requestId,
    );
    // Validate trusted actor identity before replay as well as new writes.
    actorId =
      MastodonRecoveryAttributionReceiptSchema.shape.actorId.parse(actorId);
    return this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`mastodon-attribution:${applicationId}:${input.requestId}`},0))`;
      const [prior] = await tx<
        { content: unknown }[]
      >`SELECT content FROM evidence_records WHERE application_id=${applicationId} AND id=${evidenceId} AND source=${mastodonRecoveryAttributionSource}`;
      if (prior) {
        const receipt = MastodonRecoveryAttributionReceiptSchema.parse(
          prior.content,
        );
        if (
          receipt.applicationId !== applicationId ||
          receipt.evidenceId !== evidenceId ||
          receipt.actorId !== actorId ||
          canonicalSha256(receipt.input) !== canonicalSha256(input)
        )
          throw new MastodonDispatchStateError(
            "Recovery attribution request conflicts",
          );
        return receipt;
      }
      const [action] = await tx<
        {
          company_id: string;
          request_sha256: string;
          execution_attempt_count: number;
          trace_id: string;
          correlation_id: string | null;
        }[]
      >`
        SELECT a.company_id,a.request_sha256,a.execution_attempt_count,a.trace_id,a.correlation_id FROM external_actions a
        JOIN applications app ON app.id=a.application_id AND app.company_id=a.company_id
        WHERE a.application_id=${applicationId} AND a.id=${input.actionId} AND a.action_type=${mastodonPublicationCapability}
          AND a.status='reconciling' AND app.status='active' FOR UPDATE OF a FOR SHARE OF app`;
      if (!action)
        throw new MastodonDispatchStateError(
          "Current reconciling action unavailable",
        );
      const [row] = await tx<
        ReconciliationRow[]
      >`SELECT * FROM mastodon_reconciliation_observations WHERE application_id=${applicationId} AND id=${input.observationId}`;
      if (!row)
        throw new MastodonDispatchStateError(
          "Recovery observation unavailable",
        );
      const observation = readReconciliationRecord(row);
      if (
        observation.actionId !== input.actionId ||
        observation.companyId !== action.company_id ||
        observation.requestSha256 !== action.request_sha256 ||
        observation.attempt !== action.execution_attempt_count ||
        observation.outcome !== "unique_candidate" ||
        (observation.dispatchGapId ?? undefined) !== input.dispatchGapId ||
        canonicalSha256(observation) !== input.expectedObservationSha256
      )
        throw new MastodonDispatchStateError(
          "Recovery observation does not match current unique candidate",
        );
      const { started, result } =
        input.dispatchGapId === undefined
          ? await readUncertainDispatch(tx, observation)
          : await readGapDispatch(tx, observation, input.dispatchGapId);
      if (
        started.id !== observation.dispatchStartedId ||
        (result?.id ?? null) !== observation.providerResultId
      )
        throw new MastodonDispatchStateError(
          "Recovery observation checkpoint identity mismatch",
        );
      const recordedAt = await readClock(tx);
      const receipt = MastodonRecoveryAttributionReceiptSchema.parse({
        applicationId,
        evidenceId,
        actorId,
        input,
        ...(input.dispatchGapId === undefined
          ? {}
          : {
              gapProvenance: {
                kind: "local_dispatch_gap",
                dispatchGapId: input.dispatchGapId,
                providerResultId: null,
              },
            }),
        recordedAt,
        judgment: "operator_attributed_candidate",
        actionMaterialized: false,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      });
      const evidence = parseCompanyDefinition<Evidence>("Evidence", {
        id: evidenceId,
        type: "evidence",
        schemaVersion: "1.0.0",
        applicationId,
        companyId: action.company_id,
        createdAt: recordedAt,
        createdBy: { kind: "human", id: actorId },
        traceId: action.trace_id,
        causationId: observation.id,
        correlationId: action.correlation_id ?? input.actionId,
        source: mastodonRecoveryAttributionSource,
        observedAt: recordedAt,
        content: receipt as JsonValue,
        contentSha256: canonicalSha256(receipt),
        confidence: 1,
        sensitivity: "internal",
        artifactId: null,
        expiresAt: null,
        provenance: [
          {
            kind: "tool",
            source: "mastodon:reconciliation_observation",
            observedAt: observation.readCompletedAt,
            contentSha256: input.expectedObservationSha256,
            revision: observation.version,
          },
        ],
      });
      await recordEvidenceInTransaction(tx, evidence);
      return receipt;
    });
  }
  async getReconciliation(applicationId: string, id: string) {
    return readMastodonReconciliation(this.sql, applicationId, id);
  }
  async recoveryTarget(
    applicationId: string,
    actionId: string,
    startedId: string,
    dispatchGapId: string | null = null,
  ) {
    const [row] = await this.sql<
      Row[]
    >`SELECT s.* FROM mastodon_dispatch_checkpoints s
      JOIN external_actions a ON a.application_id=s.application_id AND a.id=s.action_id
      JOIN applications app ON app.id=a.application_id AND app.company_id=a.company_id
      WHERE s.application_id=${applicationId} AND s.action_id=${actionId} AND s.id=${startedId}
        AND s.phase='dispatch_started' AND a.action_type=${mastodonPublicationCapability} AND a.status='reconciling'
        AND app.status='active' AND (s.record->>'attempt')::integer=a.execution_attempt_count
        AND s.record->>'requestSha256'=a.request_sha256`;
    if (!row)
      throw new MastodonDispatchStateError(
        "Current reconciling dispatch unavailable",
      );
    const started = MastodonDispatchStartedSchema.parse(
      readMastodonDispatchCheckpoint(row),
    );
    return dispatchGapId === null
      ? readUncertainDispatch(this.sql, started)
      : readGapDispatch(this.sql, started, dispatchGapId);
  }
  getGapDispatch(raw: MastodonDispatchBeginInput, dispatchGapId: string) {
    return readGapDispatch(
      this.sql,
      MastodonDispatchBeginInputSchema.parse(raw),
      dispatchGapId,
    );
  }
  getUncertainDispatch(raw: MastodonDispatchBeginInput) {
    return readUncertainDispatch(
      this.sql,
      MastodonDispatchBeginInputSchema.parse(raw),
    );
  }
  async recordReconciliation(raw: MastodonReconciliationInput) {
    const input = MastodonReconciliationInputSchema.parse(raw);
    return this.sql.begin(async (tx) => {
      // Serialize a logical observation ID; a replay never starts another provider read.
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`mastodon-reconciliation:${input.applicationId}:${input.id}`},0))`;
      const [prior] = await tx<
        ReconciliationRow[]
      >`SELECT * FROM mastodon_reconciliation_observations WHERE application_id=${input.applicationId} AND id=${input.id}`;
      if (prior) {
        const existing = readReconciliationRecord(prior);
        const existingInput = Object.fromEntries(
          Object.keys(MastodonReconciliationInputSchema.shape).map((key) => [
            key,
            existing[key as keyof typeof existing],
          ]),
        );
        if (
          canonicalSha256(
            MastodonReconciliationInputSchema.parse(existingInput),
          ) !== canonicalSha256(input)
        )
          throw new MastodonDispatchStateError(
            "Reconciliation observation conflicts",
          );
        return existing;
      }
      const { started, result } =
        input.dispatchGapId === null
          ? await readUncertainDispatch(tx, input)
          : await readGapDispatch(tx, input, input.dispatchGapId);
      if (
        started.id !== input.dispatchStartedId ||
        (result?.id ?? null) !== input.providerResultId
      )
        throw new MastodonDispatchStateError(
          "Reconciliation checkpoint identity mismatch",
        );
      const record = MastodonReconciliationRecordSchema.parse({
        ...started,
        ...input,
        phase: "reconciliation_observed",
        version:
          input.dispatchGapId === null
            ? "mastodon_reconciliation_observation_v1"
            : "mastodon_reconciliation_observation_v2",
        recordedAt: await readClock(tx),
        sourceClaim: true,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      });
      await tx`INSERT INTO mastodon_reconciliation_observations(application_id,id,action_id,dispatch_started_id,provider_result_id,dispatch_gap_id,record,recorded_at)
        VALUES (${record.applicationId},${record.id},${record.actionId},${record.dispatchStartedId},${record.providerResultId},${record.dispatchGapId ?? null},${tx.json(record)},${record.recordedAt})`;
      return record;
    });
  }
  /** Called under the publisher's company/account advisory lock. Cross-app sharing is intentional. */
  async hasUnresolvedPublication(
    companyId: string,
    accountIdentity: string,
    excludeActionId: string,
  ): Promise<"clear" | "unresolved"> {
    const rows = await this.sql`SELECT ea.id FROM external_actions ea
      JOIN applications app ON app.id=ea.application_id AND app.company_id=ea.company_id
      WHERE app.company_id=${companyId} AND ea.action_type=${mastodonPublicationCapability}
        AND ea.request->>'accountIdentity'=${accountIdentity} AND ea.id<>${excludeActionId}
        AND (ea.status='reconciling' OR (ea.status='executing' AND ea.execution_lease_expires_at<=now())
          OR (NOT (ea.status='succeeded' AND ea.response IS NOT NULL AND ea.provider_reference IS NOT NULL)
            AND EXISTS (SELECT 1 FROM mastodon_dispatch_checkpoints s
              LEFT JOIN mastodon_dispatch_checkpoints r ON r.application_id=s.application_id AND r.admission_id=s.admission_id AND r.phase='provider_result'
              WHERE s.application_id=ea.application_id AND s.action_id=ea.id AND s.phase='dispatch_started'
                AND (r.id IS NULL OR r.record->>'outcome' IN ('uncertain','response_recorded'))))) LIMIT 1`;
    return rows[0] ? "unresolved" : "clear";
  }
  async begin(raw: MastodonDispatchBeginInput) {
    const input = MastodonDispatchBeginInputSchema.parse(raw);
    return this.sql.begin(async (tx) => {
      const [row] = await tx<
        { record: unknown }[]
      >`SELECT r.record FROM external_actions a
        JOIN applications app ON app.id=a.application_id AND app.company_id=a.company_id
        JOIN external_action_admissions r ON r.application_id=a.application_id AND r.action_id=a.id
        WHERE a.application_id=${input.applicationId} AND a.id=${input.actionId} AND a.company_id=${input.companyId}
          AND a.status='executing' AND a.execution_lease_id=${input.leaseId} AND a.execution_attempt_count=${input.attempt}
          AND a.execution_lease_expires_at>clock_timestamp() AND a.request_sha256=${input.requestSha256}
          AND r.lease_id=${input.leaseId} AND r.dispatch_sequence=${input.dispatchSequence} AND r.admitted
        FOR UPDATE OF a`;
      if (!row)
        throw new MastodonDispatchStateError(
          "Current admitted execution claim unavailable",
        );
      const a = ExternalActionAdmissionSchema.parse(row.record);
      for (const key of MastodonDispatchBeginInputSchema.keyof().options)
        if (a[key] !== input[key])
          throw new MastodonDispatchStateError(
            "Dispatch admission identity mismatch",
          );
      const [prior] =
        await tx`SELECT id FROM mastodon_dispatch_checkpoints WHERE application_id=${input.applicationId} AND admission_id=${a.id} AND phase='dispatch_started'`;
      if (prior)
        throw new MastodonDispatchStateError(
          "Dispatch intent cannot authorize replay",
        );
      const record = MastodonDispatchStartedSchema.parse({
        ...input,
        id: randomUUID(),
        admissionId: a.id,
        phase: "dispatch_started",
        recordedAt: await readClock(tx),
      });
      await insertCheckpoint(tx, record);
      return record;
    });
  }
  async finish(raw: MastodonDispatchFinishInput) {
    const input = MastodonDispatchFinishInputSchema.parse(raw);
    return this.sql.begin(async (tx) => {
      const [row] = await tx<
        Row[]
      >`SELECT * FROM mastodon_dispatch_checkpoints WHERE application_id=${input.applicationId} AND id=${input.startedId} AND phase='dispatch_started' FOR UPDATE`;
      if (!row)
        throw new MastodonDispatchStateError(
          "Scoped dispatch intent unavailable",
        );
      const start = readMastodonDispatchCheckpoint(row);
      if (start.phase !== "dispatch_started")
        throw new MastodonDispatchStateError("Dispatch intent phase mismatch");
      const record = MastodonDispatchResultSchema.parse({
        ...start,
        ...input,
        id: randomUUID(),
        phase: "provider_result",
        recordedAt: await readClock(tx),
      });
      const [prior] = await tx<
        Row[]
      >`SELECT * FROM mastodon_dispatch_checkpoints WHERE application_id=${input.applicationId} AND admission_id=${start.admissionId} AND phase='provider_result'`;
      if (prior) {
        const existing = readMastodonDispatchCheckpoint(prior);
        if (
          existing.phase !== "provider_result" ||
          existing.startedId !== start.id ||
          canonicalSha256(outcomeFields(existing)) !==
            canonicalSha256(outcomeFields(record))
        )
          throw new MastodonDispatchStateError(
            "Recorded provider outcome conflicts",
          );
        return existing;
      }
      // May complete after lease expiry: observed provider work must not disappear.
      await insertCheckpoint(tx, record);
      return record;
    });
  }
}
async function readGapDispatch(
  sql: Sql | TransactionSql,
  input: MastodonDispatchBeginInput,
  dispatchGapId: string,
) {
  const id =
    MastodonDispatchGapReceiptSchema.shape.evidenceId.parse(dispatchGapId);
  const [row] = await sql<{ content: unknown; record: unknown }[]>`
    SELECT e.content,s.record FROM evidence_records e
    JOIN mastodon_dispatch_checkpoints s ON s.application_id=e.application_id AND s.id=e.causation_id
    WHERE e.application_id=${input.applicationId} AND e.company_id=${input.companyId}
      AND e.id=${id} AND e.source=${mastodonDispatchGapSource}
      AND s.action_id=${input.actionId} AND s.phase='dispatch_started'`;
  if (!row)
    throw new MastodonDispatchStateError("Scoped dispatch gap unavailable");
  const gap = MastodonDispatchGapReceiptSchema.parse(row.content);
  const started = MastodonDispatchStartedSchema.parse(row.record);
  if (
    gap.evidenceId !== id ||
    gap.applicationId !== input.applicationId ||
    gap.companyId !== input.companyId ||
    gap.input.actionId !== input.actionId ||
    gap.input.dispatchStartedId !== started.id ||
    canonicalSha256(gap.started) !== canonicalSha256(started)
  )
    throw new MastodonDispatchStateError("Dispatch gap identity mismatch");
  for (const key of MastodonDispatchBeginInputSchema.keyof().options)
    if (started[key] !== input[key])
      throw new MastodonDispatchStateError("Dispatch gap scope mismatch");
  return { started, result: null, gap };
}

export async function readUncertainDispatch(
  sql: Sql | TransactionSql,
  input: MastodonDispatchBeginInput,
) {
  const rows = await sql<Row[]>`SELECT s.* FROM mastodon_dispatch_checkpoints s
    JOIN external_actions a ON a.application_id=s.application_id AND a.id=s.action_id
    JOIN applications app ON app.id=a.application_id AND app.company_id=a.company_id
    WHERE s.application_id=${input.applicationId} AND s.action_id=${input.actionId} AND a.company_id=${input.companyId}
      AND a.request_sha256=${input.requestSha256} AND s.record->>'leaseId'=${input.leaseId}
      AND (s.record->>'attempt')::integer=${input.attempt} AND (s.record->>'dispatchSequence')::integer=${input.dispatchSequence}`;
  const records = rows.map(readMastodonDispatchCheckpoint);
  const started = records.find((r) => r.phase === "dispatch_started");
  const result = records.find((r) => r.phase === "provider_result");
  if (
    !started ||
    result?.outcome !== "uncertain" ||
    result.startedId !== started.id ||
    result.admissionId !== started.admissionId
  )
    throw new MastodonDispatchStateError(
      "Scoped uncertain dispatch unavailable",
    );
  for (const key of MastodonDispatchBeginInputSchema.keyof().options)
    if (started[key] !== input[key] || result[key] !== input[key])
      throw new MastodonDispatchStateError(
        "Reconciliation dispatch scope mismatch",
      );
  return { started, result };
}
export async function readMastodonReconciliation(
  sql: Sql | TransactionSql,
  applicationId: string,
  id: string,
) {
  const [row] = await sql<
    ReconciliationRow[]
  >`SELECT * FROM mastodon_reconciliation_observations WHERE application_id=${applicationId} AND id=${id}`;
  return row ? readReconciliationRecord(row) : null;
}
type ReconciliationRow = {
  id: string;
  application_id: string;
  action_id: string;
  dispatch_started_id: string;
  provider_result_id: string | null;
  dispatch_gap_id: string | null;
  record: unknown;
  recorded_at: Date;
};
function readReconciliationRecord(row: ReconciliationRow) {
  const r = MastodonReconciliationRecordSchema.parse(row.record);
  if (
    r.id !== row.id ||
    r.applicationId !== row.application_id ||
    r.actionId !== row.action_id ||
    r.dispatchStartedId !== row.dispatch_started_id ||
    r.providerResultId !== row.provider_result_id ||
    (r.dispatchGapId ?? null) !== row.dispatch_gap_id ||
    Date.parse(r.recordedAt) !== row.recorded_at.getTime()
  )
    throw new MastodonDispatchStateError(
      "Stored reconciliation header mismatch",
    );
  return r;
}
export async function readMastodonReconciliationSnapshot(
  tx: TransactionSql,
  applicationId: string,
  actionId: string,
  attempt: number,
) {
  const rows = await tx<
    ReconciliationRow[]
  >`SELECT * FROM mastodon_reconciliation_observations WHERE application_id=${applicationId} AND action_id=${actionId}
    AND (record->>'attempt')::integer=${attempt} ORDER BY recorded_at DESC,id DESC LIMIT ${maxMastodonReconciliationObservations + 1}`;
  return {
    currentAttemptReconciliations: rows
      .slice(0, maxMastodonReconciliationObservations)
      .map(readReconciliationRecord),
    hasOlderCurrentAttemptReconciliations:
      rows.length > maxMastodonReconciliationObservations,
  };
}
async function insertCheckpoint(
  tx: TransactionSql,
  record: MastodonDispatchCheckpoint,
) {
  await tx`INSERT INTO mastodon_dispatch_checkpoints(application_id,id,action_id,admission_id,phase,record,recorded_at)
    VALUES (${record.applicationId},${record.id},${record.actionId},${record.admissionId},${record.phase},${tx.json(record)},${record.recordedAt})`;
}
function outcomeFields(r: {
  outcome: string;
  failureKind: string | null;
  statusCode: number | null;
  responseSha256: string | null;
}) {
  return {
    outcome: r.outcome,
    failureKind: r.failureKind,
    statusCode: r.statusCode,
    responseSha256: r.responseSha256,
  };
}
export async function readClock(tx: TransactionSql) {
  const [r] = await tx<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  if (!r) throw new Error("Dispatch checkpoint clock unavailable");
  return r.now.toISOString();
}
export function readMastodonDispatchCheckpoint(row: Row) {
  const parsed = MastodonDispatchCheckpointSchema.safeParse(row.record);
  if (!parsed.success)
    throw new Error("Stored dispatch checkpoint invalid", {
      cause: parsed.error,
    });
  const r = parsed.data;
  if (
    r.id !== row.id ||
    r.applicationId !== row.application_id ||
    r.actionId !== row.action_id ||
    r.admissionId !== row.admission_id ||
    r.phase !== row.phase ||
    new Date(r.recordedAt).getTime() !== row.recorded_at.getTime()
  )
    throw new Error("Dispatch checkpoint header mismatch");
  return r;
}
export async function readMastodonDispatchSnapshot(
  tx: TransactionSql,
  applicationId: string,
  actionId: string,
  attempt: number,
) {
  const rows = await tx<
    Row[]
  >`SELECT * FROM mastodon_dispatch_checkpoints WHERE application_id=${applicationId} AND action_id=${actionId}
    AND (record->>'attempt')::integer=${attempt} ORDER BY recorded_at DESC,id DESC LIMIT ${maxMastodonDispatchCheckpoints + 1}`;
  return {
    currentAttemptDispatches: rows
      .slice(0, maxMastodonDispatchCheckpoints)
      .map(readMastodonDispatchCheckpoint),
    hasOlderCurrentAttemptDispatches:
      rows.length > maxMastodonDispatchCheckpoints,
  };
}
