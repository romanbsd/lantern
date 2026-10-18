import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import {
  ExperimentSchema,
  LearningPromotionSchema,
  SOCIAL_LISTENING_MASTODON_MENTION_SOURCE,
  type LearningPromotion,
} from "@lantern/contracts";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  LearningPromotionActiveConflictError,
  LearningPromotionRequestConflictError,
  PostgresLearningPromotionStore,
} from "../src/learning-promotion-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("learning promotion PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_learning_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "10000000-0000-4000-8000-000000000001";
  const applicationId = "20000000-0000-4000-8000-000000000001";
  const experimentId = "30000000-0000-4000-8000-000000000001";
  const hypothesisId = "40000000-0000-4000-8000-000000000001";
  const evidenceId = "50000000-0000-4000-8000-000000000001";
  const connectionId = "51000000-0000-4000-8000-000000000001";
  const otherApplicationId = "20000000-0000-4000-8000-000000000002";
  const otherConnectionId = "51000000-0000-4000-8000-000000000002";
  let setup: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await setup.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      const migrations = readdirSync(new URL("../migrations/", import.meta.url))
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) =>
          readFileSync(
            new URL(`../migrations/${name}`, import.meta.url),
            "utf8",
          ),
        )
        .join("\n");
      await setup.unsafe(migrations);
    } finally {
      await setup.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    await setup`
      INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, 'learning-company', 'Learning Company', 'active')
    `;
    await setup`
      INSERT INTO applications (
        id, company_id, slug, name, status, default_monthly_budget_micros
      ) VALUES (
        ${applicationId}, ${companyId}, 'learning-app', 'Learning App',
        'active', 1000000
      )
    `;
    await setup`
      INSERT INTO applications (
        id, company_id, slug, name, status, default_monthly_budget_micros
      ) VALUES (
        ${otherApplicationId}, ${companyId}, 'learning-other', 'Other Learning App',
        'active', 1000000
      )
    `;
    await setup`
      INSERT INTO integration_connections (
        id, company_id, application_id, scope, provider, display_name,
        capabilities, granted_scopes, account_identity, manifest_revision,
        created_by
      ) VALUES
        (${connectionId}, ${companyId}, ${applicationId}, 'application',
          'mastodon', 'Learning fixture',
          '["evidence.collect.social_listening.mastodon_mentions"]',
          '["read:notifications"]', 'learning-main', 'v1', 'test'),
        (${otherConnectionId}, ${companyId}, ${otherApplicationId}, 'application',
          'mastodon', 'Other learning fixture',
          '["evidence.collect.social_listening.mastodon_mentions"]',
          '["read:notifications"]', 'learning-other', 'v1', 'test')
    `;
    await setup`
      INSERT INTO hypotheses (application_id, id, specification)
      VALUES (${applicationId}, ${hypothesisId}, ${setup.json({ statement: "test" })})
    `;
    const experiment = ExperimentSchema.parse({
      id: experimentId,
      applicationId,
      hypothesisId,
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
    await setup`
      INSERT INTO experiments (
        application_id, id, hypothesis_id, title, specification, status
      ) VALUES (
        ${applicationId}, ${experimentId}, ${hypothesisId}, ${experiment.title},
        ${setup.json(experiment)}, 'won'
      )
    `;
    await setup`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content,
        content_sha256, confidence, sensitivity, expires_at, trace_id,
        created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${evidenceId}, ${companyId}, 'metric',
        '2026-09-19T00:00:00.000Z',
        ${setup.json({ metric: "activation" })}, ${"a".repeat(64)}, 0.9,
        'internal', '2026-09-20T00:02:00.000Z', ${evidenceId},
        'service', 'measurement'
      )
    `;
    await setup`
      INSERT INTO experiment_outcome_evidence (
        application_id, experiment_id, evidence_id
      ) VALUES (${applicationId}, ${experimentId}, ${evidenceId})
    `;
    sql = postgres(databaseUrl, {
      max: 3,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
  });

  afterAll(async () => {
    await sql.end();
    await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    await setup.end();
  });

  it("loads scoped candidates and enforces idempotent active promotion", async () => {
    const store = new PostgresLearningPromotionStore(sql);
    const loaded = await store.candidate(applicationId, experimentId);
    expect(loaded).toMatchObject({ companyId, evidenceIds: [evidenceId] });

    const value = promotion();
    await expect(store.begin(value)).resolves.toEqual({
      promotion: value,
      replayed: false,
    });
    await expect(store.begin(value)).resolves.toEqual({
      promotion: value,
      replayed: true,
    });
    await expect(
      store.begin({ ...value, requestSha256: "b".repeat(64) }),
    ).rejects.toBeInstanceOf(LearningPromotionRequestConflictError);
    await expect(
      store.begin(promotion({ id: randomUUID(), requestId: randomUUID() })),
    ).rejects.toBeInstanceOf(LearningPromotionActiveConflictError);

    const completed = LearningPromotionSchema.parse({
      ...value,
      status: "promoted",
      reasonCodes: [],
      decidedAt: "2026-09-20T00:01:00.000Z",
    });
    await expect(store.complete(completed)).resolves.toEqual(completed);
    await expect(store.list(applicationId)).resolves.toEqual([completed]);
  });

  it("selects unavailable evidence, persists replayable invalidation, and releases the active constraint", async () => {
    const store = new PostgresLearningPromotionStore(sql);
    const current = (await store.list(applicationId))[0]!;
    await sql`
      INSERT INTO memory_records (
        id, company_id, application_id, memory_class, scope, scope_id,
        sensitivity, content, confidence, valid_from, valid_until,
        evidence_ids, provenance, trace_id, causation_id, correlation_id,
        created_by_kind, created_by_id, created_at
      ) VALUES (
        ${current.memoryId}, ${companyId}, ${applicationId}, 'semantic',
        'application', ${applicationId}, 'internal', ${current.learning},
        ${current.confidence}, ${current.createdAt}, NULL,
        ${sql.array([...current.evidenceIds])}::uuid[], '[]'::jsonb,
        ${current.requestId}, ${current.experimentId}, ${current.id},
        'human', ${current.createdBy}, ${current.createdAt}
      )
    `;
    const candidates = await store.reevaluationCandidates(
      applicationId,
      new Date("2026-09-20T00:03:00.000Z"),
      10,
    );
    expect(candidates).toEqual([
      expect.objectContaining({
        promotion: expect.objectContaining({ id: current.id }),
        memoryState: "current",
        unavailableEvidenceIds: [evidenceId],
      }),
    ]);

    const pending = await store.beginInvalidation(
      applicationId,
      current.id,
      ["supporting_evidence_unavailable"],
      "2026-09-20T00:03:00.000Z",
    );
    expect(pending).toMatchObject({
      status: "invalidation_pending",
      invalidationReasonCodes: ["supporting_evidence_unavailable"],
    });
    await expect(
      store.beginInvalidation(
        applicationId,
        current.id,
        ["validity_expired"],
        "2026-09-20T00:04:00.000Z",
      ),
    ).resolves.toEqual(pending);

    const invalidated = await store.completeInvalidation(
      applicationId,
      current.id,
      "2026-09-20T00:04:00.000Z",
    );
    expect(invalidated).toMatchObject({
      status: "invalidated",
      invalidationReasonCodes: ["supporting_evidence_unavailable"],
      invalidatedAt: "2026-09-20T00:04:00.000Z",
    });
    await expect(
      store.begin(
        promotion({
          id: randomUUID(),
          requestId: randomUUID(),
          memoryId: randomUUID(),
        }),
      ),
    ).resolves.toMatchObject({ replayed: false });
  });

  it("treats social-listening citations as current only at their active same-application pointer", async () => {
    const store = new PostgresLearningPromotionStore(sql);
    const socialActiveId = randomUUID();
    const socialOldId = randomUUID();
    const socialReplacementId = randomUUID();
    const socialDeletedId = randomUUID();
    const socialForeignId = randomUUID();
    const socialExperimentId = randomUUID();
    const socialHypothesisId = randomUUID();
    const observedAt = "2026-10-01T00:00:00.000Z";
    const evaluatedAt = new Date("2026-10-02T00:00:00.000Z");
    const existingExperimentRows = await sql<Array<{ specification: unknown }>>`
      SELECT specification FROM experiments
      WHERE application_id = ${applicationId} AND id = ${experimentId}
    `;
    const socialExperiment = ExperimentSchema.parse({
      ...ExperimentSchema.parse(existingExperimentRows[0]?.specification),
      id: socialExperimentId,
      hypothesisId: socialHypothesisId,
      title: "Social listening correction fixture",
    });
    await sql`
      INSERT INTO hypotheses (application_id, id, specification)
      VALUES (
        ${applicationId}, ${socialHypothesisId},
        ${sql.json({ statement: "Social listening currentness fixture" })}
      )
    `;
    await sql`
      INSERT INTO experiments (
        application_id, id, hypothesis_id, title, specification, status
      ) VALUES (
        ${applicationId}, ${socialExperimentId}, ${socialHypothesisId},
        ${socialExperiment.title}, ${sql.json(socialExperiment)}, 'won'
      )
    `;

    for (const [id, scopedApplicationId] of [
      [socialActiveId, applicationId],
      [socialOldId, applicationId],
      [socialReplacementId, applicationId],
      [socialDeletedId, applicationId],
      [socialForeignId, otherApplicationId],
    ] as const) {
      await sql`
        INSERT INTO evidence_records (
          application_id, id, company_id, source, observed_at, content,
          content_sha256, confidence, sensitivity, trace_id,
          created_by_kind, created_by_id
        ) VALUES (
          ${scopedApplicationId}, ${id}, ${companyId},
          ${SOCIAL_LISTENING_MASTODON_MENTION_SOURCE}, ${observedAt},
          ${sql.json({ evidenceId: id })}, ${"c".repeat(64)}, 1,
          'internal', ${id}, 'service', 'test'
        )
      `;
    }

    const mention = async (input: {
      appId: string;
      connection: string;
      evidence: string;
      key: string;
      lifecycle: "active" | "deleted";
    }) => {
      const externalKey = createHash("sha256").update(input.key).digest("hex");
      await sql`
        INSERT INTO social_listening_mentions (
          application_id, company_id, provider, connection_id,
          external_key_sha256, current_evidence_id, lifecycle,
          source_updated_at, first_seen_at, last_seen_at
        ) VALUES (
          ${input.appId}, ${companyId}, 'mastodon', ${input.connection},
          ${externalKey}, ${input.evidence}, ${input.lifecycle},
          ${observedAt}, ${observedAt}, ${observedAt}
        )
      `;
    };
    await mention({
      appId: applicationId,
      connection: connectionId,
      evidence: socialActiveId,
      key: "active-social",
      lifecycle: "active",
    });
    await mention({
      appId: applicationId,
      connection: connectionId,
      evidence: socialOldId,
      key: "corrected-social",
      lifecycle: "active",
    });
    await sql`
      UPDATE social_listening_mentions
      SET current_evidence_id = ${socialReplacementId}
      WHERE application_id = ${applicationId}
        AND external_key_sha256 = ${createHash("sha256")
          .update("corrected-social")
          .digest("hex")}
    `;
    await mention({
      appId: applicationId,
      connection: connectionId,
      evidence: socialDeletedId,
      key: "deleted-social",
      lifecycle: "deleted",
    });
    await mention({
      appId: otherApplicationId,
      connection: otherConnectionId,
      evidence: socialForeignId,
      key: "foreign-social",
      lifecycle: "active",
    });

    const pending = promotion({
      id: randomUUID(),
      requestId: randomUUID(),
      memoryId: randomUUID(),
      experimentId: socialExperimentId,
      evidenceIds: [
        socialActiveId,
        socialOldId,
        socialReplacementId,
        socialDeletedId,
        socialForeignId,
      ],
      createdAt: observedAt,
    });
    const begun = await store.begin(pending);
    const promoted = LearningPromotionSchema.parse({
      ...begun.promotion,
      status: "promoted",
      reasonCodes: [],
      decidedAt: observedAt,
    });
    await store.complete(promoted);
    await sql`
      INSERT INTO memory_records (
        id, company_id, application_id, memory_class, scope, scope_id,
        sensitivity, content, confidence, valid_from, evidence_ids, provenance,
        trace_id, causation_id, correlation_id, created_by_kind,
        created_by_id, created_at
      ) VALUES (
        ${promoted.memoryId}, ${companyId}, ${applicationId}, 'semantic',
        'application', ${applicationId}, 'internal', ${promoted.learning},
        ${promoted.confidence}, ${observedAt},
        ${sql.array([...promoted.evidenceIds])}::uuid[], '[]'::jsonb,
        ${promoted.requestId}, ${promoted.experimentId}, ${promoted.id},
        'human', ${promoted.createdBy}, ${observedAt}
      )
    `;

    const candidates = await store.reevaluationCandidates(
      applicationId,
      evaluatedAt,
      10,
    );
    expect(candidates).toEqual([
      expect.objectContaining({
        promotion: expect.objectContaining({ id: promoted.id }),
        memoryState: "current",
        unavailableEvidenceIds: [socialOldId, socialDeletedId, socialForeignId],
      }),
    ]);
  });

  function promotion(
    patch: Partial<LearningPromotion> = {},
  ): LearningPromotion {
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
}
