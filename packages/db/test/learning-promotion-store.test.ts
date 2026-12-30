import {
  EvidenceIdSchema,
  ExperimentSchema,
  LearningPromotionSchema,
  type LearningPromotion,
} from "@lantern/contracts";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";
import {
  LearningPromotionActiveConflictError,
  LearningPromotionEvidenceUnavailableError,
  LearningPromotionRequestConflictError,
  PostgresLearningPromotionStore,
} from "../src/learning-promotion-store.js";

const companyId = "10000000-0000-4000-8000-000000000001";
const applicationId = "20000000-0000-4000-8000-000000000001";
const experimentId = "30000000-0000-4000-8000-000000000001";
const evidenceId = "50000000-0000-4000-8000-000000000001";

type SqlFragment = PromiseLike<unknown[]> & {
  text: string;
  values: unknown[];
};

function queuedSql(...responses: unknown[]) {
  const statements: string[] = [];
  const queries: Array<{ text: string; values: unknown[] }> = [];
  const query = (strings: TemplateStringsArray, ...raw: unknown[]) => {
    let text = strings[0] ?? "";
    const values: unknown[] = [];
    raw.forEach((value, index) => {
      const nested = value as Partial<SqlFragment> | null;
      if (
        nested &&
        typeof nested.text === "string" &&
        Array.isArray(nested.values) &&
        typeof nested.then === "function"
      ) {
        text += nested.text;
        values.push(...nested.values);
      } else values.push(value);
      text += strings[index + 1] ?? "";
    });
    const fragment: SqlFragment = {
      text,
      values,
      then: (resolve, reject) =>
        Promise.resolve()
          .then(() => {
            statements.push(text.toLowerCase());
            queries.push({ text: text.toLowerCase(), values });
            const response = responses.shift();
            if (response instanceof Error) throw response;
            return (response ?? []) as unknown[];
          })
          .then(resolve, reject),
    };
    return fragment;
  };
  const sql = query as unknown as Sql;
  sql.json = ((value: unknown) => value) as typeof sql.json;
  sql.begin = (async (callback: (transaction: Sql) => Promise<unknown>) =>
    callback(sql)) as unknown as typeof sql.begin;
  return { sql, statements, queries };
}

function experiment() {
  return ExperimentSchema.parse({
    id: experimentId,
    applicationId,
    hypothesisId: "40000000-0000-4000-8000-000000000001",
    title: "Short onboarding",
    status: "won",
    audience: "New users",
    channel: "product",
    message: "Shorter onboarding improves activation",
    mechanism: "Reduced friction",
    assetIds: [],
    primaryMetric: "activation_rate",
    guardrails: ["retention"],
    baseline: 0.2,
    target: 0.25,
    minimumSample: 100,
    timeboxDays: 14,
    budgetLimitMicros: "1000000",
    autonomyLevel: "L1",
    result: 0.28,
    confidence: 0.82,
    decision: "scale",
    learning: "Short onboarding improved activation",
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-19T00:00:00.000Z",
  });
}

function promotion(patch: Partial<LearningPromotion> = {}): LearningPromotion {
  return LearningPromotionSchema.parse({
    id: "60000000-0000-4000-8000-000000000001",
    applicationId,
    experimentId,
    requestId: "70000000-0000-4000-8000-000000000001",
    requestSha256: "a".repeat(64),
    policyRevision: "learning-promotion/v1",
    status: "pending",
    reasonCodes: [],
    applicability: "New users",
    validUntil: null,
    supersedesMemoryId: null,
    memoryId: "80000000-0000-4000-8000-000000000001",
    learning: "Short onboarding improved activation",
    confidence: 0.82,
    evidenceIds: [evidenceId],
    createdBy: "operator-1",
    createdAt: "2026-09-20T00:00:00.000Z",
    decidedAt: null,
    ...patch,
  });
}

describe("PostgresLearningPromotionStore", () => {
  it("maps a scoped experiment candidate and an absent candidate", async () => {
    const value = experiment();
    const fake = queuedSql(
      [
        {
          company_id: companyId,
          specification: value,
          evidence_ids: [evidenceId],
        },
      ],
      [],
    );
    const store = new PostgresLearningPromotionStore(fake.sql);

    await expect(store.candidate(applicationId, experimentId)).resolves.toEqual(
      {
        companyId,
        experiment: value,
        evidenceIds: [evidenceId],
      },
    );
    await expect(
      store.candidate(applicationId, experimentId),
    ).resolves.toBeNull();
  });

  it("begins, replays, completes, and lists promotion decisions", async () => {
    const value = promotion();
    const completed = promotion({
      status: "promoted",
      decidedAt: "2026-09-20T00:01:00.000Z",
    });
    const fake = queuedSql(
      [],
      [],
      [{ id: evidenceId }],
      [],
      [],
      [{ specification: value }],
      [{ id: evidenceId }],
      [{ specification: value }],
      [{ id: evidenceId }],
      [],
      [{ specification: completed }],
    );
    const store = new PostgresLearningPromotionStore(fake.sql);

    await expect(store.begin(value)).resolves.toEqual({
      promotion: value,
      replayed: false,
    });
    await expect(store.begin(value)).resolves.toEqual({
      promotion: value,
      replayed: true,
    });
    await expect(store.complete(completed)).resolves.toEqual(completed);
    await expect(store.list(applicationId)).resolves.toEqual([completed]);
    expect(
      fake.statements.some((statement) =>
        statement.includes("insert into learning_promotions"),
      ),
    ).toBe(true);
    expect(
      fake.statements.some((statement) =>
        statement.includes("update learning_promotions"),
      ),
    ).toBe(true);
  });

  it("rechecks stored pending citations but returns terminal replay before admission", async () => {
    const stored = promotion();
    const incoming = promotion({
      evidenceIds: [
        EvidenceIdSchema.parse("50000000-0000-4000-8000-000000000099"),
      ],
    });
    const completed = promotion({ status: "promoted" });
    const fake = queuedSql(
      [],
      [{ specification: stored }],
      [],
      [],
      [{ specification: completed }],
    );
    const store = new PostgresLearningPromotionStore(fake.sql);

    await expect(store.begin(incoming)).rejects.toBeInstanceOf(
      LearningPromotionEvidenceUnavailableError,
    );
    const storedCitationBindings = fake.queries[2]?.values.filter(
      (value): value is string[] => Array.isArray(value),
    );
    expect(storedCitationBindings).toContainEqual([evidenceId]);
    expect(storedCitationBindings).not.toContainEqual(incoming.evidenceIds);

    await expect(store.begin(incoming)).resolves.toMatchObject({
      promotion: completed,
      replayed: true,
    });
    expect(fake.queries).toHaveLength(5);
  });

  it("refuses empty eligible citations and fresh nonpending lifecycle state before insert", async () => {
    const empty = new PostgresLearningPromotionStore(queuedSql([], []).sql);
    await expect(
      empty.begin(promotion({ evidenceIds: [] })),
    ).rejects.toBeInstanceOf(LearningPromotionEvidenceUnavailableError);

    const fake = queuedSql([], []);
    const store = new PostgresLearningPromotionStore(fake.sql);
    await expect(
      store.begin(promotion({ status: "promoted" })),
    ).rejects.toMatchObject({
      name: "LearningPromotionRequestConflictError",
      message: "A new learning promotion must begin in pending status",
    });
    expect(
      fake.statements.some((statement) =>
        statement.includes("insert into learning_promotions"),
      ),
    ).toBe(false);
  });

  it("completes only the stored eligible snapshot and preserves terminal replay", async () => {
    const pending = promotion();
    const promoted = promotion({
      status: "promoted",
      decidedAt: "2026-09-20T00:01:00.000Z",
    });
    const changed = promotion({
      status: "promoted",
      learning: "caller replacement",
      decidedAt: promoted.decidedAt,
    });

    const tamper = queuedSql([{ specification: pending }]);
    await expect(
      new PostgresLearningPromotionStore(tamper.sql).complete(changed),
    ).rejects.toMatchObject({
      name: "LearningPromotionRequestConflictError",
      message: "Learning-promotion completion cannot change its stored request",
    });
    expect(
      tamper.statements.some((statement) =>
        statement.includes("update learning_promotions"),
      ),
    ).toBe(false);

    const ineligible = promotion({ reasonCodes: ["evidence_missing"] });
    const attemptPromotion = promotion({
      ...ineligible,
      status: "promoted",
      decidedAt: promoted.decidedAt,
    });
    const ineligibleSql = queuedSql([{ specification: ineligible }]);
    await expect(
      new PostgresLearningPromotionStore(ineligibleSql.sql).complete(
        attemptPromotion,
      ),
    ).rejects.toMatchObject({
      name: "LearningPromotionRequestConflictError",
      message: "An ineligible learning promotion cannot be promoted",
    });
    expect(
      ineligibleSql.statements.some((statement) =>
        statement.includes("update learning_promotions"),
      ),
    ).toBe(false);

    const unavailableSql = queuedSql([{ specification: pending }], []);
    await expect(
      new PostgresLearningPromotionStore(unavailableSql.sql).complete(promoted),
    ).rejects.toBeInstanceOf(LearningPromotionEvidenceUnavailableError);
    expect(
      unavailableSql.statements.some((statement) =>
        statement.includes("update learning_promotions"),
      ),
    ).toBe(false);

    const terminalSql = queuedSql([{ specification: promoted }]);
    await expect(
      new PostgresLearningPromotionStore(terminalSql.sql).complete(changed),
    ).resolves.toEqual(promoted);
    expect(terminalSql.statements).toHaveLength(1);
  });

  it("classifies reevaluation state and persists replayable invalidation", async () => {
    const promoted = promotion({
      status: "promoted",
      validUntil: "2026-09-20T00:01:00.000Z",
      decidedAt: "2026-09-20T00:00:30.000Z",
    });
    const pending = LearningPromotionSchema.parse({
      ...promoted,
      status: "invalidation_pending",
      invalidationReasonCodes: ["validity_expired"],
      invalidationStartedAt: "2026-09-20T00:02:00.000Z",
    });
    const invalidated = LearningPromotionSchema.parse({
      ...pending,
      status: "invalidated",
      invalidatedAt: "2026-09-20T00:03:00.000Z",
    });
    const fake = queuedSql(
      [
        {
          specification: promoted,
          memory_id: promoted.memoryId,
          memory_valid_until: new Date("2026-09-20T00:01:00.000Z"),
          memory_invalidated_at: null,
          superseded: false,
        },
      ],
      [],
      [{ specification: promoted }],
      [],
      [{ specification: pending }],
      [],
      [{ specification: invalidated }],
    );
    const store = new PostgresLearningPromotionStore(fake.sql);

    await expect(
      store.reevaluationCandidates(
        applicationId,
        new Date("2026-09-20T00:02:00.000Z"),
        10,
      ),
    ).resolves.toEqual([
      {
        promotion: promoted,
        memoryState: "expired",
        unavailableEvidenceIds: [evidenceId],
      },
    ]);
    await expect(
      store.beginInvalidation(
        applicationId,
        promoted.id,
        ["validity_expired"],
        "2026-09-20T00:02:00.000Z",
      ),
    ).resolves.toEqual(pending);
    await expect(
      store.completeInvalidation(
        applicationId,
        promoted.id,
        "2026-09-20T00:03:00.000Z",
      ),
    ).resolves.toEqual(invalidated);
    await expect(
      store.completeInvalidation(
        applicationId,
        promoted.id,
        "2026-09-20T00:04:00.000Z",
      ),
    ).resolves.toEqual(invalidated);
  });

  it("maps uniqueness and conflicting replay errors", async () => {
    const value = promotion();
    const uniqueError = Object.assign(new Error("unique"), { code: "23505" });
    const active = new PostgresLearningPromotionStore(
      queuedSql([], [], [{ id: evidenceId }], uniqueError).sql,
    );
    await expect(active.begin(value)).rejects.toBeInstanceOf(
      LearningPromotionActiveConflictError,
    );

    const conflict = new PostgresLearningPromotionStore(
      queuedSql(
        [],
        [{ specification: promotion({ requestSha256: "b".repeat(64) }) }],
      ).sql,
    );
    await expect(conflict.begin(value)).rejects.toBeInstanceOf(
      LearningPromotionRequestConflictError,
    );
  });
});
