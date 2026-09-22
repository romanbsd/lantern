import {
  createLifecycleMeasurementResultsClient,
  assertLifecycleMeasurementAnswerMatchesRequest,
  LifecycleMeasurementResultsCredentialError,
  LifecycleMeasurementResultsError,
  type LifecycleMeasurementResultsPort,
  type LifecycleMeasurementResultsRequest,
} from "@lantern/adapters";
import type {
  Evidence,
  IntegrationConnection,
  JsonValue,
} from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  LifecycleMeasurementCollectionInputSchema,
  LifecycleMeasurementExperimentReferenceSchema,
  LifecycleMeasurementProviderExportSchema,
  LifecycleMeasurementProviderResultEnvelopeSchema,
  LifecycleMeasurementReadoutAttestationSchema,
  LifecycleMeasurementSnapshotSchema,
  LIFECYCLE_MEASUREMENT_PROVIDER_EXPORT_SOURCE,
  LIFECYCLE_MEASUREMENT_READOUT_ATTESTATION_KIND,
  LIFECYCLE_MEASUREMENT_READOUT_SOURCE,
  lifecycleMeasurementAdapterRevision,
  lifecycleMeasurementCapability,
  lifecycleMeasurementCollectionCapability,
  lifecycleMeasurementScope,
  type IdempotencyKey,
  type LifecycleMeasurementProviderAggregate,
  type LifecycleMeasurementProviderConfiguration,
  type LifecycleMeasurementProviderExport,
  type LifecycleMeasurementProviderResultEnvelope,
  type LifecycleMeasurementSnapshot,
} from "@lantern/contracts";
import {
  canonicalSha256,
  lifecycleMeasurementExperimentSha256,
  lifecycleMeasurementLookWindow,
  lifecycleMeasurementProviderResponseSha256,
  lifecycleMeasurementReadoutDigest,
  type LifecycleMeasurementReadout,
} from "@lantern/core";
import {
  ingestLifecycleMeasurementResult,
  loadPlanRevisionWithSql,
  PostgresIntegrationConnectionStore,
  PostgresLifecycleMeasurementStore,
  type DatabaseClient,
  type LifecycleMeasurementIngestOutcome,
  type LifecycleMeasurementPlanRevision,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

export type LifecycleMeasurementPlanReader = {
  getPlanRevision(
    applicationId: string,
    planKey: string,
    revision: number,
  ): Promise<LifecycleMeasurementPlanRevision | null>;
};

export type LifecycleMeasurementCollectionDependencies = {
  connections: Pick<PostgresIntegrationConnectionStore, "get">;
  plans: LifecycleMeasurementPlanReader;
  /**
   * The pinned reader for one connection, or `null` when the credential the
   * connection names cannot be resolved. Built per connection because the
   * credential belongs to it.
   */
  measurementResults: (
    connection: IntegrationConnection,
  ) => LifecycleMeasurementResultsPort | null;
  /**
   * The one admission path, injected so this handler never reimplements
   * evaluation or persistence: it produces the records a verdict is derived
   * from, hands them to the admission, and nothing else. The records are not
   * written here, because a citation and the verdict that resolves it are one
   * write.
   */
  ingest: (input: {
    applicationId: string;
    idempotencyKey: IdempotencyKey;
    snapshot: LifecycleMeasurementSnapshot;
    sourceRecords: readonly Evidence[];
    traceId: string;
    causationId: string;
    correlationId: string | null;
    actor: { kind: Evidence["createdBy"]["kind"]; id: string };
  }) => Promise<LifecycleMeasurementIngestOutcome>;
};

/**
 * Reads one measurement period of one provider-side experiment through a
 * capability-scoped connection and submits the normalized result.
 *
 * This is the production path that mints the records a verdict rests on: the
 * provider's response, retained as evidence and digested here, and the
 * attestation binding the readout's own digest to the connection, provider,
 * adapter revision, and export. Both are cited by the snapshot, and the
 * evaluator independently refuses a readout its cited records do not vouch for
 * — so this handler cannot decide a verdict, only produce the evidence one is
 * derived from.
 *
 * Every identity the readout declares comes from the committed plan revision: a
 * run supplies which plan revision and which precommitted look to read, and
 * nothing else. A run that named the windows, the population, or the metric
 * would be restating the prediction its own result is graded against, and one
 * that named the identity fields would let a readout be graded under another
 * experiment's plan.
 */
export function createLifecycleMeasurementCollectionHandler(
  dependencies: LifecycleMeasurementCollectionDependencies,
): AgentCapabilityHandler {
  return async ({ run, progress, isCancellationRequested }) => {
    const input = LifecycleMeasurementCollectionInputSchema.parse(run.input);
    const connection = await dependencies.connections.get(
      run.applicationId,
      input.connectionId,
    );
    assertUsableConnection(connection, run.applicationId);
    // The connection's identity is what the provider is asked about and what is
    // retained with the export, so it has to be an experiment reference before
    // anything is read: a connection carrying an address, a telephone number, or
    // an account number has no experiment to read, and dispatching first would
    // send that value to the provider and store it in evidence and logs.
    const experiment = LifecycleMeasurementExperimentReferenceSchema.safeParse(
      connection.accountIdentity,
    );
    if (!experiment.success) {
      throw new NonRetryableAgentError(
        `Lifecycle measurement connection ${connection.id} does not carry an experiment reference, so there is no experiment to read`,
        { cause: experiment.error },
      );
    }
    const planRevision = await dependencies.plans.getPlanRevision(
      run.applicationId,
      input.planKey,
      input.planRevision,
    );
    if (!planRevision) {
      throw new NonRetryableAgentError(
        `Lifecycle measurement plan ${input.planKey} revision ${String(input.planRevision)} is not committed for this application`,
      );
    }
    if (planRevision.connectionId !== connection.id) {
      throw new NonRetryableAgentError(
        "Lifecycle measurement plan revision is owned by another integration connection",
      );
    }
    const window = lifecycleMeasurementLookWindow(
      planRevision.plan,
      input.lookIndex,
    );
    if (!window) {
      throw new NonRetryableAgentError(
        `Plan revision ${String(input.planRevision)} precommits no look ${String(input.lookIndex)}`,
      );
    }
    const port = dependencies.measurementResults(connection);
    if (!port) {
      throw new NonRetryableAgentError(
        "Lifecycle measurement connection has no usable provider credential",
      );
    }
    // The plan precommitted an experiment when it was recorded, and an
    // integration connection's identity can be updated in place, so which
    // experiment this read is about is decided here rather than at plan time.
    // Reading the identity the connection happens to carry now would measure
    // the plan's prediction against an experiment it never predicted about, and
    // nothing afterwards could tell the two sets of numbers apart.
    const experimentSha256 = lifecycleMeasurementExperimentSha256(
      experiment.data,
    );
    if (experimentSha256 !== planRevision.plan.experimentSha256) {
      throw new NonRetryableAgentError(
        `Lifecycle measurement connection ${connection.id} no longer names the experiment plan ${planRevision.planKey} revision ${String(planRevision.revision)} precommitted; a new plan revision is required`,
      );
    }
    // The configuration the read is for is the plan revision's, and it is sent
    // so the answer can state what it computed for: the reader refuses an
    // answer about another metric, population, unit, or assignment method
    // rather than letting the plan's identity be written over numbers computed
    // for something else. The assignment the arms were drawn from is not sent —
    // an identity this call hands over is one the answer can only echo — so it
    // is held to the plan below, from the answer's own statement.
    const request: LifecycleMeasurementResultsRequest = {
      experiment: experiment.data,
      planKey: planRevision.planKey,
      planRevision: planRevision.revision,
      planRevisionSha256: planRevision.planSha256,
      primaryMetricKey: planRevision.plan.primaryMetric.metricKey,
      guardrailMetricKeys: planRevision.plan.guardrails.map(
        (guardrail) => guardrail.metricKey,
      ),
      confidenceLevel: planRevision.plan.minimumConfidenceLevel,
      eligiblePopulationSha256: planRevision.plan.eligiblePopulationSha256,
      assignedUnit: planRevision.plan.assignedUnit,
      assignmentMethod: planRevision.plan.assignmentMethod,
      allocation: planRevision.plan.allocation,
      exposureWindowStart: window.exposureWindowStart,
      exposureWindowEnd: window.exposureWindowEnd,
      conversionWindowEnd: window.conversionWindowEnd,
    };
    await progress({
      stage: "provider_collection_started",
      provider: connection.provider,
      connectionId: connection.id,
      planKey: planRevision.planKey,
      planRevision: planRevision.revision,
      lookIndex: input.lookIndex,
      periodStart: window.exposureWindowStart,
    });
    const read = await readAggregate(port, request, {
      isCancellationRequested,
    });
    if (read.kind === "cancelled") {
      // The run was cancelled while the read was in flight, so nothing was read
      // and nothing is ingested: no evidence for a readout nobody took, and no
      // verdict for an experiment nobody measured. Reported as this run's
      // output rather than as a failure, because the run is already cancelled —
      // the store refuses to fail it, and the runtime retains the output a
      // cancelled run produced rather than treating the cancellation as an
      // execution error.
      return {
        cancelled: true,
        provider: connection.provider,
        connectionId: connection.id,
        planKey: planRevision.planKey,
        planRevision: planRevision.revision,
        lookIndex: input.lookIndex,
        periodStart: window.exposureWindowStart,
        conversionWindowEnd: window.conversionWindowEnd,
      };
    }
    const adapterRevision = lifecycleMeasurementAdapterRevision(
      connection.provider,
    );
    // The arms are counts of one assignment, and the plan precommitted which:
    // the answer states the configuration the provider aggregated under, and it
    // is the answer that has to agree with the plan. Nothing in the read said
    // which assignment to state, so a provider that randomized another one
    // cannot return the plan's identity without stating a configuration of its
    // own that does not say so, and a report that does not agree is refused
    // here rather than filed and graded as the plan's measurement.
    const answeredAssignment =
      read.payload.configuration.assignmentConfigurationSha256;
    if (
      answeredAssignment !== planRevision.plan.assignmentConfigurationSha256
    ) {
      throw new NonRetryableAgentError(
        `Lifecycle measurement answer states another assignment than plan ${planRevision.planKey} revision ${String(planRevision.revision)} precommitted`,
      );
    }
    // The provider's answer as it is retained: the reference it echoed is
    // projected to a digest, so no recipient-shaped provider string reaches
    // evidence, and the aggregate is the one the envelope carries rather than a
    // second value read from somewhere else. The digest is taken from the
    // answer's own statement of the experiment, not from the one this call
    // asked for, so a record cannot be written that names the requested
    // experiment while carrying another one's numbers: the answer has already
    // been held to the request, and what is retained is what it said.
    const answeredExperimentSha256 = lifecycleMeasurementExperimentSha256(
      read.payload.experiment,
    );
    // What the provider observed is the answer it gave, not the record this
    // handler writes: the record is this repository's projection of the answer,
    // so its own digest is one the provider neither emitted nor saw. The
    // digest is taken over the validated answer rather than over the bytes the
    // reader received, so a reader that re-encoded the same answer yields the
    // same observation and any pinned reader produces the same record.
    const providerResponseSha256 = lifecycleMeasurementProviderResponseSha256(
      read.payload,
    );
    const retainedExport = LifecycleMeasurementProviderExportSchema.parse({
      experimentSha256: answeredExperimentSha256,
      providerResponseSha256,
      configuration: read.payload.configuration,
      periodStart: read.payload.periodStart,
      periodEnd: read.payload.periodEnd,
      conversionWindowEnd: read.payload.conversionWindowEnd,
      aggregate: read.payload.aggregate,
    });
    const sourceSha256 = canonicalSha256(retainedExport);
    const exportEvidence = exportEvidenceRecord({
      run,
      connection,
      adapterRevision,
      payload: retainedExport,
      sourceSha256,
      providerResponseSha256,
    });
    const readout = buildReadout({
      planRevision,
      connection,
      adapterRevision,
      aggregate: retainedExport.aggregate,
      configuration: retainedExport.configuration,
      sourceSha256: exportEvidence.contentSha256,
      exposureWindowStart: retainedExport.periodStart,
      exposureWindowEnd: retainedExport.periodEnd,
      conversionWindowEnd: retainedExport.conversionWindowEnd,
    });
    const attestation = attestationRecord({
      run,
      connection,
      adapterRevision,
      readout,
      exportRecord: exportEvidence,
    });
    const snapshot = LifecycleMeasurementSnapshotSchema.parse({
      ...readout,
      resultSha256: lifecycleMeasurementReadoutDigest(readout),
      sourceEvidenceIds: [exportEvidence.id, attestation.id],
    });
    const ingest = await dependencies.ingest({
      // The company is not passed: the admission derives it from the
      // application inside its own transaction and refuses the read if the
      // application does not exist there, so the scope a result is written
      // under is the stored one rather than one this run asserted.
      applicationId: run.applicationId,
      // One key per logical read: derived from the run and the look it read, so
      // an ambiguous retry of the same run re-submits the same payload and
      // replays rather than admitting a second result.
      idempotencyKey: collectionIdempotencyKey(run.id, {
        planKey: planRevision.planKey,
        planRevision: planRevision.revision,
        lookIndex: input.lookIndex,
      }),
      snapshot,
      // Handed to the admission rather than recorded here: the citations and
      // the verdict that resolves them are one write, so a failure to admit
      // leaves no evidence behind that no snapshot cites.
      sourceRecords: [exportEvidence, attestation],
      traceId: run.traceId,
      causationId: run.id,
      correlationId: run.correlationId,
      actor: { kind: "agent", id: run.id },
    });
    const outcome = {
      provider: connection.provider,
      connectionId: connection.id,
      planKey: planRevision.planKey,
      planRevision: planRevision.revision,
      lookIndex: input.lookIndex,
      periodStart: window.exposureWindowStart,
      conversionWindowEnd: window.conversionWindowEnd,
      evidenceId: ingest.result.evidenceId,
      decision: ingest.result.decision.decision,
      admissible: ingest.result.decision.admissible,
      issueCodes: ingest.result.decision.issues.map((entry) => entry.code),
      exportEvidenceId: exportEvidence.id,
      attestationEvidenceId: attestation.id,
    };
    await progress({
      stage: ingest.admitted
        ? "measurement_result_admitted"
        : "measurement_result_replayed",
      ...outcome,
    });
    return outcome;
  };
}

export function registerLifecycleMeasurementCollectionCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
  logger: LanternLogger,
): void {
  const connections = new PostgresIntegrationConnectionStore(database.sql);
  const measurements = new PostgresLifecycleMeasurementStore(database.sql);
  runtime.register(
    lifecycleMeasurementCollectionCapability,
    createLifecycleMeasurementCollectionHandler({
      connections,
      plans: {
        getPlanRevision: (applicationId, planKey, revision) =>
          loadPlanRevisionWithSql(
            database.sql,
            applicationId,
            planKey,
            revision,
          ),
      },
      measurementResults: (connection) => {
        if (!connection.secretRef) {
          logger.warn(
            {
              eventType: "lifecycle_measurement.credential_unavailable",
              applicationId: connection.applicationId ?? undefined,
              connectionId: connection.id,
              provider: connection.provider,
              reason: "missing_secret_ref",
            },
            "Lifecycle measurement results client unavailable",
          );
          return null;
        }
        let raw: string;
        try {
          raw = resolveSecret(environment, {
            name: connection.secretRef,
          }).reveal();
        } catch (error) {
          if (error instanceof SecretResolutionError) {
            logger.warn(
              {
                eventType: "lifecycle_measurement.credential_unavailable",
                applicationId: connection.applicationId ?? undefined,
                connectionId: connection.id,
                provider: connection.provider,
                reason: "secret_unresolvable",
              },
              "Lifecycle measurement results client unavailable",
            );
            return null;
          }
          throw error;
        }
        try {
          return createLifecycleMeasurementResultsClient({
            provider: connection.provider,
            credentialRaw: raw,
            timeoutMs,
            fetchImplementation: fetch,
            logger: logger.child({
              component: `${connection.provider}-measurement-results`,
            }),
          });
        } catch (error) {
          if (error instanceof LifecycleMeasurementResultsCredentialError) {
            logger.warn(
              {
                eventType: "lifecycle_measurement.credential_unavailable",
                applicationId: connection.applicationId ?? undefined,
                connectionId: connection.id,
                provider: connection.provider,
                reason: "credential_invalid",
              },
              "Lifecycle measurement results client unavailable",
            );
            return null;
          }
          throw error;
        }
      },
      ingest: (input) =>
        ingestLifecycleMeasurementResult(
          { measurements },
          {
            applicationId: input.applicationId,
            request: {
              idempotencyKey: input.idempotencyKey,
              snapshot: input.snapshot,
              traceId: input.traceId,
              causationId: input.causationId,
              correlationId: input.correlationId,
            },
            actor: input.actor,
            sourceRecords: input.sourceRecords,
          },
        ),
    }),
  );
}

function assertUsableConnection(
  connection: IntegrationConnection | null,
  applicationId: string,
): asserts connection is IntegrationConnection {
  if (!connection) {
    throw new NonRetryableAgentError(
      "Lifecycle measurement connection was not found",
    );
  }
  if (
    connection.scope !== "application" ||
    connection.applicationId !== applicationId
  ) {
    throw new NonRetryableAgentError(
      "Lifecycle measurement connections must belong to the selected application",
    );
  }
  if (!connection.enabled) {
    throw new NonRetryableAgentError(
      "Lifecycle measurement connection is disabled",
    );
  }
  if (!connection.capabilities.includes(lifecycleMeasurementCapability)) {
    throw new NonRetryableAgentError(
      "Lifecycle measurement connection does not grant result ingestion",
    );
  }
  if (!connection.grantedScopes.includes(lifecycleMeasurementScope)) {
    throw new NonRetryableAgentError(
      "Lifecycle measurement connection does not grant the measurement write scope",
    );
  }
  // Connection health is deliberately not gated here: whether a result read
  // through a degraded connection may decide anything is the evaluator's
  // verdict, and refusing the read instead would hide the measurement rather
  // than grade it.
  // Which normalizer read an export is a property of the adapter, so a
  // connection has to be pinned to the revision its provider's results are
  // graded under. Reading through a connection pinned elsewhere would call the
  // provider and only then produce a readout the evaluator refuses.
  if (
    connection.manifestRevision !==
    lifecycleMeasurementAdapterRevision(connection.provider)
  ) {
    throw new NonRetryableAgentError(
      "Lifecycle measurement connection is not pinned to the adapter revision its results are graded under",
    );
  }
}

/**
 * How often a read in flight checks whether the run was cancelled. The provider
 * read has its own deadline; this only bounds how long a cancelled run waits
 * for an answer it no longer wants.
 */
const LIFECYCLE_MEASUREMENT_CANCELLATION_POLL_MS = 250;

/**
 * How long a cancellation predicate may take to answer. The predicate reads
 * state this process does not own, and an answer that never arrives would
 * otherwise hold the run: the pre-dispatch check would leave the read
 * undispatched forever, and the watcher would outlive the read it watches. A
 * predicate is expected to answer in well under this; the deadline only bounds
 * what happens when it does not.
 */
const LIFECYCLE_MEASUREMENT_CANCELLATION_ANSWER_TIMEOUT_MS = 5_000;

/** Resolves after the given delay without keeping the process alive. */
function afterDelay(milliseconds: number): Promise<null> {
  return new Promise<null>((resolve) => {
    const timer = setTimeout(() => resolve(null), milliseconds);
    timer.unref();
  });
}

/**
 * The cancellation predicate, with an answer that was refused, absent, or later
 * than the deadline read as "not cancelled": a state that could not be read is
 * not evidence of a cancellation, and inventing one would stop a run that was
 * never cancelled. A refusal is settled here rather than left to the caller's
 * race, so a predicate that rejects after the deadline does not surface as an
 * unhandled rejection.
 */
async function cancellationRequested(cancellation: {
  isCancellationRequested: () => Promise<boolean>;
}): Promise<boolean> {
  const answer = await Promise.race([
    cancellation.isCancellationRequested().then(
      (requested) => requested,
      () => false,
    ),
    afterDelay(LIFECYCLE_MEASUREMENT_CANCELLATION_ANSWER_TIMEOUT_MS),
  ]);
  return answer === true;
}

/**
 * Waits, waking early when the signal it is watching aborts. The abort listener
 * is removed whichever way the wait ends: one left behind per poll would keep
 * growing the signal's listener set for as long as the read runs.
 */
async function waitForPoll(
  milliseconds: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    timer.unref();
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * What one provider read answered: the graded envelope it produced, or the
 * cancellation that stopped it from producing one. A read this handler aborted
 * because the run was cancelled is not a provider refusal, so it is reported as
 * the cancellation it is rather than raised as a failure: the run store refuses
 * to fail a run that is already cancelled, and a verdict about an experiment
 * nobody measured is not something to record either.
 */
type AggregateReadOutcome =
  | {
      readonly kind: "read";
      readonly payload: LifecycleMeasurementProviderResultEnvelope;
    }
  | { readonly kind: "cancelled" };

/**
 * A non-retryable provider refusal ends the run: retrying a credential the
 * provider rejected, an experiment it does not have, or a response that is not
 * an aggregate cannot change the answer. Everything else propagates as
 * retryable, because it says nothing about the experiment.
 */
async function readAggregate(
  port: LifecycleMeasurementResultsPort,
  request: LifecycleMeasurementResultsRequest,
  cancellation: { isCancellationRequested: () => Promise<boolean> },
): Promise<AggregateReadOutcome> {
  const controller = new AbortController();
  // Cancellation reaches the read in both of the states it can arrive in: the
  // check here covers a run that was already cancelled when the read was
  // dispatched, so a read it does not want is never asked for, and the watcher
  // below covers a run cancelled while the provider is still answering, so it
  // does not wait out the adapter's own deadline either. Only the read decides
  // what the run reports: a poll the predicate cannot answer leaves that poll to
  // the next one, each call is bounded by its own deadline so no answer can hold
  // the run, and every poll going unanswered leaves the read to its own
  // deadline, because nothing can be concluded from a cancellation state that
  // could not be read.
  if (await cancellationRequested(cancellation)) controller.abort();
  const pending = port.read({ request, signal: controller.signal });
  // Racing the read rather than watching a flag it would have to clear: the
  // watcher stops on whichever comes first, the read settling or a poll, so
  // there is no lifetime to keep in step between two pieces of code.
  const settled = pending.then(
    () => undefined,
    () => undefined,
  );
  const watcher = (async () => {
    for (;;) {
      const wake = await Promise.race([
        settled.then(() => "settled" as const),
        waitForPoll(
          LIFECYCLE_MEASUREMENT_CANCELLATION_POLL_MS,
          controller.signal,
        ).then(() => "poll" as const),
      ]);
      if (wake === "settled" || controller.signal.aborted) return;
      // The answer is raced against the read too: a predicate that answers only
      // after the read has settled has nothing left to cancel, and waiting for
      // it would keep the watcher alive past the lifetime it watches.
      const requested = await Promise.race([
        cancellationRequested(cancellation),
        settled.then(() => false),
      ]);
      if (requested) controller.abort();
    }
  })();
  // The watcher resolves on every path and reports nothing, so nothing is owed
  // to it: the read's own outcome is what this call answers with.
  void watcher;
  let read: Awaited<ReturnType<LifecycleMeasurementResultsPort["read"]>>;
  try {
    read = await pending;
  } catch (error) {
    // A read this call ended for a cancellation is the cancellation, whatever
    // the adapter's own error says. The signal is the record of who ended the
    // read — this call is the only thing that aborts it — and the error cannot
    // be: an adapter reports a cancelled read, a timed-out one, and an
    // unreadable one through the same type. The run no longer wants an answer,
    // and the store it would be reported to refuses to fail a run it already
    // holds as cancelled.
    if (controller.signal.aborted) return { kind: "cancelled" };
    if (error instanceof LifecycleMeasurementResultsError && !error.retryable) {
      throw new NonRetryableAgentError(error.message, { cause: error });
    }
    throw error;
  }
  let payload: LifecycleMeasurementProviderResultEnvelope;
  try {
    // A reader that is not this one is not trusted with what becomes the
    // retained export: the envelope is re-graded here, the aggregate is taken
    // from it rather than from a second field a reader could disagree with
    // itself about, and the answer is held to the read it answers rather than
    // only to its own shape. The port is a seam a caller supplies, so a reader
    // that skipped the comparison could otherwise hand back an answer about
    // another measurement and have this handler file it under the plan's
    // identity; the same comparison the pinned reader makes is made here, from
    // the one implementation, so neither is the only thing standing behind it.
    payload = LifecycleMeasurementProviderResultEnvelopeSchema.parse(
      read.payload,
    );
    assertLifecycleMeasurementAnswerMatchesRequest(request, payload);
  } catch (error) {
    // A reader that handed back something other than a normalized aggregate, or
    // an answer about another measurement, will not hand back a better one on a
    // second attempt, so the run stops here instead of re-asking the provider
    // for the same wrong answer. The refusal's own account of what disagreed is
    // kept: which field moved is what tells a reader's mistake from a
    // provider's.
    if (error instanceof LifecycleMeasurementResultsError) {
      throw new NonRetryableAgentError(error.message, { cause: error });
    }
    throw new NonRetryableAgentError(
      "Lifecycle measurement provider response is not a normalized aggregate",
      { cause: error },
    );
  }
  return { kind: "read", payload };
}

/**
 * The provider's answer as the reader graded it and this handler projected it,
 * retained as evidence so the digest a readout cites can be recomputed from
 * durable state rather than trusted. What is retained is neither the provider's
 * own bytes nor its envelope: an unvalidated body is a free-form provider
 * string, and the envelope carries the experiment reference the read was made
 * for, so retaining it would put whatever the connection was configured with
 * into evidence. The experiment is retained as a digest instead, and the record
 * declares the digest of the answer it was projected from, which its provider
 * observation attests: the evaluator requires the export to be vouched for by
 * the connection's provider on that digest, and refuses a record whose
 * provenance names the record's own content, which the provider never observed.
 *
 * The id is a function of the record rather than of the run that read it — the
 * application, the provider that produced the export, the adapter revision that
 * normalized it, the provider snapshot identity, and the retained payload's
 * digest — because the citations a snapshot names are part of the snapshot's
 * own digest. Two runs reading the identical provider answer have to produce
 * the same record, so that admitting the second one replays the first; an id
 * that moved with the run would make the same provider answer look like
 * different content and be refused as a contradiction.
 *
 * The provider and the adapter revision are part of that identity because the
 * provenance the record carries is not: evidence with the same id and content
 * is kept as the row that already exists, so two providers whose exports
 * normalize to the same payload under the same snapshot identity would share
 * one record, and the second provider's result would cite an observation
 * attributed to the first and be graded inconclusive. The revision is a
 * property of the normalizer, so a re-run under a newer one has to retain its
 * own record rather than inherit provenance naming the older one. The catalogue
 * pins one revision per provider, so a change of revision arrives as a change
 * of provider and the provider is what a test can move; naming the revision
 * keeps the identity right for a catalogue that ever pins a second one.
 */
function exportEvidenceRecord(input: {
  run: EvidenceRunContext;
  connection: IntegrationConnection;
  adapterRevision: string;
  payload: LifecycleMeasurementProviderExport;
  sourceSha256: string;
  /**
   * Digest of the provider answer the payload was projected from, which is what
   * the provenance entry attests. The record's own content digest names the
   * projection, and the provider never observed it.
   */
  providerResponseSha256: string;
}): Evidence {
  return parseCompanyDefinition<Evidence>("Evidence", {
    id: deterministicUuid(
      `${input.run.applicationId}:lifecycle-measurement-export:${input.connection.provider}:${input.adapterRevision}:${input.payload.aggregate.providerSnapshotId}:${input.sourceSha256}`,
    ),
    type: "evidence",
    schemaVersion: "1.0.0",
    companyId: input.run.companyId,
    applicationId: input.run.applicationId,
    createdAt: input.payload.aggregate.observedAt,
    createdBy: { kind: "service", id: "lifecycle-measurement-reader" },
    traceId: input.run.traceId,
    causationId: input.run.id,
    correlationId: input.run.correlationId,
    provenance: [
      {
        kind: "upstream" as const,
        source: input.connection.provider,
        observedAt: input.payload.aggregate.observedAt,
        contentSha256: input.providerResponseSha256,
        revision: input.adapterRevision,
      },
    ],
    source: LIFECYCLE_MEASUREMENT_PROVIDER_EXPORT_SOURCE,
    observedAt: input.payload.aggregate.observedAt,
    content: input.payload as JsonValue,
    contentSha256: input.sourceSha256,
    confidence: 1,
    sensitivity: "internal",
    artifactId: null,
    expiresAt: null,
  });
}

/**
 * The attestation binds the readout's digest to the connection, provider,
 * adapter revision, and export it was normalized from. It is authored by a
 * service — an operator-authored record cannot attest a readout at all — and
 * vouched for in its own provenance by the export record it names, so the
 * numbers rest on a record the provider attests rather than on the reader's
 * declaration about its own output. Claiming an observation by the provider
 * here would say the provider vouched for a readout digest it never saw; what
 * the provider vouched for is the export, and the chain runs through it.
 *
 * Its instant is the readout's own: an attestation drawn later would be a
 * statement about a result that already existed, which says nothing about
 * whether the provider produced it, and the evaluator refuses one that is not
 * at or after the conversion window it reports on and the calculation it names.
 *
 * The id is the application plus the digest of the content, not the run: the
 * attestation is cited by the snapshot, so its id is part of the snapshot's
 * digest, and a run-scoped id would make a second run's read of the identical
 * provider answer a contradiction rather than a replay.
 */
function attestationRecord(input: {
  run: EvidenceRunContext;
  connection: IntegrationConnection;
  adapterRevision: string;
  readout: LifecycleMeasurementReadout;
  /**
   * The retained export the readout was normalized from, as the record the
   * admission will write: the edge has to name the id and digest that record
   * resolves to, not a digest of the payload computed a second time.
   */
  exportRecord: Evidence;
}): Evidence {
  const content = LifecycleMeasurementReadoutAttestationSchema.parse({
    kind: LIFECYCLE_MEASUREMENT_READOUT_ATTESTATION_KIND,
    provider: input.readout.provider,
    connectionId: input.connection.id,
    adapterRevision: input.adapterRevision,
    sourceSha256: input.readout.sourceSha256,
    resultSha256: lifecycleMeasurementReadoutDigest(input.readout),
  });
  const contentSha256 = canonicalSha256(content);
  return parseCompanyDefinition<Evidence>("Evidence", {
    id: deterministicUuid(
      `${input.run.applicationId}:lifecycle-measurement-attestation:${contentSha256}`,
    ),
    type: "evidence",
    schemaVersion: "1.0.0",
    companyId: input.run.companyId,
    applicationId: input.run.applicationId,
    createdAt: input.readout.observedAt,
    createdBy: { kind: "service", id: "lifecycle-measurement-reader" },
    traceId: input.run.traceId,
    causationId: input.run.id,
    correlationId: input.run.correlationId,
    provenance: [
      {
        kind: "evidence" as const,
        source: input.exportRecord.id,
        observedAt: input.exportRecord.observedAt,
        contentSha256: input.exportRecord.contentSha256,
        revision: String(input.readout.planRevision),
      },
    ],
    source: LIFECYCLE_MEASUREMENT_READOUT_SOURCE,
    observedAt: input.readout.observedAt,
    content,
    contentSha256,
    confidence: 1,
    sensitivity: "internal",
    artifactId: null,
    expiresAt: null,
  });
}

type EvidenceRunContext = {
  id: string;
  companyId: string;
  applicationId: string;
  traceId: string;
  correlationId: string | null;
};

/**
 * The readout a snapshot declares, minus its digest and the citations that
 * vouch for it. The measured half comes from the provider, and so does the
 * configuration it was computed for: what the readout declares is what the
 * answer stated, and the reader refused any answer that stated a configuration
 * other than the plan revision's, so the evaluator's comparison of this readout
 * against the plan is a check between two sources rather than a plan compared
 * with itself. The journey identity is the exception and is the plan's, because
 * the read asks about an experiment under a plan revision rather than about a
 * journey: the revision the answer identified is what holds it.
 */
function buildReadout(input: {
  planRevision: LifecycleMeasurementPlanRevision;
  connection: IntegrationConnection;
  adapterRevision: string;
  aggregate: LifecycleMeasurementProviderAggregate;
  configuration: LifecycleMeasurementProviderConfiguration;
  sourceSha256: string;
  exposureWindowStart: string;
  exposureWindowEnd: string;
  conversionWindowEnd: string;
}): LifecycleMeasurementReadout {
  const plan = input.planRevision.plan;
  return {
    provider: input.connection.provider,
    adapterRevision: input.adapterRevision,
    providerSnapshotId: input.aggregate.providerSnapshotId,
    sourceSha256: input.sourceSha256,
    observedAt: input.aggregate.observedAt,
    status: input.aggregate.status,
    planKey: input.configuration.planKey,
    planRevision: input.configuration.planRevision,
    journeyKey: plan.journeyKey,
    journeyRevision: plan.journeyRevision,
    assignmentMethod: input.configuration.assignmentMethod,
    exposureWindowStart: input.exposureWindowStart,
    exposureWindowEnd: input.exposureWindowEnd,
    conversionWindowEnd: input.conversionWindowEnd,
    primaryMetricKey: input.configuration.primaryMetricKey,
    eligiblePopulationSha256: input.configuration.eligiblePopulationSha256,
    assignedUnit: input.configuration.assignedUnit,
    arms: input.aggregate.arms,
    result: input.aggregate.result,
  };
}

function collectionIdempotencyKey(
  runId: string,
  input: { planKey: string; planRevision: number; lookIndex: number },
): IdempotencyKey {
  return `lifecycle.measurement.collect.${canonicalSha256({
    capability: lifecycleMeasurementCollectionCapability,
    runId,
    planKey: input.planKey,
    planRevision: input.planRevision,
    lookIndex: input.lookIndex,
  })}` as IdempotencyKey;
}
