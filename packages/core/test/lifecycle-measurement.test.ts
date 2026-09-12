import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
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
const probe = JSON.parse(rawFixture) as {
  base: { snapshot: Record<string, unknown> };
};
// The replay case asserts that re-admitting the identical snapshot is not a
// contradiction, which needs the digest of the base snapshot itself. The readout
// digest is excluded from its own projection, so it is computed first, on a
// placeholder declaration, and then declared so the snapshot digest covers it.
const probeReadoutSha256 = lifecycleMeasurementReadoutSha256(
  LifecycleMeasurementSnapshotSchema.parse({
    ...probe.base.snapshot,
    resultSha256: READOUT_PLACEHOLDER,
  }),
);
const fixture = JSON.parse(
  rawFixture.replaceAll(
    "REPLAYED_SNAPSHOT_SHA256",
    lifecycleMeasurementSnapshotSha256(
      LifecycleMeasurementSnapshotSchema.parse({
        ...probe.base.snapshot,
        resultSha256: probeReadoutSha256,
      }),
    ),
  ),
) as {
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
function mergeResolvedSources(
  base: readonly LifecycleMeasurementSourceState[],
  overrides: unknown,
): readonly LifecycleMeasurementSourceState[] {
  if (!Array.isArray(overrides)) return base;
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
  return [...base.map((source) => byId.get(source.id) ?? source), ...added];
}

function evaluate(casePatch?: Record<string, unknown>) {
  const merged = deepMerge(
    fixture.base,
    casePatch ?? {},
  ) as typeof fixture.base;
  const declaredSnapshot = merged.snapshot as Record<string, unknown>;
  const readoutSha256 = lifecycleMeasurementReadoutSha256(
    LifecycleMeasurementSnapshotSchema.parse({
      ...declaredSnapshot,
      resultSha256: READOUT_PLACEHOLDER,
    }),
  );
  const resolveReadout = (value: string) =>
    value === READOUT_SENTINEL ? readoutSha256 : value;
  const resolvedSources = mergeResolvedSources(
    fixture.base.evaluation.resolvedSources,
    (casePatch?.evaluation as { resolvedSources?: unknown } | undefined)
      ?.resolvedSources,
  ).map((source) => {
    const content =
      source.content === undefined || source.content === null
        ? source.content
        : resolveContentSentinel(source.content, resolveReadout);
    const contentSha256 =
      source.contentSha256 === ATTESTATION_SENTINEL
        ? canonicalSha256(content)
        : source.contentSha256;
    return {
      ...source,
      content,
      contentSha256,
      providerProvenance: source.providerProvenance.map((entry) => ({
        ...entry,
        contentSha256:
          entry.contentSha256 === ATTESTATION_SENTINEL
            ? contentSha256
            : resolveReadout(entry.contentSha256),
      })),
    };
  });
  const input: LifecycleMeasurementEvaluationInput = {
    plan: LifecycleMeasurementPlanDraftSchema.parse(merged.plan),
    planDeclaredAt: merged.evaluation.planDeclaredAt,
    snapshot: LifecycleMeasurementSnapshotSchema.parse({
      ...declaredSnapshot,
      resultSha256: resolveReadout(declaredSnapshot.resultSha256 as string),
    }),
    connection: merged.connection,
    journey: merged.evaluation.journey,
    latestPlanRevision: merged.evaluation.latestPlanRevision,
    existingSnapshots: merged.evaluation.existingSnapshots,
    resolvedSources,
    evaluatedAt: merged.evaluation.evaluatedAt,
  };
  return { input, decision: evaluateLifecycleMeasurement(input) };
}

/**
 * A readout attestation carries the readout digest inside its content, so the
 * sentinel is resolved there too — a case that patches the readout has to see
 * the attestation it does not patch follow it.
 */
function resolveContentSentinel(
  content: unknown,
  resolveReadout: (value: string) => string,
): unknown {
  if (
    content === null ||
    typeof content !== "object" ||
    Array.isArray(content)
  ) {
    return content;
  }
  const record = content as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [
      key,
      typeof value === "string" ? resolveReadout(value) : value,
    ]),
  );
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
    expect(decision.evaluatorVersion).toBe("1.4.0");
  });

  it("reports the exposed arm sizes it decided on", () => {
    const { decision } = evaluate();
    expect(decision.treatmentExposed).toBe(8640);
    expect(decision.holdoutExposed).toBe(960);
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
    expect(content.schemaVersion).toBe("1.4.0");
    expect(LifecycleMeasurementEvidenceContentSchema.parse(content)).toEqual(
      content,
    );
  });
});
