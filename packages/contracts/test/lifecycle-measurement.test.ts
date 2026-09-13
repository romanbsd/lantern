import { describe, expect, it } from "vitest";
import {
  LIFECYCLE_MEASUREMENT_MINIMUM_COHORT_PER_ARM,
  LifecycleMeasurementAllocationSchema,
  LifecycleMeasurementDecisionSchema,
  LifecycleMeasurementExperimentReferenceSchema,
  LifecycleMeasurementMetricKeySchema,
  LifecycleMeasurementPlanDraftSchema,
  LifecycleMeasurementPlanRecordRequestSchema,
  LifecycleMeasurementPortfolioSchema,
  LifecycleMeasurementResultIngestRequestSchema,
  LifecycleMeasurementSnapshotSchema,
} from "../src/lifecycle-measurement.js";

const connectionId = "3f2a1c1e-2b3d-4e5f-8a9b-0c1d2e3f4a5b";
const sourceEvidenceId = "0b6b1f5e-9a0e-4c31-9c1f-3a3a2b0d5e77";

function planDraft(overrides: Record<string, unknown> = {}) {
  return {
    planKey: "onboarding-holdout",
    revision: 1,
    connectionId,
    journeyKey: "onboarding-day-1",
    journeyRevision: 1,
    experimentSha256: "e1".repeat(32),
    eligiblePopulationSha256: "a".repeat(64),
    assignedUnit: "account",
    allocation: { treatmentPercent: 90, holdoutPercent: 10 },
    assignmentMethod: "deterministic_hash",
    assignmentConfigurationSha256: "c3".repeat(32),
    firstExposureWindowStart: "2026-09-01T00:00:00.000Z",
    exposureWindowHours: 168,
    conversionWindowHours: 72,
    primaryMetric: { metricKey: "activation_rate", direction: "increase" },
    guardrails: [
      {
        metricKey: "unsubscribe_rate",
        direction: "decrease",
        maxDegradationPercent: 10,
      },
    ],
    minimumSamplePerArm: 500,
    minimumExposureCoveragePercent: 95,
    sampleRatioTolerancePercent: 5,
    dataLatencyAllowanceHours: 48,
    minimumConfidenceLevel: 0.95,
    stopRule: { kind: "fixed_horizon", horizonHours: 240 },
    ...overrides,
  };
}

function providerResult(overrides: Record<string, unknown> = {}) {
  return {
    calculationId: "d".repeat(64),
    calculationVersion: "1.4.2",
    computedAt: "2026-09-11T12:00:00.000Z",
    significance: {
      method: "two_proportion_z_test",
      confidenceLevel: 0.95,
      significant: true,
      pValue: 0.01,
    },
    effect: {
      absoluteEffect: 0.02,
      relativeEffectPercent: 9.09,
      confidenceInterval: { lower: 0.005, upper: 0.035 },
    },
    guardrails: [
      {
        metricKey: "unsubscribe_rate",
        treatmentValue: 0.0042,
        holdoutValue: 0.0042,
      },
    ],
    stopRuleSatisfied: true,
    ...overrides,
  };
}

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    provider: "statsig",
    adapterRevision: "statsig@2026.09.12",
    providerSnapshotId: "b".repeat(64),
    sourceSha256: "c".repeat(64),
    // The digest the normalized readout carries. The contracts layer only
    // bounds its shape; binding it to the readout is the evaluator's job, so
    // the tests here use a fixed digest and the core suite recomputes one.
    resultSha256: "e".repeat(64),
    observedAt: "2026-09-12T00:00:00.000Z",
    status: "complete",
    planKey: "onboarding-holdout",
    planRevision: 1,
    journeyKey: "onboarding-day-1",
    journeyRevision: 1,
    assignmentMethod: "deterministic_hash",
    exposureWindowStart: "2026-09-01T00:00:00.000Z",
    exposureWindowEnd: "2026-09-08T00:00:00.000Z",
    conversionWindowEnd: "2026-09-11T00:00:00.000Z",
    primaryMetricKey: "activation_rate",
    eligiblePopulationSha256: "a".repeat(64),
    assignedUnit: "account",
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
    result: providerResult(),
    sourceEvidenceIds: [sourceEvidenceId],
    ...overrides,
  };
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    idempotencyKey: "lifecycle-holdout-2026-09-12-0001",
    snapshot: snapshot(),
    ...overrides,
  };
}

function planRecord(overrides: Record<string, unknown> = {}) {
  // The declaration is the draft without the experiment identity the service
  // mints: a caller that could name the experiment could name one the plan was
  // not written about.
  const declaration: Record<string, unknown> = { ...planDraft() };
  delete declaration.experimentSha256;
  return {
    idempotencyKey: "lifecycle-holdout-plan-2026-09-01-0001",
    plan: declaration,
    ...overrides,
  };
}

function firstIssuePaths(result: {
  success: boolean;
  error?: { issues: Array<{ path: PropertyKey[] }> };
}): string[] {
  return (result.error?.issues ?? []).map((issue) => issue.path.join("."));
}

describe("lifecycle measurement plan", () => {
  it("accepts a fully specified holdout plan", () => {
    const parsed = LifecycleMeasurementPlanDraftSchema.parse(planDraft());
    expect(parsed.allocation).toEqual({
      treatmentPercent: 90,
      holdoutPercent: 10,
    });
    expect(parsed.primaryMetric.metricKey).toBe("activation_rate");
  });

  it("refuses a plan whose arm floor would measure one person", () => {
    // The floor is the smallest arm a two-arm aggregate says anything about, so
    // a plan may raise it and may not lower it: `minimumSamplePerArm: 1` would
    // let a verdict rest on a single assigned unit, which is a description of
    // an identified person rather than a population.
    for (const minimumSamplePerArm of [1, 29]) {
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ minimumSamplePerArm }),
        ).success,
      ).toBe(false);
    }
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({
          minimumSamplePerArm: LIFECYCLE_MEASUREMENT_MINIMUM_COHORT_PER_ARM,
        }),
      ).success,
    ).toBe(true);
  });

  it("requires the allocation to account for the whole population", () => {
    expect(
      LifecycleMeasurementAllocationSchema.safeParse({
        treatmentPercent: 90,
        holdoutPercent: 9,
      }).success,
    ).toBe(false);
    expect(
      firstIssuePaths(
        LifecycleMeasurementAllocationSchema.safeParse({
          treatmentPercent: 90,
          holdoutPercent: 9,
        }),
      ),
    ).toEqual(["holdoutPercent"]);
  });

  it("refuses a sample-ratio tolerance that would refuse nothing", () => {
    // Every unit assigned to the other arm moves the observed share of the
    // smaller arm by its whole size, so a tolerance that reaches that share is
    // satisfied by the worst split the experiment could produce.
    const vacuous = LifecycleMeasurementPlanDraftSchema.safeParse(
      planDraft({ sampleRatioTolerancePercent: 10 }),
    );
    expect(vacuous.success).toBe(false);
    expect(firstIssuePaths(vacuous)).toEqual(["sampleRatioTolerancePercent"]);
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({ sampleRatioTolerancePercent: 9 }),
      ).success,
    ).toBe(true);
  });

  it("rejects a plan or result that uses the primary metric as a guardrail", () => {
    // The primary value is read from the arms and the guardrail value from the
    // provider's guardrail report, and nothing reconciles the two: one key in
    // both places states two values for one measurement, so a winning primary
    // reading could sit beside a harmless guardrail copy of the same key.
    const plan = LifecycleMeasurementPlanDraftSchema.safeParse(
      planDraft({
        guardrails: [
          {
            metricKey: "activation_rate",
            direction: "decrease",
            maxDegradationPercent: 10,
          },
        ],
      }),
    );
    expect(plan.success).toBe(false);
    expect(plan.error?.issues.map((issue) => issue.message)).toContain(
      "Guardrails must not repeat the primary metric activation_rate",
    );

    const result = LifecycleMeasurementSnapshotSchema.safeParse(
      snapshot({
        result: providerResult({
          guardrails: [
            {
              metricKey: "activation_rate",
              treatmentValue: 0.24,
              holdoutValue: 0.22,
            },
          ],
        }),
      }),
    );
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toContain(
      "Result must not report the primary metric activation_rate as a guardrail",
    );
  });

  it("rejects an experiment reference that names a recipient in any of its parts", () => {
    for (const reference of [
      "alice@example.com",
      "+15551234567",
      "508823119",
      "customer-alice",
      "experiment/customer-alice",
      "experiment/x.555.123.4567",
      "experiment/onboarding/9f2b7c1d4e5a6b7",
      "experiment/9f2b7c.1d4e5a6b",
    ]) {
      expect(
        LifecycleMeasurementExperimentReferenceSchema.safeParse(reference)
          .success,
        reference,
      ).toBe(false);
    }
  });

  it("admits the two reference shapes no lexical rule can refuse", () => {
    // The residual, pinned so that changing the grading is visible rather than
    // silent: a bare name and an opaque token are also what a provider calls an
    // experiment, so nothing here distinguishes `alice` from an experiment that
    // is a name of its own. What bounds the exposure is that neither reaches a
    // durable record — the provider query carries the text, and the log line,
    // the retained export, and the plan revision carry only its digest.
    for (const reference of [
      "alice",
      "experiment/alice",
      "opaque-xQ7wE9rT2yU8",
    ]) {
      expect(
        LifecycleMeasurementExperimentReferenceSchema.safeParse(reference)
          .success,
        reference,
      ).toBe(true);
    }
  });

  it("accepts the experiment references a connection names", () => {
    for (const reference of [
      "experiment/onboarding-holdout",
      "experiment/another-holdout",
      "exp-2026-q3-onboarding",
      "onboarding_holdout_v2",
    ]) {
      expect(
        LifecycleMeasurementExperimentReferenceSchema.safeParse(reference)
          .success,
        reference,
      ).toBe(true);
    }
  });

  it("rejects a provider result that reports one guardrail key twice", () => {
    const duplicated = LifecycleMeasurementSnapshotSchema.safeParse(
      snapshot({
        result: providerResult({
          guardrails: [
            {
              metricKey: "unsubscribe_rate",
              treatmentValue: 0.0042,
              holdoutValue: 0.0042,
            },
            {
              metricKey: "unsubscribe_rate",
              treatmentValue: 0.9,
              holdoutValue: 0.0042,
            },
          ],
        }),
      }),
    );
    expect(duplicated.success).toBe(false);
    expect(duplicated.error?.issues.map((issue) => issue.message)).toContain(
      "guardrail metric keys must be unique",
    );
  });

  it("rejects provider metadata that carries recipient-level shapes", () => {
    for (const result of [
      // A provider echoing a customer or device reference where a version or
      // method identity belongs.
      providerResult({ calculationVersion: "5551234567" }),
      providerResult({
        calculationVersion: "9f2b7c1d4e5a6b7c8d9e0f1a2b3c4d5e",
      }),
      // A dialable number split across version segments is still a number.
      providerResult({ calculationVersion: "1.5551234567" }),
      providerResult({ calculationVersion: "15551234567.1" }),
      // A telephone or subject number written with the dots a version uses: the
      // grouping is what gives it away, since the shape is otherwise a version.
      providerResult({ calculationVersion: "555.123.4567" }),
      providerResult({ calculationVersion: "123.45.6789" }),
      providerResult({ calculationVersion: "v123.45.6789" }),
      // Four-digit groups: a number the caller wrote with separators is refused
      // because a core that long is a version only when it is dated, not
      // because of the particular grouping it chose.
      providerResult({ calculationVersion: "1234.567.8901" }),
      providerResult({ calculationVersion: "1234.5678.9012" }),
      // A ten-digit run in a suffix is a build stamp only when it is a date; the
      // same digits written as a dialable number stay refused, and so does a
      // date the calendar does not have.
      providerResult({ calculationVersion: "1.2.3+5551234567" }),
      providerResult({ calculationVersion: "1.2.3+2026023101" }),
      providerResult({ calculationVersion: "1.2.3+2026130101" }),
      // A build suffix is where a provider composes a version from whatever it
      // has to hand, so the suffix is graded the way a key is: a grouped number
      // written into it is a telephone number, a handle that opens with a
      // subject namespace is a recipient, and a mixed hex run is the opaque
      // token an account or device id is. Matching the version shape does not
      // make any of them a build identifier.
      providerResult({ calculationVersion: "1.2.3+555.123.4567" }),
      providerResult({ calculationVersion: "1.2.3+customer-alice" }),
      providerResult({ calculationVersion: "1.2.3-9f2b7c1d4e5a6b7" }),
      // A prefix does not launder what follows it. Grading only the whole
      // suffix would admit each of these, because the reference is one
      // component in, one component behind, or split across two components.
      providerResult({ calculationVersion: "1.2.3+x.555.123.4567" }),
      providerResult({ calculationVersion: "1.2.3+x.customer-alice" }),
      providerResult({ calculationVersion: "1.2.3+customer-alice.x" }),
      providerResult({ calculationVersion: "1.2.3+9f2b7c.1d4e5a6b" }),
      // A label glued to the reference instead of separated from it conceals
      // it from a scan that only ever sees whole components, so each component
      // is graded again with its leading letter run cut back a letter at a
      // time, which surfaces the reference wherever the label ends.
      providerResult({ calculationVersion: "1.2.3+x555.123.4567" }),
      providerResult({ calculationVersion: "1.2.3+xcustomer-alice" }),
      providerResult({ calculationVersion: "1.2.3+x9f2b7c1d4e5a6b" }),
      providerResult({ calculationVersion: "1.2.3+build555.123.4567" }),
      // A label declares the counter beside it, not a group beside that: a
      // suffix carrying anything else is graded the way an unlabelled one is,
      // so a reference written next to a declared counter is still refused, and
      // so is an unlabelled run of the length a local number has.
      providerResult({
        calculationVersion: "1.2.3+build.1234567.555.123.4567",
      }),
      providerResult({ calculationVersion: "1.2.3+1234567" }),
      providerResult({ calculationVersion: "1.2.3+build.1234567890" }),
      // The label on the other end, and on both ends at once: the group is
      // graded with its ends' letter runs cut back a letter at a time, so a
      // suffix label written against the reference does not hide it.
      providerResult({ calculationVersion: "1.2.3+555.123.4567x" }),
      providerResult({ calculationVersion: "1.2.3+x555.123.4567x" }),
      providerResult({ calculationVersion: "1.2.3+xx555.123.4567yy" }),
      providerResult({ calculationVersion: "1.2.3+9f2b7c.1d4e5a6bx" }),
      providerResult({ calculationVersion: "1.2.3+customer-aliceyy" }),
      providerResult({
        significance: {
          method: "user:123",
          confidenceLevel: 0.95,
          significant: true,
          pValue: 0.01,
        },
      }),
      providerResult({
        significance: {
          method: "device.9f2b7c1d4e5a6b7c8d9e0f1a2b3c4d5e",
          confidenceLevel: 0.95,
          significant: true,
          pValue: 0.01,
        },
      }),
    ]) {
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(snapshot({ result }))
          .success,
        JSON.stringify(result),
      ).toBe(false);
    }
  });

  it("rejects a relative effect below the floor two non-negative arms imply", () => {
    // A treatment arm cannot measure below zero, so a change against the
    // holdout baseline cannot fall past -100%: a larger decrease is not a ratio
    // of the two arms the same result reports.
    for (const relativeEffectPercent of [-100.01, -120]) {
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(
          snapshot({
            result: providerResult({
              effect: {
                absoluteEffect: -0.01,
                relativeEffectPercent,
                confidenceInterval: { lower: -0.02, upper: -0.005 },
              },
            }),
          }),
        ).success,
      ).toBe(false);
    }
    for (const relativeEffectPercent of [-100, -9.09, 0, 681.82, null]) {
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(
          snapshot({
            result: providerResult({
              effect: {
                absoluteEffect: 0.02,
                relativeEffectPercent,
                confidenceInterval: { lower: 0.005, upper: 0.035 },
              },
            }),
          }),
        ).success,
      ).toBe(true);
    }
  });

  it("rejects a significance method outside the catalogued vocabulary", () => {
    for (const method of [
      // Handles and names, not statistical methods.
      "user:alice",
      "alice.smith",
      "alice",
      // A provider's own method name has to be mapped by the adapter rather
      // than promoted into the domain contract.
      "statsig.sequential_test",
      1,
    ]) {
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(
          snapshot({
            result: providerResult({
              significance: {
                method,
                confidenceLevel: 0.95,
                significant: true,
                pValue: 0.01,
              },
            }),
          }),
        ).success,
      ).toBe(false);
    }
    for (const method of [
      "two_proportion_z_test",
      "welch_t_test",
      "mann_whitney_u_test",
      "sequential_z_test",
    ]) {
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(
          snapshot({
            result: providerResult({
              significance: {
                method,
                confidenceLevel: 0.95,
                significant: true,
                pValue: 0.01,
              },
            }),
          }),
        ).success,
      ).toBe(true);
    }
  });

  it("rejects a provider that is not a provider key", () => {
    for (const provider of [
      // The measurement provider is the connection's own provider key, so it
      // has the same shape: a bare number, a handle, a mailbox, or a name
      // cannot stand in for it.
      "15551234567",
      "user:alice",
      "alice@example.com",
      "First Last",
      "9f2b7c1d4e5a6b7c8d9e0f1a2b3c4d5e",
    ]) {
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(snapshot({ provider }))
          .success,
      ).toBe(false);
    }
    // A dotted provider key is a provider key: the adapter revision it carries
    // has to name that same provider, and the evaluator refuses a snapshot
    // whose provider is not the plan connection's provider, so the value is
    // bound to a registered connection rather than authored by the caller.
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({
          provider: "alice.smith",
          adapterRevision: "alice.smith@2026.09.12",
        }),
      ).success,
    ).toBe(true);
  });

  it("rejects a result normalized under another provider's adapter revision", () => {
    // The revision names the adapter that read the provider's export, so a
    // result cannot borrow a catalogued revision from a different provider to
    // look attested.
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({ provider: "alice.smith" }),
      ).success,
    ).toBe(false);
    for (const adapterRevision of [
      // A pinned revision of the right provider but not the pinned one.
      "statsig@2026.09.11",
      // The pinned date under a provider the snapshot does not claim.
      "amplitude@2026.09.12",
      // Not a revision at all.
      "statsig",
      "statsig@2026-09-12",
      "statsig@2026.09.12.1",
      "Statsig@2026.09.12",
    ]) {
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(
          snapshot({ adapterRevision }),
        ).success,
      ).toBe(false);
    }
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({ adapterRevision: "statsig@2026.09.12" }),
      ).success,
    ).toBe(true);
  });

  it("rejects a journey or plan key that is a number or an opaque token", () => {
    for (const key of [
      "15551234567",
      "9f2b7c1d4e5a6b7c8d9e0f1a2b3c4d5e",
      "abcdef123456789012",
    ]) {
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(
          snapshot({ journeyKey: key }),
        ).success,
      ).toBe(false);
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(snapshot({ planKey: key }))
          .success,
      ).toBe(false);
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ journeyKey: key }),
        ).success,
      ).toBe(false);
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ planKey: key }),
        ).success,
      ).toBe(false);
    }
  });

  it("rejects a key that names a recipient rather than a catalogued thing", () => {
    // A plan key is chosen by the caller and persisted with the revision, so a
    // key naming a person is durable recipient data. A catalogued name that
    // merely contains the words is not a reference, because the key does not
    // begin with the namespace.
    for (const key of [
      "customer-alice",
      "account.alice",
      "user:alice",
      "recipient-bob",
      "profile-9f2b",
    ]) {
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ planKey: key }),
        ).success,
      ).toBe(false);
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ journeyKey: key }),
        ).success,
      ).toBe(false);
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(snapshot({ planKey: key }))
          .success,
      ).toBe(false);
    }
    for (const key of [
      "onboarding-account-activation",
      "holdout-activation-rate",
      "lifecycle-account-activation",
    ]) {
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ planKey: key }),
        ).success,
      ).toBe(true);
    }
    // A metric key joins its words with underscores, which is also how a
    // profile name is written: `customer_voice_followup` is a metric a journey
    // may measure and `customer_alice_smith` is a recipient, and the two are
    // the same shape. The schema therefore admits both and the catalogue
    // decides — the plan store resolves every metric key against the journey
    // revision that declares it — so the shape is asserted here only for the
    // lexemes no name may carry.
    for (const metricKey of [
      "customer_voice_followup",
      "account_activation_rate",
      "customer_alice_smith",
    ]) {
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ primaryMetric: { metricKey, direction: "increase" } }),
        ).success,
      ).toBe(true);
      expect(
        LifecycleMeasurementMetricKeySchema.safeParse(metricKey).success,
      ).toBe(true);
    }
    for (const metricKey of [
      // A mailbox, whitespace, a dialable or account-length number, an opaque
      // token, and a segment carrying no letter.
      "alice.smith@example.com",
      "activation rate",
      "15551234567",
      "9f2b7c1d4e5a6b7c8d9e0f1a2b3c4d5e",
      "activation_1234567",
    ]) {
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ primaryMetric: { metricKey, direction: "increase" } }),
        ).success,
      ).toBe(false);
      expect(
        LifecycleMeasurementMetricKeySchema.safeParse(metricKey).success,
      ).toBe(false);
    }
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({
          primaryMetric: { metricKey: "voice_followup", direction: "increase" },
        }),
      ).success,
    ).toBe(true);
  });

  it("rejects a key that carries a recipient's number rather than a name", () => {
    // A key is not only stored: the plan row carries it, the decision evidence
    // derived from the plan cites it, audit, progress, and adapter logs name
    // it, and the provider receives it as a query parameter. A run of seven or
    // more digits is a telephone or account number rather than a word, and a
    // namespace a contact point is written under is refused with the
    // namespaces a person is written under.
    for (const key of [
      "phone-972501234567",
      "holdout-20260912",
      "activation-1234567",
      "tel-alice",
      "mobile-alice",
      "msisdn-alice",
    ]) {
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ planKey: key }),
        ).success,
      ).toBe(false);
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ journeyKey: key }),
        ).success,
      ).toBe(false);
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(snapshot({ planKey: key }))
          .success,
      ).toBe(false);
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(
          snapshot({ journeyKey: key }),
        ).success,
      ).toBe(false);
    }
    // The bound is a run of digits, not digits: a key that separates them the
    // way a date is written still names the thing it measures.
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({ planKey: "holdout-2026-09-12" }),
      ).success,
    ).toBe(true);
  });

  it("rejects a handle in every field a namespace can open", () => {
    // The subject pattern is the fail-closed edge for the fields no catalogue
    // resolves — a plan key, a journey key, a provider identity — so it has to
    // hold wherever one is written: a namespace and one or more handles is a
    // recipient whoever the provider is, and joining it with a dot, dash,
    // colon, or underscore — or adding a word to it — does not change what it
    // names.
    for (const handle of [
      "customer_alice",
      "member-alice",
      "account.alice",
      "user:alice",
      "profile_9f2b",
      // The longer handles a profile name is written with. Grading the
      // single-token form alone would leave these able to pose as keys.
      "customer_alice_smith",
      "member-alice-smith",
      "employee.roman.shterenzon",
      "account.alice.smith",
    ]) {
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ planKey: handle }),
        ).success,
      ).toBe(false);
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ journeyKey: handle }),
        ).success,
      ).toBe(false);
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(
          snapshot({ provider: handle }),
        ).success,
      ).toBe(false);
    }
    // A provider is only as safe as the revision it is written with, so the
    // pair is refused even when the revision is shaped like a real one: the
    // revision names the adapter for that same provider.
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({
          provider: "customer-alice",
          adapterRevision: "customer-alice@2026.09.12",
        }),
      ).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({
          provider: "member_alice",
          adapterRevision: "member_alice@2026.09.12",
        }),
      ).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({
          provider: "customer-alice-smith",
          adapterRevision: "customer-alice-smith@2026.09.12",
        }),
      ).success,
    ).toBe(false);
  });

  it("rejects a metric key that no catalogued metric could have", () => {
    for (const metricKey of [
      "15551234567",
      "user:123",
      "9f2b7c1d4e5a6b7c8d9e0f1a2b3c4d5e",
      "alice@example.com",
      "activation rate",
    ]) {
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(
          snapshot({ primaryMetricKey: metricKey }),
        ).success,
      ).toBe(false);
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ primaryMetric: { metricKey, direction: "increase" } }),
        ).success,
      ).toBe(false);
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({
            guardrails: [
              { metricKey, direction: "decrease", maxDegradationPercent: 10 },
            ],
          }),
        ).success,
      ).toBe(false);
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(
          snapshot({
            result: {
              ...providerResult(),
              guardrails: [
                {
                  metricKey,
                  treatmentValue: 0.0042,
                  holdoutValue: 0.0042,
                },
              ],
            },
          }),
        ).success,
      ).toBe(false);
    }
  });

  it("rejects duplicate guardrail metric keys", () => {
    const duplicate = LifecycleMeasurementPlanDraftSchema.safeParse(
      planDraft({
        guardrails: [
          {
            metricKey: "unsubscribe_rate",
            direction: "decrease",
            maxDegradationPercent: 10,
          },
          {
            metricKey: "unsubscribe_rate",
            direction: "decrease",
            maxDegradationPercent: 20,
          },
        ],
      }),
    );
    expect(duplicate.success).toBe(false);
    expect(duplicate.error?.issues[0]?.message).toMatch(
      /guardrail metric keys must be unique/,
    );
  });

  it("rejects recipient-level identifiers smuggled into plan fields", () => {
    for (const metricKey of [
      "user@example.com",
      "+15551234567",
      "First Last",
      "1 Main Street, Springfield",
      // Lexical shapes that carry no `@` or whitespace but still name a
      // person, a device, or an account rather than a metric.
      "5551234567",
      "u_123",
      "user:123",
      "2026-09-12",
      "device.9f2b7c1d4e5a6b7c8d9e0f1a2b3c4d5e",
    ]) {
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ primaryMetric: { metricKey, direction: "increase" } }),
        ).success,
      ).toBe(false);
    }
  });

  it("rejects a plan key that carries no word", () => {
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({ planKey: "1234567890" }),
      ).success,
    ).toBe(false);
  });

  it("rejects unknown plan fields such as a per-recipient key", () => {
    const parsed = LifecycleMeasurementPlanDraftSchema.safeParse(
      planDraft({ userId: "u_123" }),
    );
    expect(parsed.success).toBe(false);
  });

  it("requires the plan to precommit the instant its timeline opens", () => {
    // A precommitted analysis count without a precommitted origin still leaves
    // the caller free to choose which periods the looks measure after seeing
    // earlier ones, which is the selection the count exists to rule out.
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({ firstExposureWindowStart: undefined }),
      ).success,
    ).toBe(false);
    for (const firstExposureWindowStart of [
      // A date with no time of day is not an instant a window can open at.
      "today",
      "2026-09-01",
    ]) {
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ firstExposureWindowStart }),
        ).success,
      ).toBe(false);
    }
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({ firstExposureWindowStart: "2026-09-01T00:00:00.000Z" }),
      ).success,
    ).toBe(true);
  });

  it("requires the plan to precommit a confidence level", () => {
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({ minimumConfidenceLevel: undefined }),
      ).success,
    ).toBe(false);
    for (const minimumConfidenceLevel of [0, 1, 1.2, -0.5]) {
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ minimumConfidenceLevel }),
        ).success,
      ).toBe(false);
    }
  });

  it("rejects an arm value that no rate or count could be", () => {
    for (const metricValue of [-0.24, -1]) {
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(
          snapshot({
            arms: {
              treatment: {
                assigned: 9000,
                exposed: 8550,
                conversions: 2052,
                metricValue,
              },
              holdout: {
                assigned: 1000,
                exposed: 950,
                conversions: 209,
                metricValue: 0.22,
              },
            },
          }),
        ).success,
      ).toBe(false);
    }
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({
          result: providerResult({
            guardrails: [
              {
                metricKey: "unsubscribe_rate",
                treatmentValue: 0.0042,
                holdoutValue: -0.0042,
              },
            ],
          }),
        }),
      ).success,
    ).toBe(false);
  });

  it("accepts the version shapes a provider actually reports", () => {
    for (const calculationVersion of [
      "1.4.2",
      "v1.4.2",
      "1.4.2-beta.1",
      "2026.09.12",
      "1.4",
      "1.4.2+build7",
      // A build stamp is part of a version, so its digits are not a phone
      // number merely because the whole literal carries ten of them.
      "1.2.3+20260912",
      // The longer stamp a build system writes: a date and a counter.
      "1.2.3+2026091201",
      "2024.09.12.1",
      // A dated release with a build counter: the core carries ten digits, and
      // a date is what explains them.
      "2026.09.12.10",
      // A run of seven or more digits is a counter when the label beside it
      // says so, written separated or glued, and refused when nothing declares
      // it: release tooling writes all four of these.
      "1.2.3+build.1234567",
      "1.2.3+build1234567",
      "1.2.3+ci.1234567",
      "1.2.3+release.1234567",
      // A short commit-shaped suffix is a label rather than a token, and stays
      // admitted because the token pattern needs the twelve characters an
      // account or device id is.
      "1.2.3+abcdef1",
    ]) {
      expect(
        LifecycleMeasurementSnapshotSchema.safeParse(
          snapshot({ result: providerResult({ calculationVersion }) }),
        ).success,
      ).toBe(true);
    }
  });

  it("refuses a stop rule its own windows cannot carry out", () => {
    // The windows measure 168 + 72 = 240 hours and the measured span is pinned
    // to the plan, so a single fixed-horizon readout is the horizon elapsing at
    // an instant its own windows measure: a longer horizon stops after the
    // conversion window closed, and a shorter one reads data from beyond the
    // stop it declares. Either way the experiment would never settle as
    // planned, so both are refused when the plan is recorded.
    for (const horizonHours of [241, 239]) {
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(
          planDraft({ stopRule: { kind: "fixed_horizon", horizonHours } }),
        ).success,
      ).toBe(false);
    }
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({ stopRule: { kind: "fixed_horizon", horizonHours: 240 } }),
      ).success,
    ).toBe(true);
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({
          stopRule: {
            kind: "sequential",
            analysisIntervalHours: 36,
            plannedLooks: 4,
          },
        }),
      ).success,
    ).toBe(false);
    // Analyses closer together than one measured window would look at a period
    // an earlier analysis already measured.
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({
          stopRule: {
            kind: "sequential",
            analysisIntervalHours: 120,
            plannedLooks: 2,
          },
        }),
      ).success,
    ).toBe(false);
    for (const stopRule of [
      { kind: "sequential", analysisIntervalHours: 240, plannedLooks: 4 },
      { kind: "sequential", analysisIntervalHours: 240, plannedLooks: 1 },
      // An interval wider than the measured span leaves a gap between the
      // periods each analysis reads. The periods are still distinct — which is
      // what the precommitted cadence exists to guarantee — so a span that does
      // not divide the interval is not a reason to refuse the plan.
      { kind: "sequential", analysisIntervalHours: 336, plannedLooks: 3 },
    ]) {
      expect(
        LifecycleMeasurementPlanDraftSchema.safeParse(planDraft({ stopRule }))
          .success,
      ).toBe(true);
    }
    // The number of analyses is precommitted, bounded, and required: a
    // sequential plan without a look count is not one.
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({
          stopRule: { kind: "sequential", analysisIntervalHours: 240 },
        }),
      ).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({
          stopRule: {
            kind: "sequential",
            analysisIntervalHours: 240,
            plannedLooks: 13,
          },
        }),
      ).success,
    ).toBe(false);
  });

  it("bounds the stop rule and the windows", () => {
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({
          stopRule: {
            kind: "sequential",
            analysisIntervalHours: 0,
            plannedLooks: 2,
          },
        }),
      ).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({ exposureWindowHours: 24 * 365 + 1 }),
      ).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementPlanDraftSchema.safeParse(
        planDraft({ dataLatencyAllowanceHours: 24 * 90 + 1 }),
      ).success,
    ).toBe(false);
  });
});

describe("lifecycle measurement snapshot", () => {
  it("accepts an aggregate result and rejects per-recipient fields", () => {
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(snapshot()).success,
    ).toBe(true);
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({
          arms: {
            treatment: {
              assigned: 9000,
              exposed: 8550,
              conversions: 2052,
              metricValue: 0.24,
              userIds: ["u_1"],
            },
            holdout: {
              assigned: 1000,
              exposed: 950,
              conversions: 209,
              metricValue: 0.22,
            },
          },
        }),
      ).success,
    ).toBe(false);
  });

  it("keeps counts monotone", () => {
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({
          arms: {
            treatment: {
              assigned: 100,
              exposed: 200,
              conversions: 1,
              metricValue: 0.1,
            },
            holdout: {
              assigned: 100,
              exposed: 100,
              conversions: 1,
              metricValue: 0.1,
            },
          },
        }),
      ).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({
          arms: {
            treatment: {
              assigned: 100,
              exposed: 100,
              conversions: 200,
              metricValue: 0.1,
            },
            holdout: {
              assigned: 100,
              exposed: 100,
              conversions: 1,
              metricValue: 0.1,
            },
          },
        }),
      ).success,
    ).toBe(false);
  });

  it("orders the exposure and conversion windows", () => {
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({ exposureWindowEnd: "2026-09-01T00:00:00.000Z" }),
      ).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({ conversionWindowEnd: "2026-09-07T00:00:00.000Z" }),
      ).success,
    ).toBe(false);
  });

  it("does not let missing telemetry masquerade as a measurement", () => {
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({ status: "no_data" }),
      ).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({
          status: "no_data",
          result: null,
          arms: {
            treatment: {
              assigned: 0,
              exposed: 0,
              conversions: 0,
              metricValue: 0,
            },
            holdout: {
              assigned: 0,
              exposed: 0,
              conversions: 0,
              metricValue: 0,
            },
          },
        }),
      ).success,
    ).toBe(true);
  });

  it("does not let a metric value masquerade as telemetry that was never read", () => {
    // A status that says nothing was observed cannot carry an observed value,
    // even when the counts beside it are zero: the number would outlive the
    // reader that wrote it and no counts would contradict it.
    const missing = {
      status: "no_data",
      result: null,
      arms: {
        treatment: {
          assigned: 0,
          exposed: 0,
          conversions: 0,
          metricValue: 0,
        },
        holdout: {
          assigned: 0,
          exposed: 0,
          conversions: 0,
          metricValue: 0,
        },
      },
    };
    const valued = LifecycleMeasurementSnapshotSchema.safeParse({
      ...snapshot(missing),
      arms: {
        ...missing.arms,
        holdout: { ...missing.arms.holdout, metricValue: 17 },
      },
    });
    expect(valued.success).toBe(false);
    expect(firstIssuePaths(valued)).toEqual(["arms.holdout"]);
  });

  it("requires a provider result for a measured snapshot", () => {
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(snapshot({ result: null }))
        .success,
    ).toBe(false);
  });

  it("requires at least one cited source record", () => {
    expect(
      LifecycleMeasurementSnapshotSchema.safeParse(
        snapshot({ sourceEvidenceIds: [] }),
      ).success,
    ).toBe(false);
  });
});

describe("lifecycle measurement plan record request", () => {
  it("commits a plan revision on its own", () => {
    const parsed =
      LifecycleMeasurementPlanRecordRequestSchema.parse(planRecord());
    expect(parsed.plan.planKey).toBe("onboarding-holdout");
    expect(parsed.plan.revision).toBe(1);
  });

  it("refuses to carry the result the plan predicts", () => {
    expect(
      LifecycleMeasurementPlanRecordRequestSchema.safeParse(
        planRecord({ snapshot: snapshot() }),
      ).success,
    ).toBe(false);
  });
});

describe("lifecycle measurement result ingest request", () => {
  it("names the committed plan revision it measures", () => {
    const parsed =
      LifecycleMeasurementResultIngestRequestSchema.parse(request());
    expect(parsed.snapshot.planKey).toBe("onboarding-holdout");
    expect(parsed.snapshot.planRevision).toBe(1);
  });

  it("refuses to re-declare the plan that judges it", () => {
    expect(
      LifecycleMeasurementResultIngestRequestSchema.safeParse(
        request({ plan: planDraft() }),
      ).success,
    ).toBe(false);
  });

  it("keeps the caller's request key out of the measurement payload", () => {
    // The request key is the caller's own text and is governed by the shared
    // idempotency-key schema, so a recipient-looking key is not a schema error
    // here. What keeps one out of every durable record is that the payload the
    // key identifies carries no echo of it; the PostgreSQL suite asserts the
    // audit row stores a digest instead of the raw text.
    const parsed = LifecycleMeasurementResultIngestRequestSchema.parse(
      request({ idempotencyKey: "alice.smith-0001" }),
    );
    expect(JSON.stringify(parsed.snapshot)).not.toContain("alice.smith");
  });

  it("lets a no-data snapshot describe missing telemetry", () => {
    const parsed = LifecycleMeasurementResultIngestRequestSchema.safeParse(
      request({
        snapshot: snapshot({
          status: "no_data",
          result: null,
          arms: {
            treatment: {
              assigned: 0,
              exposed: 0,
              conversions: 0,
              metricValue: 0,
            },
            holdout: {
              assigned: 0,
              exposed: 0,
              conversions: 0,
              metricValue: 0,
            },
          },
        }),
      }),
    );
    expect(parsed.success).toBe(true);
  });
});

describe("lifecycle measurement decision", () => {
  const base = {
    decision: "candidate_win" as const,
    admissible: true,
    issues: [],
    allowedUses: ["experiment_decision_evidence" as const],
    evaluatorVersion: "1.0.0",
    treatmentExposed: 8550,
    holdoutExposed: 950,
  };

  it("authorizes downstream use only for an admissible candidate win", () => {
    expect(LifecycleMeasurementDecisionSchema.safeParse(base).success).toBe(
      true,
    );
    expect(
      LifecycleMeasurementDecisionSchema.safeParse({
        ...base,
        admissible: false,
      }).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementDecisionSchema.safeParse({
        ...base,
        allowedUses: [],
      }).success,
    ).toBe(false);
    expect(
      LifecycleMeasurementDecisionSchema.safeParse({
        ...base,
        decision: "continue",
      }).success,
    ).toBe(false);
  });

  it("rejects an issue without a code, path, and message", () => {
    expect(
      LifecycleMeasurementDecisionSchema.safeParse({
        ...base,
        admissible: false,
        decision: "inconclusive",
        allowedUses: [],
        issues: [{ code: "NotACode", path: "snapshot", message: "bad" }],
      }).success,
    ).toBe(false);
  });
});

describe("lifecycle measurement portfolio", () => {
  it("round-trips the application-scoped read model", () => {
    const portfolio = {
      plans: [
        {
          planKey: "onboarding-holdout",
          revision: 1,
          connectionId,
          journeyKey: "onboarding-day-1",
          journeyRevision: 1,
          eligiblePopulationSha256: "a".repeat(64),
          createdAt: "2026-09-01T00:00:00.000Z",
        },
      ],
      results: [
        {
          evidenceId: sourceEvidenceId,
          planKey: "onboarding-holdout",
          planRevision: 1,
          journeyKey: "onboarding-day-1",
          journeyRevision: 1,
          provider: "statsig",
          providerSnapshotId: "b".repeat(64),
          observedAt: "2026-09-12T00:00:00.000Z",
          status: "complete" as const,
          decision: {
            decision: "candidate_win" as const,
            admissible: true,
            issues: [],
            allowedUses: ["experiment_decision_evidence" as const],
            evaluatorVersion: "1.0.0",
            treatmentExposed: 8550,
            holdoutExposed: 950,
          },
          createdAt: "2026-09-12T00:00:01.000Z",
        },
      ],
    };
    expect(LifecycleMeasurementPortfolioSchema.parse(portfolio)).toEqual(
      portfolio,
    );
  });
});
