import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  LIFECYCLE_MEASUREMENT_PROVIDER_EXPORT_SOURCE,
  LifecycleMeasurementEvidenceContentSchema,
  LifecycleMeasurementPlanDraftSchema,
  LifecycleMeasurementSnapshotSchema,
  type LifecycleMeasurementIssue,
  type LifecycleMeasurementProviderResult,
  type LifecycleMeasurementSnapshot,
} from "@lantern/contracts";
import { canonicalSha256 } from "../src/canonical-json.js";
import {
  buildLifecycleMeasurementEvidenceContent,
  evaluateLifecycleMeasurement,
  lifecycleMeasurementPlanSha256,
  lifecycleMeasurementReadoutSha256,
  lifecycleMeasurementSnapshotSha256,
  type LifecycleMeasurementConnectionState,
  type LifecycleMeasurementEvaluationInput,
  type LifecycleMeasurementExistingSnapshot,
  type LifecycleMeasurementJourneyState,
  type LifecycleMeasurementSourceState,
} from "../src/lifecycle-measurement.js";

type GoldenCase = {
  name: string;
  patch?: Record<string, unknown>;
  expected: {
    decision: string;
    admissible: boolean;
    allowedUses: readonly string[];
    issueCodes: readonly string[];
  };
};

const rawFixture = readFileSync(
  new URL("./fixtures/lifecycle-measurement-goldens.json", import.meta.url),
  "utf8",
);
// The readout digest is carried as a sentinel and resolved per case: the digest
// covers the readout the snapshot itself declares, so a case that patches the
// readout has to see the sentinel resolve to the patched digest, while a case
// that declares a concrete digest of its own keeps it — which is how the
// unreconciled-readout goldens break the attestation.
const READOUT_SENTINEL = "RESULT_SHA256";
const READOUT_PLACEHOLDER = "0".repeat(64);
const ATTESTATION_SENTINEL = "ATTESTATION_SHA256";
const REPLAYED_SNAPSHOT_SENTINEL = "REPLAYED_SNAPSHOT_SHA256";
// The export record's own digest covers the payload it carries, so the fixture
// cannot state it: the digest is resolved per case from the content the record
// holds, and a case that patches that content — the aggregate inside it, say —
// sees the digest follow, which is what makes the reconciliation case below a
// statement about the payload rather than about a stale literal.
const EXPORT_SENTINEL = "EXPORT_SHA256";
// Nothing cites an export when a case renames the record away from the provider
// export source, so there is no content to digest; the placeholder is never
// compared against anything in that case, because the citation is refused on
// its source name first.
const EXPORT_FALLBACK = "0".repeat(64);
// The digest of the provider's answer, which is what a provider observation
// attests and what the retained record declares it was projected from. The
// answer itself is deliberately not retained, so the harness cannot compute
// this value from anything it holds: it is a fixed digest, and a case that
// wants the record and its observation to disagree declares a concrete digest
// rather than the sentinel.
const PROVIDER_RESPONSE_SENTINEL = "PROVIDER_RESPONSE_SHA256";
const PROVIDER_RESPONSE_SHA256 = "d4".repeat(32);
// A cited record that carries the projected payload the harness computes, which
// is how a case states a second record of one provider answer — the same
// export retained again, so the record declares the answer it was projected
// from rather than restating a payload the case would have to keep in step.
const PAYLOAD_SENTINEL = "EXPORT_PAYLOAD";
const fixture = JSON.parse(rawFixture) as {
  base: {
    plan: unknown;
    snapshot: unknown;
    connection: LifecycleMeasurementConnectionState;
    evaluation: {
      planDeclaredAt: string;
      journey: LifecycleMeasurementJourneyState | null;
      latestPlanRevision: number | null;
      existingSnapshots: readonly LifecycleMeasurementExistingSnapshot[];
      resolvedSources: readonly LifecycleMeasurementSourceState[];
      evaluatedAt: string;
    };
  };
  cases: readonly GoldenCase[];
};

function deepMerge(base: unknown, patch: unknown): unknown {
  if (patch === undefined) return base;
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
    return patch;
  }
  if (base === null || typeof base !== "object" || Array.isArray(base)) {
    return patch;
  }
  // The plan's stop rule is a tagged union: a patch that names a `kind`
  // replaces the rule instead of merging into the base variant.
  if ("kind" in (patch as Record<string, unknown>)) return patch;
  const merged: Record<string, unknown> = {
    ...(base as Record<string, unknown>),
  };
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    merged[key] = deepMerge((base as Record<string, unknown>)[key], value);
  }
  return merged;
}

/**
 * Source patches name the records they override by id, so a case that breaks
 * one field of one cited record keeps the rest of the citation set — including
 * the readout attestation — intact. An id the base does not have is appended,
 * which is how the multi-record cases add a second export.
 */
/**
 * A cited record with both provenance sets present. The fixture states only the
 * set the case it belongs to is about, so a record that declares neither is a
 * record with no provider observation and no derived edge rather than one every
 * use has to read defensively. The record is read as untrusted data, which is
 * what the fixture JSON is.
 */
function withProvenanceSets(source: unknown): LifecycleMeasurementSourceState {
  const record = source as Record<string, unknown>;
  return {
    ...(record as unknown as LifecycleMeasurementSourceState),
    providerProvenance: Array.isArray(record.providerProvenance)
      ? (record.providerProvenance as LifecycleMeasurementSourceState["providerProvenance"])
      : [],
    derivedProvenance: Array.isArray(record.derivedProvenance)
      ? (record.derivedProvenance as LifecycleMeasurementSourceState["derivedProvenance"])
      : [],
  };
}

function mergeResolvedSources(
  base: readonly LifecycleMeasurementSourceState[],
  overrides: unknown,
): readonly LifecycleMeasurementSourceState[] {
  if (!Array.isArray(overrides)) return base.map(withProvenanceSets);
  const byId = new Map(base.map((source) => [source.id, source]));
  const added: LifecycleMeasurementSourceState[] = [];
  for (const override of overrides) {
    const id = (override as { id?: unknown }).id;
    const existing = typeof id === "string" ? byId.get(id) : undefined;
    if (existing === undefined) {
      added.push(override as LifecycleMeasurementSourceState);
      continue;
    }
    byId.set(
      id as string,
      deepMerge(existing, override) as LifecycleMeasurementSourceState,
    );
  }
  return [...base.map((source) => byId.get(source.id) ?? source), ...added].map(
    withProvenanceSets,
  );
}

/**
 * Substitutes the digests a case cannot state for the values the harness
 * computes: the retained export is located in the case's own citation set, so a
 * case that patches the export payload sees the record's digest, the digest the
 * snapshot cites, and the digest the attestation names all follow that payload.
 * A record whose digest follows its content is coherent by construction, so a
 * golden that wants an incoherent pair has to declare a concrete digest instead
 * of the sentinel, which is what makes every such case a statement about the
 * declared value rather than about a stale literal in the fixture.
 */
function substituteDigests<T>(
  value: T,
  digests: { exportSha256: string; readoutSha256: string },
): T {
  if (typeof value === "string") {
    if (value === EXPORT_SENTINEL) return digests.exportSha256 as T;
    if (value === READOUT_SENTINEL) return digests.readoutSha256 as T;
    if (value === PROVIDER_RESPONSE_SENTINEL) {
      return PROVIDER_RESPONSE_SHA256 as T;
    }
    return value;
  }
  if (Array.isArray(value)) {
    const entries: unknown[] = value;
    return entries.map((entry) => substituteDigests(entry, digests)) as T;
  }
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
      key,
      substituteDigests(entry, digests),
    ]),
  ) as T;
}

/**
 * The payload the provider export has to carry: the readout the case declares,
 * projected into the record the citation names. The fixture states the readout
 * once and the projection is computed from it, because a case that patches the
 * readout — a stretched window, an arm that disagrees with the plan — is not
 * making a claim about the export, and restating the same numbers in two places
 * would make every such case report a reconciliation failure that is an artefact
 * of the fixture. The precommitment is not part of the readout, so it stays
 * declared in the fixture; a case that wants the export to disagree with the
 * readout states the fields it breaks and they are merged over the projection.
 */
function projectExportPayload(
  readout: Record<string, unknown>,
  declared: unknown,
  planRevisionSha256: string,
  assignmentConfigurationSha256: string,
): unknown {
  return deepMerge(
    {
      /**
       * The digest of the answer this record was projected from. The provider
       * never observed the record, so the fixture declares a real answer digest
       * here rather than a digest of the payload: a case that wants the record
       * to claim an answer no provider observation attests, or to name its own
       * content as the upstream observation, overrides this field.
       */
      providerResponseSha256: PROVIDER_RESPONSE_SHA256,
      // The export states the measurement the numbers were computed for, and
      // the evaluator requires it of the record the readout cites: the
      // revision digest is the one thing the readout cannot declare back, so
      // the fixture supplies it from the plan it holds.
      configuration: {
        planKey: readout.planKey,
        planRevision: readout.planRevision,
        planRevisionSha256,
        primaryMetricKey: readout.primaryMetricKey,
        eligiblePopulationSha256: readout.eligiblePopulationSha256,
        assignedUnit: readout.assignedUnit,
        assignmentMethod: readout.assignmentMethod,
        // The assignment the arms were drawn from is stated by the provider,
        // never by the readout, so like the revision digest the fixture
        // supplies it from the plan the case holds: a case that wants the
        // answer to have measured another assignment overrides this field.
        assignmentConfigurationSha256,
      },
      periodStart: readout.exposureWindowStart,
      periodEnd: readout.exposureWindowEnd,
      conversionWindowEnd: readout.conversionWindowEnd,
      aggregate: {
        providerSnapshotId: readout.providerSnapshotId,
        observedAt: readout.observedAt,
        status: readout.status,
        arms: readout.arms,
        result: readout.result,
      },
    },
    declared,
  );
}

/**
 * The record the base fixture cites as the retained provider export. Cases
 * override records by id, so the carrier keeps its identity even when a case
 * renames its source to make it a record of some other kind — the citation is a
 * digest, and the record that carries that digest is the export whichever source
 * name it declares.
 */
const EXPORT_CARRIER_ID = fixture.base.evaluation.resolvedSources.find(
  (source) => source.source === LIFECYCLE_MEASUREMENT_PROVIDER_EXPORT_SOURCE,
)!.id;

function evaluate(casePatch?: Record<string, unknown>) {
  const merged = deepMerge(
    fixture.base,
    casePatch ?? {},
  ) as typeof fixture.base;
  const declaredSnapshot = merged.snapshot as Record<string, unknown>;
  const caseSources = (
    casePatch?.evaluation as { resolvedSources?: unknown } | undefined
  )?.resolvedSources;
  const mergedSources = mergeResolvedSources(
    fixture.base.evaluation.resolvedSources,
    caseSources,
  );
  // The export payload is what the snapshot's citation, the snapshot's own
  // digest, and the attestation all depend on, so it is resolved first: the
  // projection needs the readout the case declares with both digests held out.
  const declaredReadout = substituteDigests(declaredSnapshot, {
    exportSha256: EXPORT_FALLBACK,
    readoutSha256: READOUT_PLACEHOLDER,
  }) as Record<string, unknown>;
  const carrier = mergedSources.find(
    (source) => source.id === EXPORT_CARRIER_ID,
  );
  // The plan the case holds is parsed before the projection because the export
  // states both the digest of the plan revision it was computed under and the
  // assignment the arms were drawn from, and neither can be read back off the
  // readout: a case that wants the export to have measured another assignment
  // overrides the projected field.
  const projectedPlan = LifecycleMeasurementPlanDraftSchema.parse(merged.plan);
  const exportPayload =
    carrier === undefined
      ? undefined
      : projectExportPayload(
          declaredReadout,
          carrier.content,
          lifecycleMeasurementPlanSha256(projectedPlan),
          projectedPlan.assignmentConfigurationSha256,
        );
  const exportSha256 =
    exportPayload === undefined
      ? EXPORT_FALLBACK
      : canonicalSha256(exportPayload);
  const citedSources =
    exportPayload === undefined
      ? mergedSources
      : mergedSources.map((source) =>
          source.id === EXPORT_CARRIER_ID
            ? { ...source, content: exportPayload }
            : source.content === PAYLOAD_SENTINEL
              ? { ...source, content: exportPayload }
              : source,
        );
  // The readout digest is a claim about the readout the snapshot declares, so
  // the harness computes it from the snapshot the case actually patches rather
  // than letting the case state it. `resultSha256` is excluded from its own
  // digest, which is why the placeholder stands in for it here.
  const readoutSha256 = lifecycleMeasurementReadoutSha256(
    LifecycleMeasurementSnapshotSchema.parse(
      substituteDigests(declaredSnapshot, {
        exportSha256,
        readoutSha256: READOUT_PLACEHOLDER,
      }),
    ),
  );
  const digests = { exportSha256, readoutSha256 };
  const snapshot = LifecycleMeasurementSnapshotSchema.parse({
    ...substituteDigests(declaredSnapshot, digests),
    resultSha256:
      declaredSnapshot.resultSha256 === READOUT_SENTINEL
        ? readoutSha256
        : declaredSnapshot.resultSha256,
  });
  const snapshotSha256 = lifecycleMeasurementSnapshotSha256(snapshot);
  const resolvedSources = citedSources.map((source) => {
    const cited = substituteDigests(source, digests);
    // A record's declared content digest is the digest of the content it
    // actually carries, so the attestation follows whatever citation the case
    // left in its content — including an incoherent one it declared outright.
    const contentSha256 =
      source.contentSha256 === ATTESTATION_SENTINEL
        ? canonicalSha256(cited.content)
        : cited.contentSha256;
    return {
      ...cited,
      contentSha256,
      providerProvenance: source.providerProvenance.map((entry) => {
        const citedEntry = substituteDigests(entry, digests);
        return {
          ...citedEntry,
          contentSha256:
            entry.contentSha256 === ATTESTATION_SENTINEL
              ? contentSha256
              : citedEntry.contentSha256,
        };
      }),
      // A derived edge names the record it was derived from and that record's
      // own digest, so a case that patches the export payload sees the edge
      // follow it the way the citation does.
      derivedProvenance: source.derivedProvenance.map((entry) =>
        substituteDigests(entry, digests),
      ),
    };
  });
  const input: LifecycleMeasurementEvaluationInput = {
    plan: LifecycleMeasurementPlanDraftSchema.parse(
      substituteDigests(merged.plan, digests),
    ),
    planDeclaredAt: merged.evaluation.planDeclaredAt,
    snapshot,
    connection: merged.connection,
    journey: merged.evaluation.journey,
    latestPlanRevision: merged.evaluation.latestPlanRevision,
    existingSnapshots: merged.evaluation.existingSnapshots.map((prior) => ({
      ...prior,
      snapshotSha256:
        prior.snapshotSha256 === REPLAYED_SNAPSHOT_SENTINEL
          ? snapshotSha256
          : prior.snapshotSha256,
    })),
    resolvedSources,
    evaluatedAt: merged.evaluation.evaluatedAt,
  };
  return { input, decision: evaluateLifecycleMeasurement(input) };
}

function summarize(decision: {
  decision: string;
  admissible: boolean;
  allowedUses: readonly string[];
  issues: readonly LifecycleMeasurementIssue[];
}) {
  return {
    decision: decision.decision,
    admissible: decision.admissible,
    allowedUses: decision.allowedUses,
    issueCodes: decision.issues.map((entry) => entry.code),
  };
}

describe("lifecycle holdout measurement goldens", () => {
  it.each(fixture.cases.map((entry) => [entry.name, entry] as const))(
    "%s",
    (_name, entry) => {
      expect(summarize(evaluate(entry.patch).decision)).toEqual(entry.expected);
    },
  );

  it("covers every decision the evaluator can return", () => {
    const decisions = new Set(
      fixture.cases.map((entry) => entry.expected.decision),
    );
    expect([...decisions].sort()).toEqual([
      "candidate_win",
      "continue",
      "inconclusive",
      "stop_harm",
    ]);
  });
});

describe("lifecycle holdout measurement evaluation", () => {
  it("is deterministic and does not mutate its input", () => {
    const { input, decision } = evaluate();
    const before = JSON.stringify(input);
    expect(summarize(evaluateLifecycleMeasurement(input))).toEqual(
      summarize(decision),
    );
    expect(JSON.stringify(input)).toBe(before);
    expect(decision.evaluatorVersion).toBe("1.5.0");
  });

  it("reports the exposed arm sizes it decided on", () => {
    const { decision } = evaluate();
    expect(decision.treatmentExposed).toBe(8640);
    expect(decision.holdoutExposed).toBe(960);
  });

  it("refuses a plan declared at or after its exposure window opened", () => {
    // The base plan's window opens 2026-08-25T00:00Z and the base declaration
    // is the day before, so the verdict is a win. Both instants come from the
    // database clock, so a declaration a few minutes past the opening is not
    // provider drift to be tolerated: it is a precommitment written after the
    // exposure it claims to predict. The base declaration is the control.
    expect(summarize(evaluate().decision).decision).toBe("candidate_win");
    for (const planDeclaredAt of [
      "2026-08-25T00:04:59.000Z",
      "2026-08-25T00:00:01.000Z",
      "2026-08-25T00:00:00.000Z",
    ]) {
      const summary = summarize(
        evaluate({ evaluation: { planDeclaredAt } }).decision,
      );
      expect(summary.issueCodes).toContain("plan.not_precommitted");
      expect(summary.decision).toBe("inconclusive");
    }
    // Only a declaration strictly before the opening precedes the exposure.
    expect(
      summarize(
        evaluate({ evaluation: { planDeclaredAt: "2026-08-24T23:59:59.000Z" } })
          .decision,
      ).decision,
    ).toBe("candidate_win");
  });

  it("refuses a metric that is both the primary and its own guardrail", () => {
    // The plan and snapshot schemas refuse this state, and the store parses
    // both before the evaluator sees them, so this is the door for a caller
    // that builds the evaluation state directly. The primary values are read
    // from the arms and the guardrail values from the provider's own report, so
    // one key in both places states two values for one measurement: a winning
    // primary reading could sit beside a harmless guardrail copy of the same
    // key, and the harm check would grade the copy rather than the measurement.
    const base = evaluate().input;
    const plan = {
      ...base.plan,
      guardrails: [
        ...base.plan.guardrails,
        {
          metricKey: base.plan.primaryMetric.metricKey,
          direction: "decrease" as const,
          maxDegradationPercent: 10,
        },
      ],
    };
    const fromPlan = summarize(evaluateLifecycleMeasurement({ ...base, plan }));
    expect(fromPlan.issueCodes).toContain("guardrail.primary_metric_overlap");
    expect(fromPlan.decision).toBe("inconclusive");
    expect(fromPlan.admissible).toBe(false);

    const result = base.snapshot.result;
    if (result === null) throw new Error("the base fixture has no result");
    const snapshot = {
      ...base.snapshot,
      result: {
        ...result,
        guardrails: [
          ...result.guardrails,
          {
            metricKey: base.snapshot.primaryMetricKey,
            treatmentValue: 0.22,
            holdoutValue: 0.24,
          },
        ],
      },
    };
    const fromResult = summarize(
      evaluateLifecycleMeasurement({ ...base, snapshot }),
    );
    expect(fromResult.issueCodes).toContain("guardrail.primary_metric_overlap");
    expect(fromResult.decision).toBe("inconclusive");
    expect(fromResult.admissible).toBe(false);
  });

  it("refuses a readout attestation that claims the provider observed it", () => {
    // The record is written by this repository's reader, which is what computed
    // the readout digest the record names, so a provenance entry claiming the
    // provider observed that digest is a claim the provider never made. What
    // attests the readout is the derivation the record carries instead, so a
    // record that only claims its own observation attests nothing.
    const base = evaluate().input;
    const sources = base.resolvedSources.map((source) =>
      source.derivedProvenance.length > 0
        ? {
            ...source,
            derivedProvenance: [],
            providerProvenance: [
              {
                source: base.connection.provider,
                contentSha256: source.contentSha256,
                observedAt: base.snapshot.observedAt,
              },
            ],
          }
        : source,
    );
    const decision = summarize(
      evaluateLifecycleMeasurement({ ...base, resolvedSources: sources }),
    );
    expect(decision.issueCodes).toContain("provider.result_unreconciled");
    expect(decision.decision).toBe("inconclusive");
  });

  it("applies the cohort floor to the counts a stored plan reports", () => {
    // The contract refuses a declared minimum below the floor, so this is the
    // door for a revision an older build wrote: the floor is applied to the arm
    // counts themselves rather than trusted to the plan's own number, because a
    // verdict resting on an arm of one person is a description of that person.
    const base = evaluate().input;
    const arms = (holdoutExposed: number) => ({
      treatment: {
        assigned: 180,
        exposed: 180,
        conversions: 43,
        metricValue: 0.24,
      },
      holdout: {
        assigned: holdoutExposed,
        exposed: holdoutExposed,
        conversions: 4,
        metricValue: 0.2,
      },
    });
    const plan = { ...base.plan, minimumSamplePerArm: 1 };
    const below = summarize(
      evaluateLifecycleMeasurement({
        ...base,
        plan,
        snapshot: { ...base.snapshot, arms: arms(29) },
      }),
    );
    expect(below.issueCodes).toContain("sample.insufficient");
    const atFloor = summarize(
      evaluateLifecycleMeasurement({
        ...base,
        plan,
        snapshot: { ...base.snapshot, arms: arms(30) },
      }),
    );
    expect(atFloor.issueCodes).not.toContain("sample.insufficient");
  });

  it("sorts issues deterministically", () => {
    const { decision } = evaluate({
      snapshot: {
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
      },
    });
    const keys = decision.issues.map((entry) => `${entry.code} ${entry.path}`);
    expect(keys).toEqual([...keys].sort());
  });

  it("authorizes downstream use only for an admissible candidate win", () => {
    for (const entry of fixture.cases) {
      const { decision } = evaluate(entry.patch);
      if (decision.decision === "candidate_win") {
        expect(decision.admissible).toBe(true);
        expect(decision.allowedUses).toEqual(["experiment_decision_evidence"]);
      } else {
        expect(decision.allowedUses).toEqual([]);
      }
    }
  });

  it("clamps a zero treatment arm's ratio interval at the metric's own floor", () => {
    // A treatment arm is a non-negative metric, so no corner of the rounding
    // interval around it lies below zero, and no reported change can fall below
    // the -100% its own metric bounds. The contract refuses a relative effect
    // past that floor; a state built without passing through the contract still
    // cannot have one admitted from a corner the metric cannot reach.
    const base = evaluate().input;
    const snapshot: LifecycleMeasurementSnapshot = {
      ...base.snapshot,
      arms: {
        treatment: { ...base.snapshot.arms.treatment, metricValue: 0 },
        holdout: { ...base.snapshot.arms.holdout, metricValue: 0.01 },
      },
      result: {
        ...(base.snapshot.result as LifecycleMeasurementProviderResult),
        effect: {
          absoluteEffect: -0.01,
          relativeEffectPercent: -120,
          confidenceInterval: { lower: -0.015, upper: -0.005 },
        },
      },
    };
    const decision = evaluateLifecycleMeasurement({ ...base, snapshot });
    expect(decision.decision).toBe("inconclusive");
    expect(decision.issues.map((entry) => entry.code)).toContain(
      "effect.inconsistent",
    );
  });

  it("grades window agreement from the plan, not from provider timestamps", () => {
    // A provider that stretches its exposure window by an hour cannot claim the
    // plan horizon was reached: the span must equal the plan's declared hours.
    const stretched = evaluate({
      snapshot: {
        exposureWindowEnd: "2026-09-08T01:00:00.000Z",
        conversionWindowEnd: "2026-09-11T01:00:00.000Z",
      },
    });
    expect(summarize(stretched.decision)).toEqual({
      decision: "inconclusive",
      admissible: false,
      allowedUses: [],
      // The refused readout is the plan's only look, so it also closed the
      // experiment: nothing is left that could produce a verdict.
      issueCodes: [
        "experiment.inconclusive_at_stop_rule",
        "window.exposure_mismatch",
      ],
    });

    // A one-hour provider window cannot stand in for a 336-hour experiment: the
    // elapsed interval is never read from the provider's own timestamps.
    const shrunk = evaluate({
      snapshot: {
        exposureWindowEnd: "2026-08-25T01:00:00.000Z",
        conversionWindowEnd: "2026-08-28T01:00:00.000Z",
      },
    });
    expect(shrunk.decision.decision).not.toBe("candidate_win");
    expect(shrunk.decision.admissible).toBe(false);
    expect(summarize(shrunk.decision).issueCodes).toContain(
      "window.exposure_mismatch",
    );
  });

  it("digests the plan revision and the snapshot canonically", () => {
    const { input } = evaluate();
    expect(lifecycleMeasurementPlanSha256(input.plan)).toMatch(
      /^[a-f0-9]{64}$/,
    );
    expect(lifecycleMeasurementSnapshotSha256(input.snapshot)).toMatch(
      /^[a-f0-9]{64}$/,
    );
    expect(lifecycleMeasurementPlanSha256(input.plan)).toBe(
      lifecycleMeasurementPlanSha256({ ...input.plan }),
    );
  });

  it("digests every readout field except the digest and its citations", () => {
    const { input } = evaluate();
    const { snapshot } = input;
    const digest = lifecycleMeasurementReadoutSha256(snapshot);
    // The declaration about itself and the citations that vouch for it are the
    // only exclusions. A field left outside the projection could be moved
    // without breaking the attestation that binds the readout, and the plan and
    // journey fields are what select the criteria the numbers are graded
    // against — an attestation drawn for one plan's experiment would vouch for
    // another plan's reading of it.
    expect(
      lifecycleMeasurementReadoutSha256({
        ...snapshot,
        resultSha256: "0".repeat(64),
        sourceEvidenceIds: [],
      }),
    ).toBe(digest);
    for (const patch of [
      { provider: "amplitude" },
      { adapterRevision: "statsig@2026.09.11" },
      { providerSnapshotId: "f".repeat(64) },
      { sourceSha256: "f".repeat(64) },
      { observedAt: "2026-09-12T00:00:01.000Z" },
      { status: "incomplete" as const },
      { planKey: "another-plan" },
      { planRevision: 2 },
      { journeyKey: "another-journey" },
      { journeyRevision: 2 },
      { assignmentMethod: "time_split" as const },
      { exposureWindowStart: "2026-09-01T00:00:01.000Z" },
      { exposureWindowEnd: "2026-09-08T00:00:01.000Z" },
      { conversionWindowEnd: "2026-09-11T00:00:01.000Z" },
      { primaryMetricKey: "another_metric" },
      { eligiblePopulationSha256: "f".repeat(64) },
      { assignedUnit: "device" as const },
      { result: null },
      {
        arms: {
          ...snapshot.arms,
          treatment: { ...snapshot.arms.treatment, exposed: 8551 },
        },
      },
    ]) {
      expect(
        lifecycleMeasurementReadoutSha256({ ...snapshot, ...patch }),
      ).not.toBe(digest);
    }
  });

  it("builds evidence content that parses back as an inference", () => {
    const { input, decision } = evaluate();
    const content = buildLifecycleMeasurementEvidenceContent({
      planRevisionId: "7d1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b",
      planSha256: lifecycleMeasurementPlanSha256(input.plan),
      planDeclaredAt: input.planDeclaredAt,
      plan: input.plan,
      snapshot: input.snapshot,
      decision,
    });
    expect(content.epistemicStatus).toBe("inference");
    expect(content.schemaVersion).toBe("1.6.0");
    expect(LifecycleMeasurementEvidenceContentSchema.parse(content)).toEqual(
      content,
    );
  });
});
