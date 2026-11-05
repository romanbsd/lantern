import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ApplicationConfigurationSchema,
  CreateApplicationRequestSchema,
  ExperimentSchema,
  GooglePlayReleaseLifecycleEvidenceContentSchema,
  LearningPromotionSchema,
  type LearningPromotion,
} from "@lantern/contracts";
import { githubIssueCreateCapability } from "@lantern/contracts";
import {
  buildGitHubIssueContent,
  buildGitHubIssueCreateActionRequest,
  gitHubIssueCreateRequestSha256,
} from "@lantern/core";
import { PostgresApplicationStore } from "../src/application-store.js";
import { PostgresDashboardStore } from "../src/dashboard-store.js";
import { PostgresOperationalAlertStore } from "../src/operational-alert-store.js";
import { PostgresOpportunityPlanningStore } from "../src/opportunity-planning-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("dashboard PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_dashboard_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "14141414-1414-4414-8414-141414141414";
  const existenceApplicationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const otherApplicationId = "24242424-2424-4424-8424-242424242424";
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
    await sql`INSERT INTO applications (
      id, company_id, slug, name, status, default_monthly_budget_micros, timezone
    ) VALUES (${existenceApplicationId}, ${companyId}, 'dashboard-existence', 'Existence fixture', 'active', 0, 'UTC')`;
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
      '33333333-3333-4333-8333-333333333333', 'human', 'operator', '2026-09-01T08:00:00.000Z')`;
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
      'analytics.read', 1, '{}', 'dashboard-pending-action', ${"c".repeat(64)}, 'pending_approval', ${runId}),
      (${applicationId}, '77777777-7777-4777-8777-777777777777', ${companyId}, ${runId},
      'publisher.write', 2, '{}', 'dashboard-failed-action', ${"d".repeat(64)}, 'failed', ${runId})`;
    await sql`INSERT INTO external_action_approvals (
      application_id, id, external_action_id, request_sha256
    ) VALUES (${applicationId}, '88888888-8888-4888-8888-888888888888',
      '66666666-6666-4666-8666-666666666666', ${"c".repeat(64)})`;
    const githubRequest = buildGitHubIssueCreateActionRequest({
      schemaVersion: "1.0.0",
      kind: "github_issue_create",
      provider: "github",
      adapterRevision: "github-issue-create.v1",
      applicationId,
      content: buildGitHubIssueContent({
        applicationId,
        bindingId: "33333333-3333-4333-8333-333333333333",
        title: "Dashboard issue preview",
        body: "A scoped issue",
        roadmapItemId: "44444444-4444-4444-8444-444444444444",
      }),
      repository: {
        bindingId: "33333333-3333-4333-8333-333333333333",
        version: 3,
        readConnectionId: "55555555-5555-4555-8555-555555555555",
        repositoryIdentity: "github://installations/12/repositories/34",
        owner: "Lantern",
        name: "Product",
        baseBranch: "main",
      },
      decision: {
        id: "66666666-6666-4666-8666-666666666666",
        requestSha256: "b".repeat(64),
        citedEvidenceId: "77777777-7777-4777-8777-777777777777",
        policyVersion: "github-issue-policy-v2",
      },
      writeConnection: {
        id: "88888888-8888-4888-8888-888888888888",
        version: 8,
        manifestRevision: "github-issue-write.v1",
        accountIdentity: "github://installations/12/repositories/34",
      },
    });
    const githubDigest = gitHubIssueCreateRequestSha256(githubRequest);
    const corruptGithubRequest = {
      ...githubRequest,
      previewDiff: [{ type: "CREATE", path: ["title"], value: "forged" }],
    };
    await sql`INSERT INTO external_actions (
      application_id, id, company_id, run_id, action_type, risk_class, request,
      idempotency_key, request_sha256, status, trace_id
    ) VALUES
      (${applicationId}, '28282828-2828-4828-8828-282828282828', ${companyId}, ${runId},
       ${githubIssueCreateCapability}, 3, ${sql.json(githubRequest)}, 'dashboard-github-valid',
       ${githubDigest}, 'pending_approval', ${runId}),
      (${applicationId}, '29292929-2929-4929-8929-292929292929', ${companyId}, ${runId},
       ${githubIssueCreateCapability}, 3, ${sql.json(corruptGithubRequest)}, 'dashboard-github-corrupt',
       ${githubDigest}, 'pending_approval', ${runId})`;
    await sql`INSERT INTO external_action_approvals (
      application_id, id, external_action_id, request_sha256
    ) VALUES
      (${applicationId}, '30303030-3030-4030-8030-303030303030',
       '28282828-2828-4828-8828-282828282828', ${githubDigest}),
      (${applicationId}, '31313131-3131-4131-8131-313131313131',
       '29292929-2929-4929-8929-292929292929', ${githubDigest})`;
    await sql`UPDATE external_actions SET approval_id = CASE id
      WHEN '28282828-2828-4828-8828-282828282828' THEN '30303030-3030-4030-8030-303030303030'::uuid
      WHEN '29292929-2929-4929-8929-292929292929' THEN '31313131-3131-4131-8131-313131313131'::uuid
      ELSE approval_id END
      WHERE id IN ('28282828-2828-4828-8828-282828282828', '29292929-2929-4929-8929-292929292929')`;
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

  it("checks a known and unknown application using the scoped primary key", async () => {
    const store = new PostgresDashboardStore(sql);

    await expect(
      store.applicationExists(` ${existenceApplicationId.toUpperCase()} `),
    ).resolves.toBe(true);
    await expect(store.applicationExists(otherApplicationId)).resolves.toBe(
      false,
    );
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

    expect(home.runFailureHistory).toEqual([
      {
        applicationId,
        applicationName: "Spore",
        count: 1,
        lastFailedAt: "2026-09-01T08:00:00.000Z",
        lastFailedRunId: "33333333-3333-4333-8333-333333333333",
      },
    ]);
    expect(overview?.runFailureHistory).toEqual(home.runFailureHistory?.[0]);
    await sql`INSERT INTO agent_runs (id, company_id, application_id, role, capability, status, input, output, idempotency_key, trace_id, requested_by_kind, requested_by_id, completed_at)
      VALUES ('45454545-4545-4545-8545-454545454545', ${companyId}, ${applicationId}, 'growth-mission', 'growth.mission.tick', 'completed', '{}', ${sql.json({ missionId: "46464646-4646-4646-8646-464646464646", cycle: 0, state: "awaiting_input", summary: "Need access", runIds: [], nextObservationAt: "2026-11-03T00:00:00.000Z", blockers: [], requests: [{ key: "analytics_access", action: "setup", question: "Connect analytics", reason: "Missing access" }] })}, 'dashboard-mission-input', '45454545-4545-4545-8545-454545454545', 'service', 'growth-mission', now())`;
    const withRequests = await store.portfolioHome();
    expect(
      withRequests.attention.filter((item) => item.kind === "mission_input"),
    ).toEqual([
      expect.objectContaining({
        applicationId,
        title: "Growth mission needs your input (1 request)",
        href: `/applications/${applicationId}`,
      }),
    ]);
    expect(withRequests.strip.attentionCount).toBe(
      home.strip.attentionCount + 1,
    );

    expect(home.strip).toEqual({
      attentionCount: 5,
      pendingApprovals: 3,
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
        attentionCount: 5,
        latestLearning: "Activation improved without harming retention.",
      }),
    ]);
    expect(approvals).toHaveLength(3);
    expect(approvals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "external_action",
          approvalId: "88888888-8888-4888-8888-888888888888",
          actionId: "66666666-6666-4666-8666-666666666666",
          applicationId,
          requestSha256: "c".repeat(64),
        }),
        expect.objectContaining({
          approvalId: "30303030-3030-4030-8030-303030303030",
          githubIssuePreviewState: "valid",
        }),
        expect.objectContaining({
          approvalId: "31313131-3131-4131-8131-313131313131",
          githubIssuePreviewState: "unavailable",
          previewDiff: null,
        }),
      ]),
    );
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
      status: "active",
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
    const missionRunId = "45454545-4545-4545-8545-454545454545";
    const missionOutput = (state: string, requests: unknown[] = []) => ({
      missionId: "46464646-4646-4646-8646-464646464646",
      cycle: 0,
      state,
      summary: "Fixture mission state",
      runIds: [],
      nextObservationAt: "2026-11-03T00:00:00.000Z",
      blockers: [],
      requests,
    });
    const classifyMission = async (state: string, requests: unknown[] = []) => {
      await sql`
UPDATE agent_runs SET status = 'completed', output = ${sql.json(missionOutput(state, requests))},
completed_at = now()
WHERE id = ${missionRunId}
`;
      return (await store.portfolioHome()).attention;
    };
    const stalePreparationFailure = {
      key: "stage_failure",
      kind: "system_failure",
      action: "run",
      question: "Internal failure",
      reason: "The saved preparation failed.",
    };
    const approvalRequest = {
      key: "experiment_approval",
      kind: "approval_required",
      action: "run",
      question: "Review the saved experiment",
      reason: "The experiment needs operator approval.",
    };
    const dataRequest = {
      key: "measurement_baseline",
      kind: "awaiting_data",
      action: "measurement",
      question: "Wait for enough observations",
      reason: "The baseline is still collecting.",
    };
    const safetyRequest = {
      key: "external_reads",
      kind: "safety_pause",
      action: "run",
      question: "Review external reads pause",
      reason: "Safety controls require review.",
    };
    let classified = await classifyMission("observing", [
      stalePreparationFailure,
      approvalRequest,
    ]);
    expect(classified.some((item) => item.kind === "mission_input")).toBe(
      false,
    );
    expect(
      classified.some((item) => item.id.startsWith("mission-system:")),
    ).toBe(false);
    classified = await classifyMission("awaiting_input", [
      dataRequest,
      approvalRequest,
    ]);
    expect(classified.some((item) => item.kind === "mission_input")).toBe(
      false,
    );
    expect(classified.filter((item) => item.kind === "approval")).toHaveLength(
      3,
    );
    classified = await classifyMission("blocked", [stalePreparationFailure]);
    expect(classified).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "alert",
          id: `mission-system:${applicationId}:${missionRunId}`,
          href: `/applications/${applicationId}/runs/${missionRunId}`,
          title: "Growth mission needs Lantern maintenance",
        }),
      ]),
    );
    classified = await classifyMission("paused", [safetyRequest]);
    expect(classified).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "alert",
          id: `mission-safety:${applicationId}:${missionRunId}`,
          title: "Growth mission is paused by safety controls",
        }),
      ]),
    );
    classified = await classifyMission("awaiting_input", [approvalRequest]);
    expect(classified.some((item) => item.kind === "mission_input")).toBe(
      false,
    );
    await sql`UPDATE agent_runs SET created_at = '2026-09-02T00:00:00Z' WHERE id = ${missionRunId}`;
    await sql`
INSERT INTO agent_runs
(id, company_id, application_id, parent_run_id, role, capability, status,
input, output, idempotency_key, trace_id, requested_by_kind, requested_by_id,
created_at, completed_at)
VALUES ('48484848-4848-4848-8848-484848484848', ${companyId}, ${applicationId},
${missionRunId}, 'growth-mission', 'growth.mission.tick', 'completed', '{}',
${sql.json(
  missionOutput("awaiting_input", [
    {
      key: "analytics_access",
      action: "setup",
      question: "Connect analytics",
      reason: "The child run reports an input request.",
    },
  ]),
)}, 'dashboard-child-mission',
'48484848-4848-4848-8848-484848484848', 'service', 'growth-mission',
'2026-09-03T00:00:00Z', now())
`;
    const afterNewerChild = await store.portfolioHome();
    expect(
      afterNewerChild.attention.some((item) => item.kind === "mission_input"),
    ).toBe(false);
    await sql`DELETE FROM agent_runs WHERE id = '48484848-4848-4848-8848-484848484848'`;
    const olderRootInput = await classifyMission("awaiting_input", [
      {
        key: "analytics_access",
        action: "setup",
        question: "Connect analytics",
        reason: "Missing scoped analytics access.",
      },
    ]);
    expect(
      olderRootInput.filter((item) => item.kind === "mission_input"),
    ).toEqual([
      expect.objectContaining({
        applicationId,
        title: "Growth mission needs your input (1 request)",
      }),
    ]);
    await sql`
INSERT INTO agent_runs
(id, company_id, application_id, role, capability, status, input, output,
idempotency_key, trace_id, requested_by_kind, requested_by_id, created_at)
VALUES ('47474747-4747-4747-8747-474747474747', ${companyId}, ${applicationId},
'growth-mission', 'growth.mission.tick', 'queued', '{}', '{}',
'dashboard-newer-mission', '47474747-4747-4747-8747-474747474747',
'service', 'growth-mission', '2026-09-04T00:00:00Z')
`;
    let newestRoot = await store.portfolioHome();
    expect(
      newestRoot.attention.some((item) => item.kind === "mission_input"),
    ).toBe(false);
    await sql`UPDATE agent_runs SET status = 'running', started_at = now() WHERE id = '47474747-4747-4747-8747-474747474747'`;
    newestRoot = await store.portfolioHome();
    expect(
      newestRoot.attention.some((item) => item.kind === "mission_input"),
    ).toBe(false);
    await sql`
UPDATE agent_runs SET status = 'failed', completed_at = now()
WHERE id = '47474747-4747-4747-8747-474747474747'
`;
    newestRoot = await store.portfolioHome();
    expect(newestRoot.attention).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "alert",
          id: `mission-system:${applicationId}:47474747-4747-4747-8747-474747474747`,
          href: `/applications/${applicationId}/runs/47474747-4747-4747-8747-474747474747`,
        }),
      ]),
    );
    await sql`DELETE FROM agent_runs WHERE id = '47474747-4747-4747-8747-474747474747'`;
    await sql`DELETE FROM agent_runs WHERE id = ${missionRunId}`;
  });

  it("reads validated and corrupt GitHub previews from PostgreSQL without changing stored state", async () => {
    const before = await sql<
      Array<{
        id: string;
        request: unknown;
        request_sha256: string;
        approval_id: string;
        status: string;
      }>
    >`
      SELECT id::text, request, request_sha256, approval_id::text, status
      FROM external_actions
      WHERE id IN (
        '28282828-2828-4828-8828-282828282828',
        '29292929-2929-4929-8929-292929292929'
      )
      ORDER BY id
    `;
    const approvals = await new PostgresDashboardStore(sql).pendingApprovals();
    const valid = approvals.find(
      (item) => item.approvalId === "30303030-3030-4030-8030-303030303030",
    );
    const corrupt = approvals.find(
      (item) => item.approvalId === "31313131-3131-4131-8131-313131313131",
    );
    const after = await sql<
      Array<{
        id: string;
        request: unknown;
        request_sha256: string;
        approval_id: string;
        status: string;
      }>
    >`
      SELECT id::text, request, request_sha256, approval_id::text, status
      FROM external_actions
      WHERE id IN (
        '28282828-2828-4828-8828-282828282828',
        '29292929-2929-4929-8929-292929292929'
      )
      ORDER BY id
    `;

    expect(valid).toMatchObject({
      kind: "external_action",
      actionId: "28282828-2828-4828-8828-282828282828",
      githubIssuePreviewState: "valid",
    });
    expect(valid?.previewDiff).toHaveLength(8);
    expect(corrupt).toMatchObject({
      approvalId: "31313131-3131-4131-8131-313131313131",
      actionId: "29292929-2929-4929-8929-292929292929",
      githubIssuePreviewState: "unavailable",
      previewDiff: null,
    });
    expect(after).toEqual(before);
  });

  it("returns only the requested application's exact canonical recent promotions", async () => {
    await sql`INSERT INTO applications (
      id, company_id, slug, name, status, default_monthly_budget_micros, timezone
    ) VALUES (${otherApplicationId}, ${companyId}, 'dashboard-other', 'Other', 'active', 10000000, 'UTC')`;

    const statuses: LearningPromotion["status"][] = [
      "promoted",
      "rejected",
      "pending",
      "invalidation_pending",
      "invalidated",
    ];
    const firstApplicationPromotions = statuses.map((status, index) =>
      integrationPromotion(applicationId, index + 1, status),
    );
    const otherApplicationPromotion = integrationPromotion(
      otherApplicationId,
      6,
      "promoted",
    );

    for (const promotion of [
      ...firstApplicationPromotions,
      otherApplicationPromotion,
    ]) {
      const application = promotion.applicationId;
      const suffix = promotion.id.slice(-2);
      const hypothesisId = `30000000-0000-4000-8000-0000000000${suffix}`;
      await sql`INSERT INTO hypotheses (application_id, id, specification)
        VALUES (${application}, ${hypothesisId}, ${sql.json({ statement: "test" })})`;
      const experiment = ExperimentSchema.parse({
        id: promotion.experimentId,
        applicationId: application,
        hypothesisId,
        title: `Experiment ${suffix}`,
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
      await sql`INSERT INTO experiments (
        application_id, id, hypothesis_id, title, status, specification
      ) VALUES (
        ${application}, ${experiment.id}, ${experiment.hypothesisId},
        ${experiment.title}, ${experiment.status}, ${sql.json(experiment)}
      )`;
      await sql`INSERT INTO learning_promotions (
        application_id, id, experiment_id, request_id, request_sha256,
        status, memory_id, specification, created_at, updated_at
      ) VALUES (
        ${application}, ${promotion.id}, ${promotion.experimentId},
        ${promotion.requestId}, ${promotion.requestSha256}, ${promotion.status},
        ${promotion.memoryId}, ${sql.json(promotion)}, ${promotion.createdAt},
        ${promotion.createdAt}
      )`;
    }

    const learning = await new PostgresDashboardStore(sql).applicationLearning(
      applicationId,
    );

    expect(learning?.learningPromotions).toEqual(
      [...firstApplicationPromotions].reverse(),
    );
    expect(learning?.learningPromotions).toHaveLength(5);
    expect(
      learning?.learningPromotions.every(
        (item) => item.applicationId === applicationId,
      ),
    ).toBe(true);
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

  it("hydrates current Google Play lifecycle evidence through the production query", async () => {
    const promotionActionId = "42424242-4242-4242-8242-424242424242";
    const content = GooglePlayReleaseLifecycleEvidenceContentSchema.parse({
      provider: "google-play-mcp",
      observedAt: "2026-09-10T12:05:00.000Z",
      packageName: "com.example.dashboard-spore",
      track: "beta",
      versionCode: 240,
      releaseName: "Spore 2.4.0",
      providerLifecycleState: "RELEASE_LIFECYCLE_STATE_PUBLISHED",
      lifecycleState: "published",
      dataState: "observed",
      testerVisible: true,
      terminal: true,
      matchingReleaseCount: 1,
      trackReleaseCount: 1,
      providerResultSha256: "1".repeat(64),
      schemaVersion: "1.0.0",
      epistemicStatus: "source_claim",
      captureMethod: "google_play_mcp",
      untrusted: true,
      promotionActionId,
      promotionRequestSha256: "2".repeat(64),
      artifactId: "43434343-4343-4343-8343-434343434343",
      supersedesEvidenceId: null,
      currentAtCapture: true,
    });
    await sql`INSERT INTO evidence_records (
      application_id, id, company_id, source, observed_at, content,
      content_sha256, confidence, sensitivity, trace_id,
      created_by_kind, created_by_id
    ) VALUES (
      ${applicationId}, '44444444-4444-4444-8444-444444444445', ${companyId},
      'google-play-mcp:release-lifecycle', ${content.observedAt},
      ${sql.json(content)}, ${"3".repeat(64)}, 1, 'internal', ${runId},
      'service', 'google-play-release-lifecycle'
    )`;

    await expect(
      new PostgresDashboardStore(sql).applicationCampaigns(applicationId),
    ).resolves.toMatchObject({
      releaseLifecycle: [
        {
          evidenceId: "44444444-4444-4444-8444-444444444445",
          content: {
            promotionActionId,
            lifecycleState: "published",
            testerVisible: true,
          },
        },
      ],
    });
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
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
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

  it("keeps unresolved historical listing proposals and hides only the exact published experiment target", async () => {
    const historyOtherApplicationId = randomUUID();
    const publishedProposalId = "a1111111-1111-4111-8111-111111111111";
    const unrelatedProposalId = "a2222222-2222-4222-8222-222222222222";
    const staleProposalId = "a3333333-3333-4333-8333-333333333333";
    const unrelatedPublishedProposalId = "a4444444-4444-4444-8444-444444444444";
    const baseSnapshotId = "b1111111-1111-4111-8111-111111111111";
    const latestSnapshotId = "b2222222-2222-4222-8222-222222222222";
    const otherApplicationSnapshotId = "b3333333-3333-4333-8333-333333333333";
    const packageName = "org.example.spore";
    const baseRevision = "a".repeat(64);
    const latestRevision = "b".repeat(64);
    const otherRevision = "c".repeat(64);

    await sql`INSERT INTO applications (
      id, company_id, slug, name, status, default_monthly_budget_micros, timezone
    ) VALUES (
      ${historyOtherApplicationId}, ${companyId}, 'dashboard-other-listing',
      'Other listing application', 'active', 0, 'UTC'
    )`;
    await sql`INSERT INTO application_configurations (application_id, configuration)
      SELECT ${historyOtherApplicationId}, configuration
        FROM application_configurations
       WHERE application_id = ${applicationId}`;

    for (const snapshot of [
      {
        applicationId,
        id: baseSnapshotId,
        version: 1,
        revision: baseRevision,
        requestId: "listing-history-base",
      },
      {
        applicationId,
        id: latestSnapshotId,
        version: 2,
        revision: latestRevision,
        requestId: "listing-history-latest",
      },
      {
        applicationId: historyOtherApplicationId,
        id: otherApplicationSnapshotId,
        version: 1,
        revision: otherRevision,
        requestId: "listing-history-other-app",
      },
    ]) {
      await sql`INSERT INTO store_listing_snapshots (
        application_id, id, platform, external_app_id, version, source_revision,
        revision_sha256, content, collected_at, request_sha256, request_id, created_by
      ) VALUES (
        ${snapshot.applicationId}, ${snapshot.id}, 'google_play', ${packageName},
        ${snapshot.version}, ${snapshot.requestId}, ${snapshot.revision}, '{}', now(),
        ${"d".repeat(64)}, ${snapshot.requestId}, 'operator'
      )`;
    }

    for (const proposal of [
      {
        applicationId,
        id: publishedProposalId,
        snapshotId: baseSnapshotId,
        revision: baseRevision,
        requestId: "listing-proposal-published",
        createdAt: "2026-10-27T00:00:00.000Z",
      },
      {
        applicationId,
        id: unrelatedProposalId,
        snapshotId: latestSnapshotId,
        revision: latestRevision,
        requestId: "listing-proposal-unrelated",
        createdAt: "2026-10-27T00:01:00.000Z",
      },
      {
        applicationId,
        id: staleProposalId,
        snapshotId: baseSnapshotId,
        revision: baseRevision,
        requestId: "listing-proposal-stale",
        createdAt: "2026-10-28T00:00:00.000Z",
      },
      {
        applicationId,
        id: unrelatedPublishedProposalId,
        snapshotId: latestSnapshotId,
        revision: latestRevision,
        requestId: "listing-proposal-unrelated-published",
        createdAt: "2026-10-29T00:00:00.000Z",
      },
      {
        applicationId: historyOtherApplicationId,
        id: publishedProposalId,
        snapshotId: otherApplicationSnapshotId,
        revision: otherRevision,
        requestId: "listing-proposal-same-id-other-app",
        createdAt: "2026-10-27T00:00:00.000Z",
      },
    ]) {
      await sql`INSERT INTO store_listing_proposals (
        application_id, id, platform, external_app_id, base_snapshot_id,
        base_revision_sha256, target_content, target_content_sha256, diff,
        request_sha256, request_id, created_by, created_at
      ) VALUES (
        ${proposal.applicationId}, ${proposal.id}, 'google_play', ${packageName},
        ${proposal.snapshotId}, ${proposal.revision}, '{}', ${"e".repeat(64)}, '[]',
        ${"f".repeat(64)}, ${proposal.requestId}, 'operator', ${proposal.createdAt}
      )`;
    }

    for (const publication of [
      {
        proposalId: publishedProposalId,
        actionId: "c1111111-1111-4111-8111-111111111111",
        approvalId: "d1111111-1111-4111-8111-111111111111",
        experimentId: "e1111111-1111-4111-8111-111111111111",
        hypothesisId: "f1111111-1111-4111-8111-111111111111",
        requestSha256: "1".repeat(64),
        requestId: "listing-publish-published",
      },
      {
        proposalId: unrelatedPublishedProposalId,
        actionId: "c2222222-2222-4222-8222-222222222222",
        approvalId: "d2222222-2222-4222-8222-222222222222",
        experimentId: "e2222222-2222-4222-8222-222222222222",
        hypothesisId: "f2222222-2222-4222-8222-222222222222",
        requestSha256: "2".repeat(64),
        requestId: "listing-publish-unrelated",
      },
    ]) {
      await sql`INSERT INTO external_actions (
        application_id, id, company_id, action_type, risk_class, request,
        idempotency_key, request_sha256, approved_request_sha256, status,
        trace_id, causation_id, correlation_id, completed_at
      ) VALUES (
        ${applicationId}, ${publication.actionId}, ${companyId},
        'store_listing.publish.google_play', 2,
        ${sql.json({
          packageName,
          proposal: {
            id: publication.proposalId,
            applicationId,
            platform: "google_play",
            externalAppId: packageName,
          },
        })},
        ${publication.requestId}, ${publication.requestSha256},
        ${publication.requestSha256}, 'succeeded', ${runId},
        ${publication.proposalId}, ${publication.proposalId}, now()
      )`;
      await sql`INSERT INTO external_action_approvals (
        application_id, id, external_action_id, request_sha256, status,
        resolved_at, resolved_by
      ) VALUES (
        ${applicationId}, ${publication.approvalId}, ${publication.actionId},
        ${publication.requestSha256},
        'approved', now(), 'operator'
      )`;
      await sql`UPDATE external_actions SET approval_id = ${publication.approvalId}
        WHERE application_id = ${applicationId} AND id = ${publication.actionId}`;
      await sql`INSERT INTO hypotheses(application_id,id,specification)
        VALUES (${applicationId}, ${publication.hypothesisId}, ${sql.json({ id: publication.hypothesisId, statement: "Verified listing positioning fixture" })})`;
      await sql`INSERT INTO experiments (
        application_id, id, hypothesis_id, title, status, specification
      ) VALUES (
        ${applicationId}, ${publication.experimentId}, ${publication.hypothesisId},
        ${`Published listing experiment ${publication.requestId}`}, 'running',
        ${sql.json({
          storeConversionPlan: {
            binding: {
              publicationTarget: { proposalId: publication.proposalId },
            },
          },
        })}
      )`;
    }

    const store = new PostgresDashboardStore(sql);
    const listingAttention = (await store.portfolioHome()).attention.filter(
      (item) => item.id.startsWith("listing-proposal:"),
    );
    const mainApplicationItems = listingAttention.filter(
      (item) => item.applicationId === applicationId,
    );
    const otherApplicationItems = listingAttention.filter(
      (item) => item.applicationId === historyOtherApplicationId,
    );
    const mainById = new Map(
      mainApplicationItems.map((item) => [item.id, item]),
    );

    expect(mainById.has(`listing-proposal:${publishedProposalId}`)).toBe(false);
    expect(
      mainById.has(`listing-proposal:${unrelatedPublishedProposalId}`),
    ).toBe(false);
    expect(
      mainById.get(`listing-proposal:${unrelatedProposalId}`),
    ).toMatchObject({
      kind: "listing_proposal",
      applicationId,
      occurredAt: "2026-10-27T00:01:00.000Z",
    });
    expect(mainById.get(`listing-proposal:${staleProposalId}`)).toMatchObject({
      kind: "stale_listing_proposal",
      applicationId,
      occurredAt: "2026-10-28T00:00:00.000Z",
    });
    expect(otherApplicationItems).toEqual([
      expect.objectContaining({
        id: `listing-proposal:${publishedProposalId}`,
        applicationId: historyOtherApplicationId,
        kind: "listing_proposal",
      }),
    ]);
    await expect(
      store.applicationOverview(applicationId),
    ).resolves.toMatchObject({
      support: { listingSummary: expect.stringContaining("4 open proposals") },
    });
  });
}

function integrationPromotion(
  applicationId: string,
  sequence: number,
  status: LearningPromotion["status"],
): LearningPromotion {
  const suffix = String(sequence).padStart(2, "0");
  const invalidating =
    status === "invalidation_pending" || status === "invalidated";
  return LearningPromotionSchema.parse({
    id: `40000000-0000-4000-8000-0000000000${suffix}`,
    applicationId,
    experimentId: `50000000-0000-4000-8000-0000000000${suffix}`,
    requestId: `60000000-0000-4000-8000-0000000000${suffix}`,
    requestSha256: "a".repeat(64),
    policyRevision: "learning-promotion/v1",
    status,
    reasonCodes: status === "rejected" ? ["learning_missing"] : [],
    applicability: "New users",
    validUntil: null,
    supersedesMemoryId: null,
    memoryId:
      status === "promoted" || invalidating
        ? `70000000-0000-4000-8000-0000000000${suffix}`
        : null,
    learning: "Short onboarding improved activation",
    confidence: 0.82,
    evidenceIds: [`80000000-0000-4000-8000-0000000000${suffix}`],
    createdBy: "operator-1",
    createdAt: "2026-09-20T00:00:00.000Z",
    decidedAt: "2026-09-20T00:01:00.000Z",
    invalidationReasonCodes: invalidating ? ["validity_expired"] : [],
    invalidationStartedAt: invalidating ? "2026-09-20T00:02:00.000Z" : null,
    invalidatedAt: status === "invalidated" ? "2026-09-20T00:03:00.000Z" : null,
  });
}
