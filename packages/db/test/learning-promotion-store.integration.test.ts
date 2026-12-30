import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import {
  EvidenceIdSchema,
  ExperimentIdSchema,
  ExperimentSchema,
  LearningPromotionSchema,
  SOCIAL_LISTENING_MASTODON_MENTION_SOURCE,
  type LearningPromotion,
} from "@lantern/contracts";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  LearningPromotionActiveConflictError,
  LearningPromotionEvidenceUnavailableError,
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
  const experimentId = ExperimentIdSchema.parse(
    "30000000-0000-4000-8000-000000000001",
  );
  const hypothesisId = "40000000-0000-4000-8000-000000000001";
  const evidenceId = EvidenceIdSchema.parse(
    "50000000-0000-4000-8000-000000000001",
  );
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
        'internal', NULL, ${evidenceId},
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
    await sql`
      UPDATE evidence_records SET sensitivity = 'confidential'
      WHERE application_id = ${applicationId} AND id = ${evidenceId}
    `;
    await expect(store.begin(value)).rejects.toMatchObject({
      name: "LearningPromotionEvidenceUnavailableError",
      message: "One or more learning-promotion citations are unavailable",
    });
    await expect(
      store.begin({ ...value, requestSha256: "b".repeat(64) }),
    ).rejects.toBeInstanceOf(LearningPromotionRequestConflictError);
    await sql`
      UPDATE evidence_records SET sensitivity = 'internal'
      WHERE application_id = ${applicationId} AND id = ${evidenceId}
    `;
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
    await sql`
      UPDATE evidence_records SET sensitivity = 'restricted'
      WHERE application_id = ${applicationId} AND id = ${evidenceId}
    `;
    await expect(store.list(applicationId)).resolves.toEqual([completed]);
    await expect(store.begin(value)).resolves.toEqual({
      promotion: completed,
      replayed: true,
    });
  });

  it("admits only complete eligible citation sets and keeps ineligible bookkeeping", async () => {
    const store = new PostgresLearningPromotionStore(sql);
    const evidence = async (
      options: {
        appId?: string;
        sensitivity?: string;
        expiresAt?: string | null;
        source?: string;
      } = {},
    ) => {
      const id = randomUUID();
      await sql`
        INSERT INTO evidence_records (
          application_id, id, company_id, source, observed_at, content,
          content_sha256, confidence, sensitivity, expires_at, trace_id,
          created_by_kind, created_by_id
        ) VALUES (
          ${options.appId ?? applicationId}, ${id}, ${companyId},
          ${options.source ?? "metric"},
          ${options.expiresAt ? "1999-01-01T00:00:00Z" : "2026-10-19T00:00:00Z"},
          ${sql.json({ id })},
          ${createHash("sha256").update(id).digest("hex")}, 0.9,
          ${options.sensitivity ?? "internal"}, ${options.expiresAt ?? null},
          ${id}, 'service', 'admission-test'
        )
      `;
      return id;
    };
    const insertExperiment = async (label: string) => {
      const uniqueExperimentId = randomUUID();
      const uniqueHypothesisId = randomUUID();
      const base = await sql<Array<{ specification: unknown }>>`
        SELECT specification FROM experiments
        WHERE application_id = ${applicationId} AND id = ${experimentId}
      `;
      const value = ExperimentSchema.parse({
        ...ExperimentSchema.parse(base[0]?.specification),
        id: uniqueExperimentId,
        hypothesisId: uniqueHypothesisId,
        title: label,
      });
      await sql`
        INSERT INTO hypotheses (application_id, id, specification)
        VALUES (
          ${applicationId}, ${uniqueHypothesisId},
          ${sql.json({ statement: label })}
        )
      `;
      await sql`
        INSERT INTO experiments (
          application_id, id, hypothesis_id, title, specification, status
        ) VALUES (
          ${applicationId}, ${uniqueExperimentId}, ${uniqueHypothesisId},
          ${value.title}, ${sql.json(value)}, 'won'
        )
      `;
      return uniqueExperimentId;
    };
    const attempt = (
      evidenceIds: Array<ReturnType<typeof EvidenceIdSchema.parse>>,
    ) =>
      store.begin(
        promotion({
          id: randomUUID(),
          requestId: randomUUID(),
          memoryId: randomUUID(),
          evidenceIds,
        }),
      );
    const publicId = EvidenceIdSchema.parse(
      await evidence({ sensitivity: "public" }),
    );
    const internalId = EvidenceIdSchema.parse(
      await evidence({ sensitivity: "internal" }),
    );
    const confidentialId = EvidenceIdSchema.parse(
      await evidence({ sensitivity: "confidential" }),
    );
    const restrictedId = EvidenceIdSchema.parse(
      await evidence({ sensitivity: "restricted" }),
    );
    const expiredId = EvidenceIdSchema.parse(
      await evidence({ expiresAt: "2000-01-01T00:00:00Z" }),
    );
    const foreignId = EvidenceIdSchema.parse(
      await evidence({ appId: otherApplicationId }),
    );
    const staleSocialId = EvidenceIdSchema.parse(
      await evidence({
        source: SOCIAL_LISTENING_MASTODON_MENTION_SOURCE,
      }),
    );

    for (const ids of [
      [confidentialId],
      [restrictedId],
      [publicId, confidentialId],
      [EvidenceIdSchema.parse("50000000-0000-4000-8000-000000000099")],
      [expiredId],
      [staleSocialId],
      [foreignId],
      [],
    ]) {
      await expect(attempt(ids)).rejects.toBeInstanceOf(
        LearningPromotionEvidenceUnavailableError,
      );
    }
    const refusedRows = await sql<Array<{ count: number }>>`
      SELECT count(*)::integer AS count FROM learning_promotions
      WHERE application_id = ${applicationId}
        AND status = 'pending'
        AND request_id <> '70000000-0000-4000-8000-000000000001'
    `;
    expect(refusedRows[0]?.count).toBe(0);

    const eligibleExperimentId = ExperimentIdSchema.parse(
      await insertExperiment("Eligible admission fixture"),
    );
    const eligible = promotion({
      id: randomUUID(),
      requestId: randomUUID(),
      memoryId: randomUUID(),
      experimentId: ExperimentIdSchema.parse(eligibleExperimentId),
      evidenceIds: [publicId, internalId],
    });
    await expect(store.begin(eligible)).resolves.toMatchObject({
      promotion: eligible,
      replayed: false,
    });
    await sql`
      DELETE FROM learning_promotions
      WHERE application_id = ${applicationId} AND id = ${eligible.id}
    `;

    const ineligibleExperimentId = ExperimentIdSchema.parse(
      await insertExperiment("Ineligible bookkeeping fixture"),
    );
    const ineligible = promotion({
      id: randomUUID(),
      requestId: randomUUID(),
      experimentId: ExperimentIdSchema.parse(ineligibleExperimentId),
      memoryId: null,
      evidenceIds: [],
      reasonCodes: ["evidence_missing"],
    });
    await expect(store.begin(ineligible)).resolves.toMatchObject({
      promotion: ineligible,
      replayed: false,
    });
    await expect(
      store.complete(
        LearningPromotionSchema.parse({
          ...ineligible,
          status: "rejected",
          decidedAt: new Date().toISOString(),
        }),
      ),
    ).resolves.toMatchObject({ status: "rejected" });

    const unavailableCompletionExperiment = await insertExperiment(
      "Unavailable completion fixture",
    );
    const unavailableCompletion = promotion({
      id: randomUUID(),
      requestId: randomUUID(),
      experimentId: ExperimentIdSchema.parse(unavailableCompletionExperiment),
      evidenceIds: [confidentialId],
    });
    await sql`
      INSERT INTO learning_promotions (
        application_id, id, experiment_id, request_id, request_sha256,
        status, memory_id, specification, created_at, updated_at
      ) VALUES (
        ${applicationId}, ${unavailableCompletion.id},
        ${unavailableCompletion.experimentId}, ${unavailableCompletion.requestId},
        ${unavailableCompletion.requestSha256}, 'pending',
        ${unavailableCompletion.memoryId}, ${sql.json(unavailableCompletion)},
        ${unavailableCompletion.createdAt}, ${unavailableCompletion.createdAt}
      )
    `;
    await expect(
      store.complete(
        LearningPromotionSchema.parse({
          ...unavailableCompletion,
          status: "promoted",
          decidedAt: new Date().toISOString(),
        }),
      ),
    ).rejects.toBeInstanceOf(LearningPromotionEvidenceUnavailableError);
    await expect(store.list(applicationId)).resolves.toContainEqual(
      unavailableCompletion,
    );
    await sql`
      DELETE FROM learning_promotions
      WHERE application_id = ${applicationId}
        AND id = ${unavailableCompletion.id}
    `;

    const ineligibleCompletionExperiment = await insertExperiment(
      "Ineligible completion fixture",
    );
    const ineligibleCompletion = promotion({
      id: randomUUID(),
      requestId: randomUUID(),
      experimentId: ExperimentIdSchema.parse(ineligibleCompletionExperiment),
      evidenceIds: [],
      reasonCodes: ["evidence_missing"],
    });
    await sql`
      INSERT INTO learning_promotions (
        application_id, id, experiment_id, request_id, request_sha256,
        status, memory_id, specification, created_at, updated_at
      ) VALUES (
        ${applicationId}, ${ineligibleCompletion.id},
        ${ineligibleCompletion.experimentId}, ${ineligibleCompletion.requestId},
        ${ineligibleCompletion.requestSha256}, 'pending',
        ${ineligibleCompletion.memoryId}, ${sql.json(ineligibleCompletion)},
        ${ineligibleCompletion.createdAt}, ${ineligibleCompletion.createdAt}
      )
    `;
    await expect(
      store.complete(
        LearningPromotionSchema.parse({
          ...ineligibleCompletion,
          status: "promoted",
          decidedAt: new Date().toISOString(),
        }),
      ),
    ).rejects.toMatchObject({
      name: "LearningPromotionRequestConflictError",
      message: "An ineligible learning promotion cannot be promoted",
    });
    await expect(store.list(applicationId)).resolves.toContainEqual(
      ineligibleCompletion,
    );
    await sql`
      DELETE FROM learning_promotions
      WHERE application_id = ${applicationId}
        AND id = ${ineligibleCompletion.id}
    `;

    const unavailablePromoted = promotion({
      id: randomUUID(),
      requestId: randomUUID(),
      status: "promoted",
      evidenceIds: [confidentialId],
    });
    await expect(store.begin(unavailablePromoted)).rejects.toMatchObject({
      name: "LearningPromotionRequestConflictError",
      message: "A new learning promotion must begin in pending status",
    });
  });

  it("checks evidence expiry after waiting for the request advisory lock", async () => {
    const requestId = randomUUID();
    const evidenceIdForWait = EvidenceIdSchema.parse(randomUUID());
    const appName = `learning-promotion-wait-${randomUUID()}`;
    const connectionOptions = {
      max: 1,
      prepare: false,
      connection: {
        application_name: appName,
        search_path: `${schema},public`,
      },
    } as const;
    const blocker = postgres(databaseUrl, connectionOptions);
    const waiter = postgres(databaseUrl, connectionOptions);
    const observer = postgres(databaseUrl, connectionOptions);
    let releaseLock!: () => void;
    let confirmLock!: () => void;
    const lockHeld = new Promise<void>((resolve) => (confirmLock = resolve));
    const holdLock = new Promise<void>((resolve) => (releaseLock = resolve));
    const lockKey = `${applicationId}:learning-promotion:${requestId}`;
    const blockerTask = blocker.begin(async (transaction) => {
      await transaction`
        SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))
      `;
      confirmLock();
      await holdLock;
    });
    let waitingBegin: Promise<unknown> | undefined;
    try {
      await lockHeld;
      await observer`
        INSERT INTO evidence_records (
          application_id, id, company_id, source, observed_at, content,
          content_sha256, confidence, sensitivity, expires_at, trace_id,
          created_by_kind, created_by_id
        ) VALUES (
          ${applicationId}, ${evidenceIdForWait}, ${companyId}, 'metric',
          clock_timestamp(), ${observer.json({ evidenceIdForWait })},
          ${"e".repeat(64)}, 0.9, 'internal', NULL, ${evidenceIdForWait},
          'service', 'lock-wait-test'
        )
      `;
      const value = promotion({
        id: randomUUID(),
        requestId,
        memoryId: randomUUID(),
        evidenceIds: [evidenceIdForWait],
      });
      waitingBegin = new PostgresLearningPromotionStore(waiter).begin(value);
      let waitingTransaction: { xact_start: Date } | undefined;
      for (
        let attempt = 0;
        attempt < 200 && !waitingTransaction;
        attempt += 1
      ) {
        const rows = await observer<Array<{ xact_start: Date }>>`
          SELECT xact_start FROM pg_stat_activity
          WHERE application_name = ${appName}
            AND wait_event_type = 'Lock'
            AND query LIKE '%pg_advisory_xact_lock%'
          ORDER BY xact_start DESC LIMIT 1
        `;
        waitingTransaction = rows[0];
        if (!waitingTransaction)
          await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waitingTransaction).toBeDefined();
      const boundary = await observer<Array<{ interval_is_valid: boolean }>>`
        UPDATE evidence_records
        SET expires_at = activity.xact_start + interval '1 microsecond'
        FROM pg_stat_activity activity
        WHERE evidence_records.application_id = ${applicationId}
          AND evidence_records.id = ${evidenceIdForWait}
          AND activity.application_name = ${appName}
          AND activity.wait_event_type = 'Lock'
          AND activity.query LIKE '%pg_advisory_xact_lock%'
        RETURNING activity.xact_start < evidence_records.expires_at
                    AND evidence_records.expires_at < clock_timestamp()
                    AS interval_is_valid
      `;
      expect(boundary).toHaveLength(1);
      expect(boundary[0]?.interval_is_valid).toBe(true);
      releaseLock();
      await blockerTask;
      await expect(waitingBegin).rejects.toMatchObject({
        name: "LearningPromotionEvidenceUnavailableError",
        message: "One or more learning-promotion citations are unavailable",
      });
      const rows = await observer<Array<{ count: number }>>`
        SELECT count(*)::integer AS count FROM learning_promotions
        WHERE application_id = ${applicationId} AND request_id = ${requestId}
      `;
      expect(rows[0]?.count).toBe(0);
    } finally {
      releaseLock();
      await blockerTask.catch(() => undefined);
      await waitingBegin?.catch(() => undefined);
      await Promise.all([blocker.end(), waiter.end(), observer.end()]);
    }
  });

  it("selects unavailable evidence, persists replayable invalidation, and releases the active constraint", async () => {
    const store = new PostgresLearningPromotionStore(sql);
    const initialPromotionId = promotion().id;
    const current = (await store.list(applicationId)).find(
      (value) => value.id === initialPromotionId,
    )!;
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
        ${[...current.evidenceIds]}::uuid[], '[]'::jsonb,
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
    const retryEvidenceId = EvidenceIdSchema.parse(randomUUID());
    await sql`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content,
        content_sha256, confidence, sensitivity, trace_id,
        created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${retryEvidenceId}, ${companyId}, 'metric',
        '2026-10-19T00:00:00.000Z', ${sql.json({ metric: "retry" })},
        ${"d".repeat(64)}, 0.9, 'public', ${retryEvidenceId},
        'service', 'measurement'
      )
    `;
    await expect(
      store.begin(
        promotion({
          id: randomUUID(),
          requestId: randomUUID(),
          memoryId: randomUUID(),
          evidenceIds: [retryEvidenceId],
        }),
      ),
    ).resolves.toMatchObject({ replayed: false });
  });

  it("treats social-listening citations as current only at their active same-application pointer", async () => {
    const store = new PostgresLearningPromotionStore(sql);
    const socialActiveId = EvidenceIdSchema.parse(randomUUID());
    const socialOldId = EvidenceIdSchema.parse(randomUUID());
    const socialReplacementId = EvidenceIdSchema.parse(randomUUID());
    const socialDeletedId = EvidenceIdSchema.parse(randomUUID());
    const socialForeignId = EvidenceIdSchema.parse(randomUUID());
    const socialExperimentId = ExperimentIdSchema.parse(randomUUID());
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
    const promoted = LearningPromotionSchema.parse({
      ...pending,
      status: "promoted",
      reasonCodes: [],
      decidedAt: observedAt,
    });
    // Seed a legacy record directly: current admission correctly refuses this
    // mixed stale/foreign citation set, while reevaluation still audits it.
    await sql`
      INSERT INTO learning_promotions (
        application_id, id, experiment_id, request_id, request_sha256,
        status, memory_id, specification, created_at, updated_at
      ) VALUES (
        ${applicationId}, ${promoted.id}, ${promoted.experimentId},
        ${promoted.requestId}, ${promoted.requestSha256}, 'promoted',
        ${promoted.memoryId}, ${sql.json(promoted)}, ${promoted.createdAt},
        ${promoted.decidedAt}
      )
    `;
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
        ${[...promoted.evidenceIds]}::uuid[], '[]'::jsonb,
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
