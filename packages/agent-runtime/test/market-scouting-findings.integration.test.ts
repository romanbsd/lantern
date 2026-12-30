import { ApplicationConfigurationSchema } from "@lantern/contracts";
import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { publicForumSourceProfile } from "@lantern/adapters/public-forum-source-profile";
import { parseCompanyDefinition, type Evidence } from "@lantern/company-model";
import {
  EvidenceIdSchema,
  MarketScoutingPolicyConfigSchema,
  PublicDiscussionEvidenceContentSchema,
  publicDiscussionEvidenceSource,
  publicForumProvider,
} from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresEvidenceStore,
  PostgresIntegrationConnectionStore,
  PostgresLifecycleStore,
  PostgresMarketScoutingStore,
  PostgresSocialListeningStore,
  applyMigrations,
} from "@lantern/db";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import type { ApplicationExecutionState } from "../src/application-execution-state.js";
import { MarketScoutingFindingsProjector } from "../src/market-scouting-findings.js";
import { createPublicForumMarketScoutingSourceExecutor } from "../src/market-scouting-public-forum.js";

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
  const foreignCompanyId = "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd";
  const applicationId = randomUUID();
  const otherApplicationId = randomUUID();
  const connectionId = randomUUID();
  const otherConnectionId = randomUUID();
  const evidenceId = randomUUID();
  const externalKeySha256 = "a".repeat(64);
  const capturedAt = "2026-11-08T10:00:00.000Z";
  const sourceId = publicForumSourceProfile.sourceId;
  const policy = MarketScoutingPolicyConfigSchema.parse({
    schemaVersion: 1,
    cadenceHours: 6,
    sources: [
      {
        sourceId,
        channel: "forums",
        provider: publicForumProvider,
        connectionId,
        allowedHosts: [...publicForumSourceProfile.allowedHosts],
        discoveryUrls: [...publicForumSourceProfile.discoveryUrls],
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
  const otherPolicy = MarketScoutingPolicyConfigSchema.parse({
    ...policy,
    sources: policy.sources.map((source) => ({
      ...source,
      connectionId: otherConnectionId,
    })),
  });
  const otherPolicyDigest = canonicalSha256(otherPolicy);
  const changedPolicy = MarketScoutingPolicyConfigSchema.parse({
    ...policy,
    cadenceHours: 12,
  });
  const changedPolicyDigest = canonicalSha256(changedPolicy);
  const verifiedProductClaims = [
    "grow journal helps with cultivation planning",
  ];
  const configuration = ApplicationConfigurationSchema.parse({
    productSummary: "A journal for cultivation planning.",
    verifiedProductClaims,
    contentPolicy: { allowedTopics: ["cultivation"], forbiddenTopics: [] },
    contentReviewPolicy: { claimSensitivePhrases: [] },
  });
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
  } satisfies ApplicationExecutionState;

  let setup: ReturnType<typeof postgres> | undefined;
  let sql: ReturnType<typeof postgres> | undefined;
  let scoutingStore: PostgresMarketScoutingStore;
  let socialListening: PostgresSocialListeningStore;
  let projector: MarketScoutingFindingsProjector;
  let lifecycle: PostgresLifecycleStore;
  let projectionApplication: ApplicationExecutionState = application;
  let emergencyStopped = false;
  let afterObservationWrite: (() => Promise<void>) | null = null;
  let afterOpportunityWrite: (() => Promise<void>) | null = null;
  let failHypothesisOnce = true;
  let hypothesisAttempts = 0;
  let firepandaFixtureDirectory: string | undefined;

  afterEach(() => {
    projectionApplication = application;
    emergencyStopped = false;
    afterObservationWrite = null;
    afterOpportunityWrite = null;
  });
  async function createFirepandaSearchFixture() {
    const directory = await mkdtemp(join(tmpdir(), "lantern-findings-search-"));
    const command = join(directory, "firepanda-fixture");
    const payload = {
      success: true,
      data: {
        web: [
          {
            title: "How to keep a grow journal",
            url: "https://permies.com/t/255615/grow-journal",
            description:
              "A detailed discussion about keeping a grow journal for mushroom cultivation.",
          },
        ],
      },
    };
    const source = `#!${process.execPath}
const readline = require("node:readline");
const payload = ${JSON.stringify(payload)};
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let request;
  try { request = JSON.parse(line); } catch { return; }
  if (!Object.hasOwn(request, "id")) return;
  let result;
  if (request.method === "initialize") result = {
    protocolVersion: "2025-03-26", capabilities: { tools: {} },
    serverInfo: { name: "fixture", version: "1" },
  };
  else if (request.method === "tools/list") result = { tools: [{
    name: "search", description: "search", inputSchema: {
      type: "object", properties: { query: { type: "string" }, limit: { type: "integer" }, timeout: { type: "integer" } },
    },
  }] };
  else if (request.method === "tools/call") result = {
    content: [{ type: "text", text: JSON.stringify(payload) }], isError: false,
  };
  if (result) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\\n");
});
`;
    await writeFile(command, source, { mode: 0o700 });
    await chmod(command, 0o700);
    firepandaFixtureDirectory = directory;
    return command;
  }

  function publicMention(input: {
    evidenceId: string;
    key: string;
    capturedAt: string;
    evidenceCompanyId?: string;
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
      companyId: input.evidenceCompanyId ?? companyId,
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

  type CycleFixtureOptions = {
    applicationId?: string;
    policyRevision?: number;
    policyDigest?: string;
    connectionId?: string;
  };

  async function admitCycleState(
    cycleId: string,
    cycleKey: string,
    options: CycleFixtureOptions = {},
  ) {
    const scopedApplicationId = options.applicationId ?? applicationId;
    const policyRevision = options.policyRevision ?? 1;
    const cyclePolicyDigest = options.policyDigest ?? policyDigest;
    const startedAt = cycleKey;
    await scoutingStore.admitCycle({
      id: cycleId,
      applicationId: scopedApplicationId,
      companyId,
      policyRevision,
      policyDigest: cyclePolicyDigest,
      cycleKey,
      runId: null,
      scheduleId: null,
      status: "executing",
      startedAt,
      finishedAt: null,
      nextDueAt: "2026-11-08T16:00:00.000Z",
      progress: {},
    });
  }

  async function admitAndSettle(
    cycleId: string,
    cycleKey: string,
    ids: string[],
    options: CycleFixtureOptions = {},
  ) {
    const scopedApplicationId = options.applicationId ?? applicationId;
    const policyRevision = options.policyRevision ?? 1;
    const cyclePolicyDigest = options.policyDigest ?? policyDigest;
    const sourceConnectionId = options.connectionId ?? connectionId;
    await admitCycleState(cycleId, cycleKey, options);
    const startedAt = cycleKey;
    const receipt = {
      id: cycleId,
      applicationId: scopedApplicationId,
      policyRevision,
      cycleKey,
      runId: null,
      scheduleId: null,
      status: "completed",
      startedAt,
      finishedAt: new Date(Date.parse(startedAt) + 60_000).toISOString(),
      nextDueAt: "2026-11-08T16:00:00.000Z",
      searchCount: 1,
      pageReadCount: 1,
      candidateCount: ids.length,
      duplicateCount: 0,
      costStatus: "confirmed",
      costMicros: "0",
      policyDigest: cyclePolicyDigest,
      sources: [
        {
          sourceId,
          channel: "forums",
          provider: publicForumProvider,
          connectionId: sourceConnectionId,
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
          policyDigest: cyclePolicyDigest,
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
    await setup`INSERT INTO companies (id, slug, name, status)
      VALUES (${foreignCompanyId}, 'findings-foreign-company', 'Findings Foreign Company', 'active')`;
    for (const [id, slug, name] of [
      [applicationId, "findings-app", "Findings App"],
      [otherApplicationId, "findings-other", "Findings Other"],
    ] as const) {
      await setup`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
        VALUES (${id}, ${companyId}, ${slug}, ${name}, 'active', 1000000)`;
    }
    await setup`INSERT INTO application_controls
      (application_id, external_actions_enabled, model_actions_enabled, publishing_enabled)
      VALUES (${applicationId}, true, true, false),
             (${otherApplicationId}, true, true, false)`;
    for (const [id, appId] of [
      [connectionId, applicationId],
      [otherConnectionId, otherApplicationId],
    ] as const) {
      await setup`INSERT INTO integration_connections
        (id, company_id, application_id, scope, provider, display_name,
         capabilities, granted_scopes, account_identity, manifest_revision,
         enabled, health_status, created_by)
        VALUES (${id}, ${companyId}, ${appId}, 'application', ${publicForumProvider},
          'Forum fixture', '["marketing.scout"]', '["public_forum.read"]',
          'https://permies.com', 'permies-public-read-2026-11-08-v1',
          true, 'healthy', 'test')`;
    }
    await setup`INSERT INTO market_scouting_policy_revisions
      (application_id, company_id, revision, config, policy_digest, created_by)
      VALUES (${applicationId}, ${companyId}, 1, ${setupClient.json(policy)}, ${policyDigest}, 'test')`;
    await setup`INSERT INTO market_scouting_policy_heads
      (application_id, company_id, revision, lifecycle, schedule_id,
       activation_request_id, preview_digest)
      VALUES (${applicationId}, ${companyId}, 1, 'active', NULL,
        ${randomUUID()}, ${"c".repeat(64)})`;
    await setup`INSERT INTO market_scouting_policy_revisions
      (application_id, company_id, revision, config, policy_digest, created_by)
      VALUES (${otherApplicationId}, ${companyId}, 1, ${setupClient.json(otherPolicy)}, ${otherPolicyDigest}, 'test')`;
    await setup`INSERT INTO market_scouting_policy_heads
      (application_id, company_id, revision, lifecycle, schedule_id,
       activation_request_id, preview_digest)
      VALUES (${otherApplicationId}, ${companyId}, 1, 'paused', NULL,
        ${randomUUID()}, ${"d".repeat(64)})`;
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
      ensureOpportunityCandidate: async (
        ...args: Parameters<
          PostgresLifecycleStore["ensureOpportunityCandidate"]
        >
      ) => {
        const result = await lifecycle.ensureOpportunityCandidate(...args);
        await afterOpportunityWrite?.();
        return result;
      },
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
    if (firepandaFixtureDirectory)
      await rm(firepandaFixtureDirectory, { recursive: true, force: true });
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
    const firstCycleKey = "2026-11-08T10:00:00.000Z";
    await admitCycleState(firstCycleId, firstCycleKey);
    expect(await scoutingStore.countActiveCycles(applicationId)).toBe(1);
    await admitAndSettle(firstCycleId, firstCycleKey, [evidenceId]);
    expect(await scoutingStore.countActiveCycles(applicationId)).toBe(0);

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
    expect(
      await scoutingStore.listCurrentFindings(applicationId, {
        currentVerifiedClaims: verifiedProductClaims,
      }),
    ).toHaveLength(1);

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
    expect(
      await scoutingStore.listCurrentFindings(applicationId, {
        currentVerifiedClaims: verifiedProductClaims,
      }),
    ).toHaveLength(0);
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

  it("projects actual internally classified forum evidence and returns the linked current finding", async () => {
    if (!sql) throw new Error("PostgreSQL fixture was not initialized");
    const firepandaCommand = await createFirepandaSearchFixture();
    const cycleId = randomUUID();
    const cycleKey = "2026-11-08T10:09:00.000Z";
    const sourceExecutor = createPublicForumMarketScoutingSourceExecutor({
      authority: {
        connections: new PostgresIntegrationConnectionStore(sql),
        applicationCompanyId: async (id) => {
          const rows = await sql!<Array<{ company_id: string }>>`
            SELECT company_id::text FROM applications WHERE id = ${id}
          `;
          const resolvedCompanyId: unknown = rows[0]?.company_id;
          return typeof resolvedCompanyId === "string"
            ? resolvedCompanyId
            : null;
        },
      },
      firepandaCommand,
      firepandaLightpandaCommand: "/usr/bin/true",
      isCurrentPolicy: async ({
        applicationId: checkedApplicationId,
        companyId: checkedCompanyId,
        policyRevision,
        policyDigest: checkedPolicyDigest,
      }) => {
        const current = await scoutingStore.getPolicy(checkedApplicationId);
        return (
          current?.applicationId === checkedApplicationId &&
          current.companyId === checkedCompanyId &&
          current.lifecycle === "active" &&
          current.revision === policyRevision &&
          current.policyDigest === checkedPolicyDigest
        );
      },
      socialListening,
      loadApplication: async (id) =>
        id === applicationId ? projectionApplication : null,
      isStopped: async () => false,
      logger: { info() {}, warn() {}, error() {} } as never,
      now: () => new Date(cycleKey),
      readerDependencies: {
        now: () => new Date(cycleKey),
        lookup: async () => [{ address: "8.8.8.8", family: 4 }],
        request: async (url) => ({
          statusCode: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
          body: (async function* () {
            const html = url.pathname.startsWith("/t/")
              ? "<html><body><main><article>How do I keep a grow journal while planning mushroom cultivation? I want a reliable way to track each step and review what changed over time.</article></main></body></html>"
              : '<html><body><a href="/t/255615/grow-journal">How to keep a grow journal for mushroom cultivation</a></body></html>';
            yield Buffer.from(html);
          })(),
          close: async () => undefined,
        }),
      },
    });

    const collected = await sourceExecutor.executeSource({
      applicationId,
      companyId,
      runId: randomUUID(),
      cycleKey,
      policyRevision: 1,
      policyDigest,
      source: policy.sources[0]!,
      remaining: {
        searches: 12,
        pageReads: 20,
        candidates: 50,
        maxCostMicros: "500000",
      },
      signal: new AbortController().signal,
    });
    expect(collected).toMatchObject({
      outcome: "succeeded",
      searchCount: 1,
      candidateCount: 1,
      coverage: "full",
    });
    expect(collected.evidenceIds).toHaveLength(1);
    const [collectedEvidenceId] = collected.evidenceIds;
    const evidenceStore = new PostgresEvidenceStore(sql);
    const storedEvidence = await evidenceStore.getManyForModel(applicationId, [
      collectedEvidenceId!,
    ]);
    expect(storedEvidence).toHaveLength(1);
    expect(storedEvidence[0]).toMatchObject({
      id: collectedEvidenceId,
      applicationId,
      companyId,
      source: publicDiscussionEvidenceSource,
      sensitivity: "internal",
    });
    const storedContent = PublicDiscussionEvidenceContentSchema.parse(
      storedEvidence[0]!.content,
    );
    expect(storedContent.sourceAuthoritySha256).toMatch(/^[a-f0-9]{64}$/);
    expect(storedContent.lifecycle).toBe("active");
    expect(storedContent.query).toBe("Firepanda search: grow journal");
    const currentPointer = await socialListening.getMentionEvidenceState(
      applicationId,
      publicForumProvider,
      storedContent.externalKeySha256,
    );
    expect(currentPointer).toMatchObject({
      evidenceId: collectedEvidenceId,
      lifecycle: "active",
      sourceUpdatedAt: cycleKey,
    });

    await admitAndSettle(cycleId, cycleKey, collected.evidenceIds);
    failHypothesisOnce = false;
    await projector.runPending();
    const snapshot = await lifecycle.snapshot(applicationId);
    const observation = snapshot.observations.find((item) =>
      item.evidenceIds.includes(EvidenceIdSchema.parse(collectedEvidenceId)!),
    );
    expect(observation).toBeDefined();
    const opportunity = snapshot.opportunities.find((item) =>
      item.observationIds.includes(observation!.id),
    );
    expect(opportunity).toBeDefined();
    const hypothesis = snapshot.hypotheses.find((item) =>
      item.opportunityIds.includes(opportunity!.id),
    );
    expect(hypothesis).toBeDefined();
    const currentClaim = verifiedProductClaims[0]!;
    const withdrawnClaim = "journal cultivation";
    const withdrawnCycleId = randomUUID();
    const withdrawnCycleKey = "2026-11-08T10:10:00.000Z";
    projectionApplication = {
      ...application,
      configuration: {
        ...application.configuration,
        verifiedProductClaims: [withdrawnClaim],
      },
    };
    await admitAndSettle(withdrawnCycleId, withdrawnCycleKey, [
      collectedEvidenceId!,
    ]);
    await projector.runPending();
    expect(
      await scoutingStore.listCurrentFindings(applicationId, {
        currentVerifiedClaims: [withdrawnClaim],
      }),
    ).toContainEqual(expect.objectContaining({ claim: withdrawnClaim }));
    const newestWithBothClaims = await scoutingStore.listCurrentFindings(
      applicationId,
      {
        limit: 1,
        currentVerifiedClaims: [currentClaim, withdrawnClaim],
      },
    );
    expect(newestWithBothClaims).toHaveLength(1);
    expect(newestWithBothClaims[0]?.claim).toBe(withdrawnClaim);

    projectionApplication = application;
    const filteredBeforeLimit = await scoutingStore.listCurrentFindings(
      applicationId,
      { limit: 1, currentVerifiedClaims: [currentClaim] },
    );
    expect(filteredBeforeLimit).toHaveLength(1);
    expect(filteredBeforeLimit[0]?.claim).toBe(currentClaim);
    expect(
      await scoutingStore.listCurrentFindings(applicationId, {
        currentVerifiedClaims: [],
      }),
    ).toEqual([]);

    const findings = await scoutingStore.listCurrentFindings(applicationId, {
      currentVerifiedClaims: [currentClaim],
    });
    expect(findings).toContainEqual(
      expect.objectContaining({
        evidenceId: collectedEvidenceId,
        observationId: observation!.id,
        opportunityId: opportunity!.id,
        hypothesisId: hypothesis!.id,
      }),
    );

    await sql`
      UPDATE evidence_records SET expires_at = clock_timestamp() - interval '1 second'
      WHERE application_id = ${applicationId} AND id = ${collectedEvidenceId!}
    `;
    expect(
      (
        await scoutingStore.listCurrentFindings(applicationId, {
          currentVerifiedClaims: [currentClaim],
        })
      ).some((finding) => finding.evidenceId === collectedEvidenceId),
    ).toBe(false);
  });

  it("refuses current hydrated evidence owned by another company", async () => {
    if (!sql) throw new Error("PostgreSQL fixture was not initialized");
    const foreignEvidenceId = randomUUID();
    const foreignEvidenceKey = "9".repeat(64);
    const foreignCycleId = randomUUID();
    const foreignCycleKey = "2026-11-08T10:06:10.000Z";
    await socialListening.recordMention(
      publicMention({
        evidenceId: foreignEvidenceId,
        key: foreignEvidenceKey,
        capturedAt: foreignCycleKey,
        evidenceCompanyId: foreignCompanyId,
      }),
    );

    const evidenceStore = new PostgresEvidenceStore(sql);
    const hydrated = await evidenceStore.getManyForModel(applicationId, [
      foreignEvidenceId,
    ]);
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0]).toMatchObject({
      id: foreignEvidenceId,
      applicationId,
      companyId: foreignCompanyId,
      source: publicDiscussionEvidenceSource,
      sensitivity: "public",
    });
    const currentPointer = await socialListening.getMentionEvidenceState(
      applicationId,
      publicForumProvider,
      foreignEvidenceKey,
    );
    expect(currentPointer).toMatchObject({
      evidenceId: foreignEvidenceId,
      lifecycle: "active",
      sourceUpdatedAt: foreignCycleKey,
    });
    await admitAndSettle(foreignCycleId, foreignCycleKey, [foreignEvidenceId]);

    const before = await lifecycle.snapshot(applicationId);
    await projector.runPending();
    expect(await lifecycle.snapshot(applicationId)).toEqual(before);
    expect(
      await scoutingStore.listPendingFindingsProjections(applicationId),
    ).toHaveLength(0);
    const checkpoint = await sql<Array<{ findings_projection: unknown }>>`
      SELECT findings_projection FROM market_scouting_cycle_state
      WHERE id = ${foreignCycleId} AND application_id = ${applicationId}
    `;
    expect(checkpoint[0]?.findings_projection).toMatchObject({
      disposition: "projected",
      findingCount: 0,
      rejectedCount: 1,
      findings: [],
    });
  });

  it("defers persisted findings while paused, stopped, or on changed product claims", async () => {
    const guardedEvidenceId = EvidenceIdSchema.parse(randomUUID());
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

  it("stops when content policy changes after an opportunity and safely rejects it on resume", async () => {
    if (!sql) throw new Error("PostgreSQL fixture was not initialized");
    const guardedEvidenceId = EvidenceIdSchema.parse(randomUUID());
    const guardedCycleId = randomUUID();
    const guardedCycleKey = "2026-11-08T10:08:00.000Z";
    await socialListening.recordMention(
      publicMention({
        evidenceId: guardedEvidenceId,
        key: "f".repeat(64),
        capturedAt: guardedCycleKey,
      }),
    );
    await admitAndSettle(guardedCycleId, guardedCycleKey, [guardedEvidenceId]);
    const originalSnapshot = await lifecycle.snapshot(applicationId);
    const restrictedApplication = {
      ...application,
      configuration: {
        ...application.configuration,
        contentPolicy: {
          ...application.configuration.contentPolicy,
          forbiddenTopics: ["cultivation"],
        },
      },
    } as ApplicationExecutionState;
    afterOpportunityWrite = async () => {
      projectionApplication = restrictedApplication;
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
      originalSnapshot.opportunities.length + 1,
    );
    expect(interrupted.hypotheses).toHaveLength(
      originalSnapshot.hypotheses.length,
    );
    const guardedObservation = interrupted.observations.find((observation) =>
      observation.evidenceIds.includes(guardedEvidenceId),
    );
    expect(guardedObservation).toBeDefined();
    const guardedOpportunity = interrupted.opportunities.find((opportunity) =>
      opportunity.observationIds.includes(guardedObservation!.id),
    );
    expect(guardedOpportunity).toBeDefined();
    afterOpportunityWrite = null;
    await projector.runPending();
    expect(
      await scoutingStore.listPendingFindingsProjections(applicationId),
    ).toHaveLength(0);
    const resumed = await lifecycle.snapshot(applicationId);
    expect(resumed.observations).toHaveLength(interrupted.observations.length);
    expect(resumed.opportunities).toHaveLength(
      interrupted.opportunities.length,
    );
    expect(resumed.hypotheses).toHaveLength(interrupted.hypotheses.length);
    expect(
      resumed.hypotheses.some((hypothesis) =>
        hypothesis.opportunityIds.includes(guardedOpportunity!.id),
      ),
    ).toBe(false);
    const checkpoint = await sql<Array<{ findings_projection: unknown }>>`
      SELECT findings_projection FROM market_scouting_cycle_state
      WHERE id = ${guardedCycleId} AND application_id = ${applicationId}
    `;
    expect(checkpoint[0]?.findings_projection).toMatchObject({
      disposition: "projected",
      findingCount: 0,
      rejectedCount: 1,
      findings: [],
    });
  });

  it("resumes a paused capture under a newly active revision with the exact same policy digest", async () => {
    if (!setup) throw new Error("PostgreSQL fixture was not initialized");
    const resumeEvidenceId = randomUUID();
    const resumeKey = "b".repeat(64);
    const resumeCycleId = randomUUID();
    const resumeCycleKey = "2026-11-08T11:00:00.000Z";
    await socialListening.recordMention(
      publicMention({
        evidenceId: resumeEvidenceId,
        key: resumeKey,
        capturedAt: resumeCycleKey,
      }),
    );
    await admitAndSettle(resumeCycleId, resumeCycleKey, [resumeEvidenceId]);

    await setup`UPDATE market_scouting_policy_heads
      SET lifecycle = 'paused', updated_at = now()
      WHERE application_id = ${applicationId}`;
    await projector.runPending();
    expect(
      await scoutingStore.listPendingFindingsProjections(applicationId),
    ).toHaveLength(1);
    expect(
      await scoutingStore.listPendingFindingsProjections(
        undefined,
        100,
        undefined,
        true,
      ),
    ).toHaveLength(0);

    await setup`INSERT INTO market_scouting_policy_revisions
      (application_id, company_id, revision, config, policy_digest, created_by)
      VALUES (${applicationId}, ${companyId}, 2, ${setup.json(policy)}, ${policyDigest}, 'test')`;
    await setup`UPDATE market_scouting_policy_heads
      SET revision = 2, lifecycle = 'active', updated_at = now()
      WHERE application_id = ${applicationId}`;
    await projector.runPending();

    expect(
      await scoutingStore.listPendingFindingsProjections(applicationId),
    ).toHaveLength(0);
    const checkpoint = await sql!<Array<{ findings_projection: unknown }>>`
      SELECT findings_projection
        FROM market_scouting_cycle_state
       WHERE id = ${resumeCycleId} AND application_id = ${applicationId}
    `;
    expect(checkpoint[0]?.findings_projection).toMatchObject({
      disposition: "projected",
      authorizingPolicyRevision: 2,
      supersededByPolicyRevision: null,
      supersededReason: null,
    });
  });

  it("resumes same-policy captures and retires incompatible backlog without paused-app starvation", async () => {
    if (!sql) throw new Error("PostgreSQL fixture was not initialized");
    const staleCycleIds: string[] = [];
    const oldStart = Date.parse("2026-11-08T01:00:00.000Z");
    for (let index = 0; index < 101; index += 1) {
      const cycleId = randomUUID();
      staleCycleIds.push(cycleId);
      const cycleKey = new Date(oldStart + index * 1_000).toISOString();
      await admitAndSettle(cycleId, cycleKey, [evidenceId], {
        policyRevision: 2,
        policyDigest,
      });
    }

    const pausedStart = Date.parse("2026-11-08T00:00:00.000Z");
    for (let index = 0; index < 110; index += 1) {
      const cycleKey = new Date(pausedStart + index * 1_000).toISOString();
      await admitAndSettle(randomUUID(), cycleKey, [], {
        applicationId: otherApplicationId,
        policyDigest: otherPolicyDigest,
        connectionId: otherConnectionId,
      });
    }

    await setup!`INSERT INTO market_scouting_policy_revisions
      (application_id, company_id, revision, config, policy_digest, created_by)
      VALUES (${applicationId}, ${companyId}, 3, ${setup!.json(changedPolicy)}, ${changedPolicyDigest}, 'test')`;
    await setup!`UPDATE market_scouting_policy_heads
      SET revision = 3, preview_digest = ${"f".repeat(64)}, updated_at = now()
      WHERE application_id = ${applicationId}`;

    const latestEvidenceId = EvidenceIdSchema.parse(randomUUID());
    const latestKey = "f".repeat(64);
    await socialListening.recordMention(
      publicMention({
        evidenceId: latestEvidenceId,
        key: latestKey,
        capturedAt: "2026-11-08T12:00:00.000Z",
      }),
    );
    const latestCycleId = randomUUID();
    await admitAndSettle(
      latestCycleId,
      "2026-11-08T12:00:00.000Z",
      [latestEvidenceId],
      { policyRevision: 3, policyDigest: changedPolicyDigest },
    );

    const eligibleQueue = await scoutingStore.listPendingFindingsProjections(
      undefined,
      100,
      undefined,
      true,
    );
    expect(eligibleQueue).toHaveLength(100);
    expect(
      eligibleQueue.every((cycle) => cycle.applicationId === applicationId),
    ).toBe(true);
    expect(
      await scoutingStore.listPendingFindingsProjections(
        otherApplicationId,
        200,
      ),
    ).toHaveLength(110);

    await projector.runPending(100);
    expect(
      await scoutingStore.listPendingFindingsProjections(applicationId),
    ).toHaveLength(2);
    await projector.runPending(100);
    expect(
      await scoutingStore.listPendingFindingsProjections(applicationId),
    ).toHaveLength(0);
    expect(
      await scoutingStore.listPendingFindingsProjections(
        undefined,
        100,
        undefined,
        true,
      ),
    ).toHaveLength(0);
    expect(
      await scoutingStore.listPendingFindingsProjections(
        otherApplicationId,
        200,
      ),
    ).toHaveLength(110);

    const retiredRows = await sql<Array<{ findings_projection: unknown }>>`
      SELECT findings_projection
        FROM market_scouting_cycle_state
       WHERE application_id = ${applicationId}
         AND id = ANY(${staleCycleIds}::uuid[])
    `;
    expect(retiredRows).toHaveLength(101);
    expect(
      retiredRows.every(
        (row) =>
          (row.findings_projection as { disposition?: string }).disposition ===
          "superseded",
      ),
    ).toBe(true);
    const currentCheckpoint = await sql<
      Array<{ findings_projection: unknown }>
    >`
      SELECT findings_projection
        FROM market_scouting_cycle_state
       WHERE id = ${latestCycleId} AND application_id = ${applicationId}
    `;
    expect(currentCheckpoint[0]?.findings_projection).toMatchObject({
      disposition: "projected",
      authorizingPolicyRevision: 3,
      supersededByPolicyRevision: null,
    });
    const snapshot = await lifecycle.snapshot(applicationId);
    const latestObservation = snapshot.observations.find((observation) =>
      observation.evidenceIds.includes(latestEvidenceId),
    );
    expect(latestObservation).toBeDefined();
    expect(
      snapshot.opportunities.some((opportunity) =>
        opportunity.observationIds.includes(latestObservation!.id),
      ),
    ).toBe(true);
  }, 30_000);
}
