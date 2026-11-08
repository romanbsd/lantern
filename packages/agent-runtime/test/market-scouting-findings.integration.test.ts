import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseCompanyDefinition, type Evidence } from "@lantern/company-model";
import {
  MarketScoutingPolicyConfigSchema,
  PublicDiscussionEvidenceContentSchema,
  publicDiscussionEvidenceSource,
  publicForumProvider,
} from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresEvidenceStore,
  PostgresLifecycleStore,
  PostgresMarketScoutingStore,
  PostgresSocialListeningStore,
  applyMigrations,
} from "@lantern/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import type { ApplicationExecutionState } from "../src/application-execution-state.js";
import { MarketScoutingFindingsProjector } from "../src/market-scouting-findings.js";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("market scouting findings PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () => {
      expect(databaseUrl).toBeUndefined();
    });
  });
} else {
  const schema = `lantern_findings_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "abababab-abab-4bab-8bab-abababababab";
  const applicationId = randomUUID();
  const otherApplicationId = randomUUID();
  const connectionId = randomUUID();
  const otherConnectionId = randomUUID();
  const evidenceId = randomUUID();
  const externalKeySha256 = "a".repeat(64);
  const capturedAt = "2026-11-08T10:00:00.000Z";
  const sourceId = "permies-fungi";
  const policy = MarketScoutingPolicyConfigSchema.parse({
    schemaVersion: 1,
    cadenceHours: 6,
    sources: [
      {
        sourceId,
        channel: "forums",
        provider: publicForumProvider,
        connectionId,
        allowedHosts: ["permies.com"],
        discoveryUrls: ["https://permies.com/forums"],
        queries: ["grow journal"],
        maxSearches: 12,
        maxPageReads: 20,
        maxCandidates: 50,
      },
    ],
    limits: {
      maxSearches: 12,
      maxPageReads: 20,
      maxCandidates: 50,
      maxCycleCostMicros: "500000",
      maxDailyCostMicros: "1000000",
    },
  });
  const policyDigest = canonicalSha256(policy);
  const configuration = {
    verifiedProductClaims: ["grow journal helps with cultivation planning"],
    contentPolicy: { allowedTopics: ["cultivation"], forbiddenTopics: [] },
  };
  const application = {
    id: applicationId,
    companyId,
    status: "active",
    controls: {
      modelActionsEnabled: true,
      externalActionsEnabled: true,
      publishingEnabled: false,
    },
    configuration,
  } as ApplicationExecutionState;

  let setup: ReturnType<typeof postgres> | undefined;
  let sql: ReturnType<typeof postgres> | undefined;
  let scoutingStore: PostgresMarketScoutingStore;
  let socialListening: PostgresSocialListeningStore;
  let projector: MarketScoutingFindingsProjector;
  let lifecycle: PostgresLifecycleStore;
  let projectionApplication: ApplicationExecutionState = application;
  let emergencyStopped = false;
  let afterObservationWrite: (() => Promise<void>) | null = null;
  let failHypothesisOnce = true;
  let hypothesisAttempts = 0;

  function publicMention(input: {
    evidenceId: string;
    key: string;
    capturedAt: string;
    lifecycle?: "active" | "deleted";
    sensitivity?: Evidence["sensitivity"];
  }) {
    const lifecycleState = input.lifecycle ?? "active";
    const title =
      lifecycleState === "active" ? "How do I keep a grow journal?" : null;
    const excerpt =
      lifecycleState === "active"
        ? "How do I keep a grow journal while planning my mushroom cultivation?"
        : null;
    const content = PublicDiscussionEvidenceContentSchema.parse({
      kind: "public_discussion",
      schemaVersion: "1.0.0",
      provider: publicForumProvider,
      sourceId,
      externalKeySha256: input.key,
      sourceUrl: "https://permies.com/t/123/grow-journal",
      query: "local match: grow journal",
      title,
      excerpt,
      sourceRevision: "fixture-r1",
      sourceAuthoritySha256: "b".repeat(64),
      sourceContentSha256: canonicalSha256({ title, excerpt }),
      normalizedContentSha256: canonicalSha256({ title, excerpt }),
      capturedAt: input.capturedAt,
      sourceTime: "2026-11-07T08:00:00.000Z",
      coverage: "original_thread",
      lifecycle: lifecycleState,
      untrusted: true,
    });
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: input.evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: input.capturedAt,
      createdBy: { kind: "service", id: "fixture" },
      traceId: "66666666-6666-4666-8666-666666666666",
      causationId: null,
      correlationId: null,
      provenance: [],
      source: publicDiscussionEvidenceSource,
      observedAt: input.capturedAt,
      content,
      contentSha256: canonicalSha256(content),
      confidence: 1,
      sensitivity: input.sensitivity ?? "public",
      expiresAt: null,
    });
    return {
      companyId,
      applicationId,
      provider: publicForumProvider,
      connectionId,
      externalKeySha256: input.key,
      evidence,
      lifecycle: lifecycleState,
      sourceUpdatedAt: input.capturedAt,
      seenAt: input.capturedAt,
    } as const;
  }

  async function admitAndSettle(
    cycleId: string,
    cycleKey: string,
    ids: string[],
  ) {
    const startedAt = cycleKey;
    await scoutingStore.admitCycle({
      id: cycleId,
      applicationId,
      companyId,
      policyRevision: 1,
      policyDigest,
      cycleKey,
      runId: null,
      scheduleId: null,
      status: "executing",
      startedAt,
      finishedAt: null,
      nextDueAt: "2026-11-08T16:00:00.000Z",
      progress: {},
    });
    const receipt = {
      id: cycleId,
      applicationId,
      policyRevision: 1,
      cycleKey,
      runId: null,
      scheduleId: null,
      status: "completed",
      startedAt,
      finishedAt: "2026-11-08T10:01:00.000Z",
      nextDueAt: "2026-11-08T16:00:00.000Z",
      searchCount: 1,
      pageReadCount: 1,
      candidateCount: ids.length,
      duplicateCount: 0,
      costStatus: "confirmed",
      costMicros: "0",
      policyDigest,
      sources: [
        {
          sourceId,
          channel: "forums",
          provider: publicForumProvider,
          connectionId,
          sourceRevision: "fixture-r1",
          authorityRevision: "authority-r1",
          readiness: "ready",
          outcome: "succeeded",
          coverage: "full",
          queryCount: 1,
          pageReadCount: 1,
          candidateCount: ids.length,
          duplicateCount: 0,
          costStatus: "confirmed",
          costMicros: "0",
          lastAttemptAt: startedAt,
          lastSuccessAt: startedAt,
          latestSourceAt: "2026-11-07T08:00:00.000Z",
          evidenceIds: ids,
          nextDueAt: "2026-11-08T16:00:00.000Z",
          errorCode: null,
          errorSummary: null,
          policyDigest,
        },
      ],
    };
    await scoutingStore.settleCycle(receipt as never);
  }

  beforeAll(async () => {
    const setupClient = postgres(databaseUrl, { max: 1, prepare: false });
    setup = setupClient;
    const staleSchemas = await setupClient<{ schema_name: string }[]>`
      SELECT schema_name FROM information_schema.schemata
       WHERE schema_name LIKE 'lantern_findings_%'
    `;
    for (const stale of staleSchemas)
      await setupClient.unsafe(
        `DROP SCHEMA IF EXISTS ${quote(stale.schema_name)} CASCADE`,
      );
    await setupClient.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setupClient.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await setupClient.unsafe("SELECT pg_advisory_lock(724651990)");
    try {
      const directory = fileURLToPath(
        new URL("../../db/migrations/", import.meta.url),
      );
      await applyMigrations(setup, directory);
    } finally {
      await setupClient.unsafe("SELECT pg_advisory_unlock(724651990)");
    }
    await setup`INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, 'findings-company', 'Findings Company', 'active')`;
    for (const [id, slug, name] of [
      [applicationId, "findings-app", "Findings App"],
      [otherApplicationId, "findings-other", "Findings Other"],
    ]) {
      await setup`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
        VALUES (${id}, ${companyId}, ${slug}, ${name}, 'active', 1000000)`;
    }
    for (const [id, appId] of [
      [connectionId, applicationId],
      [otherConnectionId, otherApplicationId],
    ]) {
      await setup`INSERT INTO integration_connections
        (id, company_id, application_id, scope, provider, display_name,
         capabilities, granted_scopes, account_identity, manifest_revision, created_by)
        VALUES (${id}, ${companyId}, ${appId}, 'application', ${publicForumProvider},
          'Forum fixture', '["marketing.scout"]', '["public_forum.read"]',
          'https://permies.com', 'fixture-r1', 'test')`;
    }
    await setup`INSERT INTO market_scouting_policy_revisions
      (application_id, company_id, revision, config, policy_digest, created_by)
      VALUES (${applicationId}, ${companyId}, 1, ${setupClient.json(policy)}, ${policyDigest}, 'test')`;
    await setup`INSERT INTO market_scouting_policy_heads
      (application_id, company_id, revision, lifecycle, schedule_id,
       activation_request_id, preview_digest)
      VALUES (${applicationId}, ${companyId}, 1, 'active', NULL,
        ${randomUUID()}, ${"c".repeat(64)})`;
    const sqlClient = postgres(databaseUrl, {
      max: 4,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    sql = sqlClient;
    scoutingStore = new PostgresMarketScoutingStore(sqlClient);
    socialListening = new PostgresSocialListeningStore(sqlClient);
    lifecycle = new PostgresLifecycleStore(sqlClient);
    const realHypothesisWriter = lifecycle.createHypothesis.bind(lifecycle);
    const interruptingLifecycle = {
      createObservation: async (
        ...args: Parameters<PostgresLifecycleStore["createObservation"]>
      ) => {
        const observation = await lifecycle.createObservation(...args);
        await afterObservationWrite?.();
        return observation;
      },
      ensureOpportunityCandidate:
        lifecycle.ensureOpportunityCandidate.bind(lifecycle),
      createHypothesis: async (
        ...args: Parameters<PostgresLifecycleStore["createHypothesis"]>
      ) => {
        hypothesisAttempts += 1;
        if (failHypothesisOnce) {
          failHypothesisOnce = false;
          throw new Error(
            "simulated lifecycle interruption after durable opportunity",
          );
        }
        return realHypothesisWriter(...args);
      },
    };
    projector = new MarketScoutingFindingsProjector({
      store: scoutingStore,
      evidence: new PostgresEvidenceStore(sqlClient),
      lifecycle: interruptingLifecycle,
      socialListening,
      loadApplication: async (id) =>
        id === applicationId ? projectionApplication : null,
      isStopped: async () => emergencyStopped,
      logger: { info() {}, warn() {}, error() {} } as never,
      now: () => new Date("2026-11-08T10:02:00.000Z"),
    });
  }, 30_000);

  afterAll(async () => {
    if (sql) await sql.end();
    if (setup) {
      await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
      await setup.end();
    }
  });

  it("recovers partial canonical lifecycle writes and refuses deleted or foreign current-source evidence", async () => {
    if (!sql) throw new Error("PostgreSQL fixture was not initialized");
    await socialListening.recordMention(
      publicMention({ evidenceId, key: externalKeySha256, capturedAt }),
    );
    const firstCycleId = randomUUID();
    await admitAndSettle(firstCycleId, "2026-11-08T10:00:00.000Z", [
      evidenceId,
    ]);

    await projector.runPending();
    expect(hypothesisAttempts).toBe(1);
    let snapshot = await lifecycle.snapshot(applicationId);
    expect(snapshot.observations).toHaveLength(1);
    expect(snapshot.opportunities).toHaveLength(1);
    expect(snapshot.hypotheses).toHaveLength(0);
    expect(
      await scoutingStore.listPendingFindingsProjections(applicationId),
    ).toHaveLength(1);

    await projector.runPending();
    snapshot = await lifecycle.snapshot(applicationId);
    expect(snapshot.observations).toHaveLength(1);
    expect(snapshot.opportunities).toHaveLength(1);
    expect(snapshot.hypotheses).toHaveLength(1);
    expect(snapshot.observations[0]?.evidenceIds).toEqual([evidenceId]);
    expect(snapshot.opportunities[0]?.observationIds).toEqual([
      snapshot.observations[0]?.id,
    ]);
    expect(snapshot.hypotheses[0]?.opportunityIds).toEqual([
      snapshot.opportunities[0]?.id,
    ]);
    const completedCheckpoint = await sql<
      Array<{ findings_projection: unknown }>
    >`
      SELECT findings_projection FROM market_scouting_cycle_state
      WHERE id = ${firstCycleId} AND application_id = ${applicationId}
    `;
    expect(completedCheckpoint[0]?.findings_projection).toMatchObject({
      findingCount: 1,
      rejectedCount: 0,
      findings: [
        {
          evidenceId,
          observationId: snapshot.observations[0]?.id,
          opportunityId: snapshot.opportunities[0]?.id,
          hypothesisId: snapshot.hypotheses[0]?.id,
        },
      ],
    });
    expect(
      await scoutingStore.listPendingFindingsProjections(applicationId),
    ).toHaveLength(0);
    expect(await scoutingStore.listCurrentFindings(applicationId)).toHaveLength(
      1,
    );

    const tombstoneId = randomUUID();
    await socialListening.recordMention(
      publicMention({
        evidenceId: tombstoneId,
        key: externalKeySha256,
        capturedAt: "2026-11-08T10:03:00.000Z",
        lifecycle: "deleted",
      }),
    );
    const staleCycleId = randomUUID();
    await admitAndSettle(staleCycleId, "2026-11-08T10:04:00.000Z", [
      evidenceId,
    ]);
    await projector.runPending();
    const staleCheckpoint = await sql<Array<{ findings_projection: unknown }>>`
      SELECT findings_projection FROM market_scouting_cycle_state
      WHERE id = ${staleCycleId} AND application_id = ${applicationId}
    `;
    expect(staleCheckpoint[0]?.findings_projection).toMatchObject({
      findingCount: 0,
      rejectedCount: 1,
      findings: [],
    });
    expect(await scoutingStore.listCurrentFindings(applicationId)).toHaveLength(
      0,
    );
    snapshot = await lifecycle.snapshot(applicationId);
    expect(snapshot.observations).toHaveLength(1);
    expect(snapshot.opportunities).toHaveLength(1);
    expect(snapshot.hypotheses).toHaveLength(1);

    const foreignKey = "d".repeat(64);
    const foreignEvidenceId = randomUUID();
    await socialListening.recordMention({
      ...publicMention({
        evidenceId: foreignEvidenceId,
        key: foreignKey,
        capturedAt: "2026-11-08T10:05:00.000Z",
      }),
      applicationId: otherApplicationId,
      evidence: {
        ...publicMention({
          evidenceId: foreignEvidenceId,
          key: foreignKey,
          capturedAt: "2026-11-08T10:05:00.000Z",
        }).evidence,
        applicationId: otherApplicationId,
      },
      connectionId: otherConnectionId,
    });
    const foreignCycleId = randomUUID();
    await admitAndSettle(foreignCycleId, "2026-11-08T10:06:00.000Z", [
      foreignEvidenceId,
    ]);
    await projector.runPending();
    const foreignProjection = await sql<
      Array<{ findings_projection: unknown }>
    >`
      SELECT findings_projection FROM market_scouting_cycle_state
      WHERE id = ${foreignCycleId} AND application_id = ${applicationId}
    `;
    expect(foreignProjection[0]?.findings_projection).toMatchObject({
      findingCount: 0,
      rejectedCount: 1,
      findings: [],
    });
    snapshot = await lifecycle.snapshot(applicationId);
    expect(snapshot.observations).toHaveLength(1);
    expect(snapshot.opportunities).toHaveLength(1);
    expect(snapshot.hypotheses).toHaveLength(1);
    expect(
      await scoutingStore.listPendingFindingsProjections(applicationId),
    ).toHaveLength(0);
  });

  it("defers persisted findings while paused, stopped, or on changed product claims", async () => {
    const guardedEvidenceId = randomUUID();
    const guardedKey = "e".repeat(64);
    const guardedCapturedAt = "2026-11-08T10:07:00.000Z";
    await socialListening.recordMention(
      publicMention({
        evidenceId: guardedEvidenceId,
        key: guardedKey,
        capturedAt: guardedCapturedAt,
      }),
    );
    const cycleId = randomUUID();
    const cycleKey = "2026-11-08T10:07:00.000Z";
    await admitAndSettle(cycleId, cycleKey, [guardedEvidenceId]);
    const originalSnapshot = await lifecycle.snapshot(applicationId);

    projectionApplication = { ...application, status: "paused" };
    await projector.runPending();
    expect(
      await scoutingStore.listPendingFindingsProjections(applicationId),
    ).toHaveLength(1);
    expect(await lifecycle.snapshot(applicationId)).toEqual(originalSnapshot);

    projectionApplication = application;
    emergencyStopped = true;
    await projector.runPending();
    expect(
      await scoutingStore.listPendingFindingsProjections(applicationId),
    ).toHaveLength(1);
    expect(await lifecycle.snapshot(applicationId)).toEqual(originalSnapshot);

    emergencyStopped = false;
    afterObservationWrite = async () => {
      projectionApplication = {
        ...application,
        configuration: {
          ...application.configuration,
          verifiedProductClaims: ["a different claim"],
        },
      };
    };
    await projector.runPending();
    expect(
      await scoutingStore.listPendingFindingsProjections(applicationId),
    ).toHaveLength(1);
    const interrupted = await lifecycle.snapshot(applicationId);
    expect(interrupted.observations).toHaveLength(
      originalSnapshot.observations.length + 1,
    );
    expect(interrupted.opportunities).toHaveLength(
      originalSnapshot.opportunities.length,
    );
    expect(interrupted.hypotheses).toHaveLength(
      originalSnapshot.hypotheses.length,
    );

    afterObservationWrite = null;
    projectionApplication = application;
    await projector.runPending();
    expect(
      await scoutingStore.listPendingFindingsProjections(applicationId),
    ).toHaveLength(0);
    const resumed = await lifecycle.snapshot(applicationId);
    expect(resumed.observations).toHaveLength(
      originalSnapshot.observations.length + 1,
    );
    expect(resumed.opportunities).toHaveLength(
      originalSnapshot.opportunities.length + 1,
    );
    expect(resumed.hypotheses).toHaveLength(
      originalSnapshot.hypotheses.length + 1,
    );
    const guardedObservation = resumed.observations.find((observation) =>
      observation.evidenceIds.includes(guardedEvidenceId),
    );
    expect(guardedObservation).toBeDefined();
    const guardedOpportunity = resumed.opportunities.find((opportunity) =>
      opportunity.observationIds.includes(guardedObservation!.id),
    );
    expect(guardedOpportunity).toBeDefined();
    const guardedHypothesis = resumed.hypotheses.find((hypothesis) =>
      hypothesis.opportunityIds.includes(guardedOpportunity!.id),
    );
    expect(guardedHypothesis).toBeDefined();
  });
}
