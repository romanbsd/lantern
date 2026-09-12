import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  lifecycleMeasurementCapability,
  lifecycleMeasurementScope,
} from "@lantern/contracts";
import type { Evidence } from "@lantern/company-model";
import {
  EvidenceIdempotencyConflictError,
  IntegrationConnectionNotFoundError,
  LifecycleMeasurementSnapshotConflictError,
  PostgresApplicationStore,
  PostgresEvidenceStore,
  PostgresExternalActionStore,
  PostgresIntegrationConnectionStore,
  PostgresLifecycleDeliveryStore,
  PostgresLifecycleMeasurementStore,
  canonicalSha256,
} from "@lantern/db";
import { OperatorCommandService } from "../src/operator-command-service.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const HOUR_MS = 60 * 60 * 1_000;

if (!databaseUrl) {
  describe.skip("lifecycle measurement PostgreSQL integration", () => {
    it("requires TEST_DATABASE_URL", () => expect(databaseUrl).toBeUndefined());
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
  let commands: OperatorCommandService;
  let connections: PostgresIntegrationConnectionStore;
  let evidence: PostgresEvidenceStore;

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
      suppressionClasses: ["unsubscribed", "complaint", "hard_bounce"] as const,
      measurement: {
        metricKey: "activation_rate",
        attributionWindowHours: 72,
        guardrailKeys: [],
        evidenceCutoffAt: "2030-01-01T00:00:00.000Z",
      },
      connectionId,
    };
  }

  function planDraft(
    connectionId: string,
    overrides: Record<string, unknown> = {},
  ) {
    return {
      planKey: "onboarding-holdout",
      revision: 1,
      connectionId,
      journeyKey: "onboarding-day-1",
      journeyRevision: 1,
      eligiblePopulationSha256: "a".repeat(64),
      assignedUnit: "account",
      allocation: { treatmentPercent: 90, holdoutPercent: 10 },
      assignmentMethod: "deterministic_hash",
      exposureWindowHours: 168,
      conversionWindowHours: 72,
      primaryMetric: { metricKey: "activation_rate", direction: "increase" },
      guardrails: [],
      minimumSamplePerArm: 500,
      minimumExposureCoveragePercent: 95,
      sampleRatioTolerancePercent: 5,
      dataLatencyAllowanceHours: 48,
      // The horizon the fixtures observe: the 168h exposure window plus the
      // 72h conversion window, so their snapshot is a planned readout.
      stopRule: { kind: "fixed_horizon", horizonHours: 240 },
      ...overrides,
    };
  }

  /**
   * Windows anchored to the real clock: the evaluator fails closed on a
   * provider timestamp beyond clock skew of the server, so a fixed calendar
   * date would make these fixtures time bombs.
   */
  function windowBoundaries(now = Date.now()) {
    const observedAt = new Date(now);
    const conversionWindowEnd = new Date(now - 24 * HOUR_MS);
    const exposureWindowEnd = new Date(
      conversionWindowEnd.getTime() - 72 * HOUR_MS,
    );
    const exposureWindowStart = new Date(
      exposureWindowEnd.getTime() - 168 * HOUR_MS,
    );
    return {
      exposureWindowStart: exposureWindowStart.toISOString(),
      exposureWindowEnd: exposureWindowEnd.toISOString(),
      conversionWindowEnd: conversionWindowEnd.toISOString(),
      observedAt: observedAt.toISOString(),
      computedAt: new Date(now - 6 * HOUR_MS).toISOString(),
    };
  }

  /** One provider per plan key: a connection identity is unique per scope. */
  function providerFor(planKey: string): string {
    return `statsig-${planKey}`;
  }

  function snapshot(
    plan: ReturnType<typeof planDraft>,
    overrides: Record<string, unknown> = {},
  ) {
    const { computedAt, ...windows } = windowBoundaries();
    return {
      provider: providerFor(plan.planKey),
      providerSnapshotId: randomBytes(32).toString("hex"),
      sourceSha256: randomBytes(32).toString("hex"),
      status: "complete",
      planKey: plan.planKey,
      planRevision: plan.revision,
      journeyKey: plan.journeyKey,
      journeyRevision: plan.journeyRevision,
      assignmentMethod: plan.assignmentMethod,
      primaryMetricKey: plan.primaryMetric.metricKey,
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
          method: "two_proportion_z_test",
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
      ...windows,
      ...overrides,
    };
  }

  function ingestRequest(
    applicationId: string,
    connectionId: string,
    options: {
      key?: string;
      plan?: Record<string, unknown>;
      snapshotPatches?: Record<string, unknown>;
    } = {},
  ) {
    const plan = planDraft(connectionId, options.plan ?? {});
    return {
      idempotencyKey: options.key ?? `lifecycle-holdout-${randomUUID()}`,
      plan,
      snapshot: snapshot(plan, {
        sourceEvidenceIds: [sourceEvidence(applicationId)],
        ...(options.snapshotPatches ?? {}),
      }),
    };
  }

  /**
   * A resolvable source record per application: a citation that does not
   * rehydrate in the ingesting application is reported unresolved.
   */
  const sourceEvidenceIds = new Map<string, string>();

  function sourceEvidence(applicationId: string): string {
    const id = sourceEvidenceIds.get(applicationId);
    if (!id) throw new Error("source evidence was not seeded");
    return id;
  }

  async function createConnection(
    applicationId: string,
    planKey = "onboarding-holdout",
  ): Promise<string> {
    const connection = await connections.create(
      applicationId,
      {
        scope: "application",
        provider: providerFor(planKey),
        displayName: "Statsig",
        capabilities: [lifecycleMeasurementCapability],
        secretRef: "STATSIG_CREDENTIAL",
        grantedScopes: [lifecycleMeasurementScope],
        accountIdentity: "acct-1",
        manifestRevision: "statsig-holdout-1",
      },
      operator.id,
    );
    await connections.recordHealth(applicationId, connection.id, {
      status: "healthy",
      code: null,
      message: null,
      retryAt: null,
    });
    return connection.id;
  }

  async function recordEvidence(
    applicationId: string,
    source = "lifecycle:measurement_result",
  ): Promise<Evidence> {
    const id = randomUUID();
    const content = { kind: "lifecycle-measurement-test", id };
    return evidence.record({
      id,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: new Date().toISOString(),
      createdBy: { kind: "service", id: "test" },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [],
      source,
      observedAt: new Date().toISOString(),
      content,
      contentSha256: canonicalSha256(content),
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });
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
      sourceEvidenceIds.set(id, (await recordEvidence(id)).id);
    }
    connections = new PostgresIntegrationConnectionStore(sql);
    commands = new OperatorCommandService(
      new PostgresApplicationStore(sql),
      { list: async () => [] } as never,
      new PostgresExternalActionStore(sql),
      async () => undefined,
      undefined,
      connections,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new PostgresLifecycleDeliveryStore(sql),
      undefined,
      undefined,
      undefined,
      new PostgresLifecycleMeasurementStore(sql),
      evidence,
    );
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end();
  });

  async function seedJourneyRevision(
    applicationId: string,
    connectionId: string,
    revision = 1,
  ): Promise<void> {
    const audienceEvidence = await recordEvidence(
      applicationId,
      "lifecycle:audience_dry_run",
    );
    const draft = { ...journey(connectionId), revision };
    await new PostgresLifecycleDeliveryStore(sql).recordRevision({
      applicationId,
      connectionId,
      journeyKey: draft.journeyKey,
      revision,
      selectionPolicySha256: "e".repeat(64),
      audienceEvidenceId: audienceEvidence.id,
      journey: draft,
      requestId: `journey-revision-${String(revision)}-${randomUUID()}`,
      requestSha256: canonicalSha256(draft),
      createdBy: operator.id,
    });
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

  it("admits an admissible candidate win and lists it", async () => {
    const applicationId = applications.main;
    const connectionId = await createConnection(applicationId);
    await seedJourneyRevision(applicationId, connectionId);

    const request = ingestRequest(applicationId, connectionId, {
      plan: { planKey: "onboarding-holdout" },
    });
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
    // reached the immutable store.
    const rows = await sql<{ content: unknown }[]>`
      SELECT content FROM evidence_records
       WHERE application_id = ${applicationId} AND id = ${result.evidenceId}
    `;
    expect(rows).toHaveLength(1);
    const keys = new Set<string>();
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const item of value) walk(item);
        return;
      }
      if (value === null || typeof value !== "object") return;
      for (const [key, child] of Object.entries(value)) {
        keys.add(key);
        walk(child);
      }
    };
    walk(rows[0]?.content);
    for (const forbidden of [
      "email",
      "userId",
      "userIds",
      "address",
      "phone",
      "deviceToken",
    ]) {
      expect(keys.has(forbidden)).toBe(false);
    }
  });

  it("replays the same request stably and refuses a changed payload", async () => {
    const applicationId = applications.main;
    const planKey = "replay-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);
    const key = `lifecycle-holdout-replay-${randomUUID()}`;
    const request = ingestRequest(applicationId, connectionId, {
      key,
      plan: { planKey },
    });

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
    expect(replay.evidenceId).toBe(first.evidenceId);
    expect(replay.decision).toEqual(first.decision);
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

    const changed = ingestRequest(applicationId, connectionId, {
      key,
      plan: { planKey },
    });
    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        changed,
        operator.id,
      ),
    ).rejects.toBeInstanceOf(EvidenceIdempotencyConflictError);
    expect(await snapshotRows(applicationId, planKey)).toHaveLength(1);
  });

  it("records a contradictory second result as inconclusive and never a win", async () => {
    const applicationId = applications.main;
    const planKey = "contradiction-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);

    const first = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      ingestRequest(applicationId, connectionId, { plan: { planKey } }),
      operator.id,
    );
    expect(first.decision.decision).toBe("candidate_win");

    const second = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      ingestRequest(applicationId, connectionId, {
        plan: { planKey },
        snapshotPatches: {
          observedAt: new Date(Date.now() - HOUR_MS).toISOString(),
        },
      }),
      operator.id,
    );
    expect(second.decision.decision).toBe("inconclusive");
    expect(second.decision.admissible).toBe(false);
    expect(second.decision.issues.map((entry) => entry.code)).toContain(
      "source.contradictory",
    );
    expect(second.decision.allowedUses).toEqual([]);

    const rows = await snapshotRows(applicationId, planKey);
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.decision === "candidate_win")).toHaveLength(
      1,
    );
  });

  it("refuses a different result for the same provider snapshot id", async () => {
    const applicationId = applications.main;
    const planKey = "immutable-result-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);

    const request = ingestRequest(applicationId, connectionId, {
      plan: { planKey },
    });
    await commands.ingestLifecycleMeasurementResult(
      applicationId,
      request,
      operator.id,
    );

    const tampered = {
      ...request,
      idempotencyKey: `lifecycle-holdout-${randomUUID()}`,
      snapshot: {
        ...request.snapshot,
        result: {
          ...request.snapshot.result,
          significance: {
            ...request.snapshot.result.significance,
            pValue: 0.02,
          },
          effect: { ...request.snapshot.result.effect, absoluteEffect: 0.01 },
        },
      },
    };
    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        tampered,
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
    const request = ingestRequest(applicationId, connectionId, {
      plan: { planKey },
    });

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
  });

  it("never admits two candidate wins for one plan revision under a race", async () => {
    const applicationId = applications.main;
    const planKey = "racing-win-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);

    const settled = await Promise.allSettled([
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        ingestRequest(applicationId, connectionId, { plan: { planKey } }),
        operator.id,
      ),
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        ingestRequest(applicationId, connectionId, { plan: { planKey } }),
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

  it("serialises racing different snapshots for one plan revision", async () => {
    const applicationId = applications.main;
    const planKey = "racing-contradiction-plan";
    const connectionId = await createConnection(applicationId, planKey);
    await seedJourneyRevision(applicationId, connectionId);

    const settled = await Promise.allSettled([
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        ingestRequest(applicationId, connectionId, { plan: { planKey } }),
        operator.id,
      ),
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        ingestRequest(applicationId, connectionId, { plan: { planKey } }),
        operator.id,
      ),
    ]);

    // Whatever the interleaving: no request may be admitted as a second win,
    // and a request that lost the race must have decided against the state the
    // winner committed rather than against state it read before the lock.
    for (const entry of settled) {
      if (entry.status === "fulfilled") {
        if (entry.value.decision.decision !== "candidate_win") {
          expect(
            entry.value.decision.issues.map((issue) => issue.code),
          ).toContain("source.contradictory");
        }
      } else {
        expect(entry.reason).toBeInstanceOf(
          LifecycleMeasurementSnapshotConflictError,
        );
      }
    }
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

    const newer = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      ingestRequest(applicationId, connectionId, {
        plan: { planKey, revision: 2 },
      }),
      operator.id,
    );
    expect(newer.decision.decision).toBe("candidate_win");

    const older = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      ingestRequest(applicationId, connectionId, {
        plan: { planKey, revision: 1 },
      }),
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
    const foreignConnectionId = await createConnection(
      foreignApplicationId,
      "foreign-conn",
    );
    const connectionId = await createConnection(
      applicationId,
      "foreign-evidence",
    );
    await seedJourneyRevision(applicationId, connectionId);

    await expect(
      commands.ingestLifecycleMeasurementResult(
        applicationId,
        ingestRequest(applicationId, foreignConnectionId, {
          plan: { planKey: "foreign-conn" },
        }),
        operator.id,
      ),
    ).rejects.toBeInstanceOf(IntegrationConnectionNotFoundError);

    const foreignEvidence = await recordEvidence(foreignApplicationId);
    const result = await commands.ingestLifecycleMeasurementResult(
      applicationId,
      ingestRequest(applicationId, connectionId, {
        plan: { planKey: "foreign-evidence" },
        snapshotPatches: { sourceEvidenceIds: [foreignEvidence.id] },
      }),
      operator.id,
    );
    expect(result.decision.decision).toBe("inconclusive");
    expect(result.decision.issues.map((entry) => entry.code)).toContain(
      "citation.unresolved",
    );
  });
}
