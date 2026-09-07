import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ApplicationConfigurationSchema,
  CreateApplicationRequestSchema,
} from "@lantern/contracts";
import { PostgresApplicationStore } from "../src/application-store.js";
import { PostgresDashboardStore } from "../src/dashboard-store.js";
import { PostgresOperationalAlertStore } from "../src/operational-alert-store.js";
import { PostgresOpportunityPlanningStore } from "../src/opportunity-planning-store.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

if (!databaseUrl) {
  describe.skip("dashboard PostgreSQL integration", () => {
    it("requires TEST_DATABASE_URL", () => expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_dashboard_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "14141414-1414-4414-8414-141414141414";
  const runId = "22222222-2222-4222-8222-222222222222";
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe(`SELECT pg_advisory_lock(724651987)`);
    try {
      const directory = new URL("../migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe(`SELECT pg_advisory_unlock(724651987)`);
    }

    await sql`DELETE FROM applications`;
    await sql`INSERT INTO applications (
      id, company_id, slug, name, status, default_monthly_budget_micros, timezone
    ) VALUES (${applicationId}, ${companyId}, 'dashboard-spore', 'Spore', 'active', 10000000, 'UTC')`;
    await sql`INSERT INTO application_controls (
      application_id, model_actions_enabled, external_actions_enabled, publishing_enabled
    ) VALUES (${applicationId}, true, true, false)`;
    await sql`INSERT INTO application_configurations (application_id, configuration)
      VALUES (${applicationId}, ${sql.json({
        productSummary: "A mushroom wellness application.",
        platforms: ["web"],
        locales: { primary: "en", supported: ["en"] },
        hosts: {
          primary: "dashboard-spore.example.org",
          additional: ["learn.dashboard-spore.example.org"],
        },
        lifecycleStage: "growth",
        goals: [
          {
            slug: "grow",
            title: "Grow",
            description: "Grow qualified acquisition.",
          },
        ],
        policyVersions: { product: "v1" },
        rolePackVersions: { marketing: "v1" },
      })})`;
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id
    ) VALUES (${runId}, ${companyId}, ${applicationId}, 'analyst', 'analytics.read',
      'running', '{}', 'dashboard-run', ${runId}, 'human', 'operator')`;
    await sql`INSERT INTO agent_runs (
      id, company_id, application_id, role, capability, status, input,
      idempotency_key, trace_id, requested_by_kind, requested_by_id, completed_at
    ) VALUES ('33333333-3333-4333-8333-333333333333', ${companyId}, ${applicationId},
      'analyst', 'analytics.read', 'failed', '{}', 'dashboard-failed-run',
      '33333333-3333-4333-8333-333333333333', 'human', 'operator', now())`;
    const alerts = new PostgresOperationalAlertStore(sql);
    const alert = {
      fingerprint: `agent-run:${runId}:failed`,
      kind: "agent_run.permanent_failure",
      severity: "error" as const,
      message: "Provider failed permanently",
      companyId,
      applicationId,
      runId,
    };
    await alerts.raise(alert);
    await alerts.raise(alert);
    await sql`INSERT INTO budget_reservations (
      application_id, id, idempotency_key, request_sha256, agent_run_id,
      agent_id, tool_id, billing_month, estimated_cost_micros,
      actual_cost_micros, status
    ) VALUES
      (${applicationId}, '44444444-4444-4444-8444-444444444444', 'spent', ${"a".repeat(64)},
       ${runId}, 'analyst', 'openai', to_char(now(), 'YYYY-MM'), 2000000, 1500000, 'settled'),
      (${applicationId}, '55555555-5555-4555-8555-555555555555', 'reserved', ${"b".repeat(64)},
       ${runId}, 'analyst', 'openai', to_char(now(), 'YYYY-MM'), 250000, NULL, 'reserved')`;
    await sql`INSERT INTO external_actions (
      application_id, id, company_id, run_id, action_type, risk_class, request,
      idempotency_key, request_sha256, status, trace_id
    ) VALUES
      (${applicationId}, '66666666-6666-4666-8666-666666666666', ${companyId}, ${runId},
       'analytics.read', 1, '{}', 'pending-action', ${"c".repeat(64)}, 'pending_approval', ${runId}),
      (${applicationId}, '77777777-7777-4777-8777-777777777777', ${companyId}, ${runId},
       'publisher.write', 2, '{}', 'failed-action', ${"d".repeat(64)}, 'failed', ${runId})`;
    await sql`INSERT INTO external_action_approvals (
      application_id, id, external_action_id, request_sha256
    ) VALUES (${applicationId}, '88888888-8888-4888-8888-888888888888',
      '66666666-6666-4666-8666-666666666666', ${"c".repeat(64)})`;
    await sql`INSERT INTO evidence_records (
      application_id, id, company_id, source, observed_at, content, content_sha256,
      confidence, sensitivity, trace_id, created_by_kind, created_by_id
    ) VALUES (${applicationId}, '99999999-9999-4999-8999-999999999999', ${companyId},
      'dashboard-test', now(), '{"metric":"dashboard"}', ${"e".repeat(64)}, 0.9, 'internal', ${runId}, 'agent', 'analyst')`;
    await sql`INSERT INTO memory_records (
      id, company_id, application_id, memory_class, scope, scope_id, sensitivity,
      content, confidence, valid_from, trace_id, created_by_kind, created_by_id
    ) VALUES ('12121212-1212-4212-8212-121212121212', ${companyId}, ${applicationId},
      'semantic', 'application', ${applicationId}, 'internal', 'Activation improved',
      0.8, now(), ${runId}, 'agent', 'analyst')`;
    await sql`INSERT INTO memory_outbox (memory_id, operation, payload)
      VALUES ('12121212-1212-4212-8212-121212121212', 'retain', '{}')`;
    await sql`INSERT INTO audit_events (
      id, level, event_type, service, message, company_id, application_id, run_id,
      actor_kind, actor_id
    ) VALUES ('13131313-1313-4313-8313-131313131313', 'warn',
      'external_action.failed', 'lantern-worker', 'Provider rejected the request',
      ${companyId}, ${applicationId}, ${runId}, 'human', 'payload-user:7')`;
    await sql`INSERT INTO observations (application_id, id, observed_at, specification)
      VALUES (${applicationId}, '14141414-1414-4414-8414-141414141414', now(), ${sql.json(
        {
          id: "14141414-1414-4414-8414-141414141414",
          applicationId,
          observedAt: "2026-09-05T08:00:00.000Z",
          sourceType: "operator",
          statement: "New users need clearer first-week guidance.",
          evidenceIds: ["99999999-9999-4999-8999-999999999999"],
          confidence: 0.8,
        },
      )})`;
    await sql`INSERT INTO observation_evidence
      (application_id, observation_id, evidence_id)
      VALUES (${applicationId}, '14141414-1414-4414-8414-141414141414',
        '99999999-9999-4999-8999-999999999999')`;
    await sql`INSERT INTO opportunities (application_id, id, observed_at, specification)
      VALUES (${applicationId}, '15151515-1515-4515-8515-151515151515', now(), ${sql.json(
        {
          id: "15151515-1515-4515-8515-151515151515",
          applicationId,
          observedAt: "2026-09-05T08:30:00.000Z",
          observationIds: ["14141414-1414-4414-8414-141414141414"],
          audience: "New growers",
          topic: "First-week guidance",
          whyNow: "Recent evidence identifies onboarding confusion.",
          productConnection: "The application already owns onboarding.",
          suggestedHypothesis: "Guided onboarding improves activation.",
          estimatedHalfLifeDays: 30,
          confidence: 0.8,
          risk: "low",
        },
      )})`;
    await sql`INSERT INTO opportunity_observations
      (application_id, opportunity_id, observation_id)
      VALUES (${applicationId}, '15151515-1515-4515-8515-151515151515',
        '14141414-1414-4414-8414-141414141414')`;
    await sql`INSERT INTO hypotheses (application_id, id, specification)
      VALUES (${applicationId}, '16161616-1616-4616-8616-161616161616', '{}')`;
    await sql`INSERT INTO hypothesis_opportunities
      (application_id, hypothesis_id, opportunity_id)
      VALUES (${applicationId}, '16161616-1616-4616-8616-161616161616',
        '15151515-1515-4515-8515-151515151515')`;
    await sql`INSERT INTO experiments
      (application_id, id, hypothesis_id, title, status, specification)
      VALUES (${applicationId}, '17171717-1717-4717-8717-171717171717',
        '16161616-1616-4616-8616-161616161616', 'Short onboarding', 'won',
        ${sql.json({ learning: "Activation improved without harming retention." })})`;
    const planning = new PostgresOpportunityPlanningStore(sql);
    await planning.configurePolicy(
      applicationId,
      {
        evidenceQuality: 2,
        impact: 4,
        confidence: 2,
        effort: 1,
        fit: 3,
        risk: 2,
        freshness: 1,
      },
      {
        id: "payload-user:7",
        requestId: "18181818-1818-4818-8818-181818181818",
      },
      "2026-09-05T09:00:00.000Z",
    );
    await planning.evaluate(
      applicationId,
      "15151515-1515-4515-8515-151515151515",
      { impact: 0.9, effort: 0.3, fit: 0.8 },
      {
        id: "payload-user:7",
        requestId: "19191919-1919-4919-8919-191919191919",
      },
      "2026-09-05T09:01:00.000Z",
    );
    await planning.recordDisposition(
      applicationId,
      "15151515-1515-4515-8515-151515151515",
      "accepted",
      "Evidence is strong enough for hypothesis design.",
      {
        id: "payload-user:7",
        requestId: "20202020-2020-4020-8020-202020202020",
      },
      "2026-09-05T09:02:00.000Z",
    );
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("assembles authoritative operational state for the Payload dashboard", async () => {
    const snapshot = await new PostgresDashboardStore(sql).snapshot(10);

    expect(snapshot.summary).toEqual({
      applications: 1,
      activeApplications: 1,
      pendingApprovals: 1,
      activeRuns: 1,
      attentionRequired: 3,
      openAlerts: 1,
      criticalAlerts: 0,
      staleCollections: 0,
      failedCollections: 0,
      pendingProjections: 4,
      deadLetteredProjections: 0,
      projectionLagSeconds: expect.any(Number),
      projectionLatencyMs: null,
      memoryIndexSize: 0,
      lastMemoryRebuildAt: null,
      monthlyLimitMicros: "10000000",
      spentMicros: "1500000",
      reservedMicros: "250000",
    });
    expect(snapshot.operationalAlerts).toEqual([
      expect.objectContaining({
        fingerprint: `agent-run:${runId}:failed`,
        occurrenceCount: 2,
        applicationName: "Spore",
      }),
    ]);
    expect(snapshot.applications[0]).toMatchObject({
      name: "Spore",
      controls: {
        modelActionsEnabled: true,
        externalActionsEnabled: true,
        publishingEnabled: false,
      },
      work: {
        activeRuns: 1,
        failedRuns: 1,
        pendingApprovals: 1,
        failedActions: 1,
      },
      knowledge: { evidenceRecords: 1, activeMemoryRecords: 1 },
      measurement: {
        rawArtifacts: 0,
        series: 0,
        observations: 0,
        collections: [],
      },
      lifecycle: {
        observations: 1,
        opportunities: 1,
        hypotheses: 1,
        experiments: { draft: 0, running: 0, concluded: 1 },
        latestLearning: {
          experimentTitle: "Short onboarding",
          experimentStatus: "won",
          summary: "Activation improved without harming retention.",
        },
      },
      opportunityPlanning: {
        policy: expect.objectContaining({ version: 1 }),
        rankings: [
          expect.objectContaining({
            opportunityId: "15151515-1515-4515-8515-151515151515",
            opportunity: expect.objectContaining({
              topic: "First-week guidance",
            }),
            evaluation: expect.objectContaining({
              evaluatedBy: "payload-user:7",
              evidenceIds: ["99999999-9999-4999-8999-999999999999"],
            }),
            disposition: expect.objectContaining({
              status: "accepted",
              actorId: "payload-user:7",
            }),
          }),
        ],
      },
    });
    expect(snapshot.recentActivity[0]).toMatchObject({
      level: "warn",
      eventType: "external_action.failed",
      applicationName: "Spore",
      runId,
      actorKind: "human",
      actorId: "payload-user:7",
    });
    expect(snapshot.pendingApprovals).toEqual([
      expect.objectContaining({
        kind: "external_action",
        approvalId: "88888888-8888-4888-8888-888888888888",
        actionId: "66666666-6666-4666-8666-666666666666",
        applicationId,
        subject: "analytics.read",
        requestSha256: "c".repeat(64),
      }),
    ]);
  });

  it("assembles the bounded operator portfolio read model from PostgreSQL", async () => {
    const store = new PostgresDashboardStore(sql);

    const home = await store.portfolioHome();
    const cards = await store.applicationCards();
    const approvals = await store.pendingApprovals();
    const charts = await store.applicationChartWindow(applicationId, {
      days: 7,
    });
    const overview = await store.applicationOverview(applicationId);

    expect(home.strip).toEqual({
      attentionCount: 3,
      pendingApprovals: 1,
      spentMicros: "1500000",
      monthlyLimitMicros: "10000000",
      criticalAlerts: 0,
    });
    expect(new Set(home.attention.map((item) => item.kind))).toEqual(
      new Set(["approval", "alert", "failed_work"]),
    );
    expect(
      home.attention.every((item) => item.applicationId === applicationId),
    ).toBe(true);
    expect(home.charts.spendByApplication).toEqual([
      {
        applicationId,
        name: "Spore",
        spentMicros: "1500000",
        reservedMicros: "250000",
        remainingMicros: "8250000",
      },
    ]);
    expect(cards).toEqual([
      expect.objectContaining({
        id: applicationId,
        attentionCount: 3,
        latestLearning: "Activation improved without harming retention.",
      }),
    ]);
    expect(approvals).toEqual([
      expect.objectContaining({
        kind: "external_action",
        approvalId: "88888888-8888-4888-8888-888888888888",
        actionId: "66666666-6666-4666-8666-666666666666",
        applicationId,
        requestSha256: "c".repeat(64),
      }),
    ]);
    expect(charts).toMatchObject({
      applicationId,
      metrics: [],
      spend: {
        id: "spend",
        unit: "USD",
        points: [expect.objectContaining({ value: 1.5 })],
      },
    });
    expect(overview).toMatchObject({
      id: applicationId,
      name: "Spore",
      onboardingState: "active",
      controls: {
        modelActionsEnabled: true,
        externalActionsEnabled: true,
        publishingEnabled: false,
      },
      latestLearning: {
        summary: "Activation improved without harming retention.",
      },
      topOpportunities: [
        expect.objectContaining({
          title: "First-week guidance",
        }),
      ],
      nextDecision: expect.objectContaining({
        applicationId,
      }),
    });

    const learning = await store.applicationLearning(applicationId);
    expect(learning).toMatchObject({
      id: applicationId,
      name: "Spore",
      opportunityPlanning: expect.objectContaining({
        rankings: [
          expect.objectContaining({
            opportunity: expect.objectContaining({
              topic: "First-week guidance",
            }),
          }),
        ],
      }),
      lifecycle: expect.objectContaining({
        latestLearning: expect.objectContaining({
          summary: "Activation improved without harming retention.",
        }),
      }),
    });
    expect(learning?.blockingReviews).toBeUndefined();
  });

  it("routes primary and additional hosts from the active application profile", async () => {
    const store = new PostgresDashboardStore(sql);
    await expect(
      store.applicationSlugForHost("dashboard-spore.example.org"),
    ).resolves.toBe("dashboard-spore");
    await expect(
      store.applicationSlugForHost("learn.dashboard-spore.example.org:443"),
    ).resolves.toBe("dashboard-spore");
    await expect(
      store.applicationSlugForHost("unknown.example.org"),
    ).resolves.toBeNull();
  });

  it("onboards and activates a third application without source configuration", async () => {
    const applications = new PostgresApplicationStore(sql);
    const created = await applications.create(
      CreateApplicationRequestSchema.parse({
        slug: "forest-guide",
        name: "Forest Guide",
        monthlyLimitMicros: "5000000",
        timezone: "UTC",
        configuration: ApplicationConfigurationSchema.parse({
          productSummary: "A field guide for forest enthusiasts.",
          platforms: ["web"],
          locales: { primary: "en", supported: ["en"] },
          hosts: { primary: "forest.example.org", additional: [] },
          lifecycleStage: "prelaunch",
          goals: [
            {
              slug: "launch",
              title: "Launch",
              description: "Prepare the guide for its first audience.",
            },
          ],
          policyVersions: { product: "v1" },
          rolePackVersions: { marketing: "v1" },
        }),
      }),
    );
    expect(created.status).toBe("draft");

    const activated = await applications.transitionLifecycle(
      created.id,
      "activate",
    );
    expect(activated?.status).toBe("active");
    await expect(
      new PostgresDashboardStore(sql).applicationSlugForHost(
        "forest.example.org",
      ),
    ).resolves.toBe("forest-guide");
  });
}
