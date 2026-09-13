import { randomUUID } from "node:crypto";
import type { Evidence } from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import {
  LIFECYCLE_MEASUREMENT_EVIDENCE_SOURCE,
  LifecycleMeasurementEvidenceContentSchema,
  LifecycleMeasurementResultIngestRequestSchema,
  type LifecycleMeasurementResult,
  type LifecycleMeasurementResultIngestRequest,
} from "@lantern/contracts";
import {
  buildLifecycleMeasurementEvidenceContent,
  evaluateLifecycleMeasurement,
  type LifecycleMeasurementJourneyState,
  type LifecycleMeasurementSourceState,
} from "@lantern/core";
import { canonicalSha256 } from "./canonical-json.js";
import {
  deriveIdempotentEvidenceId,
  EvidenceIdempotencyConflictError,
  type PostgresEvidenceStore,
} from "./evidence-store.js";
import { IntegrationConnectionNotFoundError } from "./integration-connection-store.js";
import type { LifecycleJourneyRevision } from "./lifecycle-delivery-store.js";
import type {
  LifecycleMeasurementRecord,
  LifecycleMeasurementStore,
} from "./lifecycle-measurement-store.js";

/**
 * Actor that attributed one result ingest. The HTTP transport submits on behalf
 * of an operator and the worker collects on behalf of the agent run that read
 * the provider, so the caller names the actor rather than the service guessing
 * it from which process happens to be running.
 */
export type LifecycleMeasurementIngestActor = {
  kind: Evidence["createdBy"]["kind"];
  id: string;
};

export type LifecycleMeasurementIngestInput = {
  applicationId: string;
  request: LifecycleMeasurementResultIngestRequest;
  actor: LifecycleMeasurementIngestActor;
  /**
   * Records the submitted snapshot cites, written in the admission transaction
   * before the verdict that resolves them. A reader that produced the export and
   * its attestation hands them over rather than recording them itself, so the
   * citations and the snapshot they support commit together or not at all. A
   * replayed request writes none of them.
   */
  sourceRecords?: readonly Evidence[];
};

export type LifecycleMeasurementIngestOutcome = {
  result: LifecycleMeasurementResult;
  /**
   * The admission this call performed, or `null` when it answered with a
   * snapshot that already committed. Only the call that wrote the snapshot
   * reports an admission, so a caller that audits or emits progress on one does
   * not multiply the event for a replay.
   */
  admitted: LifecycleMeasurementRecord | null;
};

export type LifecycleMeasurementIngestDependencies = {
  measurements: LifecycleMeasurementStore;
  evidence: Pick<PostgresEvidenceStore, "get">;
};

/**
 * Ingests one normalized provider aggregate result against an already committed
 * plan revision.
 *
 * This is the one admission path: the operator HTTP command and the worker's
 * provider reader both call it, so validation, evaluation, evidence, and
 * idempotency are defined in a single place rather than once per transport. The
 * plan, the connection that owns it, the company the application belongs to,
 * and the cited source evidence are resolved in this application inside the admission transaction (a connection or plan
 * from another application simply does not exist here), and cited source
 * records that do not rehydrate in this application are reported to the
 * evaluator as unresolved rather than dropped.
 *
 * A replay of an already-recorded request returns the committed decision before
 * any check that reads current state, because the journey may have moved since
 * and a retry must answer what the original request answered. A first-time
 * request is evaluated inside the admission transaction, under the plan's lock,
 * so supersession, prior snapshots, journey revision, and the cited evidence
 * cannot change between the verdict and the write.
 */
export async function ingestLifecycleMeasurementResult(
  dependencies: LifecycleMeasurementIngestDependencies,
  rawInput: LifecycleMeasurementIngestInput,
): Promise<LifecycleMeasurementIngestOutcome> {
  const { applicationId } = rawInput;
  const request = LifecycleMeasurementResultIngestRequestSchema.parse(
    rawInput.request,
  );
  const evidenceId = deriveIdempotentEvidenceId(
    applicationId,
    LIFECYCLE_MEASUREMENT_EVIDENCE_SOURCE,
    request.idempotencyKey,
  );
  const requestDigest = canonicalSha256(request.snapshot);
  const existing = await dependencies.evidence.get(applicationId, evidenceId);
  if (existing) {
    return {
      result: replayCommittedResult(existing, requestDigest, evidenceId),
      admitted: null,
    };
  }

  const stored = await dependencies.measurements.admitEvaluatedMeasurement({
    applicationId,
    requestId: evidenceId,
    snapshot: request.snapshot,
    ...(rawInput.sourceRecords === undefined
      ? {}
      : { sourceRecords: rawInput.sourceRecords }),
    evaluate: (state) => {
      const planRevision = state.planRevision;
      const connection = state.connection;
      if (!connection) {
        throw new IntegrationConnectionNotFoundError(
          `Integration connection ${planRevision.connectionId} was not found for application ${applicationId}`,
        );
      }
      const decision = evaluateLifecycleMeasurement({
        plan: planRevision.plan,
        planDeclaredAt: planRevision.createdAt,
        snapshot: request.snapshot,
        connection: {
          id: connection.id,
          provider: connection.provider,
          manifestRevision: connection.manifestRevision,
          enabled: connection.enabled,
          scope: connection.scope,
          capabilities: connection.capabilities,
          grantedScopes: connection.grantedScopes,
          health: { status: connection.health.status },
        },
        journey: journeyMeasurementState(state.journeyRevision),
        latestPlanRevision: state.latestPlanRevision,
        existingSnapshots: state.existingSnapshots,
        resolvedSources: state.resolvedSources,
        evaluatedAt: new Date().toISOString(),
      });
      const content = buildLifecycleMeasurementEvidenceContent({
        planRevisionId: planRevision.id,
        planSha256: planRevision.planSha256,
        planDeclaredAt: planRevision.createdAt,
        plan: planRevision.plan,
        snapshot: request.snapshot,
        decision,
      });
      return {
        decision,
        evidence: parseCompanyDefinition<Evidence>("Evidence", {
          id: evidenceId,
          type: "evidence",
          schemaVersion: "1.0.0",
          companyId: state.companyId,
          applicationId,
          createdAt: new Date().toISOString(),
          createdBy: rawInput.actor,
          traceId: request.traceId ?? randomUUID(),
          causationId: request.causationId ?? null,
          correlationId: request.correlationId ?? null,
          // The aggregate in this record is what a caller submitted, and the
          // decision over it is Lantern's own derivation from the records the
          // snapshot cites. Provenance therefore names those observations as
          // the evidence this record was derived from — one entry per cited
          // record that resolved, carrying the digest of the record itself,
          // which is what rehydrating the edge returns — rather than claiming
          // an upstream observation by the connection, which is neither what
          // this record is nor what it was written from. A citation that did
          // not resolve contributes no entry: its refusal is recorded in the
          // decision's issues instead.
          provenance: lifecycleMeasurementEvidenceProvenance(
            state.resolvedSources,
            planRevision.revision,
          ),
          source: LIFECYCLE_MEASUREMENT_EVIDENCE_SOURCE,
          observedAt: request.snapshot.observedAt,
          content,
          contentSha256: canonicalSha256(content),
          confidence: 1,
          sensitivity: "internal",
          artifactId: null,
          expiresAt: null,
        }),
      };
    },
  });

  return {
    result: {
      evidenceId: stored.record.evidenceId,
      decision: stored.record.decision,
      // A row this call did not write is a result that already committed,
      // whether it was there before the call began or a concurrent writer
      // committed it first. Both answer with the committed verdict and report
      // it as a replay, which is what the audit and progress events beside this
      // result already distinguish.
      replayed: !stored.admitted,
    },
    admitted: stored.admitted ? stored.record : null,
  };
}

/**
 * A replay may only answer the request that committed. Different content under
 * the same idempotency key is a contradiction, never a second admission.
 */
function replayCommittedResult(
  existing: Evidence,
  requestDigest: string,
  evidenceId: string,
): LifecycleMeasurementResult {
  const existingContent = LifecycleMeasurementEvidenceContentSchema.parse(
    existing.content,
  );
  if (canonicalSha256(existingContent.snapshot) !== requestDigest) {
    throw new EvidenceIdempotencyConflictError(
      `Lifecycle measurement result ${evidenceId} already exists with different content`,
    );
  }
  return {
    evidenceId: existing.id,
    decision: existingContent.decision,
    replayed: true,
  };
}

/**
 * The measurement catalog a plan resolves against is the journey revision's
 * declared measurement, so the evaluator sees the current revision rather than
 * whatever metric key a plan asserts, and the population a plan claims is bound
 * to the audience selection the delivery port recorded for that revision.
 */
function journeyMeasurementState(
  revision: LifecycleJourneyRevision | null,
): LifecycleMeasurementJourneyState | null {
  if (!revision) return null;
  return {
    revision: revision.revision,
    metricKey: revision.journey.measurement.metricKey,
    guardrailKeys: revision.journey.measurement.guardrailKeys,
    attributionWindowHours: revision.journey.measurement.attributionWindowHours,
    selectionPolicySha256: revision.selectionPolicySha256,
  };
}

/**
 * The provenance of a measurement evidence record derived from the citations it
 * graded: one `evidence` edge per cited record that resolved, named by the
 * record's own id and carrying that record's own digest. A citation repeated
 * across the snapshot is one source, not two, and the nested provider
 * observations the record attests stay inside it — an edge names the record
 * rehydrating it returns.
 */
function lifecycleMeasurementEvidenceProvenance(
  resolvedSources: readonly LifecycleMeasurementSourceState[],
  planRevision: number,
): Evidence["provenance"] {
  const byId = new Map(resolvedSources.map((source) => [source.id, source]));
  return [...byId.values()].map((source) => ({
    kind: "evidence" as const,
    source: source.id,
    observedAt: source.observedAt,
    contentSha256: source.contentSha256,
    revision: String(planRevision),
  }));
}
