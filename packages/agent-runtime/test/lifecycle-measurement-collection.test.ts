import { describe, expect, it, vi } from "vitest";
import type { IntegrationConnection, Run } from "@lantern/company-model";
import {
  IntegrationConnectionIdSchema,
  LIFECYCLE_MEASUREMENT_PROVIDER_EXPORT_SOURCE,
  LIFECYCLE_MEASUREMENT_READOUT_SOURCE,
  LifecycleMeasurementReadoutAttestationSchema,
  LIFECYCLE_MEASUREMENT_READOUT_ATTESTATION_KIND,
  lifecycleMeasurementAdapterRevision,
  lifecycleMeasurementCapability,
  lifecycleMeasurementCollectionCapability,
  lifecycleMeasurementScope,
  type LifecycleMeasurementDecision,
  type LifecycleMeasurementPlanDraft,
  type LifecycleMeasurementProviderAggregate,
  type LifecycleMeasurementProviderConfiguration,
  type LifecycleMeasurementProviderResultEnvelope,
  type LifecycleMeasurementSnapshot,
} from "@lantern/contracts";
import {
  canonicalSha256,
  lifecycleMeasurementExperimentSha256,
  lifecycleMeasurementLookWindow,
  lifecycleMeasurementProviderResponseSha256,
  lifecycleMeasurementReadoutSha256,
} from "@lantern/core";
import {
  LifecycleMeasurementResultsError,
  type LifecycleMeasurementResultsPort,
  type LifecycleMeasurementResultsRequest,
} from "@lantern/adapters";
import type {
  LifecycleMeasurementIngestOutcome,
  LifecycleMeasurementPlanRevision,
  LifecycleMeasurementRecord,
} from "@lantern/db";
import {
  createLifecycleMeasurementCollectionHandler,
  type LifecycleMeasurementCollectionDependencies,
} from "../src/lifecycle-measurement-collection.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = IntegrationConnectionIdSchema.parse(
  "55555555-5555-4555-8555-555555555555",
);
const runId = "22222222-2222-4222-8222-222222222222";
const resultEvidenceId = "88888888-8888-4888-8888-888888888888";
const provider = "statsig";
const planKey = "onboarding-holdout";
const observedAt = "2026-09-12T04:00:00.000Z";
const experimentReference = "experiment/onboarding-holdout";

const plan: LifecycleMeasurementPlanDraft = {
  planKey,
  revision: 3,
  connectionId,
  journeyKey: "onboarding-day-1",
  journeyRevision: 2,
  eligiblePopulationSha256: "a".repeat(64),
  // The plan precommits which experiment it predicts about, as a digest of the
  // identity its connection names: a connection's identity can be updated in
  // place, so a plan that named only the connection could be measured against
  // an experiment it never predicted about.
  experimentSha256: lifecycleMeasurementExperimentSha256(experimentReference),
  assignedUnit: "account" as const,
  allocation: { treatmentPercent: 90, holdoutPercent: 10 },
  assignmentMethod: "deterministic_hash" as const,
  assignmentConfigurationSha256: "c3".repeat(32),
  firstExposureWindowStart: "2026-09-01T00:00:00.000Z",
  exposureWindowHours: 168,
  conversionWindowHours: 72,
  primaryMetric: {
    metricKey: "activation_rate",
    direction: "increase" as const,
  },
  guardrails: [],
  minimumSamplePerArm: 500,
  minimumExposureCoveragePercent: 95,
  sampleRatioTolerancePercent: 5,
  dataLatencyAllowanceHours: 48,
  minimumConfidenceLevel: 0.95,
  stopRule: {
    kind: "sequential" as const,
    analysisIntervalHours: 240,
    plannedLooks: 2,
  },
};

const planRevision: LifecycleMeasurementPlanRevision = {
  id: "66666666-6666-4666-8666-666666666666",
  applicationId,
  connectionId,
  planKey,
  revision: plan.revision,
  journeyKey: plan.journeyKey,
  journeyRevision: plan.journeyRevision,
  eligiblePopulationSha256: plan.eligiblePopulationSha256,
  plan,
  requestId: "77777777-7777-4777-8777-777777777777",
  planSha256: "b".repeat(64),
  createdBy: "operator-1",
  createdAt: "2026-09-01T00:00:00.000Z",
};

const connection: IntegrationConnection = {
  id: connectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-01T00:00:00.000Z",
  createdBy: { kind: "human" as const, id: "operator-1" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider,
  displayName: "Statsig onboarding experiment",
  capabilities: [lifecycleMeasurementCapability],
  secretRef: "STATSIG_MEASUREMENT_READ_KEY",
  grantedScopes: [lifecycleMeasurementScope],
  accountIdentity: experimentReference,
  manifestRevision: lifecycleMeasurementAdapterRevision(provider),
  enabled: true,
  health: {
    status: "healthy" as const,
    code: null,
    message: null,
    retryAt: null,
  },
  lastCheckedAt: "2026-09-11T00:00:00.000Z",
  updatedAt: "2026-09-11T00:00:00.000Z",
};

const aggregate: LifecycleMeasurementProviderAggregate = {
  providerSnapshotId: "c".repeat(64),
  observedAt,
  status: "complete" as const,
  arms: {
    treatment: {
      assigned: 900,
      exposed: 880,
      conversions: 176,
      metricValue: 0.2,
    },
    holdout: {
      assigned: 100,
      exposed: 96,
      conversions: 12,
      metricValue: 0.125,
    },
  },
  result: {
    calculationId: "d".repeat(64),
    calculationVersion: "1.2.0",
    computedAt: observedAt,
    significance: {
      method: "two_proportion_z_test" as const,
      confidenceLevel: 0.99,
      significant: true,
      pValue: 0.004,
    },
    effect: {
      absoluteEffect: 0.075,
      relativeEffectPercent: 60,
      confidenceInterval: { lower: 0.02, upper: 0.13 },
    },
    guardrails: [],
    stopRuleSatisfied: true,
  },
};

/**
 * The envelope a reader hands back: the configuration, period, and experiment
 * it was asked about, echoed, and the aggregate it read. Built from the request
 * because the look's windows and the plan's configuration are what the request
 * fixes; a case that needs the answer to state another configuration overrides
 * the field it moves, which is the shape a reader refuses. The assignment
 * identity is not a request field, so it is taken from the plan the read named:
 * the answer states the assignment the provider says it aggregated under, and
 * the handler holds that statement to the plan's own.
 */
function envelopeFor(
  request: LifecycleMeasurementResultsRequest,
  answer: {
    experiment?: string;
    configuration?: Partial<LifecycleMeasurementProviderConfiguration>;
  } = {},
): LifecycleMeasurementProviderResultEnvelope {
  return {
    experiment: answer.experiment ?? request.experiment,
    configuration: {
      planKey: request.planKey,
      planRevision: request.planRevision,
      planRevisionSha256: request.planRevisionSha256,
      primaryMetricKey: request.primaryMetricKey,
      eligiblePopulationSha256: request.eligiblePopulationSha256,
      assignedUnit: plan.assignedUnit,
      assignmentMethod: plan.assignmentMethod,
      assignmentConfigurationSha256: plan.assignmentConfigurationSha256,
      ...(answer.configuration ?? {}),
    },
    periodStart: request.exposureWindowStart,
    periodEnd: request.exposureWindowEnd,
    conversionWindowEnd: request.conversionWindowEnd,
    aggregate,
  };
}

function runFor(lookIndex: number, overrides: Partial<Run> = {}): Run {
  return {
    id: runId,
    type: "run",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-12T04:00:00.000Z",
    createdBy: { kind: "human" as const, id: "operator-1" },
    traceId: "44444444-4444-4444-8444-444444444444",
    causationId: null,
    correlationId: null,
    provenance: [],
    role: "lifecycle-measurement-collector" as const,
    capability: lifecycleMeasurementCollectionCapability,
    status: "running" as const,
    input: { connectionId, planKey, planRevision: plan.revision, lookIndex },
    parentRunId: null,
    startedAt: "2026-09-12T04:00:00.000Z",
    completedAt: null,
    output: null,
    error: null,
    ...overrides,
  };
}

const decision: LifecycleMeasurementDecision = {
  decision: "candidate_win",
  admissible: true,
  issues: [],
  allowedUses: ["experiment_decision_evidence"],
  evaluatorVersion: "1.6.0",
  treatmentExposed: 880,
  holdoutExposed: 96,
};

function admittedRecord(
  snapshot: LifecycleMeasurementSnapshot,
): LifecycleMeasurementRecord {
  return {
    id: "99999999-9999-4999-8999-999999999999",
    applicationId,
    planId: planRevision.id,
    planKey,
    planRevision: plan.revision,
    journeyKey: plan.journeyKey,
    journeyRevision: plan.journeyRevision,
    connectionId,
    provider,
    providerSnapshotId: snapshot.providerSnapshotId,
    sourceSha256: snapshot.sourceSha256,
    snapshotSha256: canonicalSha256(snapshot),
    observedAt: snapshot.observedAt,
    status: snapshot.status,
    snapshot,
    decision,
    evidenceId: resultEvidenceId,
    createdAt: "2026-09-12T04:00:01.000Z",
  };
}

type Overrides = {
  connection?: IntegrationConnection | null;
  planRevision?: LifecycleMeasurementPlanRevision | null;
  portMissing?: boolean;
  failure?: Error;
  returnedAggregate?: unknown;
  returnedPayload?: unknown;
  /**
   * What the answer states about itself, when it is not what the request asked
   * for: a case can then see what the handler does with an answer a pinned
   * reader would have refused.
   */
  answer?: {
    experiment?: string;
    configuration?: Partial<LifecycleMeasurementProviderConfiguration>;
  };
  replay?: boolean;
  hangUntilAborted?: boolean;
  /**
   * Counts the abort listeners registered on the signal the reader is handed,
   * so a poll loop that leaves one behind per iteration is visible in the test
   * rather than only in a growing listener set in production.
   */
  signalListeners?: { added: number; removed: number };
};

function setup(overrides: Overrides = {}) {
  const requests: LifecycleMeasurementResultsRequest[] = [];
  const signals: AbortSignal[] = [];
  const ingests: Parameters<
    LifecycleMeasurementCollectionDependencies["ingest"]
  >[0][] = [];
  const progress: Record<string, unknown>[] = [];
  // The answers the port handed back, so a test can digest the same envelope
  // the handler did when it asserts what the retained record attests.
  const answers: LifecycleMeasurementProviderResultEnvelope[] = [];

  const port: LifecycleMeasurementResultsPort | null = overrides.portMissing
    ? null
    : {
        // One value, not two: a reader that could hand back an aggregate beside
        // its envelope could disagree with itself, and the handler would then
        // digest one aggregate and evaluate the other.
        read: async (input) => {
          requests.push(input.request);
          signals.push(input.signal);
          if (overrides.signalListeners) {
            const counts = overrides.signalListeners;
            const signal = input.signal;
            const add = (
              signal.addEventListener as unknown as (...args: unknown[]) => void
            ).bind(signal);
            const remove = (
              signal.removeEventListener as unknown as (
                ...args: unknown[]
              ) => void
            ).bind(signal);
            Object.defineProperties(signal, {
              addEventListener: {
                configurable: true,
                value: (...args: unknown[]): void => {
                  counts.added += 1;
                  add(...args);
                },
              },
              removeEventListener: {
                configurable: true,
                value: (...args: unknown[]): void => {
                  counts.removed += 1;
                  remove(...args);
                },
              },
            });
          }
          if (overrides.failure) throw overrides.failure;
          // The pinned reader refuses a read it was handed an already-aborted
          // signal rather than asking the provider, so a port that answered
          // anyway would make a pre-dispatch cancellation look like a read that
          // produced an aggregate.
          if (input.signal.aborted) {
            throw new LifecycleMeasurementResultsError(
              "Lifecycle measurement read was cancelled before dispatch",
              "timeout",
              false,
            );
          }
          if (overrides.hangUntilAborted) {
            // A read that is still waiting on the provider when the abort
            // arrives, so the outcome depends on the abort reaching it rather
            // than on the handler declining to dispatch it.
            await new Promise<never>((_resolve, reject) => {
              const abort = (): void => {
                reject(new Error("provider read aborted in flight"));
              };
              if (input.signal.aborted) {
                abort();
                return;
              }
              input.signal.addEventListener("abort", abort, { once: true });
            });
          }
          const payload = (overrides.returnedPayload ?? {
            ...envelopeFor(input.request, overrides.answer ?? {}),
            aggregate: overrides.returnedAggregate ?? aggregate,
          }) as LifecycleMeasurementProviderResultEnvelope;
          answers.push(payload);
          return { payload };
        },
      };

  const ingest = vi.fn(
    async (
      input: Parameters<
        LifecycleMeasurementCollectionDependencies["ingest"]
      >[0],
    ): Promise<LifecycleMeasurementIngestOutcome> => {
      // The evidence store's own invariant, asserted rather than assumed: a
      // record whose digest does not cover its content is refused by the store,
      // so a handler that mints one would fail only once it reached PostgreSQL.
      for (const candidate of input.sourceRecords) {
        if (candidate.contentSha256 !== canonicalSha256(candidate.content)) {
          throw new Error(
            `evidence ${candidate.id} contentSha256 does not cover its content`,
          );
        }
      }
      ingests.push(input);
      return {
        result: {
          evidenceId: resultEvidenceId,
          decision,
          replayed: Boolean(overrides.replay),
        },
        admitted: overrides.replay ? null : admittedRecord(input.snapshot),
      };
    },
  );

  const handler = createLifecycleMeasurementCollectionHandler({
    connections: {
      get: async () =>
        overrides.connection === undefined ? connection : overrides.connection,
    },
    plans: {
      getPlanRevision: async () =>
        overrides.planRevision === undefined
          ? planRevision
          : overrides.planRevision,
    },
    measurementResults: () => port,
    ingest,
  });

  return {
    handler,
    requests,
    signals,
    ingests,
    progress,
    ingest,
    answers,
  };
}

async function invoke(
  harness: ReturnType<typeof setup>,
  run: Run = runFor(1),
  cancelled = false,
): Promise<unknown> {
  return harness.handler({
    run,
    progress: async (event) =>
      void harness.progress.push(event as Record<string, unknown>),
    isCancellationRequested: async () => cancelled,
  });
}

async function refusal(
  harness: ReturnType<typeof setup>,
  run: Run = runFor(1),
): Promise<unknown> {
  return invoke(harness, run).catch((error: unknown) => error);
}

describe("lifecycle measurement collection capability", () => {
  it("reads the plan's precommitted look and submits an attested readout", async () => {
    const harness = setup();

    const output = await invoke(harness);

    // The provider is asked for exactly the period the committed plan fixed for
    // this ordinal, under the plan revision's own identity and digest. The
    // assignment identity is deliberately absent: the read names the plan
    // revision that precommitted the assignment, and the answer states the
    // assignment it aggregated under, so the two are held to each other instead
    // of one of them being echoed off what the read handed over.
    const window = lifecycleMeasurementLookWindow(plan, 1);
    expect(window).not.toBeNull();
    expect(harness.requests).toEqual([
      {
        experiment: connection.accountIdentity,
        planKey,
        planRevision: plan.revision,
        planRevisionSha256: planRevision.planSha256,
        primaryMetricKey: plan.primaryMetric.metricKey,
        guardrailMetricKeys: plan.guardrails.map(
          (guardrail) => guardrail.metricKey,
        ),
        confidenceLevel: plan.minimumConfidenceLevel,
        eligiblePopulationSha256: plan.eligiblePopulationSha256,
        assignedUnit: plan.assignedUnit,
        assignmentMethod: plan.assignmentMethod,
        allocation: plan.allocation,
        exposureWindowStart: window?.exposureWindowStart,
        exposureWindowEnd: window?.exposureWindowEnd,
        conversionWindowEnd: window?.conversionWindowEnd,
      },
    ]);

    // The provider's answer is graded before it is kept, and the graded
    // envelope is handed to the admission as evidence whose digest covers it,
    // vouched for by the connection's provider. The handler writes nothing
    // itself: the citations and the snapshot commit together.
    expect(harness.ingests).toHaveLength(1);
    const submitted = harness.ingests[0];
    expect(submitted).toBeDefined();
    const [exportRecord, attestation] = submitted?.sourceRecords ?? [];
    expect(submitted?.sourceRecords).toHaveLength(2);
    expect(exportRecord?.source).toBe(
      LIFECYCLE_MEASUREMENT_PROVIDER_EXPORT_SOURCE,
    );
    expect(exportRecord?.content).toEqual({
      experimentSha256: lifecycleMeasurementExperimentSha256(
        connection.accountIdentity,
      ),
      // The answer the record was projected from, declared so a provider
      // observation can be held to something the provider stated rather than to
      // the digest of this projection.
      providerResponseSha256: lifecycleMeasurementProviderResponseSha256(
        harness.answers[0]!,
      ),
      configuration: {
        planKey: plan.planKey,
        planRevision: plan.revision,
        planRevisionSha256: planRevision.planSha256,
        primaryMetricKey: plan.primaryMetric.metricKey,
        eligiblePopulationSha256: plan.eligiblePopulationSha256,
        assignedUnit: plan.assignedUnit,
        assignmentMethod: plan.assignmentMethod,
        assignmentConfigurationSha256: plan.assignmentConfigurationSha256,
      },
      periodStart: window?.exposureWindowStart,
      periodEnd: window?.exposureWindowEnd,
      conversionWindowEnd: window?.conversionWindowEnd,
      aggregate,
    });
    // The digest replaces the reference rather than accompanying it: the raw
    // identity a connection declares is not retained anywhere.
    expect(JSON.stringify(exportRecord?.content)).not.toContain(
      connection.accountIdentity,
    );
    expect(exportRecord?.contentSha256).toBe(
      canonicalSha256(exportRecord?.content),
    );
    // What the provider observed is its answer, not this record: the record's
    // own digest is a digest of the projection, and a provenance naming it
    // would claim an observation of a payload the provider never emitted.
    const providerResponseSha256 = lifecycleMeasurementProviderResponseSha256(
      harness.answers[0]!,
    );
    expect(providerResponseSha256).not.toBe(exportRecord?.contentSha256);
    expect(exportRecord?.observedAt).toBe(observedAt);
    expect(exportRecord?.provenance).toEqual([
      {
        kind: "upstream" as const,
        source: provider,
        observedAt,
        contentSha256: providerResponseSha256,
        revision: lifecycleMeasurementAdapterRevision(provider),
      },
    ]);

    // The attestation binds the readout's digest to the connection, provider,
    // adapter revision, and export. It is this reader's own derivation, so it
    // names the export record it was normalized from rather than claiming a
    // provider observation of a readout digest the provider never saw.
    expect(attestation?.source).toBe(LIFECYCLE_MEASUREMENT_READOUT_SOURCE);
    expect(attestation?.createdBy).toEqual({
      kind: "service" as const,
      id: "lifecycle-measurement-reader",
    });
    expect(attestation?.provenance).toEqual([
      {
        kind: "evidence" as const,
        source: exportRecord?.id,
        observedAt: exportRecord?.observedAt,
        contentSha256: exportRecord?.contentSha256,
        revision: String(planRevision.revision),
      },
    ]);
    const attested = LifecycleMeasurementReadoutAttestationSchema.parse(
      attestation?.content,
    );
    expect(attested.kind).toBe(LIFECYCLE_MEASUREMENT_READOUT_ATTESTATION_KIND);
    expect(attested.provider).toBe(provider);
    expect(attested.connectionId).toBe(connectionId);
    expect(attested.adapterRevision).toBe(
      lifecycleMeasurementAdapterRevision(provider),
    );
    expect(attested.sourceSha256).toBe(exportRecord?.contentSha256);

    // The submitted snapshot declares the plan's identity and the provider's
    // measurement, cites both records, and carries the readout's own digest —
    // which is the digest the attestation binds.
    expect(submitted?.applicationId).toBe(applicationId);
    // The company is not submitted: the admission derives it from the
    // application inside its own transaction.
    expect(submitted).not.toHaveProperty("companyId");
    expect(submitted?.actor).toEqual({ kind: "agent" as const, id: runId });
    expect(submitted?.traceId).toBe(runFor(1).traceId);
    expect(submitted?.causationId).toBe(runId);
    const snapshot = submitted?.snapshot;
    expect(snapshot).toMatchObject({
      provider,
      adapterRevision: lifecycleMeasurementAdapterRevision(provider),
      providerSnapshotId: aggregate.providerSnapshotId,
      sourceSha256: canonicalSha256(exportRecord?.content),
      observedAt,
      status: "complete" as const,
      planKey,
      planRevision: plan.revision,
      journeyKey: plan.journeyKey,
      journeyRevision: plan.journeyRevision,
      assignmentMethod: plan.assignmentMethod,
      primaryMetricKey: plan.primaryMetric.metricKey,
      eligiblePopulationSha256: plan.eligiblePopulationSha256,
      assignedUnit: plan.assignedUnit,
      arms: aggregate.arms,
      result: aggregate.result,
      sourceEvidenceIds: [exportRecord?.id, attestation?.id],
    });
    expect(snapshot?.exposureWindowStart).toBe(window?.exposureWindowStart);
    expect(snapshot?.exposureWindowEnd).toBe(window?.exposureWindowEnd);
    expect(snapshot?.conversionWindowEnd).toBe(window?.conversionWindowEnd);
    expect(snapshot).toBeDefined();
    expect(lifecycleMeasurementReadoutSha256(snapshot!)).toBe(
      snapshot?.resultSha256,
    );
    expect(attested.resultSha256).toBe(snapshot?.resultSha256);

    // A run cannot restate its own prediction: the readout's identity comes
    // from the plan revision, and only the measured half from the provider.
    expect(snapshot?.primaryMetricKey).not.toBe(undefined);

    expect(output).toMatchObject({
      provider,
      connectionId,
      planKey,
      planRevision: plan.revision,
      lookIndex: 1,
      periodStart: window?.exposureWindowStart,
      conversionWindowEnd: window?.conversionWindowEnd,
      evidenceId: resultEvidenceId,
      decision: "candidate_win",
      admissible: true,
      issueCodes: [],
      exportEvidenceId: exportRecord?.id,
      attestationEvidenceId: attestation?.id,
    });
    expect(harness.progress.map((event) => event.stage)).toEqual([
      "provider_collection_started",
      "measurement_result_admitted",
    ]);
    expect(harness.progress[0]).toMatchObject({
      provider,
      connectionId,
      planKey,
      planRevision: plan.revision,
      lookIndex: 1,
      periodStart: window?.exposureWindowStart,
    });
  });

  it("reads the second precommitted look from the plan's own cadence", async () => {
    const harness = setup();

    await invoke(harness, runFor(2));

    const first = lifecycleMeasurementLookWindow(plan, 1);
    const second = lifecycleMeasurementLookWindow(plan, 2);
    expect(second).not.toBeNull();
    expect(harness.requests[0]).toMatchObject({
      exposureWindowStart: second?.exposureWindowStart,
      exposureWindowEnd: second?.exposureWindowEnd,
      conversionWindowEnd: second?.conversionWindowEnd,
    });
    expect(second?.exposureWindowStart).not.toBe(first?.exposureWindowStart);
    expect(harness.ingests[0]?.snapshot).toMatchObject({
      exposureWindowStart: second?.exposureWindowStart,
      conversionWindowEnd: second?.conversionWindowEnd,
    });
  });

  it("derives one stable idempotency key per run and look", async () => {
    const first = setup();
    await invoke(first);
    await invoke(first);
    const keys = first.ingests.map((entry) => entry.idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[0]?.length).toBeGreaterThanOrEqual(16);
    // A second look is a different read, so it must not replay the first's.
    await invoke(first, runFor(2));
    expect(first.ingests[2]?.idempotencyKey).not.toBe(keys[0]);

    const other = setup();
    await invoke(
      other,
      runFor(1, { id: "33333333-3333-4333-8333-333333333333" }),
    );
    expect(other.ingests[0]?.idempotencyKey).not.toBe(keys[0]);
  });

  it("reports a replayed submission without claiming an admission", async () => {
    const harness = setup({ replay: true });

    const output = await invoke(harness);

    expect(output).toMatchObject({ evidenceId: resultEvidenceId });
    expect(harness.progress.map((event) => event.stage)).toEqual([
      "provider_collection_started",
      "measurement_result_replayed",
    ]);
  });

  it("fails closed before provider I/O for a connection it may not read through", async () => {
    const unusable: [string, IntegrationConnection | null][] = [
      ["missing", null],
      [
        "another application's",
        {
          ...connection,
          applicationId: "99999999-9999-4999-8999-999999999999",
        },
      ],
      [
        "portfolio scoped",
        { ...connection, scope: "portfolio" as const, applicationId: null },
      ],
      ["disabled", { ...connection, enabled: false }],
      ["without the ingestion capability", { ...connection, capabilities: [] }],
      [
        "without the measurement write scope",
        { ...connection, grantedScopes: [] },
      ],
      [
        "pinned to another adapter revision",
        { ...connection, manifestRevision: `${provider}@2026.01.01` },
      ],
      // The connection's identity is what the provider is asked about and what
      // the export retains, so an address, a telephone number, and an account
      // number are refused before anything is read rather than sent and stored.
      [
        "whose identity is an address",
        { ...connection, accountIdentity: "alice@example.com" },
      ],
      [
        "whose identity is a telephone number",
        { ...connection, accountIdentity: "+15551234567" },
      ],
      [
        "whose identity is an account number",
        { ...connection, accountIdentity: "508823119" },
      ],
      [
        "whose identity is a subject handle",
        { ...connection, accountIdentity: "customer-alice" },
      ],
    ];

    for (const [description, connectionOverride] of unusable) {
      const harness = setup({ connection: connectionOverride });
      const error = await refusal(harness);
      expect(
        isNonRetryableAgentError(error),
        `${description} connection was not refused`,
      ).toBe(true);
      expect(harness.requests).toHaveLength(0);
      expect(harness.ingests).toHaveLength(0);
    }
  });

  it("fails closed when the plan revision cannot be read", async () => {
    const uncommitted = setup({ planRevision: null });
    expect(isNonRetryableAgentError(await refusal(uncommitted))).toBe(true);
    expect(uncommitted.requests).toHaveLength(0);

    const foreign = setup({
      planRevision: {
        ...planRevision,
        connectionId: "aaaa5555-5555-4555-8555-555555555555",
      },
    });
    expect(isNonRetryableAgentError(await refusal(foreign))).toBe(true);
    expect(foreign.requests).toHaveLength(0);

    // Ordinal 3 is beyond the two looks this revision precommitted.
    const exhausted = setup();
    expect(isNonRetryableAgentError(await refusal(exhausted, runFor(3)))).toBe(
      true,
    );
    expect(exhausted.requests).toHaveLength(0);
    expect(exhausted.ingests).toHaveLength(0);
  });

  it("fails closed without a usable provider credential", async () => {
    const harness = setup({ portMissing: true });

    expect(isNonRetryableAgentError(await refusal(harness))).toBe(true);
    expect(harness.ingest).not.toHaveBeenCalled();
  });

  it("stops on a provider refusal it cannot retry and records no evidence", async () => {
    const harness = setup({
      failure: new LifecycleMeasurementResultsError(
        "credential refused",
        "unauthorized",
        false,
        401,
      ),
    });

    const error = await refusal(harness);
    expect(isNonRetryableAgentError(error)).toBe(true);
    expect(harness.ingests).toHaveLength(0);
  });

  it("propagates a retryable provider failure untouched", async () => {
    const harness = setup({
      failure: new LifecycleMeasurementResultsError(
        "provider is briefly unavailable",
        "server_error",
        true,
        503,
      ),
    });

    const error = await refusal(harness);
    expect(isNonRetryableAgentError(error)).toBe(false);
    expect(error).toBeInstanceOf(LifecycleMeasurementResultsError);
    expect(harness.ingests).toHaveLength(0);
  });

  it("refuses a reader that hands back something other than an aggregate", async () => {
    const harness = setup({
      returnedAggregate: { status: "complete" as const },
    });

    const error = await refusal(harness);
    expect(isNonRetryableAgentError(error)).toBe(true);
    expect(harness.ingests).toHaveLength(0);
  });

  it("refuses a reader that hands back something other than a graded envelope", async () => {
    // A reader is not trusted with what becomes the retained export: a payload
    // the contract does not admit is refused here rather than handed to the
    // admission and read back as evidence.
    const harness = setup({
      returnedPayload: { experiment: "alice@example.com" },
    });

    const error = await refusal(harness);
    expect(isNonRetryableAgentError(error)).toBe(true);
    expect(harness.ingests).toHaveLength(0);
  });

  it("refuses a connection whose experiment the plan did not precommit", async () => {
    // An integration connection's identity can be updated in place, so the
    // identity the connection happens to carry now is not necessarily the one
    // the plan predicted about. Dispatching first would send the plan's
    // prediction to a provider experiment it never named, and store numbers
    // nothing afterwards could tell apart from the precommitted experiment's.
    const harness = setup({
      connection: {
        ...connection,
        accountIdentity: "experiment/another-holdout",
      },
    });

    const error = await refusal(harness);
    expect(isNonRetryableAgentError(error)).toBe(true);
    expect(harness.requests).toHaveLength(0);
    expect(harness.ingests).toHaveLength(0);
  });

  it("grades the aggregate its own retained envelope carries", async () => {
    // The numbers a verdict rests on are read from the payload that is
    // retained and digested, never from a second value beside it: an envelope
    // and an aggregate that could disagree would let the export digest cover
    // one set of counts while the snapshot and the attestation covered
    // another, and nothing downstream could recompute which was evaluated.
    const drifted: LifecycleMeasurementProviderAggregate = {
      ...aggregate,
      providerSnapshotId: "e".repeat(64),
      arms: {
        treatment: { ...aggregate.arms.treatment, conversions: 78 },
        holdout: aggregate.arms.holdout,
      },
    };
    const harness = setup({ returnedAggregate: drifted });

    await invoke(harness);

    const submitted = harness.ingests[0];
    const [exportRecord] = submitted?.sourceRecords ?? [];
    expect(exportRecord?.content).toMatchObject({ aggregate: drifted });
    expect(submitted?.snapshot).toMatchObject({
      providerSnapshotId: drifted.providerSnapshotId,
      arms: drifted.arms,
      result: drifted.result,
    });
    // The digest the readout cites covers the retained envelope, so the
    // aggregate the verdict was evaluated over is the one rehydrating that
    // record returns.
    expect(submitted?.snapshot.sourceSha256).toBe(exportRecord?.contentSha256);
  });

  it("refuses an answer about another measurement rather than relabeling it", async () => {
    // A port is a seam a caller supplies, so the comparison that makes an
    // answer a statement about the plan's measurement is made here as well as
    // in the pinned reader. A handler that only graded the shape of what it was
    // handed would file an answer computed for another metric under the plan's
    // identity, and the readout it retained would name a measurement nothing
    // computed the numbers for.
    const harness = setup({
      answer: { configuration: { primaryMetricKey: "purchase_rate" } },
    });

    const error = await refusal(harness);

    expect(isNonRetryableAgentError(error)).toBe(true);
    // Which field moved is kept: it is what tells a reader's mistake from a
    // provider's.
    expect((error as Error).message).toContain("primaryMetricKey");
    expect((error as Error).message).not.toContain("purchase_rate");
    expect(harness.ingests).toHaveLength(0);
  });

  it("refuses an answer about another experiment than the read was made for", async () => {
    // The experiment is the one field the plan cannot settle on its own: the
    // connection's identity is caller configuration that can be updated in
    // place, so the answer is held to the read that asked, and the digest
    // retained is the answer's own statement of what it measured rather than
    // the one this run asked for.
    const harness = setup({
      answer: { experiment: "experiment/another-holdout" },
    });

    const error = await refusal(harness);

    expect(isNonRetryableAgentError(error)).toBe(true);
    expect((error as Error).message).toContain("experiment");
    expect(harness.ingests).toHaveLength(0);
  });

  it("refuses an answer drawn from another assignment than the plan precommitted", async () => {
    // The assignment method says how units are assigned; the identity says
    // which assignment was made. A provider can report the same population,
    // unit, method, and allocation while aggregating an assignment another seed
    // or rule version put together, and then the plan's number would be a
    // measurement of something the plan never precommitted. The plan is the one
    // record that fixed the assignment before the data was seen, so the
    // answer's own statement of it is held to the plan's, and a mismatch is a
    // refusal rather than a readout — nothing is retained to be filed later.
    const harness = setup({
      answer: {
        configuration: { assignmentConfigurationSha256: "9f".repeat(32) },
      },
    });

    const error = await refusal(harness);

    expect(isNonRetryableAgentError(error)).toBe(true);
    expect((error as Error).message).toContain(planKey);
    expect((error as Error).message).toContain("assignment");
    // Which statement disagreed is named by the plan it is held to, not by the
    // digest the answer offered.
    expect((error as Error).message).not.toContain("9f".repeat(32));
    expect(harness.ingests).toHaveLength(0);
  });

  it("aborts the provider read when the run was cancelled", async () => {
    const harness = setup();

    const output = await invoke(harness, runFor(1), true);

    // The read is not made: the reader is handed an already-aborted signal and
    // refuses it, so the provider is never asked for a period the run no longer
    // wants.
    expect(harness.signals).toHaveLength(1);
    expect(harness.signals[0]?.aborted).toBe(true);
    // The cancellation is the run's outcome rather than a failure: no readout
    // is produced for a read nobody made, and the run reports what happened
    // instead of raising a provider error the run store would refuse to record
    // for a run it already holds as cancelled.
    expect(harness.ingests).toHaveLength(0);
    expect(output).toMatchObject({
      cancelled: true,
      connectionId,
      planKey,
      planRevision: plan.revision,
      lookIndex: 1,
    });
  });

  it("aborts a provider read that is still in flight when the run is cancelled", async () => {
    const harness = setup({ hangUntilAborted: true });
    let polls = 0;

    // The first poll is the one made before the read is dispatched, and it
    // answers "not cancelled": the cancellation only arrives afterwards, while
    // the read is waiting, which is the state the watcher exists to cover.
    const output = await harness.handler({
      run: runFor(1),
      progress: async (event) =>
        void harness.progress.push(event as Record<string, unknown>),
      isCancellationRequested: async () => ++polls > 1,
    });

    // The read the abort ended produced no answer, so the run reports the
    // cancellation: the same outcome as a run cancelled before its read was
    // dispatched, rather than a provider failure raised by this handler's own
    // abort.
    expect(output).toMatchObject({ cancelled: true, lookIndex: 1 });
    expect(polls).toBeGreaterThan(1);
    expect(harness.signals).toHaveLength(1);
    expect(harness.signals[0]?.aborted).toBe(true);
    expect(harness.ingests).toHaveLength(0);
    expect(harness.progress.map((entry) => entry.stage)).toEqual([
      "provider_collection_started",
    ]);
  });

  it("dispatches the read when the cancellation state cannot be read", async () => {
    // A predicate that never answers is a cancellation state that could not be
    // read, not a cancellation. The check is bounded, so an unanswerable state
    // leaves the read to be dispatched rather than holding the run before it is
    // ever asked for: nothing can be concluded from a state nobody could read.
    vi.useFakeTimers();
    try {
      const harness = setup();

      const outcome = harness.handler({
        run: runFor(1),
        progress: async (event) =>
          void harness.progress.push(event as Record<string, unknown>),
        isCancellationRequested: () => new Promise<boolean>(() => {}),
      });
      // Well past any deadline the check could be given.
      await vi.advanceTimersByTimeAsync(60_000);

      await expect(outcome).resolves.toBeDefined();
      expect(harness.requests).toHaveLength(1);
      expect(harness.signals[0]?.aborted).toBe(false);
      expect(harness.ingests).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not accumulate abort listeners while a read is in flight", async () => {
    // Two minutes of a read that never settles, at the loop's own interval: a
    // wait that removed its listener only on the abort path would leave every
    // one of those polls registered on the signal for the life of the read.
    vi.useFakeTimers();
    const listeners = { added: 0, removed: 0 };
    try {
      const harness = setup({
        hangUntilAborted: true,
        signalListeners: listeners,
      });

      void harness.handler({
        run: runFor(1),
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      });

      await vi.advanceTimersByTimeAsync(120_000);

      // The read's own abort listener and at most the one wait still in flight
      // are the only ones that outlive their wait.
      expect(listeners.added - listeners.removed).toBeLessThanOrEqual(2);
      // The loop really did poll, so the balance is not the balance of a wait
      // that never ran.
      expect(listeners.added).toBeGreaterThan(100);
      expect(harness.signals[0]?.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
