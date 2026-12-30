import { describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import {
  EvidenceIdSchema,
  ExperimentSchema,
  HypothesisSchema,
  ObservationSchema,
  OpportunitySchema,
  type Experiment,
} from "@lantern/contracts";
import { InvalidExperimentTransitionError } from "@lantern/core";
import {
  LifecycleConflictError,
  LifecycleNotFoundError,
  LifecycleReferenceError,
  PostgresLifecycleStore,
} from "../src/lifecycle-store.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const evidenceId = EvidenceIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const observationId = "33333333-3333-4333-8333-333333333333";
const opportunityId = "44444444-4444-4444-8444-444444444444";
const hypothesisId = "55555555-5555-4555-8555-555555555555";
const experimentId = "66666666-6666-4666-8666-666666666666";
const now = "2026-09-03T08:00:00.000Z";

const observation = ObservationSchema.parse({
  id: observationId,
  applicationId,
  observedAt: now,
  sourceType: "ga4",
  statement: "Activation is below target.",
  evidenceIds: [evidenceId],
  confidence: 0.9,
});
const opportunity = OpportunitySchema.parse({
  id: opportunityId,
  applicationId,
  observedAt: now,
  observationIds: [observationId],
  audience: "new users",
  topic: "onboarding",
  whyNow: "The launch cohort is forming.",
  productConnection: "First-run flow",
  suggestedHypothesis: "Shorten onboarding.",
  estimatedHalfLifeDays: 30,
  confidence: 0.8,
  risk: "low",
});
const hypothesis = HypothesisSchema.parse({
  id: hypothesisId,
  applicationId,
  opportunityIds: [opportunityId],
  statement: "Shorter onboarding improves activation.",
  falsificationCondition: "Lift is below 3%.",
  audience: "new users",
  confidence: 0.75,
  createdAt: now,
});
const experiment = ExperimentSchema.parse({
  id: experimentId,
  applicationId,
  hypothesisId,
  title: "Short onboarding",
  status: "draft" as const,
  audience: "new users",
  channel: "product" as const,
  message: "Show value in three steps.",
  mechanism: "Randomized variant.",
  assetIds: [],
  primaryMetric: "activation_rate",
  guardrails: ["retention_7d"],
  baseline: 0.4,
  target: 0.44,
  minimumSample: 200,
  timeboxDays: 14,
  budgetLimitMicros: "500000",
  autonomyLevel: "L1",
  result: null,
  confidence: null,
  decision: "pending",
  learning: null,
  createdAt: now,
  updatedAt: now,
});

type FakeOptions = {
  foundIds?: readonly string[];
  currentExperiment?: Experiment | null;
  previous?: { to_status: string; detail: unknown } | null;
  claimMaterialization?: boolean;
  existingMaterialization?: {
    application_id: string;
    result_sha256: string;
    report: unknown;
  } | null;
};

function fakeSql(options: FakeOptions = {}) {
  const statements: string[] = [];
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const statement = strings.join("?").replaceAll(/\s+/g, " ").trim();
    const lower = statement.toLowerCase();
    statements.push(statement);
    if (lower.startsWith("select specification from observations")) {
      return [{ specification: observation }];
    }
    if (lower.startsWith("select specification from opportunities")) {
      return [{ specification: opportunity }];
    }
    if (lower.startsWith("select specification from hypotheses")) {
      return [{ specification: hypothesis }];
    }
    if (
      lower.startsWith("select specification from experiments") &&
      !lower.includes("for update")
    ) {
      return [{ specification: experiment }];
    }
    if (lower.includes("select detail, to_status from experiment_events")) {
      return options.previous ? [options.previous] : [];
    }
    if (lower.startsWith("insert into agent_lifecycle_materializations")) {
      return options.claimMaterialization === false
        ? []
        : [{ run_id: "99999999-9999-4999-8999-999999999999" }];
    }
    if (
      lower.startsWith("select application_id, result_sha256, report") &&
      lower.includes("from agent_lifecycle_materializations")
    ) {
      return options.existingMaterialization
        ? [options.existingMaterialization]
        : [];
    }
    if (
      lower.includes("select specification from experiments") &&
      lower.includes("for update")
    ) {
      return options.currentExperiment === null
        ? []
        : [{ specification: options.currentExperiment ?? experiment }];
    }
    if (lower.startsWith("select id from")) {
      return (
        options.foundIds ??
        (values[1] as readonly string[] | undefined) ??
        []
      ).map((id) => ({ id }));
    }
    if (lower.includes("select company_id from applications")) {
      return [{ company_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }];
    }
    if (lower.startsWith("insert into company_events")) {
      return [
        {
          id: "77777777-7777-4777-8777-777777777777",
          company_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          application_id: applicationId,
          run_id: null,
          event_type: String(values[4]),
          aggregate_type: String(values[5]),
          aggregate_id: String(values[6]),
          idempotency_key: String(values[7]),
          payload: values[8],
          occurred_at: new Date(now),
          published_at: null,
          publish_attempt_count: 0,
          last_error: null,
        },
      ];
    }
    return [];
  }) as unknown as Sql;
  sql.begin = (async (
    callback: (transaction: typeof sql) => Promise<unknown>,
  ) => {
    // postgres.js exposes a generic transaction callback; this fake preserves
    // the same tagged-template surface for deterministic store tests.

    return callback(sql);
  }) as unknown as typeof sql.begin;
  sql.json = (value) => value as never;
  return { sql, statements };
}

const actor = {
  type: "operator" as const,
  id: "operator-1",
  requestId: "88888888-8888-4888-8888-888888888888",
};

describe("PostgresLifecycleStore", () => {
  it("maps the complete application snapshot", async () => {
    const { sql } = fakeSql();
    await expect(
      new PostgresLifecycleStore(sql).snapshot(applicationId),
    ).resolves.toEqual({
      observations: [observation],
      opportunities: [opportunity],
      hypotheses: [hypothesis],
      experiments: [experiment],
    });
  });

  it("creates every causal record and emits durable lifecycle events", async () => {
    const { sql, statements } = fakeSql();
    const store = new PostgresLifecycleStore(sql);
    await expect(store.createObservation(observation)).resolves.toEqual(
      observation,
    );
    await expect(store.createOpportunity(opportunity)).resolves.toEqual(
      opportunity,
    );
    await expect(store.createHypothesis(hypothesis)).resolves.toEqual(
      hypothesis,
    );
    await expect(store.createExperiment(experiment, actor)).resolves.toEqual(
      experiment,
    );

    expect(statements).toEqual(
      expect.arrayContaining([
        expect.stringContaining("INSERT INTO observation_evidence"),
        expect.stringContaining("INSERT INTO opportunity_observations"),
        expect.stringContaining("INSERT INTO hypothesis_opportunities"),
        expect.stringContaining("INSERT INTO experiment_events"),
      ]),
    );
  });

  it("materializes an agent chain once and returns its exact identifiers", async () => {
    const { sql, statements } = fakeSql();
    const report = await new PostgresLifecycleStore(
      sql,
    ).materializeAgentCandidates({
      applicationId,
      runId: "99999999-9999-4999-8999-999999999999",
      resultSha256: "a".repeat(64),
      responseId: "resp-1",
      model: "gpt-5-mini",
      memoryCitationIds: [],
      observations: [observation],
      opportunities: [opportunity],
      hypotheses: [hypothesis],
    });

    expect(report).toEqual({
      observationIds: [observationId],
      opportunityIds: [opportunityId],
      hypothesisIds: [hypothesisId],
      memoryCitationIds: [],
    });
    expect(statements).toEqual(
      expect.arrayContaining([
        expect.stringContaining("INSERT INTO agent_lifecycle_materializations"),
        expect.stringContaining("INSERT INTO observation_evidence"),
        expect.stringContaining("INSERT INTO opportunity_observations"),
        expect.stringContaining("INSERT INTO hypothesis_opportunities"),
      ]),
    );
  });

  it("returns exact materialization replays and rejects conflicts", async () => {
    const report = {
      observationIds: [observationId],
      opportunityIds: [opportunityId],
      hypothesisIds: [hypothesisId],
      memoryCitationIds: [],
    };
    const input = {
      applicationId,
      runId: "99999999-9999-4999-8999-999999999999",
      resultSha256: "a".repeat(64),
      responseId: "resp-1",
      model: "gpt-5-mini",
      memoryCitationIds: [],
      observations: [observation],
      opportunities: [opportunity],
      hypotheses: [hypothesis],
    };
    const replay = new PostgresLifecycleStore(
      fakeSql({
        claimMaterialization: false,
        existingMaterialization: {
          application_id: applicationId,
          result_sha256: input.resultSha256,
          report,
        },
      }).sql,
    );
    await expect(replay.materializeAgentCandidates(input)).resolves.toEqual(
      report,
    );

    const conflict = new PostgresLifecycleStore(
      fakeSql({
        claimMaterialization: false,
        existingMaterialization: {
          application_id: applicationId,
          result_sha256: "b".repeat(64),
          report,
        },
      }).sql,
    );
    await expect(
      conflict.materializeAgentCandidates(input),
    ).rejects.toBeInstanceOf(LifecycleConflictError);
    await expect(
      new PostgresLifecycleStore(fakeSql().sql).materializeAgentCandidates({
        ...input,
        observations: [
          ObservationSchema.parse({
            ...observation,
            applicationId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          }),
        ],
      }),
    ).rejects.toThrow("must belong to the run application");
  });

  it("rejects missing application-scoped parents and invalid experiment starts", async () => {
    const missing = new PostgresLifecycleStore(fakeSql({ foundIds: [] }).sql);
    await expect(
      missing.materializeAgentCandidates({
        applicationId,
        runId: "99999999-9999-4999-8999-999999999999",
        resultSha256: "a".repeat(64),
        responseId: "resp-missing-memory",
        model: "gpt-5-mini",
        memoryCitationIds: ["77777777-7777-4777-8777-777777777777"],
        observations: [],
        opportunities: [],
        hypotheses: [],
      }),
    ).rejects.toThrow("Missing memory citations in application");
    await expect(missing.createObservation(observation)).rejects.toBeInstanceOf(
      LifecycleReferenceError,
    );
    const invalid = ExperimentSchema.parse({
      ...experiment,
      status: "approved" as const,
    });
    await expect(
      new PostgresLifecycleStore(fakeSql().sql).createExperiment(
        invalid,
        actor,
      ),
    ).rejects.toBeInstanceOf(LifecycleConflictError);
  });

  it("enforces transitions and records evidence-backed outcomes", async () => {
    const { sql, statements } = fakeSql({ currentExperiment: experiment });
    const store = new PostgresLifecycleStore(sql);
    await expect(
      store.transitionExperiment(
        applicationId,
        experimentId,
        { toStatus: "running" },
        actor,
      ),
    ).rejects.toBeInstanceOf(InvalidExperimentTransitionError);

    const running = ExperimentSchema.parse({
      ...experiment,
      status: "running" as const,
    });
    const outcomeState = fakeSql({ currentExperiment: running });
    const won = await new PostgresLifecycleStore(
      outcomeState.sql,
    ).transitionExperiment(
      applicationId,
      experimentId,
      {
        toStatus: "won",
        result: 0.47,
        confidence: 0.96,
        decision: "scale",
        learning: "Activation improved without harming retention.",
        evidenceIds: [evidenceId],
      },
      actor,
    );
    expect(won).toMatchObject({
      status: "won" as const,
      result: 0.47,
      decision: "scale",
    });
    expect(outcomeState.statements).toEqual(
      expect.arrayContaining([
        expect.stringContaining("INSERT INTO experiment_outcome_evidence"),
        expect.stringContaining("UPDATE experiments"),
      ]),
    );
    expect(statements).not.toContain("UPDATE experiments");
  });

  it("handles idempotent replay, conflicting reuse, and missing experiments", async () => {
    const recorded = ExperimentSchema.parse({
      ...experiment,
      status: "approved" as const,
    });
    const replay = new PostgresLifecycleStore(
      fakeSql({
        previous: {
          to_status: "approved",
          detail: { experiment: recorded },
        },
      }).sql,
    );
    await expect(
      replay.transitionExperiment(
        applicationId,
        experimentId,
        { toStatus: "approved" },
        actor,
      ),
    ).resolves.toEqual(recorded);
    await expect(
      replay.transitionExperiment(
        applicationId,
        experimentId,
        { toStatus: "retired" },
        actor,
      ),
    ).rejects.toBeInstanceOf(LifecycleConflictError);

    const missing = new PostgresLifecycleStore(
      fakeSql({ currentExperiment: null }).sql,
    );
    await expect(
      missing.transitionExperiment(
        applicationId,
        experimentId,
        { toStatus: "approved" },
        actor,
      ),
    ).rejects.toBeInstanceOf(LifecycleNotFoundError);
  });
});
