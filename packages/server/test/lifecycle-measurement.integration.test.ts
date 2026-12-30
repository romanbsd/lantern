import type { JsonValue } from "@lantern/company-model";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  IntegrationConnectionIdSchema,
  IdempotencyKeySchema,
  LIFECYCLE_MEASUREMENT_ADAPTER_REVISION,
  LIFECYCLE_MEASUREMENT_EVIDENCE_SOURCE,
  LIFECYCLE_MEASUREMENT_MINIMUM_COHORT_PER_ARM,
  LIFECYCLE_MEASUREMENT_PLAN_SCHEMA_VERSION,
  LIFECYCLE_MEASUREMENT_PROVIDER_EXPORT_SOURCE,
  LIFECYCLE_MEASUREMENT_READOUT_ATTESTATION_KIND,
  LIFECYCLE_MEASUREMENT_READOUT_SOURCE,
  LIFECYCLE_MEASUREMENT_SNAPSHOT_SCHEMA_VERSION,
  LifecycleJourneyDraftSchema,
  LifecycleMeasurementExperimentReferenceSchema,
  lifecycleMeasurementAdapterRevision,
  lifecycleMeasurementCapability,
  lifecycleMeasurementCollectionCapability,
  lifecycleMeasurementScope,
  ExperimentSchema,
  EvidenceIdSchema,
  experimentEvaluationCapability,
  type LifecycleMeasurementProviderAggregate,
  type LifecycleMeasurementProviderConfiguration,
  type LifecycleMeasurementSnapshot,
} from "@lantern/contracts";
import type { Evidence, Run } from "@lantern/company-model";
import {
  AgentWorkerRuntime,
  createLifecycleMeasurementCollectionHandler,
  createExperimentEvaluationHandler,
  ExperimentDecisionService,
  isNonRetryableAgentError,
  type AgentJobHandler,
  type AgentTaskState,
  type AgentTransport,
} from "@lantern/agent-runtime";
import {
  HttpLifecycleMeasurementResultsClient,
  type LifecycleMeasurementResultsRequest,
} from "@lantern/adapters";
import {
  EvidenceIdempotencyConflictError,
  ExperimentDecisionRequestConflictError,
  IntegrationConnectionNotFoundError,
  LifecycleMeasurementConnectionOwnershipError,
  LifecycleMeasurementExperimentMismatchError,
  LifecycleMeasurementJourneyMismatchError,
  LifecycleMeasurementJourneyNotFoundError,
  LifecycleMeasurementJourneySupersededError,
  LifecycleMeasurementMetricNotCataloguedError,
  LifecycleMeasurementPlanIntegrityError,
  LifecycleMeasurementPlanNotFoundError,
  LifecycleMeasurementPlanConflictError,
  LifecycleMeasurementPlanPostHocError,
  LifecycleMeasurementPlanVersionError,
  LifecycleMeasurementRequestConflictError,
  LifecycleMeasurementSnapshotConflictError,
  LifecycleMeasurementSnapshotIntegrityError,
  LifecycleMeasurementSnapshotVersionError,
  PostgresApplicationStore,
  PostgresAuditStore,
  PostgresEvidenceStore,
  PostgresIntegrationConnectionStore,
  PostgresLifecycleDeliveryStore,
  PostgresLifecycleMeasurementStore,
  PostgresExperimentDecisionStore,
  PostgresLifecycleStore,
  PostgresRunStore,
  canonicalSha256,
  ingestLifecycleMeasurementResult,
  loadPlanRevisionWithSql,
} from "@lantern/db";
import { createAuditRecorder, createLogger } from "@lantern/observability";
import {
  deterministicUuid,
  lifecycleMeasurementExperimentSha256,
  lifecycleMeasurementLookWindow,
  lifecycleMeasurementReadoutSha256,
} from "@lantern/core";
import { LifecycleOpsCommandService } from "../src/lifecycle-ops-command-service.js";

const databaseUrl = databaseUrlForTests();
const HOUR_MS = 60 * 60 * 1_000;
const MINUTE_MS = 60 * 1_000;
/** The exposure and conversion windows the base fixture plan declares. */
const PLAN_EXPOSURE_WINDOW_HOURS = 168;
const PLAN_CONVERSION_WINDOW_HOURS = 72;
/**
 * The digest of the provider answer a fixture export claims to have been
 * projected from. These tests write the record rather than reading a provider,
 * so the answer is not retained and its digest is a value the fixture states:
 * what the evaluator grades is that the record declares it and that a provider
 * observation attests it, and a case about a record that attests something else
 * states its own digest.
 */
const PROVIDER_RESPONSE_SHA256 = "d4".repeat(32);

/**
 * The assignment the fixture plans precommit and their exports state. It is the
 * identity the provider randomizes under — a digest of its experiment revision,
 * rule, seed material, arm mapping, and allocation — so these tests can only
 * declare one; what they grade is that the plan's declaration and the answer
 * agree, and a case about an export drawn from another assignment states its
 * own digest.
 */
const ASSIGNMENT_CONFIGURATION_SHA256 = "c3".repeat(32);

if (!databaseUrl) {
  describe.skip("lifecycle measurement PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_lifecycle_measurement_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "faaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applications = {
    main: "85555555-5555-4555-8555-555555555561",
    other: "85555555-5555-4555-8555-555555555562",
  };
  const operator = { id: "operator-1" };
  let sql: ReturnType<typeof postgres>;
  let commands: LifecycleOpsCommandService;
  let connections: PostgresIntegrationConnectionStore;
  let evidence: PostgresEvidenceStore;

  /**
   * Every line the production recorder logs. The audit sink is best-effort, so
   * the one thing this path writes to a log is a sink failure; capturing the
   * destination rather than silencing it is what lets the privacy test assert
   * that nothing recipient-shaped reaches a log either.
   */
  const capturedLogLines: string[] = [];
  const captureLogLine = {
    write: (line: string) => capturedLogLines.push(line),
  };

  function journey(connectionId: string) {
    return {
      journeyKey: "onboarding-day-1",
      revision: 1,
      purpose: "onboarding" as const,
      channel: "email" as const,
      audience: {
        segmentKey: "eligible-users",
        segmentRevision: 1,
        criteriaSha256: "b".repeat(64),
      },
      consentPolicy: {
        purposeKey: "product-growth",
        legalBasis: "explicit_consent" as const,
        policyVersion: "1",
        policySha256: "c".repeat(64),
      },
      localePolicy: { primaryLocale: "en-US", allowedLocales: ["en-US"] },
      frequencyCap: { max: 3, windowHours: 168 },
      suppressionClasses: [
        "unsubscribed" as const,
        "complaint" as const,
        "hard_bounce" as const,
      ],
      measurement: {
        metricKey: "activation_rate",
        attributionWindowHours: 72,
        guardrailKeys: [],
        evidenceCutoffAt: "2030-01-01T00:00:00.000Z",
      },
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
    };
  }

  function planDraft(
    connectionId: string,
    overrides: Record<string, unknown> & { experimentSha256?: string } = {},
  ) {
    return {
      planKey: "onboarding-holdout",
      revision: 1,
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
      journeyKey: "onboarding-day-1",
      journeyRevision: 1,
      eligiblePopulationSha256: "a".repeat(64),
      assignedUnit: "account" as const,
      allocation: { treatmentPercent: 90, holdoutPercent: 10 },
      assignmentMethod: "deterministic_hash" as const,
      assignmentConfigurationSha256: ASSIGNMENT_CONFIGURATION_SHA256,
      // The plan declares the instant its timeline opens before the result is
      // seen; the snapshot that reads it takes its windows from the plan, so
      // the two cannot disagree by a millisecond.
      firstExposureWindowStart: planTimelineOrigin(),
      exposureWindowHours: PLAN_EXPOSURE_WINDOW_HOURS,
      conversionWindowHours: PLAN_CONVERSION_WINDOW_HOURS,
      primaryMetric: {
        metricKey: "activation_rate",
        direction: "increase" as const,
      },
      guardrails: [],
      minimumSamplePerArm: 500,
      minimumExposureCoveragePercent: 95,
      sampleRatioTolerancePercent: 5,
      dataLatencyAllowanceHours: 48,
      // The confidence the plan commits to; the provider's own reported level
      // has to be at least this strong.
      minimumConfidenceLevel: 0.95,
      // The horizon the fixtures observe: the 168h exposure window plus the
      // 72h conversion window, so their snapshot is a planned readout.
      stopRule: {
        kind: "fixed_horizon" as const,
        horizonHours: PLAN_EXPOSURE_WINDOW_HOURS + PLAN_CONVERSION_WINDOW_HOURS,
      },
      ...overrides,
    };
  }

  /**
   * The instant a plan's measurement timeline opens: the top of the current
   * hour, set back by the whole period the plan measures, and by another day so
   * its conversion window has closed before the readout is taken. The evaluator
   * fails closed on a provider timestamp beyond clock skew of its own clock, so
   * the fixtures anchor to the real clock rather than a calendar date; flooring
   * to the hour also keeps a draft byte-identical across calls, so a retry under
   * one request key replays instead of conflicting on changed content.
   */
  function planTimelineOrigin(): string {
    const closedHoursAgo = 24;
    const opensAtMs =
      Math.floor(Date.now() / HOUR_MS) * HOUR_MS -
      (PLAN_EXPOSURE_WINDOW_HOURS +
        PLAN_CONVERSION_WINDOW_HOURS +
        closedHoursAgo) *
        HOUR_MS;
    return new Date(opensAtMs).toISOString();
  }

  /** One provider per plan key: a connection identity is unique per scope. */
  function providerFor(planKey: string): string {
    return `statsig-${planKey}`;
  }

  /**
   * The defect a case puts on the provider record its readout cites: who the
   * vouching observation is attributed to, and when it was taken. A record
   * whose payload the readout cites cannot be produced any other way, because
   * the citation digest is the payload's.
   */
  type CitedRecordDefect = {
    provenanceKind?: "tool" | "human";
    provenanceSource?: string;
    provenanceObservedAt?: string;
    /**
     * What the vouching observation names: the answer digest the record
     * declares, or the digest of the record's own content. The second is the
     * shape the evaluator refuses, because the provider never observed the
     * projection Lantern composed out of its answer.
     */
    provenanceNames?: "declared_answer" | "own_content";
  };

  /**
   * A fixture readout as this file builds it: the snapshot a test submits, with
   * the patch keys a case adds on top. Named rather than inferred because the
   * helpers that build and project it are mutually recursive.
   */
  type LifecycleMeasurementFixture = LifecycleMeasurementSnapshot &
    Record<string, unknown>;

  /**
   * Windows for a plan whose exposure and conversion windows are one day each.
   * A measured period runs from `periodStartMs` to the conversion window that
   * closes a day after the exposure window ends. `observedAtMs` is separate
   * because a readout of an already closed period may be taken at any point
   * inside the plan's latency allowance, and the evaluator grades that instant
   * against the cited evidence and its own clock.
   */
  function periodWindows(periodStartMs: number, observedAtMs: number) {
    const exposureWindowStart = new Date(periodStartMs);
    const exposureWindowEnd = new Date(periodStartMs + 24 * HOUR_MS);
    const conversionWindowEnd = new Date(periodStartMs + 48 * HOUR_MS);
    return {
      windows: {
        exposureWindowStart: exposureWindowStart.toISOString(),
        exposureWindowEnd: exposureWindowEnd.toISOString(),
        conversionWindowEnd: conversionWindowEnd.toISOString(),
        observedAt: new Date(observedAtMs).toISOString(),
      },
      // A result computed before its own conversion window closed answers a
      // different question, so the provider's timestamp is the close.
      computedAt: conversionWindowEnd.toISOString(),
    };
  }

  /**
   * The single period a fixture plan precommits, derived from the plan itself
   * rather than from the clock at ingest time: a readout measures the timeline
   * the plan declared, so a snapshot that recomputed the windows from its own
   * clock could fall off the cadence between the two calls. Only the
   * observation instant is the caller's clock — a readout is taken when it is
   * taken.
   */
  function plannedWindows(plan: ReturnType<typeof planDraft>) {
    const exposureWindowStart = new Date(
      Date.parse(plan.firstExposureWindowStart),
    );
    const exposureWindowEnd = new Date(
      exposureWindowStart.getTime() + plan.exposureWindowHours * HOUR_MS,
    );
    const conversionWindowEnd = new Date(
      exposureWindowEnd.getTime() + plan.conversionWindowHours * HOUR_MS,
    );
    return {
      exposureWindowStart: exposureWindowStart.toISOString(),
      exposureWindowEnd: exposureWindowEnd.toISOString(),
      conversionWindowEnd: conversionWindowEnd.toISOString(),
      observedAt: new Date().toISOString(),
      // A result computed before its own conversion window closed answers a
      // different question, so the provider's timestamp is the close.
      computedAt: conversionWindowEnd.toISOString(),
    };
  }

  /**
   * The payload the provider's own record of this period carries: the readout's
   * measured half, the period the plan's windows fix, the configuration that
   * half was computed for, and the experiment the connection names. The
   * evaluator recomputes the verdict from this record, so the readout cites it
   * under its canonical digest — the fixture writes the record and the readout
   * from one projection, which is what makes the two a statement about one
   * provider read rather than two.
   */
  function providerExportPayload(
    value: LifecycleMeasurementFixture,
    plan: ReturnType<typeof planDraft>,
    arms?: unknown,
    configuration?: unknown,
  ) {
    return {
      experimentSha256: plan.experimentSha256,
      // The answer the record was projected from, declared so the evaluator can
      // hold a provider observation to something the provider actually stated:
      // the record's own content digest is a digest of this projection, which
      // the provider neither emitted nor observed.
      providerResponseSha256: PROVIDER_RESPONSE_SHA256,
      // Projected from the readout like the period and the aggregate, so a case
      // that patches the readout is not also making a claim about what the
      // export computed for. The two things the readout cannot state back are
      // the revision digest, which is the digest the revision was seeded under,
      // and the assignment the arms were drawn from, which the provider names
      // and the readout never restates. A case about the record's own
      // configuration states the fields it moves here, which is how an export
      // that disagrees with the readout is written without the two being one
      // projection.
      configuration: {
        planKey: value.planKey,
        planRevision: value.planRevision,
        planRevisionSha256: canonicalSha256(plan),
        primaryMetricKey: value.primaryMetricKey,
        eligiblePopulationSha256: value.eligiblePopulationSha256,
        assignedUnit: value.assignedUnit,
        assignmentMethod: value.assignmentMethod,
        assignmentConfigurationSha256: plan.assignmentConfigurationSha256,
        ...((configuration as Record<string, unknown> | undefined) ?? {}),
      },
      periodStart: value.exposureWindowStart,
      periodEnd: value.exposureWindowEnd,
      conversionWindowEnd: value.conversionWindowEnd,
      aggregate: {
        providerSnapshotId: value.providerSnapshotId,
        observedAt: value.observedAt,
        status: value.status,
        // The arm counts the provider's own record carries, which a case that
        // is about reconciliation states separately from the ones the submitted
        // snapshot claims.
        arms: arms === undefined ? value.arms : arms,
        result: value.result,
      },
    };
  }

  function snapshot(
    plan: ReturnType<typeof planDraft>,
    applicationId: string,
    overrides: Record<string, unknown> = {},
  ): LifecycleMeasurementFixture {
    const { computedAt, ...windows } = plannedWindows(plan);
    const {
      result: resultOverrides,
      exportedArms,
      exportedConfiguration,
      ...rest
    } = overrides;
    const readout = {
      provider: providerFor(plan.planKey),
      adapterRevision: lifecycleMeasurementAdapterRevision(
        providerFor(plan.planKey),
      ),
      providerSnapshotId: randomBytes(32).toString("hex"),
      status: "complete" as const,
      planKey: plan.planKey,
      planRevision: plan.revision,
      journeyKey: plan.journeyKey,
      journeyRevision: plan.journeyRevision,
      assignmentMethod: plan.assignmentMethod,
      primaryMetricKey: plan.primaryMetric.metricKey,
      eligiblePopulationSha256: plan.eligiblePopulationSha256,
      assignedUnit: plan.assignedUnit,
      arms: {
        treatment: {
          assigned: 9000,
          exposed: 8550,
          conversions: 2052,
          metricValue: 0.24,
        },
        holdout: {
          assigned: 1000,
          exposed: 950,
          conversions: 209,
          metricValue: 0.22,
        },
      },
      result: {
        calculationId: randomBytes(32).toString("hex"),
        calculationVersion: "1.4.2",
        computedAt,
        significance: {
          method: "two_proportion_z_test" as const,
          confidenceLevel: 0.95,
          significant: true,
          pValue: 0.008,
        },
        effect: {
          absoluteEffect: 0.02,
          relativeEffectPercent: 9.09,
          confidenceInterval: { lower: 0.005, upper: 0.035 },
        },
        guardrails: [],
        stopRuleSatisfied: true,
        ...((resultOverrides as Record<string, unknown> | undefined) ?? {}),
      },
      // The provider observation the plan's population digest rests on, and the
      // two records the ingest helper appends: the export whose payload the
      // readout is normalized from, and the attestation binding it.
      sourceEvidenceIds: [sourceEvidence(applicationId, plan.planKey)],
      ...windows,
      ...rest,
    };
    // The readout cites the export under the export's own canonical digest, and
    // the payload does not carry that digest, so the citation is resolved from
    // the payload rather than declared beside it. A test that declares a digest
    // of its own is submitting a readout no retained export carries.
    const declaredSourceSha256 = (rest as Record<string, unknown>).sourceSha256;
    const sourceSha256 =
      typeof declaredSourceSha256 === "string"
        ? declaredSourceSha256
        : canonicalSha256(
            providerExportPayload(
              readout as unknown as LifecycleMeasurementFixture,
              plan,
              exportedArms,
              exportedConfiguration,
            ),
          );
    const cited = { ...readout, sourceSha256 };
    // The digest the readout attestation has to bind, computed from the readout
    // this request actually carries; a test that declares a digest of its own is
    // submitting a readout that digest does not cover.
    const declared = (rest as Record<string, unknown>).resultSha256;
    return {
      ...cited,
      resultSha256:
        typeof declared === "string"
          ? declared
          : lifecycleMeasurementReadoutSha256({
              ...cited,
              // The digest is stripped from its own projection, so the
              // placeholder stands for the declaration being computed.
              resultSha256: "0".repeat(64),
              status: readout.status as LifecycleMeasurementSnapshot["status"],
              assignmentMethod:
                readout.assignmentMethod as LifecycleMeasurementSnapshot["assignmentMethod"],
              assignedUnit:
                readout.assignedUnit as LifecycleMeasurementSnapshot["assignedUnit"],
              arms: readout.arms as LifecycleMeasurementSnapshot["arms"],
              result: readout.result as LifecycleMeasurementSnapshot["result"],
            }),
    };
  }

  /**
   * The request payload alone: the snapshot as the caller submits it, with no
   * provider attestation seeded. A payload a test expects the contract to
   * refuse has no readout to attest, and seeding one would put the refused
   * text into a durable record the test is about to search for it.
   */
  function snapshotRequest(
    applicationId: string,
    plan: ReturnType<typeof planDraft>,
    options: {
      key?: string;
      snapshotPatches?: Record<string, unknown>;
      /**
       * The arm counts the provider's retained record of this period reports,
       * when they are not the counts the snapshot claims. The readout cites the
       * export under the export's own payload digest either way, which is what
       * makes the two independently stated.
       */
      exportedArms?: unknown;
      /**
       * The configuration the provider's retained record states it computed
       * for, when it is not the readout's, stated the same way and for the same
       * reason.
       */
      exportedConfiguration?: unknown;
    } = {},
  ) {
    const patches: Record<string, unknown> = {
      ...(options.snapshotPatches ?? {}),
    };
    if (options.exportedArms !== undefined) {
      patches.exportedArms = options.exportedArms;
    }
    if (options.exportedConfiguration !== undefined) {
      patches.exportedConfiguration = options.exportedConfiguration;
    }
    return {
      idempotencyKey: IdempotencyKeySchema.parse(
        options.key ?? `lifecycle-holdout-${randomUUID()}`,
      ),
      snapshot: snapshot(plan, applicationId, patches),
    };
  }

  async function ingestRequest(
    applicationId: string,
    plan: ReturnType<typeof planDraft>,
    options: {
      key?: string;
      snapshotPatches?: Record<string, unknown>;
      citedRecord?: CitedRecordDefect;
      exportedArms?: unknown;
      exportedConfiguration?: unknown;
    } = {},
  ) {
    const request = snapshotRequest(applicationId, plan, options);
    const { snapshot: value } = request;
    // The provider's own record of the period and the attestation that binds
    // the readout to it: the admission path refuses numbers no provider record
    // vouches for, so a request is only admissible with both cited. A case that
    // is about the vouching record's own defect writes it here, because the
    // readout cites the record under the digest of the record's payload and so
    // cannot be handed a record carrying that digest by any other route.
    const exported = await recordProviderExport(
      applicationId,
      plan,
      value,
      options.citedRecord,
      options.exportedArms,
      options.exportedConfiguration,
    );
    const attestation = await recordReadoutAttestation(
      applicationId,
      value,
      plan.connectionId,
      exported,
    );
    return {
      ...request,
      snapshot: {
        ...value,
        sourceEvidenceIds: [
          ...value.sourceEvidenceIds,
          exported.id,
          attestation,
        ],
      },
    };
  }

  /** The instant a seeded plan revision is declared, well before its window. */
  const PLAN_DECLARED_AGO_MS = 288 * HOUR_MS;

  /**
   * A verdict rewritten in place to `stop_harm`: the decision field, the
   * admissibility a harm reading reports, and the uses only a candidate win
   * authorizes. The rewrite is a verdict the decision schema admits rather than
   * a malformed one, so a case built on it measures whether a row is read the
   * way it was written rather than whether its text parses. `verdict` is the
   * document holding the decision — the snapshot's own column, or the decision
   * nested inside evidence content.
   */
  function asStopHarm(verdict: ReturnType<typeof sql>) {
    return sql`
      jsonb_set(
        jsonb_set(
          jsonb_set(${verdict}, '{decision}', to_jsonb('stop_harm'::text)),
          '{admissible}',
          'true'::jsonb
        ),
        '{allowedUses}',
        '[]'::jsonb
      )
    `;
  }

  /**
   * Rewrites one cited evidence record as a coherent forgery: the content is
   * replaced with what the rewrite returns and the digest covering it is
   * recomputed, so the record still hashes to the digest stored beside it. A
   * tamper the record's own digest would catch is a different case; these are
   * the rewrites only the binding to the revision can refuse.
   */
  async function rewriteEvidenceContent(
    applicationId: string,
    evidenceId: string,
    rewrite: (content: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<void> {
    const [row] = await sql<{ content: Record<string, unknown> }[]>`
      SELECT content FROM evidence_records
       WHERE application_id = ${applicationId} AND id = ${evidenceId}
    `;
    if (!row) throw new Error("the cited evidence record was not found");
    const forged = rewrite(row.content);
    await sql`
      UPDATE evidence_records
         SET content = ${sql.json(forged)},
             content_sha256 = ${canonicalSha256(forged)}
       WHERE application_id = ${applicationId} AND id = ${evidenceId}
    `;
  }

  /**
   * Seeds a committed plan revision as if it had been recorded when the
   * experiment was designed. Every fixture window is in the past, so a plan
   * whose declaration instant is "now" would be a post-hoc plan and could never
   * produce a verdict; the declaration instant is written explicitly to stand
   * for the design that preceded the run. A test that needs a row the command
   * itself would refuse passes the instant rather than the default.
   */
  async function seedPlanRevision(
    applicationId: string,
    connectionId: string,
    overrides: Record<string, unknown> = {},
    options: { declaredAtMs?: number } = {},
  ): Promise<ReturnType<typeof planDraft> & { experimentSha256: string }> {
    const [connection] = await sql<{ account_identity: string }[]>`
      SELECT account_identity FROM integration_connections
      WHERE application_id = ${applicationId} AND id = ${connectionId}
    `;
    // The recording service, not the caller, resolves the experiment a plan
    // predicts about: the digest of the identity the connection names. A seeded
    // revision has to carry it for the same reason a recorded one does — the
    // readout admission reads the stored plan back under the draft it wrote.
    const plan = {
      ...planDraft(connectionId, overrides),
      experimentSha256: lifecycleMeasurementExperimentSha256(
        LifecycleMeasurementExperimentReferenceSchema.parse(
          connection?.account_identity,
        ),
      ),
    };
    await sql`
      INSERT INTO lifecycle_measurement_plans (
        application_id, id, connection_id, plan_key, revision, journey_key,
        journey_revision, eligible_population_sha256, plan,
        plan_schema_version, request_id, plan_sha256, created_by, created_at
      ) VALUES (
        ${applicationId}, ${randomUUID()}, ${connectionId}, ${plan.planKey},
        ${plan.revision}, ${plan.journeyKey}, ${plan.journeyRevision},
        ${plan.eligiblePopulationSha256}, ${sql.json(plan)},
        ${LIFECYCLE_MEASUREMENT_PLAN_SCHEMA_VERSION},
        ${`plan-revision-${plan.planKey}-${String(plan.revision)}-${randomUUID()}`},
        ${canonicalSha256(plan)}, ${operator.id},
        ${new Date(options.declaredAtMs ?? Date.now() - PLAN_DECLARED_AGO_MS).toISOString()}
      )
    `;
    return plan;
  }

  /**
   * Plan keys that reach result admission. Each one gets a connection whose
   * provider is `providerFor(planKey)`, so it needs its own cited record: the
   * digest has to be attested by a provider observation from the connection
   * that owns the plan.
   */
  const sourcePlanKeys = [
    "onboarding-holdout",
    "replay-plan",
    "contradiction-plan",
    "immutable-result-plan",
    "concurrent-plan",
    "racing-win-plan",
    "racing-contradiction-plan",
    "supersession-plan",
    "foreign-conn",
    "foreign-evidence",
    "post-hoc-plan",
    "post-hoc-replay",
    "recycled-key-plan",
    "authored-source-plan",
    "foreign-provider-source-plan",
    "stale-source-plan",
    "foreign-population-plan",
    "sequential-readout-plan",
    "settled-plan",
    "reread-period-plan",
    "backwards-readout-plan",
    "privacy-plan",
    "canary-plan",
    "classifier-plan",
    "ordering-plan",
    "provenance-plan",
    "stale-plan-schema",
    "stale-snapshot-schema",
    "tampered-plan-digest",
    "tampered-snapshot-digest",
    "rewritten-verdict-plan",
    "rewritten-evidence-plan",
    "replayed-evidence-plan",
    "forged-evidence-plan",
    "swapped-plan-document",
    "rehashed-plan-revision",
    "backdated-declaration",
    "mismatched-evaluator",
    "stale-prior-look",
    "catalogue-plan",
    "unreconciled-export-plan",
    "foreign-configuration-plan",
    "connection-change-plan",
    "guardrail-harm-plan",
    "self-attested-export-plan",
    "foreign-assignment-plan",
  ] as const;

  /**
   * A resolvable, non-derived source record per application and plan key,
   * attesting the provider export digest this application's snapshots declare:
   * a citation that does not rehydrate, does not attest the result, or was
   * produced by another system is inconclusive.
   */
  const sourceEvidenceIds = new Map<string, string>();
  const sourceDigests = new Map<string, string>();

  function sourceEvidence(applicationId: string, planKey: string): string {
    const id = sourceEvidenceIds.get(`${applicationId}:${planKey}`);
    if (!id) throw new Error(`source evidence for ${planKey} was not seeded`);
    return id;
  }

  function sourceDigest(applicationId: string): string {
    const digest = sourceDigests.get(applicationId);
    if (!digest) throw new Error("source digest was not seeded");
    return digest;
  }

  async function createConnection(
    applicationId: string,
    planKey = "onboarding-holdout",
  ) {
    const connection = await connections.create(
      applicationId,
      {
        scope: "application",
        provider: providerFor(planKey),
        displayName: "Statsig",
        capabilities: [lifecycleMeasurementCapability],
        secretRef: "STATSIG_CREDENTIAL",
        grantedScopes: [lifecycleMeasurementScope],
        // The identity the provider is asked about and the export retains. The
        // shape is graded before the read: an address, a telephone number, an
        // account number, and a subject handle are refused here rather than
        // sent and stored.
        accountIdentity: "experiment/onboarding-holdout",
        manifestRevision: lifecycleMeasurementAdapterRevision(
          providerFor(planKey),
        ),
        enabled: true,
      },
      operator.id,
    );
    await connections.recordHealth(applicationId, connection.id, {
      status: "healthy" as const,
      code: null,
      message: null,
      retryAt: null,
    });
    return IntegrationConnectionIdSchema.parse(connection.id);
  }

  /**
   * A company-scoped connection this application can see but does not own. The
   * collection worker reads a result only through a connection scoped to the
   * selected application, so a plan recorded against this one could never be
   * collected: the connection is the defect a case is about, not the plan.
   */
  async function createPortfolioConnection(
    applicationId: string,
    planKey = "portfolio-holdout",
  ): Promise<string> {
    const connection = await connections.create(
      applicationId,
      {
        scope: "portfolio",
        provider: providerFor(planKey),
        displayName: "Statsig portfolio",
        capabilities: [lifecycleMeasurementCapability],
        secretRef: "STATSIG_CREDENTIAL",
        grantedScopes: [lifecycleMeasurementScope],
        accountIdentity: "experiment/portfolio-holdout",
        manifestRevision: lifecycleMeasurementAdapterRevision(
          providerFor(planKey),
        ),
        enabled: true,
      },
      operator.id,
    );
    return IntegrationConnectionIdSchema.parse(connection.id);
  }

  async function recordEvidence(
    applicationId: string,
    source = "integration:statsig:provider_export",
    provenanceSha256: readonly string[] = [],
    provenanceSource = "statsig:export",
    provenanceKind: "upstream" | "tool" | "human" = "upstream",
    observedAt = new Date().toISOString(),
  ): Promise<Evidence> {
    const id = randomUUID();
    const content = { kind: "lifecycle-measurement-test" as const, id };
    return evidence.record({
      id,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: new Date().toISOString(),
      createdBy: { kind: "service" as const, id: "test" },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: provenanceSha256.map((digest) => ({
        kind: provenanceKind,
        source: provenanceSource,
        observedAt,
        contentSha256: digest,
        revision: null,
      })),
      source,
      observedAt,
      content,
      contentSha256: canonicalSha256(content),
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });
  }

  /**
   * The provider export one readout is normalized from, recorded by a service
   * and attested in its provenance by the connection's provider at the instant
   * the readout reports. Its payload is the projection of the readout, so a
   * verdict can be recomputed from the durable record that carries it, and the
   * readout cites it under the digest of that payload.
   */
  async function recordProviderExport(
    applicationId: string,
    plan: ReturnType<typeof planDraft>,
    value: LifecycleMeasurementFixture,
    defect: CitedRecordDefect = {},
    arms?: unknown,
    configuration?: unknown,
  ): Promise<{ id: string; contentSha256: string; observedAt: string }> {
    const content = providerExportPayload(value, plan, arms, configuration);
    // The instant the readout reports, which the provider observation shares:
    // an export observed after the result it carries is refused. The record's
    // own timestamp stays the readout's instant; a case that is about a stale
    // export moves the provider observation instead, which is the instant that
    // vouches for the numbers.
    const observedAt = value.observedAt;
    const recorded = await evidence.record({
      id: randomUUID(),
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: observedAt,
      createdBy: { kind: "service" as const, id: "statsig-adapter" },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [
        {
          kind: defect.provenanceKind ?? "tool",
          source: defect.provenanceSource ?? providerFor(value.planKey),
          observedAt: defect.provenanceObservedAt ?? observedAt,
          contentSha256:
            defect.provenanceNames === "own_content"
              ? canonicalSha256(content)
              : PROVIDER_RESPONSE_SHA256,
          revision: null,
        },
      ],
      source: LIFECYCLE_MEASUREMENT_PROVIDER_EXPORT_SOURCE,
      observedAt,
      content: JSON.parse(JSON.stringify(content)) as JsonValue,
      contentSha256: canonicalSha256(content),
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });
    return {
      id: recorded.id,
      contentSha256: recorded.contentSha256,
      observedAt: recorded.observedAt,
    };
  }

  /**
   * The attestation of one normalized readout, recorded by the reader that
   * normalized it. Its own provenance is a derived edge to the export record it
   * was normalized from — the record the provider does attest — rather than a
   * claim that the provider observed a digest this repository computed. The
   * evaluator refuses a result whose readout no such chain vouches for, so a
   * snapshot is only admissible once this record exists and is cited.
   */
  async function recordReadoutAttestation(
    applicationId: string,
    value: LifecycleMeasurementFixture,
    connectionId: string,
    exportRecord: { id: string; contentSha256: string; observedAt: string },
  ): Promise<string> {
    const id = randomUUID();
    const content = {
      kind: LIFECYCLE_MEASUREMENT_READOUT_ATTESTATION_KIND,
      provider: value.provider,
      connectionId,
      adapterRevision: value.adapterRevision,
      sourceSha256: value.sourceSha256,
      resultSha256: value.resultSha256,
    };
    // The instant the readout reports, which the provider attestation shares:
    // an attestation drawn after the result it vouches for proves nothing.
    const observedAt = value.observedAt;
    return (
      await evidence.record({
        id,
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId,
        applicationId,
        createdAt: observedAt,
        // A service writes it; an operator-authored record cannot attest a
        // readout at all.
        createdBy: { kind: "service" as const, id: "statsig-adapter" },
        traceId: randomUUID(),
        causationId: null,
        correlationId: null,
        provenance: [
          {
            kind: "evidence" as const,
            source: exportRecord.id,
            observedAt: exportRecord.observedAt,
            contentSha256: exportRecord.contentSha256,
            revision: null,
          },
        ],
        source: LIFECYCLE_MEASUREMENT_READOUT_SOURCE,
        observedAt,
        content,
        contentSha256: canonicalSha256(content),
        confidence: 1,
        sensitivity: "internal",
        artifactId: null,
        expiresAt: null,
      })
    ).id;
  }

  beforeAll(async () => {
    const setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const source = readdirSync(new URL("../../db/migrations/", import.meta.url))
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) =>
        readFileSync(
          new URL(`../../db/migrations/${name}`, import.meta.url),
          "utf8",
        ),
      )
      .join("\n");
    await setup.unsafe(source);
    await setup`INSERT INTO companies (id, slug, name, status) VALUES (${companyId}, 'measurement-company', 'Measurement Company', 'active')`;
    for (const [key, id] of Object.entries(applications)) {
      const slug = `measurement-${key}`;
      await setup`
        INSERT INTO applications
          (id, company_id, slug, name, status, default_monthly_budget_micros)
        VALUES
          (${id}, ${companyId}, ${slug}, ${slug}, 'active', 1000000)
      `;
      await setup`
        INSERT INTO application_controls
          (application_id, external_actions_enabled, publishing_enabled)
        VALUES (${id}, true, true)
      `;
      await setup`
        INSERT INTO application_configurations (application_id, configuration)
        VALUES (${id}, ${setup.json({ productSummary: slug })})
      `;
    }
    sql = setup;
    await setup.end({ timeout: 5 });
    // Concurrent admission is the behaviour under test, so the pool has to be
    // able to hold more than one transaction open at a time.
    sql = postgres(databaseUrl, {
      max: 4,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });

    evidence = new PostgresEvidenceStore(sql);
    for (const id of Object.values(applications)) {
      const digest = randomBytes(32).toString("hex");
      sourceDigests.set(id, digest);
      for (const planKey of sourcePlanKeys) {
        sourceEvidenceIds.set(
          `${id}:${planKey}`,
          (
            await recordEvidence(
              id,
              "integration:statsig:provider_export",
              [digest],
              providerFor(planKey),
            )
          ).id,
        );
      }
    }
    connections = new PostgresIntegrationConnectionStore(sql);
    const applicationStore = new PostgresApplicationStore(sql);
    commands = new LifecycleOpsCommandService(
      applicationStore,
      // The audit sink is real here: the admission event is part of what this
      // suite asserts, so it must be the row the production recorder writes.
      createAuditRecorder({
        audit: new PostgresAuditStore(sql),
        logger: createLogger({
          service: "lantern-test",
          level: "info",
          destination: captureLogLine,
        }),
        service: "lantern-server",
      }),
      connections,
      evidence,
      evidence,
      new PostgresLifecycleMeasurementStore(sql),
    );
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end();
  });

  async function seedJourneyRevision(
    applicationId: string,
    connectionId: string,
    options: {
      revision?: number;
      selectionPolicySha256?: string;
      /** The journey's attribution window, which a plan's conversion window must match. */
      attributionWindowHours?: number;
      /** The metric the journey declares, which a plan's primary metric must be. */
      metricKey?: string;
      /** The guardrails the journey declares, which a plan's guardrails draw on. */
      guardrailKeys?: readonly string[];
    } = {},
  ): Promise<void> {
    const revision = options.revision ?? 1;
    const audienceEvidence = await recordEvidence(
      applicationId,
      "lifecycle:audience_dry_run",
    );
    const fixture = journey(connectionId);
    const draft = {
      ...fixture,
      revision,
      measurement: {
        ...fixture.measurement,
        ...(options.attributionWindowHours === undefined
          ? {}
          : { attributionWindowHours: options.attributionWindowHours }),
        ...(options.metricKey === undefined
          ? {}
          : { metricKey: options.metricKey }),
        ...(options.guardrailKeys === undefined
          ? {}
          : { guardrailKeys: [...options.guardrailKeys] }),
      },
    };
    await new PostgresLifecycleDeliveryStore(sql).recordRevision({
      applicationId,
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
      journeyKey: draft.journeyKey,
      revision,
      // The audience selection a plan's eligible population has to name.
      selectionPolicySha256: options.selectionPolicySha256 ?? "a".repeat(64),
      audienceEvidenceId: audienceEvidence.id,
      journey: draft,
      requestId: IdempotencyKeySchema.parse(
        `journey-revision-${String(revision)}-${randomUUID()}`,
      ),
      requestSha256: canonicalSha256(draft),
      createdBy: operator.id,
    });
  }

  /**
   * The citation rows a snapshot of one plan cites, read back from the
   * evidence store rather than from memory, so a replay that wrote a second
   * copy is visible.
   */
  async function citedEvidence(applicationId: string, planKey: string) {
    return await sql<{ id: string; source: string; content_sha256: string }[]>`
      SELECT evidence.id, evidence.source, evidence.content_sha256
        FROM lifecycle_measurement_snapshots snapshot
        JOIN evidence_records evidence
          ON evidence.application_id = snapshot.application_id
         AND evidence.id::text IN (
               SELECT jsonb_array_elements_text(
                 snapshot.snapshot->'sourceEvidenceIds'
               )
             )
       WHERE snapshot.application_id = ${applicationId}
         AND snapshot.plan_key = ${planKey}
       ORDER BY evidence.source, evidence.content_sha256
    `;
  }

  async function snapshotRows(applicationId: string, planKey: string) {
    return sql<
      {
        decision: string;
        plan_revision: number;
        provider_snapshot_id: string;
      }[]
    >`
      SELECT decision, plan_revision, provider_snapshot_id
        FROM lifecycle_measurement_snapshots
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
       ORDER BY plan_revision, id
    `;
  }

  /**
   * Every durable row a refused readout would have had to commit: the snapshot
   * under its plan key, the result evidence written beside that snapshot, and
   * the request key bound to the refused payload. A rejection that left any of
   * them behind would let a later retry replay a decision no evaluation
   * produced, so a case asserts the tables rather than only the answer.
   */
  async function committedResultRows(
    applicationId: string,
    planKey: string,
    snapshotSha256: string,
  ) {
    const rows = await sql<
      { snapshots: string; evidence: string; requests: string }[]
    >`
      SELECT
        (SELECT count(*) FROM lifecycle_measurement_snapshots
          WHERE application_id = ${applicationId}
            AND plan_key = ${planKey}) AS snapshots,
        (SELECT count(*) FROM evidence_records
          WHERE application_id = ${applicationId}
            AND source = ${LIFECYCLE_MEASUREMENT_EVIDENCE_SOURCE}
            AND content->'snapshot'->>'planKey' = ${planKey}) AS evidence,
        (SELECT count(*) FROM lifecycle_measurement_requests
          WHERE application_id = ${applicationId}
            AND request_sha256 = ${snapshotSha256}) AS requests
    `;
    return rows[0];
  }

  /** Every measurement request key the application has bound, in total. */
  async function measurementRequestCount(applicationId: string) {
    const rows = await sql<{ count: string }[]>`
      SELECT count(*) AS count FROM lifecycle_measurement_requests
       WHERE application_id = ${applicationId}
    `;
    return rows[0]?.count;
  }

  /** Shapes of the aggregate identifiers a measurement record legitimately holds. */
  const AGGREGATE_IDENTIFIER_SHAPES = [
    /^[0-9a-f]{64}$/i,
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
  ];

  /**
   * What a record's exemptions are drawn from: the application that owns it,
   * and the journey revision it is graded against when it declares one. All
   * three of the revision's own identifiers are properties of the record, so a
   * value is exempt only where that record's own configuration declares it.
   */
  type RecipientDataScope = {
    applicationId: string;
    /** The connection the record's journey revision belongs to. */
    connectionId?: string;
    /** The record's journey natural key, which its revision number is unique within. */
    journeyKey?: string;
    journeyRevision?: number;
  };

  /**
   * The adapter revisions this suite's own connections are pinned to, by exact
   * value, read from the connection manifests the production store wrote. A
   * pinned revision is provider-scoped and carries an `@`
   * (`statsig-onboarding-holdout@2026.09.12`), so an exemption by shape would
   * also excuse the mailbox-shaped string this test exists to catch: a value is
   * exempt only when a connection of the record's own application declares it,
   * and anything else carrying `@` is classified as text.
   */
  async function knownAdapterRevisions(
    scope: RecipientDataScope,
  ): Promise<ReadonlySet<string>> {
    const rows = await sql<{ manifest_revision: string }[]>`
      SELECT DISTINCT manifest_revision FROM integration_connections
       WHERE application_id = ${scope.applicationId}
    `;
    return new Set(rows.map((row) => row.manifest_revision));
  }

  /**
   * The metric keys the recorded journey revisions declare. A journey revision
   * is the system of record for the metrics its plans measure, so a key it
   * declares is product configuration rather than caller text: a metric key in
   * a measurement record that equals one is a copy of that declaration, and no
   * shape could tell the copy from a handle — `customer_voice_followup` and
   * `customer_alice_smith` are written the same way. Whether a journey revision
   * may declare a handle-shaped metric is the delivery contract's question, not
   * this canary's: what is asserted here is that measurement records carry only
   * keys a revision declares.
   */
  async function knownMetricKeys(
    scope: RecipientDataScope,
  ): Promise<ReadonlySet<string>> {
    // Scoped to the one revision that declares the record's metrics, named by
    // every identifier that makes it that revision: the application, the
    // connection, the journey's natural key, and the revision number. A
    // revision number is unique only within one journey of one connection, so a
    // scope stopping at the application and the number would take in a revision
    // of some other journey that happens to share the number — an unrelated
    // journey vouching for a key in this record, which is the opposite of what
    // a catalogue is. A scope that cannot name the revision declares nothing,
    // so it exempts nothing.
    const { applicationId, connectionId, journeyKey, journeyRevision } = scope;
    if (
      connectionId === undefined ||
      journeyKey === undefined ||
      journeyRevision === undefined
    ) {
      return new Set();
    }
    const rows = await sql<{ journey: unknown }[]>`
      SELECT journey FROM lifecycle_journey_revisions
       WHERE application_id = ${applicationId}
         AND connection_id = ${connectionId}
         AND journey_key = ${journeyKey}
         AND revision = ${journeyRevision}
    `;
    const keys = new Set<string>();
    for (const row of rows) {
      const draft = LifecycleJourneyDraftSchema.safeParse(row.journey);
      if (!draft.success) continue;
      keys.add(draft.data.measurement.metricKey);
      for (const key of draft.data.measurement.guardrailKeys) {
        keys.add(key);
      }
    }
    return keys;
  }

  /**
   * The one field that may hold a value equal to a connection's own pinned
   * revision, and the field a connection manifest carries it in. An exemption
   * that ignores where a value occurred would excuse any recorded string that
   * happens to equal a revision — including a mailbox, once a revision is
   * added whose text is one.
   */
  const ADAPTER_REVISION_KEYS = ["adapterRevision", "manifestRevision"];

  /** The fields a metric key is written in, and nowhere else. */
  const METRIC_KEY_FIELDS = ["metricKey", "primaryMetricKey"];

  /**
   * A raised-message frame: an `at` line that ends in a code location,
   * `:<line>` or `:<line>:<column>`, with or without the parentheses a frame
   * writes around a path. The path may contain parentheses of its own — a real
   * checkout path such as `/app/path (old)/x.ts` is a place in the code — so
   * only the trailing location is required, and indented text that names no
   * location — `    at alice@example.com (home)` — is not a frame and stays
   * classified instead of being stripped away.
   */
  const STACK_FRAME_SHAPE = /^\s+at .*:\d+(?::\d+)?\)?\s*$/;

  /**
   * Classifies a recorded string as recipient data, or `null` when it is not.
   * The classifier is deliberately narrow so it cannot fail on a legitimate
   * aggregate: digests, UUIDs, a pinned adapter revision in the field that
   * declares one, and a metric key the journey revision declares are excluded
   * before anything else, and only strings that are unambiguously a mailbox, a
   * dialable number, or a subject handle are reported.
   */
  function recipientShape(
    value: string,
    path: readonly string[],
    known: { revisions: ReadonlySet<string>; metrics: ReadonlySet<string> },
  ): string | null {
    const field = path[path.length - 1] ?? "";
    if (known.revisions.has(value) && ADAPTER_REVISION_KEYS.includes(field)) {
      return null;
    }
    if (known.metrics.has(value) && METRIC_KEY_FIELDS.includes(field)) {
      return null;
    }
    if (AGGREGATE_IDENTIFIER_SHAPES.some((shape) => shape.test(value))) {
      return null;
    }
    // Frames are removed before anything else is classified, so a mailbox the
    // message carries cannot hide behind them: the text
    // `alice@example.com\n  at handler (/app/dist/x.js:12:34)` is reported as
    // the mailbox it is. Only a line that carries a code location counts as a
    // frame, so `    at alice@example.com` is classified rather than erased.
    const text = value
      .split("\n")
      .filter((line) => !STACK_FRAME_SHAPE.test(line))
      .join("\n");
    if (text.includes("@")) return "a mailbox";
    const digits = text.replace(/\D/g, "");
    if (digits.length >= 7 && /^[+(\d][\d\s()+-]*\d$/.test(text)) {
      return "a dialable number";
    }
    // A number written with the dots a version uses: the same grouping the
    // contract's version field refuses, so a record that reached storage
    // through a path that did not apply the contract is still reported.
    if (/^v?\d{1,4}(?:[.-]\d{1,4}){2,3}$/.test(text) && digits.length >= 10) {
      return "a dialable number";
    }
    // The same namespace list the contract refuses, and for the same reason:
    // the canary is what reports a record that reached storage through a path
    // that did not apply the contract, so it cannot be the narrower list. It
    // matches a prefix rather than the whole value, because the handle may
    // carry several tokens — `customer_alice_smith`, `member-alice-smith` —
    // and a key written under a contact-point namespace carries the number or
    // handle it identifies the same way.
    if (
      /^(?:user|usr|uid|acct|account|device|subscriber|profile|recipient|customer|contact|member|buyer|shopper|lead|patient|employee|student|guest|attendee|person|individual|identity|handle|visitor|player|tel|phone|mobile|msisdn)[:_.-][0-9a-z]/i.test(
        text,
      )
    ) {
      return "a subject handle";
    }
    return null;
  }

  function collectRecordedStrings(value: unknown): {
    keys: string[];
    values: { path: string[]; value: string }[];
  } {
    const keys: string[] = [];
    const values: { path: string[]; value: string }[] = [];
    const walk = (child: unknown, path: string[]): void => {
      if (Array.isArray(child)) {
        for (const item of child) walk(item, path);
        return;
      }
      if (child === null || typeof child !== "object") {
        if (typeof child === "string") values.push({ path, value: child });
        return;
      }
      for (const [key, nested] of Object.entries(child)) {
        keys.push(key);
        walk(nested, [...path, key]);
      }
    };
    walk(value, []);
    return { keys, values };
  }

  /**
   * A durable record may hold aggregates and identifiers, never recipient data:
   * neither the field names nor any string value may name a person, an
   * address, or a device, at any depth.
   */
  async function assertNoRecipientData(
    record: unknown,
    label: string,
    scope: RecipientDataScope,
  ): Promise<void> {
    const known = {
      revisions: await knownAdapterRevisions(scope),
      metrics: await knownMetricKeys(scope),
    };
    const { keys, values } = collectRecordedStrings(record);
    for (const forbidden of [
      "email",
      "emailAddress",
      "address",
      "phone",
      "phoneNumber",
      "msisdn",
      "userId",
      "userIds",
      "recipientId",
      "subscriberId",
      "deviceToken",
      "externalId",
      "contactId",
    ]) {
      expect(keys, `${label} carries a ${forbidden} field`).not.toContain(
        forbidden,
      );
    }
    for (const { path, value } of values) {
      expect(
        recipientShape(value, path, known),
        `${label} carries ${value}`,
      ).toBeNull();
    }
  }

  /**
   * The aggregate half of a readout as the pinned reader normalizes it:
   * computed when the conversion window closed and observed now. Fixed rather
   * than generated, so two runs collecting one look read the identical provider
   * snapshot and the second one has to be the first one's replay.
   */
  function providerAggregate(input: {
    providerSnapshotId: string;
    observedAt: string;
    computedAt: string;
  }): LifecycleMeasurementProviderAggregate {
    return {
      providerSnapshotId: input.providerSnapshotId,
      observedAt: input.observedAt,
      status: "complete" as const,
      arms: {
        treatment: {
          assigned: 9000,
          exposed: 8550,
          conversions: 2052,
          metricValue: 0.24,
        },
        holdout: {
          assigned: 1000,
          exposed: 950,
          conversions: 209,
          metricValue: 0.22,
        },
      },
      result: {
        calculationId: randomBytes(32).toString("hex"),
        calculationVersion: "1.4.2",
        computedAt: input.computedAt,
        significance: {
          method: "two_proportion_z_test" as const,
          confidenceLevel: 0.95,
          significant: true,
          pValue: 0.008,
        },
        effect: {
          absoluteEffect: 0.02,
          relativeEffectPercent: 9.09,
          confidenceInterval: { lower: 0.005, upper: 0.035 },
        },
        guardrails: [],
        stopRuleSatisfied: true,
      },
    };
  }

  /**
   * The worker capability over the real stores with the provider substituted:
   * it answers with one fixed aggregate, so every run collecting the same look
   * reads the identical provider snapshot through the identical code path. The
   * plan, the connection, the evidence records, the admission, and the verdict
   * are all production.
   */
  function measurementCollector(input: {
    aggregate: LifecycleMeasurementProviderAggregate;
    reads?: LifecycleMeasurementResultsRequest[];
    // A reader that answers something other than what it was asked, which is
    // what the port boundary is for: the override moves one field of the answer
    // while the read stays the read the run made.
    answer?: {
      experiment?: string;
      configuration?: Partial<LifecycleMeasurementProviderConfiguration>;
    };
    // The assignment the stub provider says it aggregated under. The read does
    // not ask for one, so the answer states it here, as the plan's own record
    // holds it: the default is the assignment the fixture plans precommit, and
    // a case that moves it is an answer drawn from another assignment.
    assignmentConfigurationSha256?: string;
  }) {
    const answeredAssignment =
      input.assignmentConfigurationSha256 ?? ASSIGNMENT_CONFIGURATION_SHA256;
    const measurements = new PostgresLifecycleMeasurementStore(sql);
    return createLifecycleMeasurementCollectionHandler({
      connections,
      plans: {
        getPlanRevision: (application, key, revision) =>
          loadPlanRevisionWithSql(sql, application, key, revision),
      },
      measurementResults: () => ({
        read: async (port) => {
          input.reads?.push(port.request);
          // The answer states the measurement it computed for, which is what a
          // pinned reader refuses to disagree with: a stub that answered
          // without the configuration would be an answer nothing downstream
          // could hold to the plan.
          return {
            payload: {
              experiment: input.answer?.experiment ?? port.request.experiment,
              configuration: {
                planKey: port.request.planKey,
                planRevision: port.request.planRevision,
                planRevisionSha256: port.request.planRevisionSha256,
                primaryMetricKey: port.request.primaryMetricKey,
                eligiblePopulationSha256: port.request.eligiblePopulationSha256,
                assignedUnit: port.request
                  .assignedUnit as LifecycleMeasurementSnapshot["assignedUnit"],
                assignmentMethod: port.request
                  .assignmentMethod as LifecycleMeasurementSnapshot["assignmentMethod"],
                assignmentConfigurationSha256: answeredAssignment,
                ...input.answer?.configuration,
              },
              periodStart: port.request.exposureWindowStart,
              periodEnd: port.request.exposureWindowEnd,
              conversionWindowEnd: port.request.conversionWindowEnd,
              aggregate: input.aggregate,
            },
            aggregate: input.aggregate,
          };
        },
      }),
      ingest: (admission) =>
        ingestLifecycleMeasurementResult(
          { measurements },
          {
            applicationId: admission.applicationId,
            request: {
              idempotencyKey: admission.idempotencyKey,
              snapshot: admission.snapshot,
              traceId: admission.traceId,
              causationId: admission.causationId,
              correlationId: admission.correlationId,
            },
            actor: admission.actor,
            sourceRecords: admission.sourceRecords,
          },
        ),
    });
  }

  /**
   * A distinct run the capability works on behalf of, committed as a run row:
   * the evidence it mints carries the run as its causation, and the event log
   * references it. Two calls are two runs of one look, so their request keys
   * differ — which is the whole point of a case that reads one provider
   * snapshot twice.
   */
  async function seedMeasurementRun(input: {
    applicationId: string;
    connectionId: string;
    plan: ReturnType<typeof planDraft>;
    lookIndex: number;
  }): Promise<Run> {
    const run: Run = {
      id: randomUUID(),
      type: "run",
      schemaVersion: "1.0.0",
      companyId,
      applicationId: input.applicationId,
      createdAt: new Date().toISOString(),
      createdBy: { kind: "human" as const, id: operator.id },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [],
      role: "lifecycle-measurement-collector" as const,
      capability: lifecycleMeasurementCollectionCapability,
      status: "running" as const,
      input: {
        connectionId: IntegrationConnectionIdSchema.parse(input.connectionId),
        planKey: input.plan.planKey,
        planRevision: input.plan.revision,
        lookIndex: input.lookIndex,
      },
      parentRunId: null,
      startedAt: new Date().toISOString(),
      completedAt: null,
      output: null,
      error: null,
    };
    await sql`
      INSERT INTO agent_runs (
        id, company_id, application_id, role, capability, status, input,
        idempotency_key, trace_id, requested_by_kind, requested_by_id, started_at
      ) VALUES (
        ${run.id}, ${companyId}, ${input.applicationId}, ${run.role},
        ${run.capability}, 'running', ${sql.json(run.input)},
        ${`lifecycle-measurement-${run.id}`}, ${run.traceId}, 'human',
        ${operator.id}, now()
      )
    `;
    return run;
  }

  async function collectMeasurement(
    handler: ReturnType<typeof createLifecycleMeasurementCollectionHandler>,
    run: Run,
  ): Promise<{
    value: Awaited<
      ReturnType<ReturnType<typeof createLifecycleMeasurementCollectionHandler>>
    >;
    stages: string[];
  }> {
    const stages: string[] = [];
    const value = await handler({
      run,
      progress: async (payload) =>
        void stages.push((payload as { stage: string }).stage),
      isCancellationRequested: async () => false,
    });
    return { value, stages };
  }

  // The runtime hands its execution path to the transport, so capturing that
  // path is how this suite drives a run through the runtime's own state
  // machine instead of calling the handler directly. Everything but that path
  // is left unimplemented on purpose: nothing here queues, cancels, or recovers
  // anything.
  class CapturingTransport implements AgentTransport {
    handler: AgentJobHandler | null = null;

    async start(): Promise<void> {}
    async stop(): Promise<void> {}
    async enqueue(): Promise<string> {
      throw new Error("the composed worker does not enqueue runs");
    }
    async work(handler: AgentJobHandler): Promise<void> {
      this.handler = handler;
    }
    async cancel(): Promise<void> {}
    async recover(): Promise<AgentTaskState> {
      return "created";
    }
    async health(): Promise<{ ready: boolean; queueDepth: number }> {
      return { ready: true, queueDepth: 0 };
    }
    async execute(runId: string): Promise<void> {
      if (!this.handler) {
        throw new Error("the composing runtime was not started");
      }
      await this.handler({ jobId: runId, runId, retryCount: 0, retryLimit: 0 });
    }
  }

  it("classifies the shapes a durable record must never carry", async () => {
    const applicationId = applications.main;
    const connectionId = await createConnection(
      applicationId,
      "classifier-plan",
    );
    const [connection] = await sql<{ manifest_revision: string }[]>`
      SELECT manifest_revision FROM integration_connections
       WHERE application_id = ${applicationId} AND id = ${connectionId}
    `;
    const pinnedRevision = connection?.manifest_revision;
    if (!pinnedRevision) {
      throw new Error("the classifier connection was not pinned to a revision");
    }
    // A metric whose words open with a subject namespace, declared by this
    // suite's own journey revision: the catalogue is what makes it a metric.
    const declaredMetricKey = "customer_voice_followup";
    await seedJourneyRevision(applicationId, connectionId, {
      metricKey: declaredMetricKey,
    });
    const known = {
      revisions: await knownAdapterRevisions({ applicationId }),
      metrics: await knownMetricKeys({
        applicationId,
        connectionId: IntegrationConnectionIdSchema.parse(connectionId),
        journeyKey: "onboarding-day-1",
        journeyRevision: 1,
      }),
    };
    const canary = "alice.smith@example.com";

    // A pinned revision is exempt by exact value in the field that declares it,
    // and nowhere else: the same literal with a mailbox where the provider
    // belongs is a mailbox, and so is the pinned revision in another field.
    expect(known.revisions.has(pinnedRevision)).toBe(true);
    expect(
      recipientShape(pinnedRevision, ["snapshot", "adapterRevision"], known),
    ).toBeNull();
    expect(
      recipientShape(
        `alice.smith@${LIFECYCLE_MEASUREMENT_ADAPTER_REVISION}`,
        ["snapshot", "adapterRevision"],
        known,
      ),
    ).toBe("a mailbox");
    expect(
      recipientShape(pinnedRevision, ["snapshot", "calculationVersion"], known),
    ).toBe("a mailbox");

    // A declared metric key is exempt by exact value in a metric key field, and
    // nowhere else: a handle no journey revision declares is a handle, and a
    // catalogued key written in another field is not exempt.
    expect(known.metrics.has(declaredMetricKey)).toBe(true);
    expect(
      recipientShape(
        declaredMetricKey,
        ["plan", "primaryMetric", "metricKey"],
        known,
      ),
    ).toBeNull();
    expect(
      recipientShape(
        declaredMetricKey,
        ["snapshot", "primaryMetricKey"],
        known,
      ),
    ).toBeNull();
    expect(recipientShape(declaredMetricKey, ["plan", "planKey"], known)).toBe(
      "a subject handle",
    );
    expect(
      recipientShape(
        "customer_alice_smith",
        ["plan", "primaryMetric", "metricKey"],
        known,
      ),
    ).toBe("a subject handle");

    // A frame is an `at` line that carries a code location. An indented line
    // that names none is recorded text, so stripping it would erase the
    // mailbox it holds.
    expect(
      recipientShape(
        "Error: boom\n    at handler (/app/x.ts:1)",
        ["message"],
        known,
      ),
    ).toBeNull();
    expect(
      recipientShape(
        `${canary}\n    at handler (/app/x.ts:1)`,
        ["message"],
        known,
      ),
    ).toBe("a mailbox");
    expect(recipientShape("    at alice@example.com", ["message"], known)).toBe(
      "a mailbox",
    );
    // Parentheses are only a frame when they carry a code location: a
    // parenthesized word is not a place in the code, so it does not hide the
    // mailbox or the number beside it.
    expect(
      recipientShape("    at alice@example.com (home)", ["message"], known),
    ).toBe("a mailbox");
    expect(recipientShape("(555) 123-4567", ["message"], known)).toBe(
      "a dialable number",
    );
    expect(
      recipientShape(
        `${canary}\n    at handler (/app/path (old)/x.ts:1:2)`,
        ["message"],
        known,
      ),
    ).toBe("a mailbox");
    // A frame that is nothing but a frame stays a frame even when the path
    // carries parentheses of its own.
    expect(
      recipientShape(
        "    at handler (/app/path (old)/x.ts:1:2)",
        ["message"],
        known,
      ),
    ).toBeNull();
    expect(
      recipientShape(
        "user:1234567890\n    at handler (/app/x.ts:1)",
        ["message"],
        known,
      ),
    ).toBe("a subject handle");
    expect(recipientShape("account-alice", ["plan", "planKey"], known)).toBe(
      "a subject handle",
    );
    // A key is not only stored: it names the row in audit, progress, and
    // adapter logs and travels to the provider, so a number written into one
    // under a contact-point namespace is reported wherever a handle is.
    expect(
      recipientShape("phone-972501234567", ["plan", "planKey"], known),
    ).toBe("a subject handle");
    expect(recipientShape("tel-alice", ["snapshot", "journeyKey"], known)).toBe(
      "a subject handle",
    );

    // A number written with the dots a version uses is a number, not a version.
    expect(
      recipientShape(
        "1234.567.8901",
        ["snapshot", "calculationVersion"],
        known,
      ),
    ).toBe("a dialable number");
    expect(
      recipientShape("2026.09.12", ["snapshot", "calculationVersion"], known),
    ).toBeNull();
  });

  it("admits an admissible candidate win and lists it", async () => {
    const applicationId = applications.main;
    const connectionId = await createConnection(applicationId);
    await seedJourneyRevision(applicationId, connectionId);

    const plan = await seedPlanRevision(applicationId, connectionId);
    const request = await ingestRequest(applicationId, plan);
    const result = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );

    expect(result.decision.decision).toBe("candidate_win");
    expect(result.decision.admissible).toBe(true);
    expect(result.decision.allowedUses).toEqual([
      "experiment_decision_evidence",
    ]);

    const portfolio = await commands.listLifecycleMeasurements(applicationId);
    expect(portfolio.plans).toHaveLength(1);
    expect(portfolio.results).toHaveLength(1);
    expect(portfolio.results[0]?.evidenceId).toBe(result.evidenceId);
    expect(portfolio.results[0]?.decision.decision).toBe("candidate_win");
    expect(portfolio.results[0]?.status).toBe("complete");
    expect(portfolio.plans[0]?.eligiblePopulationSha256).toBe("a".repeat(64));

    // The admitted evidence is the aggregate record: no recipient-level keys
    // or values reached the immutable store.
    const rows = await sql<{ content: unknown }[]>`
      SELECT content FROM evidence_records
       WHERE application_id = ${applicationId} AND id = ${result.evidenceId}
    `;
    expect(rows).toHaveLength(1);
    await assertNoRecipientData(rows[0]?.content, "evidence content", {
      applicationId,
      connectionId: IntegrationConnectionIdSchema.parse(plan.connectionId),
      journeyKey: plan.journeyKey,
      journeyRevision: plan.journeyRevision,
    });
  });

  it("keeps recipient-shaped data out of evidence, audit metadata, and memory", async () => {
    const applicationId = applications.main;
    const planKey = "privacy-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);

    // The request key is the one caller-authored string on this path, so it
    // stands in for a hostile caller. Revision 1 is recorded through the
    // production command, which is what writes the plan audit row; its window
    // opens in the future, because a plan declared after its own window opened
    // is refused rather than recorded. Revision 2 is the design that preceded
    // the measured period, and the result is admitted against it.
    const requestKey = IdempotencyKeySchema.parse(
      `lifecycle-holdout-plan-${randomUUID()}`,
    );
    const recorded = await commands.recordLifecycleMeasurementPlan(
      applicationId,
      {
        idempotencyKey: requestKey,
        plan: planDraft(connectionId, {
          planKey,
          firstExposureWindowStart: new Date(
            Date.now() + 24 * HOUR_MS,
          ).toISOString(),
        }),
      },
      operator.id,
    );
    expect(recorded.replayed).toBe(false);

    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
      revision: 2,
    });
    const result = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan),
      operator.id,
    );
    expect(result.decision.decision).toBe("candidate_win");

    const auditRows = await sql<{ event_type: string; metadata: unknown }[]>`
      SELECT event_type, metadata
        FROM audit_events
       WHERE application_id = ${applicationId}
         AND metadata->>'planKey' = ${planKey}
       ORDER BY event_type
    `;
    expect(auditRows.map((row) => row.event_type)).toEqual([
      "lifecycle.measurement_plan.recorded",
      "lifecycle.measurement_result_recorded",
    ]);
    for (const row of auditRows) {
      await assertNoRecipientData(row.metadata, `audit ${row.event_type}`, {
        applicationId,
        connectionId: IntegrationConnectionIdSchema.parse(plan.connectionId),
        journeyKey: plan.journeyKey,
        journeyRevision: plan.journeyRevision,
      });
    }
    // The key identifies the recording for support as a digest; the raw text
    // never lands in a durable operational record.
    const serialized = JSON.stringify(auditRows);
    expect(serialized).not.toContain(requestKey);
    expect(serialized).toContain(canonicalSha256(requestKey));

    const evidenceRows = await sql<{ content: unknown }[]>`
      SELECT content FROM evidence_records
       WHERE application_id = ${applicationId} AND id = ${result.evidenceId}
    `;
    expect(evidenceRows).toHaveLength(1);
    await assertNoRecipientData(evidenceRows[0]?.content, "evidence content", {
      applicationId,
      connectionId: IntegrationConnectionIdSchema.parse(plan.connectionId),
      journeyKey: plan.journeyKey,
      journeyRevision: plan.journeyRevision,
    });

    // Mnemon is derived memory; a measurement aggregate is evidence for the
    // experiment decision service, so nothing links it into memory and no
    // projection is queued behind it.
    const links = await sql<{ count: string }[]>`
      SELECT count(*) AS count FROM memory_evidence
       WHERE evidence_id = ${result.evidenceId}
    `;
    expect(links[0]?.count).toBe("0");

    // Audit dual-writes the event and reports a failed sink. These lines are
    // where untrusted caller text would leak if the
    // recorder logged its payload. Drive the failure and read what was written
    // rather than assuming a silent logger hides it.
    const failureLogs: string[] = [];
    const failingRecorder = createAuditRecorder({
      audit: {
        record: async () => {
          throw new Error("audit sink unavailable");
        },
      },
      logger: createLogger({
        service: "lantern-test",
        level: "info",
        destination: { write: (line: string) => failureLogs.push(line) },
      }),
      service: "lantern-server",
    });
    await failingRecorder({
      eventType: "lifecycle.measurement_result_recorded",
      message: "Lifecycle measurement result recorded",
      applicationId,
      metadata: { planKey, requestKeySha256: canonicalSha256(requestKey) },
    });
    expect(failureLogs).toHaveLength(2);
    const failureLine =
      failureLogs.find((line) => line.includes('"audit.write_failed"')) ?? "";
    expect(
      failureLogs.filter(
        (line) =>
          JSON.parse(line).eventType ===
          "lifecycle.measurement_result_recorded",
      ),
    ).toHaveLength(1);
    // The line names the event and the failed sink, and carries the key as the
    // digest the audit row carries rather than the caller's raw text.
    expect(failureLine).toContain("audit.write_failed");
    expect(failureLine).toContain("lifecycle.measurement_result_recorded");
    expect(failureLine).not.toContain(requestKey);
    for (const line of [...capturedLogLines, ...failureLogs]) {
      await assertNoRecipientData(JSON.parse(line), "log line", {
        applicationId,
      });
    }
  });

  it("refuses recipient-shaped text in every writable string field", async () => {
    const applicationId = applications.main;
    const planKey = "canary-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });

    // The classifier's own counterexamples are asserted in the test above;
    // this one measures the writable fields of the command itself.
    //
    // A mailbox, a subject handle, a dialable number written with the dots a
    // version uses, a number written into a key under a contact-point
    // namespace, and an opaque token: each shape a durable record must never
    // carry, and none of them a value any of these fields could legitimately
    // hold.
    const canaries = [
      "alice.smith@example.com",
      "customer-alice",
      "555.123.4567",
      "phone-972501234567",
      "9f2b7c1d4e5a6b7c8d9e0f1a2b3c4d5e",
    ];

    // Each canary in every field the caller can write. Each is either refused
    // by the field's own contract or, if a field could hold it, must never
    // reach a durable record; both outcomes are asserted below rather than
    // assumed, so the privacy claim is measured field by field.
    const planPatches = (canary: string): Record<string, unknown>[] => [
      { planKey: canary },
      { journeyKey: canary },
      { eligiblePopulationSha256: canary },
      { firstExposureWindowStart: canary },
      // A metric key is the one identity a catalogue resolves, so a canary here
      // is refused by the journey revision's declaration rather than by the
      // field's own contract.
      { primaryMetric: { metricKey: canary, direction: "increase" as const } },
    ];
    const snapshotPatches = (canary: string): Record<string, unknown>[] => [
      { provider: canary },
      { adapterRevision: canary },
      { providerSnapshotId: canary },
      { sourceSha256: canary },
      { observedAt: canary },
      { planKey: canary },
      { journeyKey: canary },
      { primaryMetricKey: canary },
      { exposureWindowStart: canary },
      { conversionWindowEnd: canary },
      { sourceEvidenceIds: [canary] },
      { result: { calculationId: canary } },
      { result: { calculationVersion: canary } },
      { result: { computedAt: canary } },
      {
        result: {
          significance: {
            method: canary,
            confidenceLevel: 0.95,
            significant: true,
            pValue: 0.008,
          },
        },
      },
      {
        result: {
          guardrails: [
            { metricKey: canary, treatmentValue: 0.2, holdoutValue: 0.2 },
          ],
        },
      },
    ];

    // Read after every attempt rather than once before the loop: a command that
    // persists the canary and then throws is a leak, and a snapshot taken
    // before the requests cannot see it.
    const durableRecords = () => sql<{ record: unknown }[]>`
      SELECT content AS record FROM evidence_records
       WHERE application_id = ${applicationId}
      UNION ALL
      SELECT metadata AS record FROM audit_events
       WHERE application_id = ${applicationId}
      UNION ALL
      SELECT plan AS record FROM lifecycle_measurement_plans
       WHERE application_id = ${applicationId}
    `;
    let refused = 0;
    for (const canary of canaries) {
      const plans = planPatches(canary);
      const snapshots = snapshotPatches(canary);
      for (const patch of plans) {
        await expect(
          commands.recordLifecycleMeasurementPlan(
            applicationId,
            {
              idempotencyKey: IdempotencyKeySchema.parse(
                `canary-plan-${randomUUID()}`,
              ),
              plan: planDraft(connectionId, { planKey, ...patch }),
            },
            operator.id,
          ),
        ).rejects.toThrow();
        refused += 1;
      }
      for (const patch of snapshots) {
        await expect(
          commands.ingestLifecycleMeasurementResult(
            applicationId,
            snapshotRequest(applicationId, plan, {
              snapshotPatches: patch,
            }),
            operator.id,
          ),
        ).rejects.toThrow();
        refused += 1;
      }
      // Nothing was recorded for any refused request, and the canary is nowhere
      // in what the seeded revision already committed: not in evidence, not in
      // the audit trail, and not in a plan row.
      expect(JSON.stringify(await durableRecords())).not.toContain(canary);
    }
    expect(refused).toBe(
      canaries.length * (planPatches("x").length + snapshotPatches("x").length),
    );

    const planRows = await sql<{ count: string }[]>`
      SELECT count(*) AS count FROM lifecycle_measurement_plans
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;
    expect(planRows[0]?.count).toBe("1");
    const snapshots = await sql<{ count: string }[]>`
      SELECT count(*) AS count FROM lifecycle_measurement_snapshots
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;
    expect(snapshots[0]?.count).toBe("0");
  });

  it("resolves metric identity against the catalogue rather than the shape of a name", async () => {
    const applicationId = applications.main;
    const planKey = "catalogue-plan";
    const connectionId = await createConnection(applicationId, planKey);
    // A metric and a guardrail whose words open with a subject namespace, which
    // is also how a handle is written: the journey revision declares them, so
    // they are a catalogued measurement rather than a guess about the spelling.
    const metricKey = "customer_voice_followup";
    const guardrailKey = "member_retention_rate";
    await seedJourneyRevision(applicationId, connectionId, {
      metricKey,
      guardrailKeys: [guardrailKey],
    });

    // Revision 1 is recorded through the production command, which is where the
    // catalogue is resolved. Its window opens in the future, because a plan
    // declared after its own window opened is refused rather than recorded.
    const recorded = await commands.recordLifecycleMeasurementPlan(
      applicationId,
      {
        idempotencyKey: IdempotencyKeySchema.parse(
          `lifecycle-catalogue-plan-${randomUUID()}`,
        ),
        plan: planDraft(connectionId, {
          planKey,
          firstExposureWindowStart: new Date(
            Date.now() + 24 * HOUR_MS,
          ).toISOString(),
          primaryMetric: { metricKey, direction: "increase" as const },
          guardrails: [
            {
              metricKey: guardrailKey,
              direction: "decrease" as const,
              maxDegradationPercent: 10,
            },
          ],
        }),
      },
      operator.id,
    );
    expect(recorded.replayed).toBe(false);

    // A key no journey revision declares is refused at the mutation boundary:
    // its spelling is the shape a handle arrives in, and only the catalogue can
    // tell a metric from a handle.
    const uncatalogued = "customer_alice_smith";
    await expect(
      commands.recordLifecycleMeasurementPlan(
        applicationId,
        {
          idempotencyKey: IdempotencyKeySchema.parse(
            `lifecycle-uncatalogued-plan-${randomUUID()}`,
          ),
          plan: planDraft(connectionId, {
            planKey: "uncatalogued-plan",
            firstExposureWindowStart: new Date(
              Date.now() + 24 * HOUR_MS,
            ).toISOString(),
            primaryMetric: {
              metricKey: uncatalogued,
              direction: "increase" as const,
            },
          }),
        },
        operator.id,
      ),
    ).rejects.toThrow(LifecycleMeasurementMetricNotCataloguedError);

    // Revision 2 is the design that preceded the measured period, so it is
    // seeded as committed; the readout that measures it is admitted against the
    // catalogue the plan declares and reaches a verdict with those keys.
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
      revision: 2,
      primaryMetric: { metricKey, direction: "increase" as const },
      guardrails: [
        {
          metricKey: guardrailKey,
          direction: "decrease" as const,
          maxDegradationPercent: 10,
        },
      ],
    });
    const admitted = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan, {
        snapshotPatches: {
          result: {
            guardrails: [
              {
                metricKey: guardrailKey,
                treatmentValue: 0.2,
                holdoutValue: 0.2,
              },
            ],
          },
        },
      }),
      operator.id,
    );
    expect(admitted.decision.decision).toBe("candidate_win");

    // A result naming a primary metric or a guardrail the plan does not
    // precommit is refused before anything is written: the name would otherwise
    // become part of immutable evidence with nothing vouching for it.
    for (const patches of [
      { primaryMetricKey: uncatalogued },
      {
        result: {
          guardrails: [
            { metricKey: uncatalogued, treatmentValue: 0.2, holdoutValue: 0.2 },
          ],
        },
      },
    ]) {
      await expect(
        commands.ingestLifecycleMeasurementResult(
          applicationId,
          snapshotRequest(applicationId, plan, {
            snapshotPatches: patches,
          }),
          operator.id,
        ),
      ).rejects.toThrow(LifecycleMeasurementMetricNotCataloguedError);
    }

    const counts = await sql<{ plans: number; snapshots: number }[]>`
      SELECT (
               SELECT count(*)::int FROM lifecycle_measurement_plans
                WHERE application_id = ${applicationId} AND plan_key = ${planKey}
             ) AS plans,
             (
               SELECT count(*)::int FROM lifecycle_measurement_snapshots
                WHERE application_id = ${applicationId} AND plan_key = ${planKey}
             ) AS snapshots
    `;
    expect(counts[0]?.plans).toBe(2);
    expect(counts[0]?.snapshots).toBe(1);

    // The catalogue key is what the records carry, the uncatalogued name is
    // nowhere durable, and what was written is free of recipient data even
    // though the key it holds is shaped like a handle.
    const records = await sql<{ record: unknown }[]>`
      SELECT plan AS record FROM lifecycle_measurement_plans
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
      UNION ALL
      SELECT snapshot AS record FROM lifecycle_measurement_snapshots
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
      UNION ALL
      SELECT content AS record FROM evidence_records
       WHERE application_id = ${applicationId}
    `;
    const serialized = JSON.stringify(records);
    expect(serialized).toContain(metricKey);
    expect(serialized).not.toContain(uncatalogued);
    for (const row of records) {
      await assertNoRecipientData(row.record, "measurement record", {
        applicationId,
        connectionId: IntegrationConnectionIdSchema.parse(connectionId),
        journeyKey: plan.journeyKey,
        journeyRevision: plan.journeyRevision,
      });
    }
  });

  it("refuses a plan that watches none of the guardrails its revision declares", async () => {
    const applicationId = applications.main;
    const planKey = "omitted-guardrail-plan";
    const guardrailKey = "member_retention_rate";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId, {
      guardrailKeys: [guardrailKey],
    });

    // A journey revision states what its experiment has to watch, and a plan is
    // a prediction about that revision. Resolution is one-way, so a plan that
    // watches none of the declared guardrails would be committed and then draw
    // the same verdict as one that watched them and saw no movement; the
    // revision the guardrail belongs to is the one the plan measures.
    const requestsBefore = await measurementRequestCount(applicationId);
    await expect(
      commands.recordLifecycleMeasurementPlan(
        applicationId,
        {
          idempotencyKey: IdempotencyKeySchema.parse(
            `lifecycle-omitted-guardrail-plan-${randomUUID()}`,
          ),
          plan: planDraft(connectionId, {
            planKey,
            firstExposureWindowStart: new Date(
              Date.now() + 24 * HOUR_MS,
            ).toISOString(),
          }),
        },
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementMetricNotCataloguedError);
    await expect(
      commands.recordLifecycleMeasurementPlan(
        applicationId,
        {
          idempotencyKey: IdempotencyKeySchema.parse(
            `lifecycle-underpowered-plan-${randomUUID()}`,
          ),
          plan: planDraft(connectionId, {
            planKey,
            firstExposureWindowStart: new Date(
              Date.now() + 24 * HOUR_MS,
            ).toISOString(),
            guardrails: [
              {
                metricKey: guardrailKey,
                direction: "decrease" as const,
                maxDegradationPercent: 10,
              },
            ],
            minimumSamplePerArm:
              LIFECYCLE_MEASUREMENT_MINIMUM_COHORT_PER_ARM - 1,
          }),
        },
        operator.id,
      ),
    ).rejects.toThrow();

    // Neither refusal left a revision or a request key behind.
    const planRows = await sql<{ count: string }[]>`
      SELECT count(*) AS count FROM lifecycle_measurement_plans
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;
    expect(planRows[0]?.count).toBe("0");
    expect(await measurementRequestCount(applicationId)).toBe(requestsBefore);
  });

  it("refuses a plan whose journey revision the delivery port does not own", async () => {
    const applicationId = applications.main;
    const planKey = "journey-gate-plan";
    const connectionId = await createConnection(applicationId, planKey);
    const plan = () =>
      planDraft(connectionId, {
        planKey,
        firstExposureWindowStart: new Date(
          Date.now() + 24 * HOUR_MS,
        ).toISOString(),
      });
    const request = (key: string) => ({
      idempotencyKey: IdempotencyKeySchema.parse(key),
      plan: plan(),
    });

    // A plan's metric identity is resolved against the journey revision it
    // measures, so a plan naming a revision nobody recorded cannot be resolved.
    await expect(
      commands.recordLifecycleMeasurementPlan(
        applicationId,
        request(`lifecycle-unrecorded-journey-${randomUUID()}`),
        operator.id,
      ),
    ).rejects.toThrow(LifecycleMeasurementJourneyNotFoundError);

    await seedJourneyRevision(applicationId, connectionId);
    await seedJourneyRevision(applicationId, connectionId, { revision: 2 });
    // A readout is graded against the revision the delivery port currently
    // owns, so a plan measuring the superseded one is refused rather than
    // committed as a prediction that can never be graded.
    await expect(
      commands.recordLifecycleMeasurementPlan(
        applicationId,
        request(`lifecycle-superseded-journey-${randomUUID()}`),
        operator.id,
      ),
    ).rejects.toThrow(LifecycleMeasurementJourneySupersededError);

    const plans = await sql<{ count: string }[]>`
      SELECT count(*) AS count FROM lifecycle_measurement_plans
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;
    expect(plans[0]?.count).toBe("0");
  });

  it("refuses a plan measured through a connection this application does not own", async () => {
    const applicationId = applications.main;
    const planKey = "portfolio-connection-plan";
    const connectionId = await createPortfolioConnection(
      applicationId,
      planKey,
    );
    // A journey revision is recorded for the portfolio connection, so the plan
    // has a catalogue, a population, and an experiment to resolve: what refuses
    // it is the connection, not the absence of a journey.
    await seedJourneyRevision(applicationId, connectionId);

    // Collection reads a result only through a connection scoped to the
    // selected application, so a portfolio-scoped connection is one no readout
    // can ever arrive through. Both the plan and its revision are immutable, so
    // recording one would commit a prediction nothing could collect.
    const requestsBefore = await measurementRequestCount(applicationId);
    await expect(
      commands.recordLifecycleMeasurementPlan(
        applicationId,
        {
          idempotencyKey: IdempotencyKeySchema.parse(
            `lifecycle-portfolio-connection-plan-${randomUUID()}`,
          ),
          plan: planDraft(connectionId, {
            planKey,
            firstExposureWindowStart: new Date(
              Date.now() + 24 * HOUR_MS,
            ).toISOString(),
          }),
        },
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementConnectionOwnershipError);

    const planRows = await sql<{ count: string }[]>`
      SELECT count(*) AS count FROM lifecycle_measurement_plans
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;
    expect(planRows[0]?.count).toBe("0");
    expect(await measurementRequestCount(applicationId)).toBe(requestsBefore);
  });

  it("refuses a plan whose window or population is not the journey revision's", async () => {
    const applicationId = applications.main;
    // The revision owns the attribution window its audiences are measured over
    // and the audience selection it was published under, and a plan is graded
    // against both. A plan that states either differently is refused by the
    // evaluator, and since the plan and the journey revision are both immutable
    // it could never reach a verdict — so it is refused at the mutation
    // boundary rather than committed as a prediction nothing can grade.
    const recordAgainst = async (
      planKey: string,
      journey: {
        attributionWindowHours?: number;
        selectionPolicySha256?: string;
      },
    ): Promise<void> => {
      const connectionId = await createConnection(applicationId, planKey);
      await seedJourneyRevision(applicationId, connectionId, journey);
      await expect(
        commands.recordLifecycleMeasurementPlan(
          applicationId,
          {
            idempotencyKey: IdempotencyKeySchema.parse(
              `lifecycle-${planKey}-${randomUUID()}`,
            ),
            plan: planDraft(connectionId, {
              planKey,
              firstExposureWindowStart: new Date(
                Date.now() + 24 * HOUR_MS,
              ).toISOString(),
            }),
          },
          operator.id,
        ),
      ).rejects.toBeInstanceOf(LifecycleMeasurementJourneyMismatchError);
      const planRows = await sql<{ count: string }[]>`
        SELECT count(*) AS count FROM lifecycle_measurement_plans
         WHERE application_id = ${applicationId} AND plan_key = ${planKey}
      `;
      expect(planRows[0]?.count).toBe("0");
    };

    const requestsBefore = await measurementRequestCount(applicationId);
    // The revision attributes over 24 hours; the plan converts over the 72 its
    // own windows declare.
    await recordAgainst("journey-window-plan", { attributionWindowHours: 24 });
    // The revision was recorded under audience selection b…; the plan names a…
    await recordAgainst("journey-population-plan", {
      selectionPolicySha256: "b".repeat(64),
    });
    expect(await measurementRequestCount(applicationId)).toBe(requestsBefore);
  });

  it("binds the snapshot provider column to the contract's provider key", async () => {
    const applicationId = applications.main;
    const planKey = "provider-column-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const planRows = await sql<{ id: string }[]>`
      SELECT id FROM lifecycle_measurement_plans
       WHERE application_id = ${applicationId}
         AND plan_key = ${planKey}
         AND revision = ${plan.revision}
    `;
    const planId = planRows[0]?.id ?? "";
    const citation = await recordEvidence(
      applicationId,
      "integration:statsig:provider_export",
      [sourceDigest(applicationId)],
      providerFor(planKey),
    );

    // The column is the contract's `IntegrationProviderSchema`: a one-character
    // key and one at the 120-character maximum are both storable, so a
    // capability-scoped connection whose provider passes contracts is never
    // refused by the database as an unhandled failure. The document carries the
    // identities its columns do — the provider, the snapshot identity and
    // payload digest it is keyed by, and the status it reports — because the
    // table also refuses a row whose document disagrees with them.
    const observedAt = new Date();
    const insertProvider = (provider: string) => {
      const providerSnapshotId = randomBytes(32).toString("hex");
      const sourceSha256 = sourceDigest(applicationId);
      return sql`
      INSERT INTO lifecycle_measurement_snapshots (
        application_id, id, plan_id, plan_key, plan_revision, journey_key,
        journey_revision, connection_id, provider, provider_snapshot_id,
        source_sha256, snapshot_sha256, observed_at, status, decision,
        decision_detail, snapshot, snapshot_schema_version, evidence_id
      ) VALUES (
        ${applicationId}, ${randomUUID()}, ${planId}, ${planKey},
        ${plan.revision}, ${plan.journeyKey}, ${plan.journeyRevision},
        ${connectionId}, ${provider}, ${providerSnapshotId},
        ${sourceSha256}, ${canonicalSha256({ provider })},
        ${observedAt}, 'complete', 'inconclusive',
        ${sql.json({ decision: "inconclusive" })},
        ${sql.json({
          provider,
          providerSnapshotId,
          sourceSha256,
          status: "complete" as const,
          planKey,
          planRevision: plan.revision,
          journeyKey: plan.journeyKey,
          journeyRevision: plan.journeyRevision,
          observedAt: observedAt.toISOString(),
        })},
        ${LIFECYCLE_MEASUREMENT_SNAPSHOT_SCHEMA_VERSION}, ${citation.id}
      )
    `;
    };
    await insertProvider("a");
    await insertProvider(`a${"b".repeat(119)}`);
    for (const invalid of [
      // A leading digit is not a provider key...
      "1statsig",
      // ...nor is a mailbox...
      "alice@example.com",
      // ...and one character past the maximum is over the bound.
      `a${"b".repeat(120)}`,
    ]) {
      await expect(insertProvider(invalid)).rejects.toThrow(
        /lifecycle_measurement_snapshots_provider_check/,
      );
    }

    // These rows exist only to exercise the column's constraint, and the
    // portfolio read maps every admitted row in the application, so the stub
    // payloads are removed rather than left for another assertion to trip on.
    await sql`
      DELETE FROM lifecycle_measurement_snapshots
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;
  });

  it("replays the same request stably and refuses a changed payload", async () => {
    const applicationId = applications.main;
    const planKey = "replay-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const key = `lifecycle-holdout-replay-${randomUUID()}`;
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const request = await ingestRequest(applicationId, plan, { key });

    const first = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );
    const replay = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );
    expect(first.replayed).toBe(false);
    expect(replay.evidenceId).toBe(first.evidenceId);
    expect(replay.decision).toEqual(first.decision);
    // The replay answered with the committed result; it did not record one, and
    // reports that so the transport does not answer a retry as a new admission.
    expect(replay.replayed).toBe(true);
    expect(await snapshotRows(applicationId, planKey)).toHaveLength(1);

    // A replay answers what the request answered, not what the connection
    // state would allow now.
    await connections.setEnabled(applicationId, connectionId, false);
    const afterDisable = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );
    expect(afterDisable.evidenceId).toBe(first.evidenceId);
    expect(afterDisable.decision).toEqual(first.decision);

    const changed = await ingestRequest(applicationId, plan, { key });
    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        changed,
        operator.id,
      ),
    ).rejects.toBeInstanceOf(EvidenceIdempotencyConflictError);
    expect(await snapshotRows(applicationId, planKey)).toHaveLength(1);
  });

  it("refuses a request key recycled after it replayed another key's result", async () => {
    const applicationId = applications.main;
    const planKey = "recycled-key-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });

    const request = await ingestRequest(applicationId, plan);
    const first = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );
    expect(first.decision.decision).toBe("candidate_win");

    // The identical payload admitted under a second key is answered by the
    // provider snapshot, so that key must still be spent on this payload.
    const recycledKey = IdempotencyKeySchema.parse(
      `lifecycle-holdout-recycled-${randomUUID()}`,
    );
    const replayed = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      { ...request, idempotencyKey: recycledKey },
      operator.id,
    );
    expect(replayed.evidenceId).toBe(first.evidenceId);
    // Absorbed by the snapshot the first key admitted, so nothing was recorded
    // under the recycled key either.
    expect(replayed.replayed).toBe(true);

    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        {
          ...request,
          idempotencyKey: recycledKey,
          snapshot: {
            ...request.snapshot,
            observedAt: new Date(Date.now() - HOUR_MS).toISOString(),
          },
        },
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementRequestConflictError);
    expect(await snapshotRows(applicationId, planKey)).toHaveLength(1);
  });

  it("refuses a citation that no provider observation can vouch for", async () => {
    const applicationId = applications.main;

    const authoredPlanKey = "authored-source-plan";
    const authoredConnectionId = IntegrationConnectionIdSchema.parse(
      await createConnection(applicationId, authoredPlanKey),
    );
    await seedJourneyRevision(applicationId, authoredConnectionId);
    const authoredPlan = await seedPlanRevision(
      applicationId,
      authoredConnectionId,
      { planKey: authoredPlanKey },
    );
    // An operator-authored record: the generic write path is the only way to
    // produce `human` provenance, and it can never attest a provider payload.
    // The readout's citation of this record is asked for, so this is the one
    // case where the operator write path and the cited record are the same
    // record.
    const authoredResult = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, authoredPlan, {
        citedRecord: { provenanceKind: "human" },
      }),
      operator.id,
    );
    expect(authoredResult.decision.decision).toBe("inconclusive");
    expect(authoredResult.decision.admissible).toBe(false);
    expect(authoredResult.decision.issues.map((entry) => entry.code)).toContain(
      "source.attestation_missing",
    );

    const foreignPlanKey = "foreign-provider-source-plan";
    const foreignConnectionId = IntegrationConnectionIdSchema.parse(
      await createConnection(applicationId, foreignPlanKey),
    );
    await seedJourneyRevision(applicationId, foreignConnectionId);
    const foreignPlan = await seedPlanRevision(
      applicationId,
      foreignConnectionId,
      { planKey: foreignPlanKey },
    );
    // A real provider observation, but from a system that is not the provider
    // owning the plan's connection.
    const foreignResult = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, foreignPlan, {
        citedRecord: { provenanceSource: "amplitude" },
      }),
      operator.id,
    );
    expect(foreignResult.decision.decision).toBe("inconclusive");
    expect(foreignResult.decision.admissible).toBe(false);
    expect(foreignResult.decision.issues.map((entry) => entry.code)).toContain(
      "source.attestation_not_provider",
    );
  });

  it("refuses a citation drawn before the conversion window it reports on closed", async () => {
    const applicationId = applications.main;
    const planKey = "stale-source-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    // A genuine observation, from the provider that owns the connection, but
    // taken before the conversion window closed: it cannot contain the outcome
    // the result claims to measure, however fresh the record looks.
    const result = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan, {
        citedRecord: {
          provenanceObservedAt: new Date(
            Date.now() - 48 * HOUR_MS,
          ).toISOString(),
        },
      }),
      operator.id,
    );
    expect(result.decision.decision).toBe("inconclusive");
    expect(result.decision.admissible).toBe(false);
    expect(result.decision.issues.map((entry) => entry.code)).toContain(
      "source.before_window_close",
    );
  });

  it("refuses a provider observation of the record's own projection", async () => {
    const applicationId = applications.main;
    const planKey = "self-attested-export-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    // The record is written by the reader, so its byte digest is a digest of
    // Lantern's projection of the answer. A provenance naming that digest
    // claims the provider observed a payload it neither emitted nor saw, and
    // the readout that rests on it has no provider attestation at all.
    const result = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan, {
        citedRecord: { provenanceNames: "own_content" },
      }),
      operator.id,
    );
    expect(result.decision.decision).toBe("inconclusive");
    expect(result.decision.admissible).toBe(false);
    expect(result.decision.issues.map((entry) => entry.code)).toContain(
      "source.attestation_missing",
    );
  });

  it("refuses a snapshot whose arms the cited export does not report", async () => {
    const applicationId = applications.main;
    const planKey = "unreconciled-export-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });

    // The provider's retained record of this period states numbers of its own:
    // the readout cites it under the digest of its payload, and the submitted
    // snapshot claims one arm's conversions are not the ones it carries. The
    // verdict has to be recomputable from the durable record, so the two
    // disagreeing is a result no record vouches for — the export is not derived
    // from the snapshot here, which is what lets a skipped reconciliation show.
    const request = snapshotRequest(applicationId, plan);
    const arms = request.snapshot.arms as LifecycleMeasurementSnapshot["arms"];
    const result = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan, {
        snapshotPatches: { arms },
        exportedArms: {
          treatment: {
            ...arms.treatment,
            conversions: arms.treatment.conversions + 1,
          },
          holdout: arms.holdout,
        },
      }),
      operator.id,
    );

    expect(result.decision.decision).toBe("inconclusive");
    expect(result.decision.admissible).toBe(false);
    expect(result.decision.issues.map((entry) => entry.code)).toContain(
      "provider.export_unreconciled",
    );
  });

  it("refuses a snapshot whose cited export was computed for another metric", async () => {
    const applicationId = applications.main;
    const planKey = "foreign-configuration-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });

    // The numbers are the provider's and nothing here can recompute them, but
    // what they were computed for can be read back off the record that carries
    // them: an export that states another metric than the readout declares is
    // an export of a different measurement, and admitting it would let a
    // verdict be promoted on counts no record states were measured for this
    // one.
    const result = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan, {
        exportedConfiguration: { primaryMetricKey: "purchase_rate" },
      }),
      operator.id,
    );

    expect(result.decision.decision).toBe("inconclusive");
    expect(result.decision.admissible).toBe(false);
    expect(result.decision.issues.map((entry) => entry.code)).toContain(
      "provider.export_unreconciled",
    );
  });

  it("refuses a snapshot whose cited export was drawn from another assignment", async () => {
    const applicationId = applications.main;
    const planKey = "foreign-assignment-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });

    // The arms are counts of one assignment, and the identity of that
    // assignment is the provider's: a result computed under another seed, rule
    // version, or arm mapping reports the same population, unit, method, and
    // allocation as this plan and would reconcile on every one of them. The
    // plan precommitted which assignment its arms are drawn from, so an export
    // that states another one is an export of a different measurement.
    const result = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan, {
        exportedConfiguration: {
          assignmentConfigurationSha256: "9f".repeat(32),
        },
      }),
      operator.id,
    );

    expect(result.decision.decision).toBe("inconclusive");
    expect(result.decision.admissible).toBe(false);
    expect(result.decision.issues.map((entry) => entry.code)).toContain(
      "provider.export_unreconciled",
    );
  });

  it("refuses a result whose connection no longer names the plan's experiment", async () => {
    const applicationId = applications.main;
    const planKey = "connection-change-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });

    // A connection identity is updatable in place, so the experiment the plan
    // precommitted can be replaced after the plan was recorded and after the
    // worker compared the two before its read. Admission is the last door a
    // result passes through, so it is where the plan meets the connection
    // identity current at admission; without that, the plan's prediction and
    // the experiment it is graded against are two different experiments.
    await sql`
      UPDATE integration_connections
         SET account_identity = 'experiment/another-holdout'
       WHERE application_id = ${applicationId} AND id = ${connectionId}
    `;

    const requestsBefore = await measurementRequestCount(applicationId);
    const request = await ingestRequest(applicationId, plan);
    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        request,
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementExperimentMismatchError);

    // The refusal is durable as well as answered: no snapshot, no result
    // evidence, and no request key bound to the payload a retry would resubmit.
    // Counting rows bound to the payload's digest alone would read zero for a
    // request bound to some other digest, so the application's total is compared
    // as well: no row was bound, whatever digest it would have carried.
    expect(
      await committedResultRows(
        applicationId,
        planKey,
        canonicalSha256(request.snapshot),
      ),
    ).toEqual({ snapshots: "0", evidence: "0", requests: "0" });
    expect(await measurementRequestCount(applicationId)).toBe(requestsBefore);
  });

  it("takes a metric exemption only from the revision a record measures", async () => {
    const applicationId = applications.main;
    const declaring = await createConnection(applicationId, "declaring-plan");
    const unrelated = await createConnection(applicationId, "unrelated-plan");
    const declaredMetricKey = "customer_voice_followup";
    await seedJourneyRevision(applicationId, declaring, {
      metricKey: declaredMetricKey,
    });
    await seedJourneyRevision(applicationId, unrelated);

    // One application, one connection, one journey key, one revision: a
    // revision number is unique only within a journey of a connection, so a
    // scope stopping at the application and the number takes in an unrelated
    // journey's revision and lets it vouch for a key this record never had
    // declared.
    const fromOtherJourney = await knownMetricKeys({
      applicationId,
      connectionId: IntegrationConnectionIdSchema.parse(unrelated),
      journeyKey: "onboarding-day-1",
      journeyRevision: 1,
    });
    expect(fromOtherJourney.has(declaredMetricKey)).toBe(false);
    expect(
      await knownMetricKeys({
        applicationId,
        connectionId: IntegrationConnectionIdSchema.parse(declaring),
        journeyKey: "onboarding-day-1",
        journeyRevision: 1,
      }),
    ).toContain(declaredMetricKey);

    // A scope that cannot name the revision declares nothing at all.
    expect(
      (await knownMetricKeys({ applicationId, journeyRevision: 1 })).size,
    ).toBe(0);
    expect(
      recipientShape(
        declaredMetricKey,
        ["plan", "primaryMetric", "metricKey"],
        {
          revisions: await knownAdapterRevisions({ applicationId }),
          metrics: fromOtherJourney,
        },
      ),
    ).toBe("a subject handle");
  });

  it("refuses a plan declared while it waited on the journey lock past its window", async () => {
    const applicationId = applications.main;
    const planKey = "locked-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);

    // The plan's window opens shortly after the request is composed, so the
    // declaration would be in time if the instant were read when the
    // transaction began...
    const windowStart = Date.now() + 1_000;
    const requestsBefore = await measurementRequestCount(applicationId);
    const held = await sql.reserve();
    try {
      await held`BEGIN`;
      await held`SELECT pg_advisory_xact_lock(hashtextextended(${`lifecycle_journey:${applicationId}:onboarding-day-1`}, 0))`;
      const recording = commands.recordLifecycleMeasurementPlan(
        applicationId,
        {
          idempotencyKey: IdempotencyKeySchema.parse(
            `lifecycle-locked-plan-${randomUUID()}`,
          ),
          plan: planDraft(connectionId, {
            planKey,
            firstExposureWindowStart: new Date(windowStart).toISOString(),
          }),
        },
        operator.id,
      );
      // ...but the admission waits on the journey lock this transaction holds
      // across that opening, and the instant it finally reads is the one after
      // the wait. A plan committed after its exposure opened is post-hoc
      // however early its session began.
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      await held`COMMIT`;
      await expect(recording).rejects.toBeInstanceOf(
        LifecycleMeasurementPlanPostHocError,
      );
    } finally {
      await held.release();
    }

    // The wait ended in a refusal, not in a late recording: no plan row under
    // the key, and no request key bound that a retry could answer with.
    const planRows = await sql<{ count: string }[]>`
      SELECT count(*) AS count FROM lifecycle_measurement_plans
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;
    expect(planRows[0]?.count).toBe("0");
    expect(await measurementRequestCount(applicationId)).toBe(requestsBefore);
  });

  it("records a harmful guardrail reading as a stop_harm result", async () => {
    const applicationId = applications.main;
    const planKey = "guardrail-harm-plan";
    const connectionId = await createConnection(applicationId, planKey);
    const guardrailKey = "unsubscribe_rate";
    await seedJourneyRevision(applicationId, connectionId, {
      guardrailKeys: [guardrailKey],
    });
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
      guardrails: [
        {
          metricKey: guardrailKey,
          direction: "decrease" as const,
          maxDegradationPercent: 10,
        },
      ],
    });

    // A winning primary reading with a guardrail ten times its holdout value:
    // the plan precommitted that this metric must not degrade, so the effect is
    // harmful whatever the primary says.
    const result = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan, {
        snapshotPatches: {
          result: {
            guardrails: [
              {
                metricKey: guardrailKey,
                treatmentValue: 0.04,
                holdoutValue: 0.004,
              },
            ],
          },
        },
      }),
      operator.id,
    );

    expect(result.decision.decision).toBe("stop_harm");
    expect(result.decision.admissible).toBe(true);
    // A verdict that ends the experiment is evidence about what happened; it is
    // never a use another decision may promote.
    expect(result.decision.allowedUses).toEqual([]);

    const portfolio = await commands.listLifecycleMeasurements(applicationId);
    expect(
      portfolio.results.find((entry) => entry.planKey === planKey)?.decision
        .decision,
    ).toBe("stop_harm");

    const auditRows = await sql<{ metadata: unknown }[]>`
      SELECT metadata FROM audit_events
       WHERE application_id = ${applicationId}
         AND metadata->>'planKey' = ${planKey}
         AND event_type = 'lifecycle.measurement_result_recorded'
    `;
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]?.metadata).toMatchObject({
      decision: "stop_harm",
      admissible: true,
    });
  });

  it("refuses a plan population that is not the journey audience selection", async () => {
    const applicationId = applications.main;
    const planKey = "foreign-population-plan";
    const connectionId = await createConnection(applicationId, planKey);
    // The journey revision records a different audience selection than the one
    // the plan claims to measure, so the plan names a population no record in
    // this application vouches for.
    await seedJourneyRevision(applicationId, connectionId, {
      selectionPolicySha256: "b".repeat(64),
    });
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const result = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan),
      operator.id,
    );
    expect(result.decision.decision).toBe("inconclusive");
    expect(result.decision.admissible).toBe(false);
    expect(result.decision.issues.map((entry) => entry.code)).toContain(
      "population.not_journey_selection",
    );
  });

  it("admits a later readout of a period the plan has not measured", async () => {
    const applicationId = applications.main;
    const planKey = "sequential-readout-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId, {
      attributionWindowHours: 24,
    });

    // A sequential design with one-day windows analyses on its cadence, and the
    // plan's latency allowance spans more than one period, which is what lets a
    // second period be read at all: a period can only be observed once the one
    // before it has closed.
    const base = Date.now();
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
      exposureWindowHours: 24,
      conversionWindowHours: 24,
      dataLatencyAllowanceHours: 96,
      // The timeline the looks are measured against, declared before either is
      // read: the second look measures the period that opens one analysis
      // interval after this instant, which is where the first one closes.
      firstExposureWindowStart: new Date(base - 97 * HOUR_MS).toISOString(),
      // Two precommitted analyses, spaced one measured window apart, so the
      // second look measures the period that opens when the first one closes.
      // The plan commits to 90% across both looks, which is 95% for each.
      minimumConfidenceLevel: 0.9,
      stopRule: {
        kind: "sequential" as const,
        analysisIntervalHours: 48,
        plannedLooks: 2,
      },
    });
    // The first planned look measures the period that closed an hour before the
    // result is observed, and reports no effect yet, so the experiment stays
    // open.
    const firstPeriod = periodWindows(base - 97 * HOUR_MS, base + MINUTE_MS);
    const first = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan, {
        snapshotPatches: {
          ...firstPeriod.windows,
          result: {
            computedAt: firstPeriod.computedAt,
            significance: {
              method: "two_proportion_z_test" as const,
              confidenceLevel: 0.95,
              significant: false,
              pValue: 0.42,
            },
            stopRuleSatisfied: false,
          },
        },
      }),
      operator.id,
    );
    expect(first.decision.decision).toBe("continue");
    expect(first.decision.admissible).toBe(true);

    // The second look measures the next period, which opens where the first one
    // ended, so it accounts for data the plan has not looked at.
    const secondPeriod = periodWindows(
      base - 49 * HOUR_MS,
      base + 2 * MINUTE_MS,
    );
    const second = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan, {
        snapshotPatches: {
          ...secondPeriod.windows,
          result: { computedAt: secondPeriod.computedAt },
        },
      }),
      operator.id,
    );
    expect(second.decision.decision).toBe("candidate_win");
    expect(second.decision.admissible).toBe(true);
    expect(second.evidenceId).not.toBe(first.evidenceId);

    const rows = await snapshotRows(applicationId, planKey);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.decision).sort()).toEqual([
      "candidate_win",
      "continue",
    ]);
    expect(new Set(rows.map((row) => row.provider_snapshot_id)).size).toBe(2);
  });

  it("refuses a second readout once the plan revision has settled", async () => {
    const applicationId = applications.main;
    const planKey = "settled-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);

    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const first = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan),
      operator.id,
    );
    expect(first.decision.decision).toBe("candidate_win");

    const second = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan, {
        snapshotPatches: {
          observedAt: new Date(Date.now() + MINUTE_MS).toISOString(),
        },
      }),
      operator.id,
    );
    expect(second.decision.decision).toBe("inconclusive");
    expect(second.decision.admissible).toBe(false);
    expect(second.decision.issues.map((entry) => entry.code)).toContain(
      "experiment.already_decided",
    );
    expect(second.decision.allowedUses).toEqual([]);

    const rows = await snapshotRows(applicationId, planKey);
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.decision === "candidate_win")).toHaveLength(
      1,
    );
  });

  it("refuses a readout that re-measures a period already measured", async () => {
    const applicationId = applications.main;
    const planKey = "reread-period-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId, {
      attributionWindowHours: 24,
    });

    const base = Date.now();
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
      exposureWindowHours: 24,
      conversionWindowHours: 24,
      dataLatencyAllowanceHours: 96,
      // The timeline the looks are measured against, declared before either is
      // read: the second look measures the period that opens one analysis
      // interval after this instant, which is where the first one closes.
      firstExposureWindowStart: new Date(base - 97 * HOUR_MS).toISOString(),
      // Two precommitted analyses, spaced one measured window apart, so the
      // second look measures the period that opens when the first one closes.
      // The plan commits to 90% across both looks, which is 95% for each.
      minimumConfidenceLevel: 0.9,
      stopRule: {
        kind: "sequential" as const,
        analysisIntervalHours: 48,
        plannedLooks: 2,
      },
    });
    const firstPeriod = periodWindows(base - 97 * HOUR_MS, base + MINUTE_MS);
    const first = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan, {
        snapshotPatches: {
          ...firstPeriod.windows,
          result: {
            computedAt: firstPeriod.computedAt,
            significance: {
              method: "two_proportion_z_test" as const,
              confidenceLevel: 0.95,
              significant: false,
              pValue: 0.42,
            },
            stopRuleSatisfied: false,
          },
        },
      }),
      operator.id,
    );
    expect(first.decision.decision).toBe("continue");

    // A later export that slides the measured period forward by two minutes is
    // the same data observed later, not a new look: the observation instant
    // advances, so only the period it measured can refuse it. Re-reading the
    // same data until the provider reports something else is the optional
    // stopping the plan exists to rule out.
    const slidPeriod = periodWindows(
      base - 97 * HOUR_MS + 2 * MINUTE_MS,
      base + 2 * MINUTE_MS,
    );
    const second = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan, {
        snapshotPatches: {
          ...slidPeriod.windows,
          result: { computedAt: slidPeriod.computedAt },
        },
      }),
      operator.id,
    );
    expect(second.decision.admissible).toBe(false);
    expect(second.decision.issues.map((entry) => entry.code)).toContain(
      "window.already_measured",
    );
  });

  it("refuses a readout observed before a readout already admitted", async () => {
    const applicationId = applications.main;
    const planKey = "backwards-readout-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);

    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
      // Two precommitted analyses: the plan commits to 90% across them, which
      // is the 95% each analysis reports.
      minimumConfidenceLevel: 0.9,
      stopRule: {
        kind: "sequential" as const,
        analysisIntervalHours: 240,
        plannedLooks: 2,
      },
    });
    const observedAt = Date.now();
    const first = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan, {
        snapshotPatches: {
          observedAt: new Date(observedAt).toISOString(),
          result: {
            significance: {
              method: "two_proportion_z_test" as const,
              confidenceLevel: 0.95,
              significant: false,
              pValue: 0.42,
            },
            stopRuleSatisfied: false,
          },
        },
      }),
      operator.id,
    );
    expect(first.decision.decision).toBe("continue");

    const second = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan, {
        snapshotPatches: {
          observedAt: new Date(observedAt - MINUTE_MS).toISOString(),
        },
      }),
      operator.id,
    );
    expect(second.decision.admissible).toBe(false);
    expect(second.decision.issues.map((entry) => entry.code)).toContain(
      "source.not_newer",
    );
  });

  it("refuses a different result for the same provider snapshot id", async () => {
    const applicationId = applications.main;
    const planKey = "immutable-result-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);

    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const request = await ingestRequest(applicationId, plan);
    await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );

    const tampered = {
      ...request,
      idempotencyKey: IdempotencyKeySchema.parse(
        `lifecycle-holdout-${randomUUID()}`,
      ),
      snapshot: {
        ...request.snapshot,
        result: {
          ...request.snapshot.result,
          significance: {
            ...request.snapshot.result!.significance,
            pValue: 0.02,
          },
          effect: { ...request.snapshot.result!.effect, absoluteEffect: 0.01 },
        },
      },
    };
    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        tampered as typeof request,
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementSnapshotConflictError);
    expect(await snapshotRows(applicationId, planKey)).toHaveLength(1);
  });

  it("admits identical concurrent results exactly once", async () => {
    const applicationId = applications.main;
    const planKey = "concurrent-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const request = await ingestRequest(applicationId, plan);

    const settled = await Promise.allSettled(
      [0, 1, 2, 3].map(() =>
        commands.ingestLifecycleMeasurementResult(
          applicationId,
          request,
          operator.id,
        ),
      ),
    );
    const fulfilled = settled.flatMap((entry) =>
      entry.status === "fulfilled" ? [entry.value] : [],
    );
    expect(fulfilled.length).toBeGreaterThan(0);
    const evidenceIds = new Set(fulfilled.map((result) => result.evidenceId));
    expect(evidenceIds.size).toBe(1);
    expect(await snapshotRows(applicationId, planKey)).toHaveLength(1);
    const stored = await sql<{ count: string }[]>`
      SELECT count(*) AS count FROM lifecycle_measurement_snapshots
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;
    expect(stored[0]?.count).toBe("1");
    // One logical admission means one evidence record and one event: a repeat
    // that returns the committed row must not append a second immutable record.
    const admitted = await sql<{ count: string }[]>`
      SELECT count(*) AS count FROM evidence_records
       WHERE application_id = ${applicationId}
         AND id = ${[...evidenceIds][0] ?? ""}
    `;
    expect(admitted[0]?.count).toBe("1");
    // One logical admission means one admission event. A racing duplicate
    // answers with the row that already committed, so it must not record an
    // admission of its own.
    const events = await sql<{ count: string }[]>`
      SELECT count(*) AS count
        FROM audit_events
       WHERE application_id = ${applicationId}
         AND event_type IN (
           'lifecycle.measurement_result_recorded',
           'lifecycle.measurement_result.inconclusive'
         )
         AND metadata->>'planKey' = ${planKey}
    `;
    expect(events[0]?.count).toBe("1");
  });

  it("never admits two candidate wins for one plan revision under a race", async () => {
    const applicationId = applications.main;
    const planKey = "racing-win-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);

    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const settled = await Promise.allSettled([
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        await ingestRequest(applicationId, plan),
        operator.id,
      ),
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        await ingestRequest(applicationId, plan),
        operator.id,
      ),
    ]);
    for (const entry of settled) {
      if (entry.status === "rejected") {
        expect(entry.reason).toBeInstanceOf(
          LifecycleMeasurementSnapshotConflictError,
        );
      }
    }

    const rows = await snapshotRows(applicationId, planKey);
    expect(
      rows.filter((row) => row.decision === "candidate_win").length,
    ).toBeLessThanOrEqual(1);
    const wins = await sql<{ count: string }[]>`
      SELECT count(*) AS count FROM lifecycle_measurement_snapshots
       WHERE application_id = ${applicationId}
         AND plan_key = ${planKey}
         AND decision = 'candidate_win'
    `;
    expect(wins[0]?.count).toBe("1");
  });

  it("refuses a snapshot row whose plan identity or verdict it does not carry", async () => {
    // The winning verdict's uniqueness and the plan's result are enforced on
    // denormalized columns, while readers take the plan and the verdict from
    // the documents beside them. A row whose columns describe something other
    // than the rows it references would be indexed as a verdict it does not
    // carry, or claim a revision that does not exist, so the database itself
    // has to refuse the disagreement rather than leave it to every reader.
    const applicationId = applications.main;
    const planKey = "contradiction-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan),
      operator.id,
    );
    const [admitted] = await sql<{ id: string }[]>`
      SELECT id FROM lifecycle_measurement_snapshots
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;
    const admittedId = admitted?.id;
    if (!admittedId) throw new Error("fixture snapshot was not admitted");

    /**
     * A copy of the admitted snapshot with the columns a case patches and the
     * document patched to agree with them — the plan identity it copies and the
     * provider snapshot identity it is stored under. Each case gets exactly one
     * thing wrong, so the constraint it asserts is the one that refuses the
     * row; a case about the two halves of a row disagreeing states the document
     * itself instead.
     */
    const copySnapshot = (options: {
      providerSnapshotId: string;
      decision: string;
      documentDecision?: string;
      planKey?: string;
      planRevision?: number;
      /** The document this row carries, where a case is about it disagreeing. */
      document?: ReturnType<typeof sql>;
    }) => {
      const planKey = options.planKey ?? plan.planKey;
      const revision = options.planRevision ?? plan.revision;
      const documentDecision = options.documentDecision ?? options.decision;
      const identityPatch = sql`
        jsonb_set(
          jsonb_set(
            jsonb_set(
              snapshot, '{planKey}', to_jsonb(${planKey}::text)
            ),
            '{planRevision}', to_jsonb(${String(revision)}::text)
          ),
          '{providerSnapshotId}',
          to_jsonb(${options.providerSnapshotId}::text)
        )
      `;
      return sql`
      INSERT INTO lifecycle_measurement_snapshots (
        application_id, id, plan_id, plan_key, plan_revision, journey_key,
        journey_revision, connection_id, provider, provider_snapshot_id,
        source_sha256, snapshot_sha256, observed_at, status, decision,
        decision_detail, snapshot, snapshot_schema_version, evidence_id
      )
      SELECT application_id, gen_random_uuid(), plan_id, ${planKey}::text,
             ${revision}::integer, journey_key, journey_revision,
             connection_id, provider, ${options.providerSnapshotId},
             source_sha256, snapshot_sha256, observed_at, status,
             ${options.decision},
             jsonb_set(
               decision_detail, '{decision}', to_jsonb(${documentDecision}::text)
             ),
             ${options.document ?? identityPatch},
             snapshot_schema_version, evidence_id
        FROM lifecycle_measurement_snapshots
       WHERE application_id = ${applicationId} AND id = ${admittedId}
    `;
    };

    // A revision no plan row carries: the denormalized identity is bound to the
    // plan it names, not free to describe one that was never recorded. The
    // verdict is left non-winning so the identity is the only thing the row
    // gets wrong.
    await expect(
      copySnapshot({
        providerSnapshotId: "b".repeat(64),
        decision: "inconclusive",
        planRevision: plan.revision + 1,
      }),
    ).rejects.toThrow(/plan_identity_fk/);

    // The identity of one plan row under the id of another: the key and the
    // revision exist, they just belong to a different plan than the row names.
    // Two foreign keys — one for the id, one for the key and revision — would
    // each find a valid row here, so a winning verdict could be indexed under
    // one plan while claiming another's revision. The plan identity is one
    // row's, and this is the case that says so.
    const otherPlanKey = "cross-link-plan";
    const otherConnectionId = IntegrationConnectionIdSchema.parse(
      await createConnection(applicationId, otherPlanKey),
    );
    await seedJourneyRevision(applicationId, otherConnectionId);
    await seedPlanRevision(applicationId, otherConnectionId, {
      planKey: otherPlanKey,
    });
    await expect(
      copySnapshot({
        providerSnapshotId: "e".repeat(64),
        decision: "inconclusive",
        planKey: otherPlanKey,
        planRevision: 1,
      }),
    ).rejects.toThrow(/plan_identity_fk/);

    // A second win for the plan row the first one already claimed, recorded
    // under a provider snapshot of its own so only the win index can refuse it.
    await expect(
      copySnapshot({
        providerSnapshotId: "c".repeat(64),
        decision: "candidate_win",
      }),
    ).rejects.toThrow(/single_win_idx/);

    // A verdict column that disagrees with the document readers grade from.
    await expect(
      copySnapshot({
        providerSnapshotId: "d".repeat(64),
        decision: "candidate_win",
        documentDecision: "inconclusive",
      }),
    ).rejects.toThrow(/verdict_check/);

    // The identities a reader resolves the row by are columns too, and they have
    // to be the ones the document carries: the snapshot identity a repeated
    // result is recognized under, the payload digest a readout cites, and the
    // status a listing reports. A row whose column says one thing while the
    // document it grades says another answers with one result and grades
    // another, so the database refuses the disagreement here rather than
    // leaving it to every reader to notice.
    await expect(
      copySnapshot({
        providerSnapshotId: "f".repeat(64),
        decision: "inconclusive",
        document: sql`snapshot`,
      }),
    ).rejects.toThrow(/document_identity_check/);
    await expect(
      copySnapshot({
        providerSnapshotId: "1".repeat(64),
        decision: "inconclusive",
        document: sql`jsonb_set(
          snapshot, '{sourceSha256}', to_jsonb(${"2".repeat(64)}::text)
        )`,
      }),
    ).rejects.toThrow(/document_identity_check/);
    await expect(
      copySnapshot({
        providerSnapshotId: "3".repeat(64),
        decision: "inconclusive",
        document: sql`jsonb_set(
          snapshot, '{status}', to_jsonb(${"no_data"}::text)
        )`,
      }),
    ).rejects.toThrow(/document_identity_check/);
  });

  it("serialises racing different snapshots for one plan revision", async () => {
    const applicationId = applications.main;
    const planKey = "racing-contradiction-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);

    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const settled = await Promise.allSettled([
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        await ingestRequest(applicationId, plan),
        operator.id,
      ),
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        await ingestRequest(applicationId, plan),
        operator.id,
      ),
    ]);

    // Whatever the interleaving: no request may be admitted as a second win,
    // and a request that lost the race must have decided against the state the
    // winner committed rather than against state it read before the lock, so it
    // sees the winner's settled verdict.
    const decisions = settled.flatMap((entry) =>
      entry.status === "fulfilled" ? [entry.value.decision] : [],
    );
    expect(
      decisions.filter((decision) => decision.decision === "candidate_win"),
    ).toHaveLength(1);
    const refused = decisions.filter(
      (decision) => decision.decision !== "candidate_win",
    );
    expect(refused).toHaveLength(1);
    expect(refused[0]?.admissible).toBe(false);
    expect(refused[0]?.issues.map((issue) => issue.code)).toContain(
      "experiment.already_decided",
    );
    const wins = await sql<{ count: string }[]>`
      SELECT count(*) AS count FROM lifecycle_measurement_snapshots
       WHERE application_id = ${applicationId}
         AND plan_key = ${planKey}
         AND decision = 'candidate_win'
    `;
    expect(wins[0]?.count).toBe("1");
  });

  it("supersedes an older plan revision without rewriting it", async () => {
    const applicationId = applications.main;
    const planKey = "supersession-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);

    const first = await seedPlanRevision(applicationId, connectionId, {
      planKey,
      revision: 1,
    });
    const second = await seedPlanRevision(applicationId, connectionId, {
      planKey,
      revision: 2,
    });

    const newer = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, second),
      operator.id,
    );
    expect(newer.decision.decision).toBe("candidate_win");

    const older = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, first),
      operator.id,
    );
    expect(older.decision.decision).toBe("inconclusive");
    expect(older.decision.issues.map((entry) => entry.code)).toContain(
      "plan.superseded",
    );

    const rows = await snapshotRows(applicationId, planKey);
    expect(rows).toHaveLength(2);
    // The older revision's record is appended as an inconclusive result; the
    // newer revision's win is not rewritten by it.
    expect(rows.map((row) => [row.plan_revision, row.decision])).toEqual([
      [1, "inconclusive"],
      [2, "candidate_win"],
    ]);

    const portfolio = await commands.listLifecycleMeasurements(applicationId);
    const planRevisions = portfolio.plans
      .filter((entry) => entry.planKey === planKey)
      .map((entry) => entry.revision)
      .sort();
    expect(planRevisions).toEqual([1, 2]);
  });

  it("rejects a connection from another application and degrades a foreign citation", async () => {
    const applicationId = applications.main;
    const foreignApplicationId = applications.other;
    const foreignConnectionId = IntegrationConnectionIdSchema.parse(
      await createConnection(foreignApplicationId, "foreign-conn"),
    );
    const connectionId = await createConnection(
      applicationId,
      "foreign-evidence",
    );
    await seedJourneyRevision(applicationId, connectionId);

    // A plan cannot even be declared against a connection this application
    // cannot see.
    await expect(
      commands.recordLifecycleMeasurementPlan(
        applicationId,
        {
          idempotencyKey: IdempotencyKeySchema.parse(`plan-${randomUUID()}`),
          plan: planDraft(foreignConnectionId, { planKey: "foreign-conn" }),
        },
        operator.id,
      ),
    ).rejects.toBeInstanceOf(IntegrationConnectionNotFoundError);

    // A plan revision owned by another application's connection is simply not
    // committed here, so its result can never be admitted.
    const foreignPlan = await seedPlanRevision(
      foreignApplicationId,
      foreignConnectionId,
      { planKey: "foreign-conn" },
    );
    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        await ingestRequest(applicationId, foreignPlan),
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementPlanNotFoundError);

    const foreignEvidence = await recordEvidence(
      foreignApplicationId,
      "integration:statsig:provider_export",
      [sourceDigest(foreignApplicationId)],
    );
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey: "foreign-evidence",
    });
    const result = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan, {
        snapshotPatches: { sourceEvidenceIds: [foreignEvidence.id] },
      }),
      operator.id,
    );
    expect(result.decision.decision).toBe("inconclusive");
    expect(result.decision.issues.map((entry) => entry.code)).toContain(
      "citation.unresolved",
    );
  });

  it("refuses a plan revision declared after its own exposure window opened", async () => {
    const applicationId = applications.main;
    const planKey = "post-hoc-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);

    // Every fixture window is in the past, so a plan recorded right now predicts
    // an experiment that already ran: a prediction cannot be authored after the
    // experiment it predicts, and the revision is refused before anything is
    // written rather than committed as a precommitted plan.
    await expect(
      commands.recordLifecycleMeasurementPlan(
        applicationId,
        {
          idempotencyKey: IdempotencyKeySchema.parse(`plan-${randomUUID()}`),
          plan: planDraft(connectionId, { planKey }),
        },
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementPlanPostHocError);

    const plans = await sql<{ count: string }[]>`
      SELECT count(*) AS count FROM lifecycle_measurement_plans
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;
    expect(plans[0]?.count).toBe("0");

    // The declaration instant and the window opening are both read from the
    // database's own clock, so the tolerance that exists for a provider's drift
    // cannot excuse a precommitment written moments after the exposure it
    // predicts began: a window that opened a minute ago still refuses the plan.
    await expect(
      commands.recordLifecycleMeasurementPlan(
        applicationId,
        {
          idempotencyKey: IdempotencyKeySchema.parse(`plan-${randomUUID()}`),
          plan: planDraft(connectionId, {
            planKey: "post-hoc-grace-plan",
            firstExposureWindowStart: new Date(
              Date.now() - MINUTE_MS,
            ).toISOString(),
          }),
        },
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementPlanPostHocError);

    // A plan declared before its window opens is committed, and re-recording
    // that request replays the revision it admitted: the prediction was made in
    // time, and the replay is not re-judged against a clock that has since
    // passed the window.
    const replayKey = IdempotencyKeySchema.parse(`plan-replay-${randomUUID()}`);
    // One draft, reused: a replay has to name the same bytes, and a window
    // recomputed per call would differ by milliseconds and conflict instead.
    const declaredAheadPlan = planDraft(connectionId, {
      planKey: "post-hoc-replay",
      firstExposureWindowStart: new Date(
        Date.now() + 24 * HOUR_MS,
      ).toISOString(),
    });
    const first = await commands.recordLifecycleMeasurementPlan(
      applicationId,
      { idempotencyKey: replayKey, plan: declaredAheadPlan },
      operator.id,
    );
    const replay = await commands.recordLifecycleMeasurementPlan(
      applicationId,
      { idempotencyKey: replayKey, plan: declaredAheadPlan },
      operator.id,
    );
    expect(first.replayed).toBe(false);
    expect(replay.replayed).toBe(true);
    expect(replay.plan.createdAt).toBe(first.plan.createdAt);

    // The same rule is enforced where a verdict is derived, not only where the
    // plan is written: a row that reached storage by another path is graded
    // against the prediction it makes, and a post-hoc one cannot produce a
    // verdict.
    const bypassed = await seedPlanRevision(
      applicationId,
      connectionId,
      { planKey },
      { declaredAtMs: Date.now() },
    );
    const result = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, bypassed),
      operator.id,
    );
    expect(result.decision.decision).toBe("inconclusive");
    expect(result.decision.issues.map((entry) => entry.code)).toContain(
      "plan.not_precommitted",
    );
  });

  it("refuses different content for an immutable plan revision under a fresh key", async () => {
    const applicationId = applications.main;
    const planKey = "immutable-plan-revision";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const declaredAhead = new Date(Date.now() + 24 * HOUR_MS).toISOString();
    const plan = planDraft(connectionId, {
      planKey,
      firstExposureWindowStart: declaredAhead,
    });
    await commands.recordLifecycleMeasurementPlan(
      applicationId,
      {
        idempotencyKey: IdempotencyKeySchema.parse(`plan-${randomUUID()}`),
        plan,
      },
      operator.id,
    );

    // The key below is fresh, so what conflicts is the natural key: a revision
    // is immutable and no key can carry new content for it. Reported as the
    // plan conflict it is rather than as reuse of a request key that was never
    // used before.
    await expect(
      commands.recordLifecycleMeasurementPlan(
        applicationId,
        {
          idempotencyKey: IdempotencyKeySchema.parse(`plan-${randomUUID()}`),
          plan: planDraft(connectionId, {
            planKey,
            firstExposureWindowStart: declaredAhead,
            sampleRatioTolerancePercent: 6,
          }),
        },
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementPlanConflictError);

    // A fresh key carrying the same bytes replays the revision it names.
    const replay = await commands.recordLifecycleMeasurementPlan(
      applicationId,
      {
        idempotencyKey: IdempotencyKeySchema.parse(`plan-${randomUUID()}`),
        plan,
      },
      operator.id,
    );
    expect(replay.replayed).toBe(true);
  });

  it("replays a recorded revision whose connection is no longer visible", async () => {
    const applicationId = applications.main;
    const planKey = "replay-without-connection";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const declaredAhead = new Date(Date.now() + 24 * HOUR_MS).toISOString();
    const plan = planDraft(connectionId, {
      planKey,
      firstExposureWindowStart: declaredAhead,
    });
    const first = await commands.recordLifecycleMeasurementPlan(
      applicationId,
      {
        idempotencyKey: IdempotencyKeySchema.parse(`plan-${randomUUID()}`),
        plan,
      },
      operator.id,
    );
    expect(first.replayed).toBe(false);

    // The connection moves to the other application in the company, so this one
    // can no longer see it. Nothing about a recorded revision is resolved from
    // the connection at read time, so a fresh key carrying the same declaration
    // still answers with the revision that was recorded: a replay that needed a
    // connection the recorded prediction does not depend on would make the one
    // immutable path in this store depend on current state.
    await sql`
      UPDATE integration_connections
         SET application_id = ${applications.other}
       WHERE application_id = ${applicationId} AND id = ${connectionId}
    `;

    const replay = await commands.recordLifecycleMeasurementPlan(
      applicationId,
      {
        idempotencyKey: IdempotencyKeySchema.parse(`plan-${randomUUID()}`),
        plan,
      },
      operator.id,
    );
    expect(replay.replayed).toBe(true);
    expect(replay.plan.revision).toBe(first.plan.revision);
    expect(replay.plan.createdAt).toBe(first.plan.createdAt);
    // The replay answered: it did not record a second revision under the key.
    const [recorded] = await sql<{ count: string }[]>`
      SELECT count(*) AS count FROM lifecycle_measurement_plans
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;
    expect(recorded?.count).toBe("1");
  });

  it("refuses a fresh result when a prior look was written under an unreadable schema version", async () => {
    const applicationId = applications.main;
    const planKey = "stale-prior-look";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const admitted = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan),
      operator.id,
    );
    expect(admitted.decision.decision).toBe("candidate_win");

    await sql`
      UPDATE lifecycle_measurement_snapshots
         SET snapshot_schema_version = '1.0.0'
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;

    // The next result carries a fresh provider snapshot id, so it resolves
    // through the prior-look list rather than the provider identity. The prior
    // look's decision and window were projected from a document this build
    // cannot read, and counting it would let a stale row close the experiment,
    // so it is refused the way the same row is refused when read by id.
    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        await ingestRequest(applicationId, plan),
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementSnapshotVersionError);
  });

  it("resolves a spent request key before validating the payload it now names", async () => {
    const applicationId = applications.main;
    const planKey = "ordering-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);

    const requestKey = IdempotencyKeySchema.parse(`plan-${randomUUID()}`);
    const declaredAhead = new Date(Date.now() + 24 * HOUR_MS).toISOString();
    const first = await commands.recordLifecycleMeasurementPlan(
      applicationId,
      {
        idempotencyKey: requestKey,
        plan: planDraft(connectionId, {
          planKey,
          firstExposureWindowStart: declaredAhead,
        }),
      },
      operator.id,
    );
    expect(first.replayed).toBe(false);

    // The key is spent on that payload, and the only difference in the second
    // one is a connection that does not exist. The ledger is what decides: the
    // key names different content, so the request is the idempotency conflict
    // it is — not a report that the connection is missing, which is a fact
    // about the new payload and not about the request being repeated.
    await expect(
      commands.recordLifecycleMeasurementPlan(
        applicationId,
        {
          idempotencyKey: requestKey,
          plan: planDraft(randomUUID(), {
            planKey,
            firstExposureWindowStart: declaredAhead,
          }),
        },
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementRequestConflictError);
  });

  it("answers a raced request key with its conflict, not a unique violation", async () => {
    const applicationId = applications.main;
    // Two plans racing under one request key never take the same advisory lock:
    // the lock is the plan key, and these keys differ, so the request-key
    // unique index is what decides between them. The loser has to be answered
    // with the idempotency conflict the ledger describes rather than the unique
    // violation the index raised, or the caller sees a storage fault for a
    // request it can retry.
    const firstKey = "race-plan-first";
    const secondKey = "race-plan-second";
    const firstConnection = await createConnection(applicationId, firstKey);
    const secondConnection = await createConnection(applicationId, secondKey);
    await seedJourneyRevision(applicationId, firstConnection);
    await seedJourneyRevision(applicationId, secondConnection);

    const requestKey = IdempotencyKeySchema.parse(`plan-race-${randomUUID()}`);
    // Both plans declare a window that has not opened, so the race reaches the
    // insert rather than being refused as a post-hoc prediction.
    const declaredAhead = new Date(Date.now() + 24 * HOUR_MS).toISOString();
    const settled = await Promise.allSettled([
      commands.recordLifecycleMeasurementPlan(
        applicationId,
        {
          idempotencyKey: requestKey,
          plan: planDraft(firstConnection, {
            planKey: firstKey,
            firstExposureWindowStart: declaredAhead,
          }),
        },
        operator.id,
      ),
      commands.recordLifecycleMeasurementPlan(
        applicationId,
        {
          idempotencyKey: requestKey,
          plan: planDraft(secondConnection, {
            planKey: secondKey,
            firstExposureWindowStart: declaredAhead,
          }),
        },
        operator.id,
      ),
    ]);

    const fulfilled = settled.filter((entry) => entry.status === "fulfilled");
    const rejected = settled.filter((entry) => entry.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    for (const entry of rejected) {
      expect(entry.reason).toBeInstanceOf(
        LifecycleMeasurementRequestConflictError,
      );
    }
    // One request key commits one plan revision: the row that lost the race is
    // not written alongside the winner's.
    const rows = await sql<{ count: string }[]>`
      SELECT count(*) AS count FROM lifecycle_measurement_plans
       WHERE application_id = ${applicationId}
         AND plan_key IN (${firstKey}, ${secondKey})
    `;
    expect(rows[0]?.count).toBe("1");
  });

  it("records one provenance edge per cited record, carrying its own digest", async () => {
    const applicationId = applications.main;
    const planKey = "provenance-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const cited = sourceEvidence(applicationId, planKey);

    // The same record cited twice is one source, and the decision is derived
    // from it: a provenance edge names the record a consumer rehydrates, so it
    // carries that record's own digest rather than one of the observations the
    // record attests.
    const request = await ingestRequest(applicationId, plan, {
      snapshotPatches: { sourceEvidenceIds: [cited, cited] },
    });
    const result = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );
    expect(result.decision.decision).toBe("candidate_win");

    // One edge per cited record, in citation order, carrying that record's own
    // digest: the record cited twice is one source, and the provider's readout
    // attestation is another.
    const citedIds = [...new Set(request.snapshot.sourceEvidenceIds)];
    const citedRows = await sql<{ id: string; content_sha256: string }[]>`
      SELECT id, content_sha256 FROM evidence_records
       WHERE application_id = ${applicationId}
         AND id = ANY(${citedIds}::uuid[])
    `;
    const digestById = new Map(
      citedRows.map((row) => [row.id, row.content_sha256]),
    );
    const [derivedRow] = await sql<{ provenance: unknown }[]>`
      SELECT provenance
        FROM evidence_records
       WHERE application_id = ${applicationId} AND id = ${result.evidenceId}
    `;
    expect(derivedRow?.provenance).toEqual(
      citedIds.map((id) => ({
        kind: "evidence" as const,
        source: id,
        observedAt: expect.any(String),
        contentSha256: digestById.get(id),
        revision: String(plan.revision),
      })),
    );
  });

  it("refuses a plan revision written under a schema version this build does not implement", async () => {
    const applicationId = applications.main;
    const planKey = "stale-plan-schema";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });

    // Every field the plan's digest covers, and the version it was recorded
    // under, are part of the revision. A build reading it back under a schema
    // that would drop or reinterpret one of them grades a prediction nobody
    // made, so the row is refused rather than reinterpreted.
    await sql`
      UPDATE lifecycle_measurement_plans
         SET plan_schema_version = '1.0.0'
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;

    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        await ingestRequest(applicationId, plan),
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementPlanVersionError);
  });

  it("refuses an admitted snapshot written under a schema version this build does not implement", async () => {
    const applicationId = applications.main;
    const planKey = "stale-snapshot-schema";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const request = await ingestRequest(applicationId, plan);
    const admitted = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );
    expect(admitted.decision.decision).toBe("candidate_win");

    await sql`
      UPDATE lifecycle_measurement_snapshots
         SET snapshot_schema_version = '1.0.0'
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;

    // The same provider result re-offered under a fresh request key resolves
    // against the row already admitted for its provider identity, so it reads
    // the stored snapshot. A snapshot is immutable evidence: a row this build
    // cannot read the way it was written is refused rather than re-graded under
    // the current parser.
    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        {
          idempotencyKey: IdempotencyKeySchema.parse(
            `lifecycle-holdout-${randomUUID()}`,
          ),
          snapshot: request.snapshot,
        },
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementSnapshotVersionError);
  });

  it("refuses a plan revision that does not hash to the digest stored beside it", async () => {
    const applicationId = applications.main;
    const planKey = "tampered-plan-digest";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });

    // The digest is the identity of the revision every verdict derived from it
    // was graded against, and readers recompute it from the document rather
    // than taking the column's word for it. A row whose digest no longer names
    // the document beside it would grade a result against a prediction nobody
    // wrote, so it is refused instead of read back.
    await sql`
      UPDATE lifecycle_measurement_plans
         SET plan_sha256 = ${"0".repeat(64)}
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;

    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        await ingestRequest(applicationId, plan),
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementPlanIntegrityError);
  });

  it("refuses a plan row whose document omits or nulls an identity digest", async () => {
    const applicationId = applications.main;
    const planKey = "unstated-identity-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    await seedPlanRevision(applicationId, connectionId, { planKey });

    // The document's identity digests are the only conjuncts of the row's
    // identity check that read their key and nothing else, so they are the only
    // ones a missing or JSON-null field leaves NULL — and a CHECK treats NULL as
    // satisfied. Left unguarded, exactly the documents the check exists to
    // refuse would be admitted: a plan with no experiment digest cannot be
    // resolved against a connection, and a plan with no assignment digest can
    // never be held to the assignment an answer states. The two shapes are
    // graded separately, because dropping a key and writing a JSON null reach
    // the same NULL by different routes.
    const refused: [string, () => Promise<unknown>][] = [
      [
        "omitting the experiment digest",
        () => sql`
          UPDATE lifecycle_measurement_plans
             SET plan = plan - 'experimentSha256'
           WHERE application_id = ${applicationId} AND plan_key = ${planKey}
        `,
      ],
      [
        "nulling the experiment digest",
        () => sql`
          UPDATE lifecycle_measurement_plans
             SET plan = jsonb_set(plan, '{experimentSha256}', 'null'::jsonb)
           WHERE application_id = ${applicationId} AND plan_key = ${planKey}
        `,
      ],
      [
        "omitting the assignment identity",
        () => sql`
          UPDATE lifecycle_measurement_plans
             SET plan = plan - 'assignmentConfigurationSha256'
           WHERE application_id = ${applicationId} AND plan_key = ${planKey}
        `,
      ],
      [
        "nulling the assignment identity",
        () => sql`
          UPDATE lifecycle_measurement_plans
             SET plan = jsonb_set(
               plan, '{assignmentConfigurationSha256}', 'null'::jsonb
             )
           WHERE application_id = ${applicationId} AND plan_key = ${planKey}
        `,
      ],
      // A digest that is present but not a digest is refused by the same
      // conjunct, so the guard is not a check that admits every present value.
      [
        "writing a non-digest experiment value",
        () => sql`
          UPDATE lifecycle_measurement_plans
             SET plan = jsonb_set(
               plan, '{experimentSha256}', to_jsonb('not-a-digest'::text)
             )
           WHERE application_id = ${applicationId} AND plan_key = ${planKey}
        `,
      ],
    ];

    for (const [description, update] of refused) {
      await expect(update(), `${description} was admitted`).rejects.toThrow(
        /document_identity_check/,
      );
    }

    // A field the identity check does not cover is still writable, so the
    // refusals above are the identity conjuncts biting rather than the row
    // being unwritable for some other reason.
    await sql`
      UPDATE lifecycle_measurement_plans
         SET plan = jsonb_set(plan, '{minimumSamplePerArm}', to_jsonb(1000))
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;
    const [row] = await sql<{ minimumSamplePerArm: number }[]>`
      SELECT (plan->>'minimumSamplePerArm')::integer AS "minimumSamplePerArm"
        FROM lifecycle_measurement_plans
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;
    expect(row?.minimumSamplePerArm).toBe(1000);
  });

  it("refuses an admitted snapshot that does not hash to the digest stored beside it", async () => {
    const applicationId = applications.main;
    const planKey = "tampered-snapshot-digest";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const request = await ingestRequest(applicationId, plan);
    const admitted = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );
    expect(admitted.decision.decision).toBe("candidate_win");

    // The digest is what a repeated write is answered from, so it is recomputed
    // from the retained document rather than read back: a row that no longer
    // hashes to its own identity cannot be answered as the verdict it committed.
    await sql`
      UPDATE lifecycle_measurement_snapshots
         SET snapshot_sha256 = ${"0".repeat(64)}
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;

    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        {
          idempotencyKey: IdempotencyKeySchema.parse(
            `lifecycle-holdout-${randomUUID()}`,
          ),
          snapshot: request.snapshot,
        },
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementSnapshotIntegrityError);
  });

  it("refuses a snapshot whose verdict is not the one its cited evidence carries", async () => {
    // The second application: this case reads whole-application surfaces, and
    // the shared one carries the deliberately tampered rows other cases leave
    // behind, which those reads would refuse first for their own reasons.
    const applicationId = applications.other;
    const planKey = "rewritten-verdict-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId, {
      attributionWindowHours: 24,
    });
    const base = Date.now();
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
      exposureWindowHours: 24,
      conversionWindowHours: 24,
      dataLatencyAllowanceHours: 96,
      firstExposureWindowStart: new Date(base - 97 * HOUR_MS).toISOString(),
      // Two precommitted analyses commit to one level across both looks, so the
      // level each look is graded at is half of the interval's total.
      minimumConfidenceLevel: 0.9,
      stopRule: {
        kind: "sequential" as const,
        analysisIntervalHours: 48,
        plannedLooks: 2,
      },
    });
    // The first planned look reports no effect yet, so the experiment is open.
    const openPeriod = periodWindows(base - 97 * HOUR_MS, base + MINUTE_MS);
    const open = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      await ingestRequest(applicationId, plan, {
        snapshotPatches: {
          ...openPeriod.windows,
          result: {
            computedAt: openPeriod.computedAt,
            significance: {
              method: "two_proportion_z_test" as const,
              confidenceLevel: 0.95,
              significant: false,
              pValue: 0.42,
            },
            stopRuleSatisfied: false,
          },
        },
      }),
      operator.id,
    );
    expect(open.decision.decision).toBe("continue");

    // The verdict a row reports is a copy of the one the immutable evidence
    // record it cites concluded, and that copy is what readers ask whether the
    // experiment is still open. Rewriting it to a terminal win — with the
    // document beside it agreeing, so the column and the verdict still match —
    // leaves both the snapshot and the evidence untouched and would report a
    // settled experiment that nothing settled.
    await sql`
      UPDATE lifecycle_measurement_snapshots
         SET decision = 'candidate_win',
             decision_detail = jsonb_set(
               decision_detail, '{decision}', to_jsonb('candidate_win'::text)
             )
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;

    // The portfolio reads the verdict from the row.
    await expect(
      commands.listLifecycleMeasurements(applicationId),
    ).rejects.toBeInstanceOf(LifecycleMeasurementSnapshotIntegrityError);

    // A later readout decides whether it may admit at all from the same rows,
    // and the lightweight prior-look projection is not a way around the check:
    // a rewritten win must not be readable as one the evidence supports.
    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        await ingestRequest(applicationId, plan, {
          key: `lifecycle-holdout-${randomUUID()}`,
        }),
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementSnapshotIntegrityError);
    expect(await snapshotRows(applicationId, planKey)).toHaveLength(1);
  });

  it("refuses a verdict whose rewritten evidence no longer hashes to its digest", async () => {
    const applicationId = applications.main;
    const planKey = "rewritten-evidence-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const request = await ingestRequest(applicationId, plan);
    const admitted = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );
    expect(admitted.decision.decision).toBe("candidate_win");

    // The verdict a snapshot reports is the one the immutable evidence record
    // it cites concluded, and that record's digest is what says the content
    // beside it is the content it was written with. Rewriting the decision
    // inside the content, and the snapshot's two verdict fields to agree with
    // it, leaves the digest covering the original text: the row still reports
    // one coherent verdict — a harm reading the decision schema admits, not a
    // malformed one — and nothing but recomputing the digest can tell.
    await sql`
      UPDATE evidence_records
         SET content = jsonb_set(
               content, '{decision}', ${asStopHarm(sql`content->'decision'`)}
             )
       WHERE application_id = ${applicationId} AND id = ${admitted.evidenceId}
    `;
    await sql`
      UPDATE lifecycle_measurement_snapshots
         SET decision = 'stop_harm',
             decision_detail = ${asStopHarm(sql`decision_detail`)}
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;
    const [tampered] = await sql<
      { content: unknown; content_sha256: string }[]
    >`
      SELECT content, content_sha256 FROM evidence_records
       WHERE application_id = ${applicationId} AND id = ${admitted.evidenceId}
    `;
    // The tamper is real and the digest is the stale one, so the reading has to
    // recompute it rather than take the column's word for the content it
    // covers.
    expect(canonicalSha256(tampered?.content)).not.toBe(
      tampered?.content_sha256,
    );

    // A repeated submission is answered from the row its key committed, and
    // that row is read the way it was written: answering from the cited
    // evidence record directly would return the rewritten `stop_harm` as the
    // committed verdict of an experiment nothing stopped.
    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        {
          idempotencyKey: request.idempotencyKey,
          snapshot: request.snapshot,
        },
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementSnapshotIntegrityError);

    // Nor is it a prior look: a fresh readout cannot be graded against a
    // verdict whose own evidence no longer vouches for it.
    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        await ingestRequest(applicationId, plan, {
          key: `lifecycle-holdout-${randomUUID()}`,
        }),
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementSnapshotIntegrityError);
  });

  it("resolves a replay through the row that committed rather than the evidence it cites", async () => {
    const applicationId = applications.main;
    const planKey = "replayed-evidence-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const request = await ingestRequest(applicationId, plan);
    const admitted = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );
    expect(admitted.decision.decision).toBe("candidate_win");

    // Rewrite only the decision inside the cited evidence, leaving the snapshot
    // and the stored digest alone: this is the verdict a replay served from the
    // evidence record would hand back, and the content no longer hashes to the
    // digest the record was written under.
    await sql`
      UPDATE evidence_records
         SET content = jsonb_set(
               content, '{decision}', ${asStopHarm(sql`content->'decision'`)}
             )
       WHERE application_id = ${applicationId} AND id = ${admitted.evidenceId}
    `;

    // The retry answers what the original request answered, and a verdict whose
    // evidence does not hash to its own digest is not what it answered.
    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        {
          idempotencyKey: request.idempotencyKey,
          snapshot: request.snapshot,
        },
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementSnapshotIntegrityError);
    expect(await snapshotRows(applicationId, planKey)).toHaveLength(1);
  });

  it("refuses evidence that names a plan revision other than the one it is cited by", async () => {
    const applicationId = applications.main;
    const planKey = "forged-evidence-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const request = await ingestRequest(applicationId, plan);
    const admitted = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );
    expect(admitted.decision.decision).toBe("candidate_win");

    // A citation is bound to the plan row that cites it: the digest, the plan
    // identity, the snapshot, and the verdict all have to name the pair that
    // was persisted, not merely agree with each other. This forgery is
    // coherent — the content and the digest covering it are rewritten
    // together, and the snapshot and verdict beside it are left valid — so
    // nothing but the identity binding refuses it.
    const [row] = await sql<{ content: Record<string, unknown> }[]>`
      SELECT content FROM evidence_records
       WHERE application_id = ${applicationId} AND id = ${admitted.evidenceId}
    `;
    const forged = { ...row?.content, planRevisionId: randomUUID() };
    await sql`
      UPDATE evidence_records
         SET content = ${sql.json(forged)},
             content_sha256 = ${canonicalSha256(forged)}
       WHERE application_id = ${applicationId} AND id = ${admitted.evidenceId}
    `;

    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        {
          idempotencyKey: request.idempotencyKey,
          snapshot: request.snapshot,
        },
        operator.id,
      ),
    ).rejects.toThrow(/derived from plan revision/);
  });

  it("refuses a citation that carries a plan other than the revision it names", async () => {
    const applicationId = applications.main;
    const planKey = "swapped-plan-document";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const request = await ingestRequest(applicationId, plan);
    const admitted = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );
    expect(admitted.decision.decision).toBe("candidate_win");

    // The verdict was graded against plan revision `plan_id`, and the document
    // the record carries is that revision. A coherent rewrite of the document —
    // digest and all, so the record still hashes to itself — claims a verdict
    // evaluated against a plan the revision it is cited by does not hold: the
    // sample floor, the windows, and the stop rule beside it would all describe
    // a prediction nobody made while the revision, the snapshot, and the verdict
    // stayed untouched. Only the revision's own document can say otherwise.
    await rewriteEvidenceContent(
      applicationId,
      admitted.evidenceId,
      (content) => ({
        ...content,
        plan: {
          ...(content.plan as Record<string, unknown>),
          minimumSamplePerArm: 1_000,
        },
      }),
    );

    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        {
          idempotencyKey: request.idempotencyKey,
          snapshot: request.snapshot,
        },
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementSnapshotIntegrityError);
    expect(await snapshotRows(applicationId, planKey)).toHaveLength(1);
  });

  it("refuses a citation whose plan revision no longer hashes to the digest it claims", async () => {
    const applicationId = applications.main;
    const planKey = "rehashed-plan-revision";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const request = await ingestRequest(applicationId, plan);
    const admitted = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );
    expect(admitted.decision.decision).toBe("candidate_win");

    // The digest beside a revision is an identity, not a copy of one, so every
    // read recomputes it from the document. Rewriting the digest the revision
    // stores and the digest the citation claims to agree with each other leaves
    // the plan this verdict was graded against naming a document the revision
    // does not hold — the replay answers from the row, so it is this read that
    // has to refuse it rather than hand back a verdict the revision cannot
    // vouch for.
    const forgedPlanSha256 = canonicalSha256({
      ...plan,
      minimumSamplePerArm: 1_000,
    });
    await sql`
      UPDATE lifecycle_measurement_plans
         SET plan_sha256 = ${forgedPlanSha256}
       WHERE application_id = ${applicationId} AND plan_key = ${planKey}
    `;
    await rewriteEvidenceContent(
      applicationId,
      admitted.evidenceId,
      (content) => ({ ...content, planSha256: forgedPlanSha256 }),
    );

    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        {
          idempotencyKey: request.idempotencyKey,
          snapshot: request.snapshot,
        },
        operator.id,
      ),
    ).rejects.toBeInstanceOf(LifecycleMeasurementPlanIntegrityError);
    expect(await snapshotRows(applicationId, planKey)).toHaveLength(1);
  });

  it("refuses a citation that declares the revision at another instant", async () => {
    const applicationId = applications.main;
    const planKey = "backdated-declaration";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const request = await ingestRequest(applicationId, plan);
    const admitted = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );
    expect(admitted.decision.decision).toBe("candidate_win");

    // The declaration instant is the precommitment anchor: it is what says the
    // plan preceded the data, and the evaluator grades post-hoc plans from it.
    // A record that reports another instant for the revision it names claims the
    // prediction was made at a time the revision was not declared.
    await rewriteEvidenceContent(
      applicationId,
      admitted.evidenceId,
      (content) => ({
        ...content,
        planDeclaredAt: new Date(
          Date.parse(String(content.planDeclaredAt)) - HOUR_MS,
        ).toISOString(),
      }),
    );

    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        {
          idempotencyKey: request.idempotencyKey,
          snapshot: request.snapshot,
        },
        operator.id,
      ),
    ).rejects.toThrow(/declares plan revision .* rather than/);
    // Refused the replay without writing: the admitted row is still the only one.
    expect(await snapshotRows(applicationId, planKey)).toHaveLength(1);
  });

  it("refuses a citation whose verdict names another evaluator than the record does", async () => {
    const applicationId = applications.main;
    const planKey = "mismatched-evaluator";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const request = await ingestRequest(applicationId, plan);
    const admitted = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );
    expect(admitted.decision.decision).toBe("candidate_win");

    // The record and the verdict it carries name one evaluator, because one
    // evaluation wrote both. A rewrite that names another describes a verdict
    // this record's evaluator never produced, and the version a verdict was
    // graded under is what its issues are read in.
    await rewriteEvidenceContent(
      applicationId,
      admitted.evidenceId,
      (content) => ({ ...content, evaluatorVersion: "1.0.0" }),
    );

    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        {
          idempotencyKey: request.idempotencyKey,
          snapshot: request.snapshot,
        },
        operator.id,
      ),
    ).rejects.toThrow(/was evaluated by .* while the record names evaluator/);
    // Refused the replay without writing: the admitted row is still the only one.
    expect(await snapshotRows(applicationId, planKey)).toHaveLength(1);
  });

  it.each(["automatic", "human", "harm", "collision"] as const)(
    "evaluates a scheduled pinned look with %s decision ownership without applying it",
    async (mode) => {
      const humanOwns = mode === "human" || mode === "collision";
      const applicationId = applications.main;
      const planKey = `scheduled-${mode}`;
      const connectionId = await createConnection(applicationId, planKey);
      await seedJourneyRevision(applicationId, connectionId);
      const plan = await seedPlanRevision(applicationId, connectionId, {
        planKey,
      });
      const revision = await loadPlanRevisionWithSql(
        sql,
        applicationId,
        planKey,
        plan.revision,
      );
      if (!revision) throw new Error("Missing scheduled plan fixture");
      const experimentId = randomUUID(),
        hypothesisId = randomUUID();
      const experiment = ExperimentSchema.parse({
        id: experimentId,
        applicationId,
        hypothesisId,
        title: "Scheduled holdout",
        status: "running" as const,
        audience: "eligible",
        channel: "lifecycle" as const,
        message: "Activation",
        mechanism: "Holdout",
        assetIds: [],
        primaryMetric: "activation_rate",
        guardrails: [],
        baseline: 0.2,
        target: 0.24,
        minimumSample: 500,
        timeboxDays: 14,
        budgetLimitMicros: "1000000",
        autonomyLevel: "L1",
        result: null,
        confidence: null,
        decision: "pending",
        learning: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      // Only the parent FK is relevant here; no hypothesis policy is invoked by a readout.
      await sql`INSERT INTO hypotheses(application_id,id,specification) VALUES(${applicationId},${hypothesisId},'{}'::jsonb)`;
      await sql`INSERT INTO experiments(application_id,id,hypothesis_id,title,status,specification) VALUES(${applicationId},${experimentId},${hypothesisId},${experiment.title},'running',${sql.json(experiment)})`;
      const decisions = new PostgresExperimentDecisionStore(sql),
        measurements = new PostgresLifecycleMeasurementStore(sql);
      const audit = createAuditRecorder({
        audit: new PostgresAuditStore(sql),
        logger: createLogger({ service: "evaluation-test", level: "silent" }),
        service: "lantern-worker",
      });
      const service = new ExperimentDecisionService(
        decisions,
        measurements,
        new PostgresLifecycleStore(sql),
        audit,
      );
      await service.bind(
        applicationId,
        experimentId,
        {
          requestId: IdempotencyKeySchema.parse(randomUUID()),
          measurementPlanId: revision.id,
        },
        operator.id,
      );
      const window = lifecycleMeasurementLookWindow(plan, 1)!;
      const reads: LifecycleMeasurementResultsRequest[] = [];
      const aggregate = providerAggregate({
        providerSnapshotId: randomBytes(32).toString("hex"),
        observedAt: new Date().toISOString(),
        computedAt: window.conversionWindowEnd,
      });
      if (mode === "harm") {
        aggregate.arms.treatment.conversions = 1710;
        aggregate.arms.treatment.metricValue = 0.2;
        aggregate.result!.effect = {
          absoluteEffect: -0.02,
          relativeEffectPercent: -9.09,
          confidenceInterval: { lower: -0.035, upper: -0.005 },
        };
      }
      const collect = measurementCollector({
        aggregate,
        reads,
      });
      const handler = createExperimentEvaluationHandler({
        decisions,
        measurements,
        plans: {
          getPlanRevision: (app, key, revision) =>
            loadPlanRevisionWithSql(sql, app, key, revision),
        },
        service,
        collect,
        audit,
        maxSnapshotAgeHours: 168,
      });
      const run = await seedMeasurementRun({
        applicationId,
        connectionId,
        plan,
        lookIndex: 1,
      });
      const collectionInput = run.input;
      run.capability = experimentEvaluationCapability;
      run.input = { experimentId, collection: run.input };
      await sql`UPDATE agent_runs SET capability=${run.capability},input=${sql.json(run.input)} WHERE id=${run.id} AND application_id=${applicationId}`;
      if (humanOwns) {
        const collected = await collect({
          run: { ...run, input: collectionInput },
          progress: async () => {},
          isCancellationRequested: async () => false,
        });
        const measurementEvidenceId = EvidenceIdSchema.parse(
          (collected as { evidenceId: string }).evidenceId,
        );
        const snapshot = await measurements.findAdmittedSnapshotByEvidence(
          applicationId,
          measurementEvidenceId,
        );
        if (!snapshot) throw new Error("Missing collision fixture snapshot");
        const request = {
          requestId:
            mode === "collision"
              ? deterministicUuid(
                  `experiment-evaluation:${applicationId}:${experimentId}:${snapshot.id}`,
                )
              : randomUUID(),
          measurementEvidenceId,
          action: mode === "collision" ? ("scale" as const) : ("stop" as const),
          rationale:
            mode === "collision"
              ? `Scheduled precommitted look 1 of ${planKey} revision ${String(plan.revision)}; lifecycle and provider changes require explicit authorization.`
              : "Operator selected stop before automatic look evaluation",
        };
        await service.decide(applicationId, experimentId, request, operator.id);
        if (mode === "collision")
          await expect(
            service.decide(
              applicationId,
              experimentId,
              request,
              "lantern-experiment-evaluator",
              "service",
            ),
          ).rejects.toBeInstanceOf(ExperimentDecisionRequestConflictError);
      }
      const invoke = (value: Run) =>
        handler({
          run: value,
          progress: async () => {},
          isCancellationRequested: async () => false,
        });
      const execute = async (value: Run) => {
        await sql`UPDATE agent_runs SET capability=${value.capability},input=${sql.json(value.input)} WHERE id=${value.id} AND application_id=${value.applicationId}`;
        const transport = new CapturingTransport();
        const runs = new PostgresRunStore(sql);
        const runtime = new AgentWorkerRuntime(runs, transport);
        runtime.register(experimentEvaluationCapability, handler);
        await runtime.start();
        try {
          await transport.execute(value.id);
        } finally {
          await runtime.stop();
        }
        const completed = await runs.get(value.applicationId, value.id);
        expect(completed?.status).toBe("completed");
        return completed?.output;
      };
      const output = await execute(run);
      expect(output).toMatchObject({
        disposition: humanOwns ? "already_decided" : "recorded",
        verdict: "accepted",
        experimentId,
        planId: revision.id,
      });
      const ledger = await decisions.list(applicationId, experimentId);
      expect(ledger).toHaveLength(1);
      expect(ledger[0]).toMatchObject({
        action: mode === "automatic" || mode === "collision" ? "scale" : "stop",
        verdict: "accepted",
        createdBy: humanOwns ? operator.id : "lantern-experiment-evaluator",
      });
      const record = ledger[0]!;
      const admitted = await measurements.findAdmittedSnapshotByEvidence(
        applicationId,
        record.measurementEvidenceId,
      );
      expect(admitted?.decision).toMatchObject({
        decision: mode === "harm" ? "stop_harm" : "candidate_win",
        allowedUses: mode === "harm" ? [] : ["experiment_decision_evidence"],
      });
      expect(admitted?.snapshot.sourceEvidenceIds).toHaveLength(2);
      for (const id of admitted?.snapshot.sourceEvidenceIds ?? [])
        expect(
          await sql`SELECT id FROM evidence_records WHERE application_id=${applicationId} AND id=${id}`,
        ).toHaveLength(1);
      const duplicate = await seedMeasurementRun({
        applicationId,
        connectionId,
        plan,
        lookIndex: 1,
      });
      duplicate.input = run.input;
      duplicate.capability = experimentEvaluationCapability;
      const duplicate2 = await seedMeasurementRun({
        applicationId,
        connectionId,
        plan,
        lookIndex: 1,
      });
      duplicate2.input = run.input;
      duplicate2.capability = experimentEvaluationCapability;
      const retried = await Promise.all([
        execute(duplicate),
        execute(duplicate2),
      ]);
      expect(retried).toEqual([
        expect.objectContaining({
          disposition: humanOwns ? "already_decided" : "replayed",
          decisionId: record.id,
        }),
        expect.objectContaining({
          disposition: humanOwns ? "already_decided" : "replayed",
          decisionId: record.id,
        }),
      ]);
      expect(await decisions.list(applicationId, experimentId)).toHaveLength(1);
      expect(
        await decisions.getBySnapshot(
          applications.other,
          experimentId,
          record.measurementSnapshotId,
        ),
      ).toBeNull();
      expect(
        await decisions.listMaterializations(applicationId, experimentId),
      ).toEqual([]);
      const [unchanged] = await sql<
        { status: string }[]
      >`SELECT status FROM experiments WHERE application_id=${applicationId} AND id=${experimentId}`;
      expect(unchanged?.status).toBe("running");
      expect(reads).toHaveLength(humanOwns ? 4 : 3);
      const auditRows = await sql<
        { metadata: { decisionId: string } }[]
      >`SELECT metadata FROM audit_events WHERE application_id=${applicationId} AND event_type='experiment.evaluation.completed' AND metadata->>'experimentId'=${experimentId}`;
      expect(auditRows).toHaveLength(3);
      expect(
        auditRows.every((row) => row.metadata.decisionId === record.id),
      ).toBe(true);
      await expect(
        invoke({ ...run, applicationId: applications.other }),
      ).rejects.toThrow(/scoped measurement binding/);
      expect(reads).toHaveLength(humanOwns ? 4 : 3);
    },
  );

  it("collects one provider readout through the worker capability into an admissible verdict", async () => {
    const applicationId = applications.main;
    const planKey = "collected-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });

    const window = lifecycleMeasurementLookWindow(plan, 1);
    expect(window).not.toBeNull();
    const providerSnapshotId = randomBytes(32).toString("hex");
    const observedAt = new Date().toISOString();
    const aggregate = providerAggregate({
      providerSnapshotId,
      observedAt,
      computedAt: window?.conversionWindowEnd ?? observedAt,
    });
    const reads: LifecycleMeasurementResultsRequest[] = [];
    const handler = measurementCollector({ aggregate, reads });
    const run = await seedMeasurementRun({
      applicationId,
      connectionId,
      plan,
      lookIndex: 1,
    });
    const { value: output, stages } = await collectMeasurement(handler, run);

    // The reader was asked for exactly the period the committed plan fixed.
    expect(reads).toEqual([
      {
        experiment: "experiment/onboarding-holdout",
        planKey,
        planRevision: plan.revision,
        planRevisionSha256: canonicalSha256(plan),
        // The read states the measurement it wants, not only the period: the
        // answer states what it computed for, and a read that asked for
        // nothing would leave nothing to refuse an answer about. The assignment
        // identity is not asked for — an identity the read hands over is one
        // the answer can only echo back — so the plan revision the read named
        // is what the answer's own statement of it is held to.
        primaryMetricKey: plan.primaryMetric.metricKey,
        allocation: plan.allocation,
        confidenceLevel: plan.minimumConfidenceLevel,
        guardrailMetricKeys: [],
        eligiblePopulationSha256: plan.eligiblePopulationSha256,
        assignedUnit: plan.assignedUnit,
        assignmentMethod: plan.assignmentMethod,
        exposureWindowStart: window?.exposureWindowStart,
        exposureWindowEnd: window?.exposureWindowEnd,
        conversionWindowEnd: window?.conversionWindowEnd,
      },
    ]);
    expect(output).toMatchObject({
      provider: providerFor(planKey),
      connectionId,
      planKey,
      planRevision: plan.revision,
      lookIndex: 1,
      decision: "candidate_win",
      admissible: true,
      issueCodes: [],
    });
    expect(stages).toEqual([
      "provider_collection_started",
      "measurement_result_admitted",
    ]);
    expect(await snapshotRows(applicationId, planKey)).toEqual([
      {
        decision: "candidate_win",
        plan_revision: plan.revision,
        provider_snapshot_id: providerSnapshotId,
      },
    ]);

    // The verdict rests on the records the capability itself wrote: the
    // provider export it digested and the attestation binding the readout's
    // digest to that export. Neither this test nor the harness authored them.
    const cited = await sql<{ source: string }[]>`
      SELECT evidence.source
        FROM lifecycle_measurement_snapshots snapshot
        JOIN evidence_records evidence
          ON evidence.application_id = snapshot.application_id
         AND evidence.id::text IN (
               SELECT jsonb_array_elements_text(
                 snapshot.snapshot->'sourceEvidenceIds'
               )
             )
       WHERE snapshot.application_id = ${applicationId}
         AND snapshot.plan_key = ${planKey}
    `;
    expect([...cited.map((row) => row.source)].sort()).toEqual(
      [
        LIFECYCLE_MEASUREMENT_PROVIDER_EXPORT_SOURCE,
        LIFECYCLE_MEASUREMENT_READOUT_SOURCE,
      ].sort(),
    );

    // What the capability retained is the graded envelope, not the provider's
    // own bytes, and it carries no recipient-shaped string: the period, the
    // experiment reference the connection declares, and the aggregate.
    const retained = await sql<
      { id: string; source: string; content: unknown; content_sha256: string }[]
    >`
      SELECT evidence.id, evidence.source, evidence.content,
             evidence.content_sha256
        FROM lifecycle_measurement_snapshots snapshot
        JOIN evidence_records evidence
          ON evidence.application_id = snapshot.application_id
         AND evidence.id::text IN (
               SELECT jsonb_array_elements_text(
                 snapshot.snapshot->'sourceEvidenceIds'
               )
             )
       WHERE snapshot.application_id = ${applicationId}
         AND snapshot.plan_key = ${planKey}
       ORDER BY evidence.source
    `;
    for (const row of retained) {
      await assertNoRecipientData(row.content, `retained ${row.source}`, {
        applicationId,
        connectionId: IntegrationConnectionIdSchema.parse(plan.connectionId),
        journeyKey: plan.journeyKey,
        journeyRevision: plan.journeyRevision,
      });
    }
    const exportRow = retained.find(
      (row) => row.source === LIFECYCLE_MEASUREMENT_PROVIDER_EXPORT_SOURCE,
    );
    // The experiment the read was made for is retained as the digest of the
    // identity the connection declares, never as the identity itself: the
    // reference is a provider-shaped string, and evidence is durable. The plan
    // precommitted the same digest, so a reader can recompute what was read.
    expect(exportRow?.content).toMatchObject({
      experimentSha256: lifecycleMeasurementExperimentSha256(
        "experiment/onboarding-holdout",
      ),
      // What the numbers were computed for is retained beside them: an export
      // that carried the counts without the configuration they were measured
      // over would leave the identity of a durable verdict resting on the
      // reader that projected it, and the evaluator requires the record the
      // readout cites to state the measurement the readout declares.
      configuration: {
        planKey,
        planRevision: plan.revision,
        planRevisionSha256: canonicalSha256(plan),
        primaryMetricKey: plan.primaryMetric.metricKey,
        eligiblePopulationSha256: plan.eligiblePopulationSha256,
        assignedUnit: plan.assignedUnit,
        assignmentMethod: plan.assignmentMethod,
        assignmentConfigurationSha256: plan.assignmentConfigurationSha256,
      },
      periodStart: window?.exposureWindowStart,
      periodEnd: window?.exposureWindowEnd,
      conversionWindowEnd: window?.conversionWindowEnd,
    });

    // Reading the same look again submits the same payload under the same
    // request key, so it answers the committed verdict rather than admitting a
    // second result.
    const replay = await collectMeasurement(handler, run);
    expect(replay.value).toMatchObject({
      decision: "candidate_win",
      admissible: true,
    });
    expect(replay.stages).toEqual([
      "provider_collection_started",
      "measurement_result_replayed",
    ]);
    expect(await snapshotRows(applicationId, planKey)).toHaveLength(1);
    // A replay answers with the committed verdict and writes nothing: the
    // citations were committed with the snapshot they support, so re-reading
    // the same look does not append a second copy of them.
    expect(await citedEvidence(applicationId, planKey)).toEqual(
      retained.map((row) => ({
        id: row.id,
        source: row.source,
        content_sha256: row.content_sha256,
      })),
    );
  });

  it("retains a cancelled run's outcome instead of failing it when the read is aborted", async () => {
    const applicationId = applications.main;
    const planKey = "cancelled-read-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });

    const run = await seedMeasurementRun({
      applicationId,
      connectionId,
      plan,
      lookIndex: 1,
    });
    let requested: URL | null = null;
    const runs = new PostgresRunStore(sql);
    // The provider answers slowly, and the cancellation lands while it is still
    // answering: the run is already cancelled, through the same method an
    // operator's cancellation calls and the same store the runtime's own
    // cancellation predicate reads, by the time the read's abort reaches the
    // adapter.
    const fetchImplementation: typeof fetch = async (input, init) => {
      requested = input instanceof URL ? input : new URL(String(input));
      await runs.requestCancellation(run.id, operator.id);
      return await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal ?? null;
        const abort = (): void => {
          const error = new Error("The operation was aborted");
          error.name = "AbortError";
          reject(error);
        };
        if (signal?.aborted === true) {
          abort();
          return;
        }
        signal?.addEventListener("abort", abort, { once: true });
      });
    };
    const measurements = new PostgresLifecycleMeasurementStore(sql);
    const handler = createLifecycleMeasurementCollectionHandler({
      connections,
      plans: {
        getPlanRevision: (application, key, revision) =>
          loadPlanRevisionWithSql(sql, application, key, revision),
      },
      measurementResults: () =>
        new HttpLifecycleMeasurementResultsClient(
          { baseUrl: "https://statsig.test/", apiKey: "measurement-key-123" },
          30_000,
          fetchImplementation,
        ),
      ingest: (admission) =>
        ingestLifecycleMeasurementResult(
          { measurements },
          {
            applicationId: admission.applicationId,
            request: {
              idempotencyKey: admission.idempotencyKey,
              snapshot: admission.snapshot,
              traceId: admission.traceId,
              causationId: admission.causationId,
              correlationId: admission.correlationId,
            },
            actor: admission.actor,
            sourceRecords: admission.sourceRecords,
          },
        ),
    });
    const transport = new CapturingTransport();
    const runtime = new AgentWorkerRuntime(runs, transport);
    runtime.register(lifecycleMeasurementCollectionCapability, handler);
    await runtime.start();

    // The runtime's own execution path, with its own cancellation predicate
    // reading the store: a cancellation that arrives while the read is in flight
    // is the state this composes, and the read it aborts is not a provider
    // refusal to report as a failure — the production store refuses to fail a
    // run it already holds as cancelled.
    await expect(transport.execute(run.id)).resolves.toBeUndefined();

    const [stored] = await sql<
      {
        status: string;
        cancelled_by: string | null;
        output: Record<string, unknown> | null;
        error: unknown;
      }[]
    >`
      SELECT status, cancelled_by, output, error
        FROM agent_runs WHERE id = ${run.id}
    `;
    expect(stored?.status).toBe("cancelled");
    // The cancellation is the one the store's own method writes, attribution
    // included, rather than a status a test set behind its back.
    expect(stored?.cancelled_by).toBe(operator.id);
    expect(stored?.error).toBeNull();
    expect(stored?.output).toMatchObject({
      cancelled: true,
      connectionId,
      planKey,
      planRevision: plan.revision,
      lookIndex: 1,
    });
    // The run retained its outcome on the cancelled-output path rather than
    // being failed, and the lifecycle message beside it is the one that path
    // writes.
    const messages = await sql<{ kind: string; payload: unknown }[]>`
      SELECT kind, payload FROM agent_messages
       WHERE run_id = ${run.id}
       ORDER BY sequence
    `;
    expect(messages.at(-1)?.kind).toBe("result");
    expect(messages.at(-1)?.payload).toMatchObject({
      cancelledAfterExecution: true,
      output: { cancelled: true },
    });
    // The provider was asked, and nothing was written from the answer it never
    // gave: no readout for a period the run stopped measuring, and no verdict.
    expect((requested as URL | null)?.pathname).toContain(
      "measurement-aggregates",
    );
    expect(await snapshotRows(applicationId, planKey)).toHaveLength(0);
  });

  it("replays a second run that reads the identical provider snapshot", async () => {
    // The provider snapshot identity is the natural key of a result, so a
    // second run reading the same answer has to answer with the committed
    // verdict. That only holds if the citations the snapshot names are a
    // function of the provider's answer: a record identified by the run that
    // read it would change the snapshot's own digest, and an identical provider
    // answer would be refused as a contradiction.
    const applicationId = applications.main;
    const planKey = "two-run-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const window = lifecycleMeasurementLookWindow(plan, 1);
    expect(window).not.toBeNull();
    const providerSnapshotId = randomBytes(32).toString("hex");
    const observedAt = new Date().toISOString();
    const aggregate = providerAggregate({
      providerSnapshotId,
      observedAt,
      computedAt: window?.conversionWindowEnd ?? observedAt,
    });
    const handler = measurementCollector({ aggregate });

    const first = await collectMeasurement(
      handler,
      await seedMeasurementRun({
        applicationId,
        connectionId,
        plan,
        lookIndex: 1,
      }),
    );
    expect(first.value).toMatchObject({
      decision: "candidate_win",
      admissible: true,
      issueCodes: [],
    });
    expect(first.stages).toEqual([
      "provider_collection_started",
      "measurement_result_admitted",
    ]);

    // A different run, so a different request key and different run metadata —
    // the same look, the same provider answer.
    const second = await collectMeasurement(
      handler,
      await seedMeasurementRun({
        applicationId,
        connectionId,
        plan,
        lookIndex: 1,
      }),
    );
    expect(second.value).toMatchObject({
      decision: "candidate_win",
      admissible: true,
      issueCodes: [],
    });
    expect(second.stages).toEqual([
      "provider_collection_started",
      "measurement_result_replayed",
    ]);
    expect(await snapshotRows(applicationId, planKey)).toEqual([
      {
        decision: "candidate_win",
        plan_revision: plan.revision,
        provider_snapshot_id: providerSnapshotId,
      },
    ]);
    // The second run cited the same records rather than appending its own: the
    // export under the provider's snapshot identity, the attestation under its
    // own content digest.
    expect(await citedEvidence(applicationId, planKey)).toHaveLength(2);
  });

  it("keeps two providers' identical exports apart instead of citing one for the other", async () => {
    // An export record's identity is a function of the record — the provider
    // that produced it, the adapter revision that normalized it, the provider
    // snapshot identity, and the payload's digest — because evidence recorded
    // under an identity that already exists is kept as the row that exists,
    // provenance and all. Two providers whose exports normalize to the same
    // payload under the same snapshot identity would otherwise share one
    // record, and the second provider's result would cite an observation
    // attributed to the first and be graded inconclusive for citing a foreign
    // provider's evidence.
    const applicationId = applications.main;
    const firstKey = "dual-provider-first";
    const secondKey = "dual-provider-second";
    const firstConnectionId = IntegrationConnectionIdSchema.parse(
      await createConnection(applicationId, firstKey),
    );
    await seedJourneyRevision(applicationId, firstConnectionId);
    const secondConnectionId = IntegrationConnectionIdSchema.parse(
      await createConnection(applicationId, secondKey),
    );
    await seedJourneyRevision(applicationId, secondConnectionId);

    // One timeline for both plans, so the two measure the same period and their
    // retained payloads are byte-identical: the provider is the only thing the
    // case moves.
    const origin = planTimelineOrigin();
    const firstPlan = await seedPlanRevision(applicationId, firstConnectionId, {
      planKey: firstKey,
      firstExposureWindowStart: origin,
    });
    const secondPlan = await seedPlanRevision(
      applicationId,
      secondConnectionId,
      { planKey: secondKey, firstExposureWindowStart: origin },
    );
    const window = lifecycleMeasurementLookWindow(firstPlan, 1);
    expect(window).not.toBeNull();

    // One provider snapshot, read by both connections: the same aggregate
    // object, so the payload each reader retains is the same byte string.
    const providerSnapshotId = randomBytes(32).toString("hex");
    const observedAt = new Date().toISOString();
    const aggregate = providerAggregate({
      providerSnapshotId,
      observedAt,
      computedAt: window?.conversionWindowEnd ?? observedAt,
    });
    const handler = measurementCollector({ aggregate });

    const first = await collectMeasurement(
      handler,
      await seedMeasurementRun({
        applicationId,
        connectionId: IntegrationConnectionIdSchema.parse(firstConnectionId),
        plan: firstPlan,
        lookIndex: 1,
      }),
    );
    const second = await collectMeasurement(
      handler,
      await seedMeasurementRun({
        applicationId,
        connectionId: IntegrationConnectionIdSchema.parse(secondConnectionId),
        plan: secondPlan,
        lookIndex: 1,
      }),
    );
    for (const collection of [first, second]) {
      expect(collection.value).toMatchObject({
        decision: "candidate_win",
        admissible: true,
        issueCodes: [],
      });
      expect(collection.stages).toEqual([
        "provider_collection_started",
        "measurement_result_admitted",
      ]);
    }

    // Each verdict rests on the export its own provider observed.
    const citedExports = await sql<{ plan_key: string; provider: string }[]>`
      SELECT snapshot.plan_key, export.provenance->0->>'source' AS provider
        FROM lifecycle_measurement_snapshots snapshot
        JOIN evidence_records export
          ON export.application_id = snapshot.application_id
         AND export.id::text IN (
               SELECT jsonb_array_elements_text(
                 snapshot.snapshot->'sourceEvidenceIds'
               )
             )
       WHERE snapshot.application_id = ${applicationId}
         AND snapshot.plan_key IN (${firstKey}, ${secondKey})
         AND export.source = ${LIFECYCLE_MEASUREMENT_PROVIDER_EXPORT_SOURCE}
       ORDER BY snapshot.plan_key
    `;
    expect(citedExports).toEqual([
      { plan_key: firstKey, provider: providerFor(firstKey) },
      { plan_key: secondKey, provider: providerFor(secondKey) },
    ]);
  });

  it("refuses a port answer about another measurement rather than filing it", async () => {
    // The port is a seam the caller supplies, and the answer is what becomes
    // the retained export the readout cites. An answer computed for another
    // metric is not a measurement of this plan however well its counts fit, so
    // the run stops at the answer instead of admitting a verdict under a plan
    // identity nothing observed — the readout would otherwise cite a
    // measurement it never made.
    const applicationId = applications.main;
    const planKey = "port-answer-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const window = lifecycleMeasurementLookWindow(plan, 1);
    expect(window).not.toBeNull();
    const observedAt = new Date().toISOString();
    const handler = measurementCollector({
      aggregate: providerAggregate({
        providerSnapshotId: randomBytes(32).toString("hex"),
        observedAt,
        computedAt: window?.conversionWindowEnd ?? observedAt,
      }),
      answer: { configuration: { primaryMetricKey: "purchase_rate" } },
    });

    await expect(
      collectMeasurement(
        handler,
        await seedMeasurementRun({
          applicationId,
          connectionId,
          plan,
          lookIndex: 1,
        }),
      ),
    ).rejects.toThrow(/primaryMetricKey/);
    // Nothing was filed against the revision: a refused answer leaves no
    // snapshot for a later look to be graded against.
    expect(await snapshotRows(applicationId, planKey)).toHaveLength(0);
  });

  it("refuses a port answer drawn from another assignment rather than filing it", async () => {
    // The port is a seam the caller supplies, so an answer can reach the
    // admission without a pinned reader having compared it to the read. The
    // assignment the plan precommitted is what makes the arms a measurement of
    // the plan's own experiment: a provider reporting this population, unit,
    // method, and allocation while aggregating an assignment another seed or
    // rule version put together would otherwise be filed as the plan's
    // measurement. The comparison is made here, against the revision the read
    // named, and a mismatch stops the run with the revision still unfiled.
    const applicationId = applications.main;
    const planKey = "port-assignment-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const plan = await seedPlanRevision(applicationId, connectionId, {
      planKey,
    });
    const window = lifecycleMeasurementLookWindow(plan, 1);
    expect(window).not.toBeNull();
    const observedAt = new Date().toISOString();
    const handler = measurementCollector({
      aggregate: providerAggregate({
        providerSnapshotId: randomBytes(32).toString("hex"),
        observedAt,
        computedAt: window?.conversionWindowEnd ?? observedAt,
      }),
      assignmentConfigurationSha256: "9f".repeat(32),
    });

    const error = await collectMeasurement(
      handler,
      await seedMeasurementRun({
        applicationId,
        connectionId,
        plan,
        lookIndex: 1,
      }),
    ).catch((caught: unknown) => caught);

    expect(isNonRetryableAgentError(error)).toBe(true);
    // The plan revision is named as the record the answer's statement was held
    // to, and the digest the answer offered is not logged.
    expect((error as Error).message).toContain(planKey);
    expect((error as Error).message).toContain("assignment");
    expect((error as Error).message).not.toContain("9f".repeat(32));
    expect(await snapshotRows(applicationId, planKey)).toHaveLength(0);
  });
}
