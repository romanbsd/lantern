import {
  ExperimentDecisionMaterializationSchema,
  ExperimentDecisionRecordSchema,
  ExperimentMeasurementBindingSchema,
  ExperimentSchema,
  type ExperimentDecisionMaterialization,
  type ExperimentDecisionRecord,
} from "@lantern/contracts";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";
import {
  ExperimentDecisionInvariantError,
  ExperimentDecisionNotFoundError,
  ExperimentDecisionRequestConflictError,
  PostgresExperimentDecisionStore,
} from "../src/experiment-decision-store.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const experimentId = "22222222-2222-4222-8222-222222222222";
const decisionId = "33333333-3333-4333-8333-333333333333";

function decision(
  verdict: "accepted" | "refused" = "accepted",
): ExperimentDecisionRecord {
  return ExperimentDecisionRecordSchema.parse({
    id: decisionId,
    applicationId,
    experimentId,
    bindingId: "44444444-4444-4444-8444-444444444444",
    measurementSnapshotId: "55555555-5555-4555-8555-555555555555",
    measurementEvidenceId: "66666666-6666-4666-8666-666666666666",
    requestId: "77777777-7777-4777-8777-777777777777",
    requestSha256: "a".repeat(64),
    action: "scale",
    rationale: "The precommitted activation target was met.",
    verdict,
    reasonCodes: verdict === "accepted" ? [] : ["measurement_stale"],
    measurementDecision: "candidate_win",
    measurementAdmissible: true,
    measurementIssues: [],
    measurementAllowedUses: ["experiment_decision_evidence"],
    measurementObservedAt: "2026-09-20T10:00:00.000Z",
    policyVersion: "1.0.0",
    maxSnapshotAgeHours: 168,
    experimentStatus: "running",
    createdBy: "operator-1",
    createdAt: "2026-09-20T12:00:00.000Z",
  });
}

function materialization(
  requestSha256 = "b".repeat(64),
): ExperimentDecisionMaterialization {
  return ExperimentDecisionMaterializationSchema.parse({
    id: "88888888-8888-4888-8888-888888888888",
    applicationId,
    experimentId,
    decisionId,
    requestId: decisionId,
    requestSha256,
    lifecycleRequestId: decisionId,
    effectKind: "transitioned",
    fromStatus: "running",
    toStatus: "won",
    createdBy: "operator-1",
    createdAt: "2026-09-20T12:01:00.000Z",
  });
}

function experiment() {
  return ExperimentSchema.parse({
    id: experimentId,
    applicationId,
    hypothesisId: "99999999-9999-4999-8999-999999999999",
    title: "Lifecycle activation",
    status: "running",
    audience: "new users",
    channel: "lifecycle",
    message: "Improve activation",
    mechanism: "guided sequence",
    assetIds: [],
    primaryMetric: "activation_rate",
    guardrails: ["unsubscribe_rate"],
    baseline: 0.2,
    target: 0.3,
    minimumSample: 100,
    timeboxDays: 14,
    budgetLimitMicros: "1000000",
    autonomyLevel: "L1",
    result: null,
    confidence: null,
    decision: "pending",
    learning: null,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-20T12:00:00.000Z",
  });
}

function binding() {
  return ExperimentMeasurementBindingSchema.parse({
    id: "44444444-4444-4444-8444-444444444444",
    applicationId,
    experimentId,
    measurementPlanId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    requestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    requestSha256: "d".repeat(64),
    createdBy: "operator-1",
    createdAt: "2026-09-20T11:00:00.000Z",
  });
}

function storeHarness(initialDecision: ExperimentDecisionRecord | null) {
  const materializations: ExperimentDecisionMaterialization[] = [];
  const query = async (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<unknown[]> => {
    const statement = strings.join("?").replaceAll(/\s+/g, " ").trim();
    if (statement.includes("pg_advisory_xact_lock")) return [];
    if (statement.includes("FROM experiments"))
      return [{ specification: experiment() }];
    if (statement.includes("FROM experiment_measurement_bindings")) {
      const value = binding();
      return [
        {
          id: value.id,
          application_id: value.applicationId,
          experiment_id: value.experimentId,
          measurement_plan_id: value.measurementPlanId,
          request_id: value.requestId,
          request_sha256: value.requestSha256,
          created_by: value.createdBy,
          created_at: new Date(value.createdAt),
        },
      ];
    }
    if (statement.includes("FROM experiment_decisions"))
      return initialDecision ? [{ specification: initialDecision }] : [];
    if (
      statement.includes("FROM experiment_decision_materializations") &&
      statement.includes("request_id =")
    ) {
      const requestId = String(values.at(-1));
      const found = materializations.find(
        (value) => value.requestId === requestId,
      );
      return found ? [{ specification: found }] : [];
    }
    if (
      statement.includes("FROM experiment_decision_materializations") &&
      statement.includes("decision_id =")
    ) {
      const requestedDecisionId = String(values.at(-1));
      const found = materializations.find(
        (value) => value.decisionId === requestedDecisionId,
      );
      return found ? [{ specification: found }] : [];
    }
    if (statement.includes("FROM experiment_decision_materializations"))
      return materializations.map((value) => ({ specification: value }));
    if (
      statement.includes("INSERT INTO experiment_decision_materializations")
    ) {
      const specification = values.at(-2) as ExperimentDecisionMaterialization;
      materializations.push(specification);
      return [{ specification }];
    }
    throw new Error(`Unexpected experiment-decision query: ${statement}`);
  };
  const sql = query as unknown as Sql;
  sql.begin = (async (callback: (transaction: Sql) => Promise<unknown>) =>
    callback(sql)) as unknown as typeof sql.begin;
  sql.json = ((value: unknown) => value) as Sql["json"];
  sql.unsafe = ((source: string) => source) as unknown as Sql["unsafe"];
  return {
    store: new PostgresExperimentDecisionStore(sql),
    materializations,
  };
}

describe("PostgresExperimentDecisionStore materializations", () => {
  it("hydrates the canonical experiment context and scoped decision list", async () => {
    const { store } = storeHarness(decision());
    await expect(store.context(applicationId, experimentId)).resolves.toEqual({
      experiment: experiment(),
      binding: binding(),
    });
    await expect(store.list(applicationId, experimentId, 20)).resolves.toEqual([
      decision(),
    ]);
  });

  it("records and replays one scoped effect for an accepted decision", async () => {
    const { store, materializations } = storeHarness(decision());
    const first = await store.recordMaterialization(materialization());
    const replay = await store.recordMaterialization(materialization());
    expect(first.replayed).toBe(false);
    expect(replay).toMatchObject({ replayed: true });
    expect(materializations).toHaveLength(1);
    await expect(store.getDecision(applicationId, decisionId)).resolves.toEqual(
      decision(),
    );
    await expect(
      store.listMaterializations(applicationId, experimentId, 20),
    ).resolves.toEqual([materialization()]);
  });

  it("rejects reuse of the canonical request with different content", async () => {
    const { store } = storeHarness(decision());
    await store.recordMaterialization(materialization());
    await expect(
      store.recordMaterialization(materialization("c".repeat(64))),
    ).rejects.toBeInstanceOf(ExperimentDecisionRequestConflictError);
  });

  it("rejects missing and refused decisions before inserting an effect", async () => {
    const missing = storeHarness(null);
    await expect(
      missing.store.recordMaterialization(materialization()),
    ).rejects.toBeInstanceOf(ExperimentDecisionNotFoundError);
    expect(missing.materializations).toHaveLength(0);

    const refused = storeHarness(decision("refused"));
    await expect(
      refused.store.recordMaterialization(materialization()),
    ).rejects.toBeInstanceOf(ExperimentDecisionInvariantError);
    expect(refused.materializations).toHaveLength(0);
  });
});
