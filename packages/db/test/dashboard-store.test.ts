import { describe, expect, it, vi } from "vitest";
import type { Sql } from "postgres";
import type * as Observability from "@lantern/observability";
import {
  ApplicationConfigurationSchema,
  ExperimentSchema,
  GooglePlayReleaseLifecycleEvidenceContentSchema,
  LearningPromotionSchema,
  type LearningPromotion,
} from "@lantern/contracts";
import {
  buildGitHubIssueContent,
  buildGitHubIssueCreateActionRequest,
  gitHubIssueCreateRequestSha256,
} from "@lantern/core";
import { githubIssueCreateCapability } from "@lantern/contracts";
import { PostgresDashboardStore } from "../src/dashboard-store.js";

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("@lantern/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof Observability>();
  return { ...actual, createLogger: () => ({ warn }) };
});

describe("PostgresDashboardStore", () => {
  it("checks application existence with one normalized primary-key lookup", async () => {
    const queries: string[] = [];
    const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
      queries.push(strings.join("?"));
      expect(values).toEqual(["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"]);
      return Promise.resolve([{ id: values[0] }]);
    }) as unknown as Sql;

    await expect(
      new PostgresDashboardStore(sql).applicationExists(
        "  AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA  ",
      ),
    ).resolves.toBe(true);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatch(
      /SELECT id::text\s+FROM applications\s+WHERE id = \?\s+LIMIT 1/,
    );
  });

  it("returns false for a missing application and rejects invalid IDs before SQL", async () => {
    let calls = 0;
    const sql = ((strings: TemplateStringsArray) => {
      calls += 1;
      expect(strings.join("")).toContain("FROM applications");
      return Promise.resolve([]);
    }) as unknown as Sql;
    const store = new PostgresDashboardStore(sql);

    await expect(
      store.applicationExists("11111111-1111-4111-8111-111111111112"),
    ).resolves.toBe(false);
    await expect(
      store.applicationExists("not-an-application"),
    ).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it("loads and maps the bounded approvals inbox independently", async () => {
    const queries: string[] = [];
    const queryBindings: unknown[][] = [];
    const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
      queries.push(strings.join(""));
      queryBindings.push(values);
      return Promise.resolve([
        {
          approval_kind: "external_action",
          approval_id: "99999999-9999-4999-8999-999999999999",
          action_id: "77777777-7777-4777-8777-777777777777",
          application_id: "11111111-1111-4111-8111-111111111111",
          application_name: "Spore",
          subject: "publisher.write",
          risk: "high",
          requested_at: new Date("2026-09-07T11:00:00.000Z"),
          request_sha256: "a".repeat(64),
          preview_diff: [
            {
              type: "CHANGE",
              path: ["listing", "title"],
              oldValue: "Old",
              value: "New",
            },
          ],
          action_request: { unrelated: "private" },
          action_request_sha256: null,
          action_approval_id: null,
          action_status: null,
        },
      ]);
    }) as unknown as Sql;

    const approvals = await new PostgresDashboardStore(sql).pendingApprovals();

    expect(approvals).toEqual([
      {
        kind: "external_action",
        approvalId: "99999999-9999-4999-8999-999999999999",
        actionId: "77777777-7777-4777-8777-777777777777",
        applicationId: "11111111-1111-4111-8111-111111111111",
        applicationName: "Spore",
        subject: "publisher.write",
        risk: "high",
        requestedAt: "2026-09-07T11:00:00.000Z",
        requestSha256: "a".repeat(64),
        previewDiff: [
          {
            type: "CHANGE",
            path: ["listing", "title"],
            oldValue: "Old",
            value: "New",
          },
        ],
        githubIssuePreviewState: null,
      },
    ]);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain("LIMIT 100");
    expect(queries[0]).toContain("THEN action.request");
    expect(queries[0]).not.toContain(githubIssueCreateCapability);
    expect(queryBindings[0]).toContain(githubIssueCreateCapability);
    expect(queries[0]).toContain(
      "action.approval_id::text AS action_approval_id",
    );
  });

  it("validates GitHub issue previews against the complete scoped request", async () => {
    const applicationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const approvalId = "99999999-9999-4999-8999-999999999999";
    const actionId = "77777777-7777-4777-8777-777777777777";
    const request = buildGitHubIssueCreateActionRequest({
      schemaVersion: "1.0.0",
      kind: "github_issue_create",
      provider: "github",
      adapterRevision: "github-issue-create.v1",
      applicationId,
      content: buildGitHubIssueContent({
        applicationId,
        bindingId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        title: "Create a useful guide",
        body: "Document the result",
        roadmapItemId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      }),
      repository: {
        bindingId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        version: 3,
        readConnectionId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        repositoryIdentity: "github://installations/12/repositories/34",
        owner: "Example-Org",
        name: "Lantern_repo",
        baseBranch: "release/next",
      },
      decision: {
        id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        requestSha256: "b".repeat(64),
        citedEvidenceId: "11111111-1111-4111-8111-111111111111",
        policyVersion: "github-issue-policy-v2",
      },
      writeConnection: {
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        version: 8,
        manifestRevision: "github-issue-write.v1",
        accountIdentity: "github://installations/12/repositories/34",
      },
    });
    const digest = gitHubIssueCreateRequestSha256(request);
    const baseRow = {
      approval_kind: "external_action" as const,
      approval_id: approvalId,
      action_id: actionId,
      application_id: applicationId,
      application_name: "Spore",
      subject: githubIssueCreateCapability,
      risk: "3",
      requested_at: new Date("2026-09-07T11:00:00.000Z"),
      request_sha256: digest,
      preview_diff: [{ type: "CREATE", path: ["forged"], value: "ignored" }],
      action_request: request,
      action_request_sha256: digest,
      action_approval_id: approvalId,
      action_status: "pending_approval",
    };
    const queryBindings: unknown[][] = [];
    const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join(" ");
      expect(query).toContain("THEN action.request");
      expect(query).not.toContain(githubIssueCreateCapability);
      queryBindings.push(values);
      return Promise.resolve([baseRow]);
    }) as unknown as Sql;

    const [approval] = await new PostgresDashboardStore(sql).pendingApprovals();
    expect(queryBindings[0]).toContain(githubIssueCreateCapability);
    expect(approval?.githubIssuePreviewState).toBe("valid");
    expect(approval?.previewDiff).toEqual([
      { type: "CREATE", path: ["title"], value: "Create a useful guide" },
      {
        type: "CREATE",
        path: ["body"],
        value: request.content.body,
      },
      {
        type: "CREATE",
        path: ["repository"],
        value: "Example-Org/Lantern_repo",
      },
      { type: "CREATE", path: ["baseBranch"], value: "release/next" },
      {
        type: "CREATE",
        path: ["roadmapItemId"],
        value: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      },
      {
        type: "CREATE",
        path: ["decisionId"],
        value: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      },
      {
        type: "CREATE",
        path: ["citedEvidenceId"],
        value: "11111111-1111-4111-8111-111111111111",
      },
      {
        type: "CREATE",
        path: ["writeConnectionId"],
        value: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      },
    ]);
    expect(approval?.previewDiff).not.toEqual(baseRow.preview_diff);
    expect(approval).not.toHaveProperty("action_request");
  });

  it.each([
    [
      "foreign scoped request with matching stored digests",
      (() => {
        const foreignRequest = buildInvalidRequest(
          "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        );
        const foreignDigest = gitHubIssueCreateRequestSha256(foreignRequest);
        return {
          action_request: foreignRequest,
          action_request_sha256: foreignDigest,
          request_sha256: foreignDigest,
        };
      })(),
    ],
    ["missing request", { action_request: null }],
    [
      "wrong application",
      {
        action_request: {
          ...buildInvalidRequest(),
          applicationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        },
      },
    ],
    ["action digest mismatch", { action_request_sha256: "f".repeat(64) }],
    ["approval digest mismatch", { request_sha256: "f".repeat(64) }],
    [
      "wrong approval identity",
      { action_approval_id: "88888888-8888-4888-8888-888888888888" },
    ],
    ["wrong action status", { action_status: "executing" }],
    ["wrong risk", { risk: "2" }],
    ["missing action", { action_id: null }],
    [
      "changed content",
      {
        action_request: {
          ...buildInvalidRequest(),
          content: { ...buildInvalidRequest().content, title: "tampered" },
        },
      },
    ],
    [
      "changed marker",
      {
        action_request: {
          ...buildInvalidRequest(),
          content: {
            ...buildInvalidRequest().content,
            marker: "<!-- lantern:github-issue:v1:tampered -->",
          },
        },
      },
    ],
    [
      "tampered preview",
      {
        action_request: {
          ...buildInvalidRequest(),
          previewDiff: [...buildInvalidRequest().previewDiff].reverse(),
        },
      },
    ],
  ])(
    "marks a GitHub preview unavailable for %s while preserving the card",
    async (_name, override) => {
      warn.mockReset();
      const request = buildInvalidRequest();
      const digest = gitHubIssueCreateRequestSha256(request);
      const row = {
        approval_kind: "external_action" as const,
        approval_id: "99999999-9999-4999-8999-999999999999",
        action_id: "77777777-7777-4777-8777-777777777777",
        application_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        application_name: "Spore",
        subject: githubIssueCreateCapability,
        risk: "3",
        requested_at: new Date("2026-09-07T11:00:00.000Z"),
        request_sha256: digest,
        preview_diff: request.previewDiff,
        action_request: request,
        action_request_sha256: digest,
        action_approval_id: "99999999-9999-4999-8999-999999999999",
        action_status: "pending_approval",
        ...override,
      };
      const sql = (() => Promise.resolve([row])) as unknown as Sql;
      const [approval] = await new PostgresDashboardStore(
        sql,
      ).pendingApprovals();

      expect(approval).toMatchObject({
        approvalId: row.approval_id,
        actionId: row.action_id,
        applicationId: row.application_id,
        subject: githubIssueCreateCapability,
        githubIssuePreviewState: "unavailable",
        previewDiff: null,
      });
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "github_issue.approval_preview_unavailable",
          applicationId: row.application_id,
          actionId: row.action_id,
          approvalId: row.approval_id,
          errorCode: "stored_request_integrity_check_failed",
        }),
        "GitHub issue approval preview is unavailable",
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain(
        "Document the result",
      );
    },
  );

  it("preserves query errors instead of disguising them as unavailable previews", async () => {
    const sql = (() =>
      Promise.reject(new Error("database unavailable"))) as unknown as Sql;
    await expect(
      new PostgresDashboardStore(sql).pendingApprovals(),
    ).rejects.toThrow("database unavailable");
  });

  it("does not classify an asset title as a GitHub external action", async () => {
    const sql = (() =>
      Promise.resolve([
        {
          approval_kind: "asset",
          approval_id: "99999999-9999-4999-8999-999999999999",
          action_id: null,
          application_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          application_name: "Spore",
          subject: githubIssueCreateCapability,
          risk: "medium",
          requested_at: new Date("2026-09-07T11:00:00.000Z"),
          request_sha256: null,
          preview_diff: [{ type: "CREATE", path: ["title"], value: "Issue" }],
          action_request: null,
          action_request_sha256: null,
          action_approval_id: null,
          action_status: null,
        },
      ])) as unknown as Sql;

    const [approval] = await new PostgresDashboardStore(sql).pendingApprovals();

    expect(approval?.githubIssuePreviewState).toBeNull();
    expect(approval?.previewDiff).toEqual([
      { type: "CREATE", path: ["title"], value: "Issue" },
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  function buildInvalidRequest(
    applicationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  ) {
    return buildGitHubIssueCreateActionRequest({
      schemaVersion: "1.0.0",
      kind: "github_issue_create",
      provider: "github",
      adapterRevision: "github-issue-create.v1",
      applicationId,
      content: buildGitHubIssueContent({
        applicationId,
        bindingId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        title: "Create a useful guide",
        body: "Document the result",
        roadmapItemId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      }),
      repository: {
        bindingId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        version: 3,
        readConnectionId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        repositoryIdentity: "github://installations/12/repositories/34",
        owner: "Example-Org",
        name: "Lantern_repo",
        baseBranch: "release/next",
      },
      decision: {
        id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        requestSha256: "b".repeat(64),
        citedEvidenceId: "11111111-1111-4111-8111-111111111111",
        policyVersion: "github-issue-policy-v2",
      },
      writeConnection: {
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        version: 8,
        manifestRevision: "github-issue-write.v1",
        accountIdentity: "github://installations/12/repositories/34",
      },
    });
  }

  it("builds the home decision queue from page-scoped reads instead of the legacy summary", async () => {
    const { sql, queries } = portfolioSql();

    const home = await new PostgresDashboardStore(sql).portfolioHome();

    expect(home.strip).toEqual({
      attentionCount: 1,
      pendingApprovals: 1,
      spentMicros: "1500000",
      monthlyLimitMicros: "10000000",
      criticalAlerts: 0,
    });
    expect(home.attention).toEqual([
      expect.objectContaining({
        id: "approval:99999999-9999-4999-8999-999999999999",
        applicationId: "11111111-1111-4111-8111-111111111111",
        kind: "approval",
        href: "/approvals",
      }),
    ]);
    expect(home.strip.attentionCount).toBe(home.attention.length);
    expect(home.charts).toMatchObject({
      attentionByKind: [{ kind: "approval", count: 1 }],
      spendByApplication: [
        {
          applicationId: "11111111-1111-4111-8111-111111111111",
          name: "Spore",
          spentMicros: "1500000",
          reservedMicros: "250000",
          remainingMicros: "8250000",
        },
      ],
      collectorHealth: { healthy: 1, stale: 0, failed: 0 },
      learning: {
        experimentsRunning: 0,
        experimentsConcluded: 1,
        applicationsWithoutLearning: 0,
      },
    });
    expect(queries.some((query) => query.includes("FROM asset_reviews"))).toBe(
      false,
    );
    expect(
      queries.some((query) => query.includes("FROM payload_content_drafts")),
    ).toBe(false);
    expect(
      queries.some((query) =>
        query.includes("FROM localized_creative_variants"),
      ),
    ).toBe(false);
  });

  it("maps application cards from the same bounded portfolio read model", async () => {
    const { sql } = portfolioSql();

    const cards = await new PostgresDashboardStore(sql).applicationCards();

    expect(cards).toEqual([
      {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Spore",
        slug: "spore",
        onboardingState: "active",
        attentionCount: 1,
        spentMicros: "1500000",
        monthlyLimitMicros: "10000000",
        latestLearning: "Activation improved without harming retention.",
      },
    ]);
  });

  it("rejects an empty applicationOverview identifier", async () => {
    const sql = (async () => []) as unknown as Sql;
    const store = new PostgresDashboardStore(sql);

    await expect(store.applicationOverview("")).rejects.toThrow(
      /applicationId is required/,
    );
    await expect(store.applicationOverview("   ")).rejects.toThrow(
      /applicationId is required/,
    );
  });

  it("returns null when applicationOverview cannot find the application", async () => {
    const sql = ((strings: TemplateStringsArray) => {
      if (strings.join("").includes("JOIN application_controls")) {
        return Promise.resolve([]);
      }
      throw new Error(`Unexpected query: ${strings.join("")}`);
    }) as unknown as Sql;

    await expect(
      new PostgresDashboardStore(sql).applicationOverview(
        "11111111-1111-4111-8111-111111111111",
      ),
    ).resolves.toBeNull();
  });

  it("assembles an application cockpit from page-scoped reads", async () => {
    const { sql, queries } = portfolioSql();

    const overview = await new PostgresDashboardStore(sql).applicationOverview(
      "11111111-1111-4111-8111-111111111111",
    );

    expect(overview).toMatchObject({
      id: "11111111-1111-4111-8111-111111111111",
      name: "Spore",
      slug: "spore",
      onboardingState: "active",
      controls: {
        modelActionsEnabled: true,
        externalActionsEnabled: false,
        publishingEnabled: false,
      },
      spentMicros: "1500000",
      monthlyLimitMicros: "10000000",
      latestLearning: {
        experimentTitle: "Short onboarding",
        experimentStatus: "won",
        summary: "Activation improved without harming retention.",
      },
      topOpportunities: [],
      nextDecision: expect.objectContaining({
        kind: "approval",
        href: "/approvals",
      }),
      support: {
        staleOrFailedCollections: 0,
        unreadyDeliverables: 0,
        listingSummary: null,
        untriagedFeedback: 0,
      },
    });
    expect(overview?.readiness.activation.ready).toBe(false);
    expect(queries.some((query) => query.includes("FROM asset_reviews"))).toBe(
      false,
    );
  });

  it("rejects an empty applicationLearning identifier", async () => {
    const sql = (async () => []) as unknown as Sql;
    const store = new PostgresDashboardStore(sql);

    await expect(store.applicationLearning("")).rejects.toThrow(
      /applicationId is required/,
    );
    await expect(store.applicationLearning("   ")).rejects.toThrow(
      /applicationId is required/,
    );
  });

  it("returns null when applicationLearning cannot find the application", async () => {
    const sql = ((strings: TemplateStringsArray) => {
      if (
        strings.join("").includes("SELECT app.id::text, app.name") &&
        !strings.join("").includes("application_controls")
      ) {
        return Promise.resolve([]);
      }
      throw new Error(`Unexpected query: ${strings.join("")}`);
    }) as unknown as Sql;

    await expect(
      new PostgresDashboardStore(sql).applicationLearning(
        "11111111-1111-4111-8111-111111111111",
      ),
    ).resolves.toBeNull();
  });

  it("projects canonical experiment review details and rejects a foreign specification", async () => {
    const applicationId = "11111111-1111-4111-8111-111111111111";
    const experiment = ExperimentSchema.parse({
      id: "13131313-1313-4313-8313-131313131313",
      applicationId,
      hypothesisId: "14141414-1414-4414-8414-141414141414",
      title: "Verified wording pilot",
      status: "draft",
      audience: "Default listing en-US",
      channel: "google_play",
      message: "Grow journal. Cultivation planning",
      mechanism: "Observed exported visitors only; coverage is incomplete.",
      assetIds: [],
      primaryMetric: "store_listing_conversion_rate",
      guardrails: ["No win below 100 visitors"],
      baseline: 0,
      target: 0.01,
      minimumSample: 100,
      timeboxDays: 28,
      budgetLimitMicros: "0",
      autonomyLevel: "L1",
      result: null,
      confidence: null,
      decision: "pending",
      learning: null,
      createdAt: "2026-10-27T20:00:00.000Z",
      updatedAt: "2026-10-27T20:00:00.000Z",
    });
    const { sql } = learningSql({ experiments: [experiment] });
    const learning = await new PostgresDashboardStore(sql).applicationLearning(
      applicationId,
    );
    expect(learning?.decisionWorkspace.experiments[0]).toMatchObject({
      id: experiment.id,
      status: "draft",
      binding: null,
      specification: experiment,
    });
    const { sql: foreign } = learningSql({
      experiments: [
        {
          ...experiment,
          applicationId: "22222222-2222-4222-8222-222222222222",
        },
      ],
    });
    await expect(
      new PostgresDashboardStore(foreign).applicationLearning(applicationId),
    ).rejects.toThrow("Experiment review application scope mismatch");
  });
  it("assembles learning from page-scoped rankings, outcomes, and feedback", async () => {
    const promotions = [learningPromotion()];
    const { sql, queries } = learningSql({ promotions });

    const learning = await new PostgresDashboardStore(sql).applicationLearning(
      "11111111-1111-4111-8111-111111111111",
    );

    expect(learning).toMatchObject({
      id: "11111111-1111-4111-8111-111111111111",
      name: "Spore",
      opportunityPlanning: { policy: null, rankings: [] },
      lifecycle: {
        experiments: { draft: 1, running: 2, concluded: 3 },
        latestLearning: {
          experimentTitle: "Short onboarding",
          experimentStatus: "won",
          summary: "Activation improved without harming retention.",
        },
      },
      productFeedback: [],
      learningPromotions: promotions,
    });
    expect(learning?.decisionWorkspace).toEqual({
      experiments: [],
      measurementPlans: [],
      admittedMeasurements: [],
    });
    expect(learning?.blockingReviews).toBeUndefined();
    expect(
      queries.some((query) => query.includes("JOIN application_controls")),
    ).toBe(false);
    expect(queries.some((query) => query.includes("FROM experiments"))).toBe(
      true,
    );
    expect(
      queries.filter((query) => query.includes("FROM learning_promotions")),
    ).toHaveLength(1);
    expect(
      queries.find((query) => query.includes("FROM learning_promotions")),
    ).toContain("LIMIT 100");
  });

  it("rejects a learning-promotion read failure instead of returning partial learning", async () => {
    const { sql } = learningSql({
      promotionFailure: new Error("promotion read failed"),
    });

    await expect(
      new PostgresDashboardStore(sql).applicationLearning(
        "11111111-1111-4111-8111-111111111111",
      ),
    ).rejects.toThrow("promotion read failed");
  });

  it("includes blocking reviews only when a failed review sits on a pending asset", async () => {
    const { sql } = learningSql({
      blocking: [
        {
          id: "77777777-7777-4777-8777-777777777777",
          asset_title: "Onboarding hero",
          verdict: "failed" as const,
        },
      ],
    });

    const learning = await new PostgresDashboardStore(sql).applicationLearning(
      "11111111-1111-4111-8111-111111111111",
    );

    expect(learning?.blockingReviews).toEqual([
      {
        id: "77777777-7777-4777-8777-777777777777",
        assetTitle: "Onboarding hero",
        verdict: "failed",
      },
    ]);
  });

  it("rejects an empty applicationCampaigns identifier", async () => {
    const sql = (async () => []) as unknown as Sql;
    const store = new PostgresDashboardStore(sql);

    await expect(store.applicationCampaigns("")).rejects.toThrow(
      /applicationId is required/,
    );
  });

  it("returns null when applicationCampaigns cannot find the application", async () => {
    const sql = ((strings: TemplateStringsArray) => {
      if (strings.join("").includes("SELECT app.id::text, app.name")) {
        return Promise.resolve([]);
      }
      throw new Error(`Unexpected query: ${strings.join("")}`);
    }) as unknown as Sql;

    await expect(
      new PostgresDashboardStore(sql).applicationCampaigns(
        "11111111-1111-4111-8111-111111111111",
      ),
    ).resolves.toBeNull();
  });

  it("assembles page-scoped campaigns and templates without portfolio extras", async () => {
    const { sql, queries } = campaignSql();

    const workspace = await new PostgresDashboardStore(
      sql,
    ).applicationCampaigns("11111111-1111-4111-8111-111111111111");

    expect(workspace).toEqual({
      id: "11111111-1111-4111-8111-111111111111",
      name: "Spore",
      configuration: ApplicationConfigurationSchema.parse({
        productSummary: "A wellness application.",
      }),
      campaigns: [],
      templates: { publicTemplates: [], applicationTemplates: [] },
      releaseArtifacts: [],
      releaseReadiness: [],
      releaseActions: [],
      releaseLifecycle: [],
    });
    expect(queries.some((query) => query.includes("FROM campaigns"))).toBe(
      true,
    );
    expect(
      queries.some((query) => query.includes("JOIN application_controls")),
    ).toBe(true);
    expect(queries.some((query) => query.includes("FROM asset_reviews"))).toBe(
      false,
    );
  });

  it("selects the newest valid lifecycle evidence per promotion", async () => {
    const promotionActionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const content = (lifecycleState: "in_review" | "published") =>
      GooglePlayReleaseLifecycleEvidenceContentSchema.parse({
        provider: "google-play-mcp",
        observedAt:
          lifecycleState === "published"
            ? "2026-09-10T12:05:00.000Z"
            : "2026-09-10T12:00:00.000Z",
        packageName: "com.example.spore",
        track: "beta",
        versionCode: 240,
        releaseName: "Spore 2.4.0",
        providerLifecycleState:
          lifecycleState === "published"
            ? "RELEASE_LIFECYCLE_STATE_PUBLISHED"
            : "RELEASE_LIFECYCLE_STATE_IN_REVIEW",
        lifecycleState,
        dataState: "observed",
        testerVisible: lifecycleState === "published",
        terminal: lifecycleState === "published",
        matchingReleaseCount: 1,
        trackReleaseCount: 1,
        providerResultSha256: "a".repeat(64),
        schemaVersion: "1.0.0",
        epistemicStatus: "source_claim",
        captureMethod: "google_play_mcp",
        untrusted: true,
        promotionActionId,
        promotionRequestSha256: "b".repeat(64),
        artifactId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        supersedesEvidenceId: null,
        currentAtCapture: true,
      });
    const { sql } = campaignSql([
      {
        evidence_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        content: content("published"),
      },
      {
        evidence_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        content: content("in_review"),
      },
      { evidence_id: "invalid", content: { untrusted: true } },
    ]);
    const workspace = await new PostgresDashboardStore(
      sql,
    ).applicationCampaigns("11111111-1111-4111-8111-111111111111");
    expect(workspace?.releaseLifecycle).toEqual([
      {
        evidenceId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        content: content("published"),
      },
    ]);
  });

  it("rejects an empty applicationListing identifier", async () => {
    const sql = (async () => []) as unknown as Sql;
    const store = new PostgresDashboardStore(sql);

    await expect(store.applicationListing("")).rejects.toThrow(
      /applicationId is required/,
    );
  });

  it("returns null when applicationListing cannot find the application", async () => {
    const sql = ((strings: TemplateStringsArray) => {
      if (strings.join("").includes("SELECT app.id::text, app.name")) {
        return Promise.resolve([]);
      }
      throw new Error(`Unexpected query: ${strings.join("")}`);
    }) as unknown as Sql;

    await expect(
      new PostgresDashboardStore(sql).applicationListing(
        "11111111-1111-4111-8111-111111111111",
      ),
    ).resolves.toBeNull();
  });

  it("assembles page-scoped listing snapshots and proposals", async () => {
    const { sql, queries } = listingSql();

    const listing = await new PostgresDashboardStore(sql).applicationListing(
      "11111111-1111-4111-8111-111111111111",
    );

    expect(listing).toEqual({
      id: "11111111-1111-4111-8111-111111111111",
      name: "Spore",
      snapshots: [],
      proposals: [],
      marketScans: expect.any(Array),
      ownedReviews: expect.objectContaining({
        applicationId: "11111111-1111-4111-8111-111111111111",
        state: "unavailable",
        reviewCount: 0,
        averageRating: null,
      }),
    });
    expect(listing?.marketScans.map((scan) => scan.state)).toEqual([
      "healthy",
      "failed",
      "paused",
      "running",
      "stale",
      "never",
      "failed",
    ]);
    expect(listing?.marketScans[1]).toMatchObject({
      name: "Failed scan",
      errorCode: "UPSTREAM_TIMEOUT",
      errorMessage: "Timed out",
    });
    expect(
      queries.some((query) => query.includes("FROM store_listing_snapshots")),
    ).toBe(true);
    expect(
      queries.some((query) => query.includes("FROM store_listing_proposals")),
    ).toBe(true);
    expect(
      queries.filter((query) =>
        query.includes("SELECT company_id::text FROM applications WHERE id ="),
      ),
    ).toHaveLength(1);
    expect(
      queries.filter((query) =>
        query.includes("SELECT configuration FROM application_configurations"),
      ),
    ).toHaveLength(1);
    expect(
      queries.some((query) => query.includes("JOIN application_controls")),
    ).toBe(false);
  });

  it("rejects an empty applicationMeasurement identifier", async () => {
    const sql = (async () => []) as unknown as Sql;
    const store = new PostgresDashboardStore(sql);

    await expect(store.applicationMeasurement("")).rejects.toThrow(
      /applicationId is required/,
    );
    await expect(store.applicationMeasurement("   ")).rejects.toThrow(
      /applicationId is required/,
    );
  });

  it("returns null when applicationMeasurement cannot find the application", async () => {
    const sql = ((strings: TemplateStringsArray) => {
      if (strings.join("").includes("SELECT app.id::text, app.name")) {
        return Promise.resolve([]);
      }
      throw new Error(`Unexpected query: ${strings.join("")}`);
    }) as unknown as Sql;

    await expect(
      new PostgresDashboardStore(sql).applicationMeasurement(
        "11111111-1111-4111-8111-111111111111",
      ),
    ).resolves.toBeNull();
  });

  it("assembles page-scoped collection cursors and connections", async () => {
    const { sql, queries } = measurementSql();

    const measurement = await new PostgresDashboardStore(
      sql,
    ).applicationMeasurement("11111111-1111-4111-8111-111111111111");

    expect(measurement).toEqual({
      playListingCsvImport: null,
      playListingObservationPlan: {
        plan: null,
        evidenceId: null,
        sourceAgeDays: null,
        notReadyReasons: ["no_csv_observations"],
      },
      id: "11111111-1111-4111-8111-111111111111",
      name: "Spore",
      collections: [
        {
          provider: "google-analytics-data",
          stream: "traffic",
          status: "failed",
          watermarkAt: null,
          lastAttemptAt: "2026-09-07T08:00:00.000Z",
          lastSuccessAt: "2026-09-06T08:00:00.000Z",
          freshUntil: "2026-09-07T08:00:00.000Z",
          errorCode: "provider_timeout",
          errorMessage: "Provider timeout",
        },
      ],
      integrationConnections: [
        {
          id: "e1111111-1111-4111-8111-111111111111",
          scope: "application",
          provider: "google-analytics-data",
          displayName: "Spore GA4",
          accountIdentity: "properties/508823119",
          secretRef: "SPORE_GA4_SERVICE_ACCOUNT_JSON",
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: "2026-09-03T00:00:00.000Z",
        },
      ],
    });
    expect(
      queries.some((query) => query.includes("FROM collection_cursors")),
    ).toBe(true);
    expect(
      queries.some((query) => query.includes("FROM integration_connections")),
    ).toBe(true);
    expect(
      queries.some((query) => query.includes("JOIN application_controls")),
    ).toBe(false);
    expect(queries.some((query) => query.includes("error_message"))).toBe(true);
  });

  it("rejects an empty applicationSetup identifier", async () => {
    const sql = (async () => []) as unknown as Sql;
    const store = new PostgresDashboardStore(sql);

    await expect(store.applicationSetup("")).rejects.toThrow(
      /applicationId is required/,
    );
  });

  it("returns null when applicationSetup cannot find the application", async () => {
    const sql = ((strings: TemplateStringsArray) => {
      if (strings.join("").includes("JOIN application_controls")) {
        return Promise.resolve([]);
      }
      throw new Error(`Unexpected query: ${strings.join("")}`);
    }) as unknown as Sql;

    await expect(
      new PostgresDashboardStore(sql).applicationSetup(
        "11111111-1111-4111-8111-111111111111",
      ),
    ).resolves.toBeNull();
  });

  it("assembles page-scoped setup configuration, connections, and schedules", async () => {
    const { sql, queries } = setupSql();

    const setup = await new PostgresDashboardStore(sql).applicationSetup(
      "11111111-1111-4111-8111-111111111111",
    );

    expect(setup).toMatchObject({
      id: "11111111-1111-4111-8111-111111111111",
      name: "Spore",
      slug: "spore",
      status: "active",
      monthlyLimitMicros: "10000000",
      controls: {
        modelActionsEnabled: true,
        externalActionsEnabled: false,
        publishingEnabled: true,
      },
      integrationConnections: [],
      schedules: [],
      repositoryBindings: [],
      repositoryConnections: [],
    });
    expect(setup?.readiness.activation.ready).toBe(false);
    expect(
      queries.some((query) => query.includes("FROM integration_connections")),
    ).toBe(true);
    expect(queries.some((query) => query.includes("FROM run_schedules"))).toBe(
      true,
    );
  });

  it("resolves an active application from its stored host configuration", async () => {
    const values: unknown[][] = [];
    const sql = (async (
      _strings: TemplateStringsArray,
      ...parameters: unknown[]
    ) => {
      values.push(parameters);
      return [{ slug: "third-app" }];
    }) as unknown as Sql;
    const store = new PostgresDashboardStore(sql);

    await expect(
      store.applicationSlugForHost("Third.Example.org:443"),
    ).resolves.toBe("third-app");
    expect(values).toEqual([["third.example.org", "third.example.org"]]);
  });

  it("rejects invalid or ambiguous public host routing", async () => {
    let calls = 0;
    const sql = (async () => {
      calls += 1;
      return [{ slug: "one" }, { slug: "two" }];
    }) as unknown as Sql;
    const store = new PostgresDashboardStore(sql);

    await expect(
      store.applicationSlugForHost("not a host"),
    ).resolves.toBeNull();
    expect(calls).toBe(0);
    await expect(
      store.applicationSlugForHost("shared.example.org"),
    ).rejects.toThrow(/Multiple active applications/);
  });

  it("rejects an empty applicationRoadmap identifier", async () => {
    const sql = (async () => []) as unknown as Sql;
    const store = new PostgresDashboardStore(sql);

    await expect(store.applicationRoadmap("")).rejects.toThrow(
      /applicationId is required/,
    );
  });

  it("returns null when applicationRoadmap cannot find the application", async () => {
    const sql = ((strings: TemplateStringsArray) => {
      if (strings.join("").includes("SELECT app.id::text, app.name")) {
        return Promise.resolve([]);
      }
      throw new Error(`Unexpected query: ${strings.join("")}`);
    }) as unknown as Sql;

    await expect(
      new PostgresDashboardStore(sql).applicationRoadmap(
        "11111111-1111-4111-8111-111111111111",
      ),
    ).resolves.toBeNull();
  });

  it("assembles bounded roadmap metadata and canonical planning choices", async () => {
    const { sql, queries } = roadmapListSql();

    const roadmap = await new PostgresDashboardStore(sql).applicationRoadmap(
      "11111111-1111-4111-8111-111111111111",
    );

    expect(roadmap).toMatchObject({
      id: "11111111-1111-4111-8111-111111111111",
      name: "Spore",
      items: [
        {
          item: { id: "22222222-2222-4222-8222-222222222222" },
          activeDecision: { verdict: "accepted" },
        },
      ],
      evidenceOptions: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          source: "app_store_review",
          observedAt: "2026-09-06T10:00:00.000Z",
        },
      ],
    });
    expect(
      queries.some((query) => query.includes("FROM product_roadmap_items")),
    ).toBe(true);
    expect(
      queries.some(
        (query) =>
          query.includes("FROM evidence_records") &&
          query.includes("SELECT id::text, source, observed_at"),
      ),
    ).toBe(true);
  });

  it("returns null when applicationRoadmapItem cannot find the item", async () => {
    const { sql } = roadmapListSql({ itemRows: [] });

    await expect(
      new PostgresDashboardStore(sql).applicationRoadmapItem(
        "11111111-1111-4111-8111-111111111111",
        "22222222-2222-4222-8222-222222222222",
      ),
    ).resolves.toBeNull();
  });

  it("assembles roadmap item detail with ordered decision history and evidence options", async () => {
    const { sql } = roadmapListSql();

    const detail = await new PostgresDashboardStore(sql).applicationRoadmapItem(
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
    );

    expect(detail).toMatchObject({
      applicationId: "11111111-1111-4111-8111-111111111111",
      applicationName: "Spore",
      item: { id: "22222222-2222-4222-8222-222222222222" },
      decisions: [{ verdict: "accepted" }, { verdict: "refused" }],
      evidenceOptions: [{ id: "33333333-3333-4333-8333-333333333333" }],
    });
  });
});

function portfolioSql(): { sql: Sql; queries: string[] } {
  const queries: string[] = [];
  const sql = ((strings: TemplateStringsArray) => {
    const query = strings.join("");
    queries.push(query);
    if (query.includes("AS approval_kind")) {
      return Promise.resolve([
        {
          approval_kind: "external_action",
          approval_id: "99999999-9999-4999-8999-999999999999",
          action_id: "77777777-7777-4777-8777-777777777777",
          application_id: "11111111-1111-4111-8111-111111111111",
          application_name: "Spore",
          subject: "publisher.write",
          risk: "2",
          requested_at: new Date("2026-09-07T11:00:00.000Z"),
          request_sha256: "a".repeat(64),
          preview_diff: null,
        },
      ]);
    }
    if (query.includes("JOIN application_controls")) {
      return Promise.resolve([
        {
          id: "11111111-1111-4111-8111-111111111111",
          slug: "spore",
          name: "Spore",
          status: "active",
          configuration: { productSummary: "A wellness application." },
          model_actions_enabled: true,
          external_actions_enabled: false,
          publishing_enabled: false,
        },
      ]);
    }
    if (
      query.includes("FROM opportunity_ranking_policies") ||
      query.includes("o.specification AS opportunity") ||
      query.includes("FROM store_listing_snapshots")
    ) {
      return Promise.resolve([]);
    }
    if (
      query.includes("FROM operational_alerts") ||
      query.includes("FROM store_listing_proposals") ||
      query.includes("FROM product_feedback_submissions") ||
      query.includes("WITH dead_letters AS") ||
      query.includes("FROM campaigns") ||
      query.includes("FROM campaign_deliverables") ||
      query.includes("FROM campaign_opportunities") ||
      query.includes("FROM campaign_hypotheses") ||
      query.includes("FROM campaign_experiments") ||
      query.includes("FROM campaign_template_instantiations")
    ) {
      return Promise.resolve([]);
    }
    if (query.includes("FROM applications app")) {
      return Promise.resolve([
        {
          id: "11111111-1111-4111-8111-111111111111",
          slug: "spore",
          name: "Spore",
          status: "active",
          configuration: { productSummary: "A wellness application." },
          monthly_limit_micros: "10000000",
          spent_micros: "1500000",
          reserved_micros: "250000",
          failed_runs: 0,
          reconciling_actions: 0,
          failed_actions: 0,
          collection_freshness: [
            {
              provider: "fixture-provider",
              stream: "daily-users",
              status: "healthy",
              watermarkAt: "2026-09-07T00:00:00.000Z",
              lastAttemptAt: "2026-09-07T01:00:00.000Z",
              lastSuccessAt: "2026-09-07T01:00:00.000Z",
              freshUntil: "2026-09-08T01:00:00.000Z",
              errorCode: null,
              errorMessage: null,
            },
          ],
          experiments_running: 0,
          experiments_concluded: 1,
          latest_learning_experiment_title: "Short onboarding",
          latest_learning_experiment_status: "won",
          latest_learning_summary:
            "Activation improved without harming retention.",
          last_activity_at: new Date("2026-09-07T10:00:00.000Z"),
        },
      ]);
    }
    throw new Error(`Unexpected portfolio query: ${query}`);
  }) as unknown as Sql;
  return { sql, queries };
}

function learningSql(
  options: {
    blocking?: Array<{
      id: string;
      asset_title: string;
      verdict: "failed";
    }>;
    promotions?: LearningPromotion[];
    promotionFailure?: Error;
    experiments?: unknown[];
  } = {},
): { sql: Sql; queries: string[] } {
  const queries: string[] = [];
  const sql = ((strings: TemplateStringsArray) => {
    const query = strings.join("");
    queries.push(query);
    if (
      query.includes("SELECT app.id::text, app.name") &&
      !query.includes("application_controls")
    ) {
      return Promise.resolve([
        {
          id: "11111111-1111-4111-8111-111111111111",
          name: "Spore",
        },
      ]);
    }
    if (
      query.includes("FROM opportunity_ranking_policies") ||
      query.includes("o.specification AS opportunity")
    ) {
      return Promise.resolve([]);
    }
    if (query.includes("FROM product_feedback_submissions")) {
      return Promise.resolve([]);
    }
    if (query.includes("FROM experiments experiment")) {
      return Promise.resolve([
        {
          experiments_draft: 1,
          experiments_running: 2,
          experiments_concluded: 3,
          latest_learning_experiment_title: "Short onboarding",
          latest_learning_experiment_status: "won",
          latest_learning_summary:
            "Activation improved without harming retention.",
        },
      ]);
    }
    if (query.includes("FROM experiments") && query.includes("AND status IN")) {
      return Promise.resolve(
        (options.experiments ?? []).map((specification) => ({ specification })),
      );
    }
    if (query.includes("FROM experiment_measurement_bindings")) {
      return Promise.resolve([]);
    }
    if (query.includes("FROM lifecycle_measurement_plans")) {
      return Promise.resolve([]);
    }
    if (query.includes("FROM lifecycle_measurement_snapshots")) {
      return Promise.resolve([]);
    }
    if (query.includes("FROM asset_reviews review")) {
      return Promise.resolve(options.blocking ?? []);
    }
    if (query.includes("FROM memory_recall_events event")) {
      return Promise.resolve([
        {
          recall_count: 0,
          candidate_count: 0,
          returned_count: 0,
          stale_count: 0,
          superseded_count: 0,
          policy_filtered_count: 0,
          assessed_returned_count: 0,
          irrelevant_count: 0,
          contradictory_count: 0,
        },
      ]);
    }
    if (query.includes("FROM experiment_decisions")) {
      return Promise.resolve([]);
    }
    if (query.includes("FROM experiment_decision_materializations")) {
      return Promise.resolve([]);
    }
    if (query.includes("FROM learning_promotions")) {
      if (options.promotionFailure) {
        return Promise.reject(options.promotionFailure);
      }
      return Promise.resolve(
        (options.promotions ?? []).map((promotion) => ({
          specification: promotion,
        })),
      );
    }
    if (query.includes("FROM store_listing_proposals proposal")) {
      expect(query).toContain("WHERE proposal.application_id =");
      return Promise.resolve([]);
    }
    throw new Error(`Unexpected learning query: ${query}`);
  }) as unknown as Sql;
  sql.unsafe = ((source: string) => source) as unknown as Sql["unsafe"];
  return { sql, queries };
}

function learningPromotion(
  patch: Partial<LearningPromotion> = {},
): LearningPromotion {
  return LearningPromotionSchema.parse({
    id: "61111111-1111-4111-8111-111111111111",
    applicationId: "11111111-1111-4111-8111-111111111111",
    experimentId: "62222222-2222-4222-8222-222222222222",
    requestId: "63333333-3333-4333-8333-333333333333",
    requestSha256: "a".repeat(64),
    policyRevision: "learning-promotion/v1",
    status: "promoted",
    reasonCodes: [],
    applicability: "New users",
    validUntil: null,
    supersedesMemoryId: null,
    memoryId: "64444444-4444-4444-8444-444444444444",
    learning: "Short onboarding improved activation",
    confidence: 0.82,
    evidenceIds: ["65555555-5555-4555-8555-555555555555"],
    createdBy: "operator-1",
    createdAt: "2026-09-20T00:00:00.000Z",
    decidedAt: "2026-09-20T00:01:00.000Z",
    ...patch,
  });
}

function roadmapListSql(
  options: {
    itemRows?: readonly unknown[];
  } = {},
): { sql: Sql; queries: string[] } {
  const queries: string[] = [];
  const itemRow = {
    id: "22222222-2222-4222-8222-222222222222",
    application_id: "11111111-1111-4111-8111-111111111111",
    request_id: "44444444-4444-4444-8444-444444444444",
    request_sha256: "a".repeat(64),
    title: "Reduce onboarding drop-off",
    problem: "Users abandon onboarding before activation",
    origin_evidence_id: "33333333-3333-4333-8333-333333333333",
    origin_opportunity_id: null,
    created_by: "operator-1",
    created_at: new Date("2026-09-06T10:00:00.000Z"),
  };
  const acceptedDecision = {
    id: "55555555-5555-4555-8555-555555555555",
    applicationId: "11111111-1111-4111-8111-111111111111",
    roadmapItemId: "22222222-2222-4222-8222-222222222222",
    requestId: "66666666-6666-4666-8666-666666666666",
    requestSha256: "b".repeat(64),
    action: "commit" as const,
    citedEvidenceId: "33333333-3333-4333-8333-333333333333",
    supersedesDecisionId: null,
    rationale: "Backed by activation drop-off metric",
    verdict: "accepted" as const,
    reasonCodes: [],
    policyVersion: "1.0.0",
    createdBy: "operator-1",
    createdAt: "2026-09-06T10:05:00.000Z",
  };
  const refusedDecision = {
    ...acceptedDecision,
    id: "77777777-7777-4777-8777-777777777777",
    requestId: "88888888-8888-4888-8888-888888888888",
    action: "propose" as const,
    verdict: "refused" as const,
    reasonCodes: ["roadmap_item_already_decided" as const],
    createdAt: "2026-09-06T10:01:00.000Z",
  };
  const sql = ((strings: TemplateStringsArray) => {
    const query = strings.join("");
    queries.push(query);
    if (query.includes("SELECT app.id::text, app.name")) {
      return Promise.resolve([
        { id: "11111111-1111-4111-8111-111111111111", name: "Spore" },
      ]);
    }
    if (query.includes("FROM product_roadmap_items item")) {
      return Promise.resolve(
        (
          options.itemRows ?? [
            { ...itemRow, active_decision_specification: acceptedDecision },
          ]
        ).map((row) => row),
      );
    }
    if (query.includes("FROM product_roadmap_items")) {
      return Promise.resolve(options.itemRows?.length === 0 ? [] : [itemRow]);
    }
    if (query.includes("FROM product_roadmap_decisions")) {
      return Promise.resolve([
        { specification: acceptedDecision },
        { specification: refusedDecision },
      ]);
    }
    if (
      query.includes("FROM evidence_records") &&
      query.includes("SELECT id::text, source, observed_at")
    ) {
      return Promise.resolve([
        {
          id: "33333333-3333-4333-8333-333333333333",
          source: "app_store_review",
          observed_at: new Date("2026-09-06T10:00:00.000Z"),
        },
      ]);
    }
    if (
      query.includes("FROM product_feedback_submissions") ||
      query.includes("FROM product_goal_commitments")
    )
      return Promise.resolve([]);
    throw new Error(`Unexpected roadmap query: ${query}`);
  }) as unknown as Sql;
  sql.unsafe = ((source: string) => source) as unknown as Sql["unsafe"];
  return { sql, queries };
}

function campaignSql(lifecycleRows: readonly unknown[] = []): {
  sql: Sql;
  queries: string[];
} {
  const queries: string[] = [];
  const sql = ((strings: TemplateStringsArray) => {
    const query = strings.join("");
    queries.push(query);
    if (query.includes("SELECT app.id::text, app.name")) {
      return Promise.resolve([
        {
          id: "11111111-1111-4111-8111-111111111111",
          name: "Spore",
          status: "active",
          configuration: { productSummary: "A wellness application." },
          external_actions_enabled: true,
          publishing_enabled: true,
        },
      ]);
    }
    if (query.includes("SELECT id::text, company_id::text")) {
      return Promise.resolve([
        {
          id: "11111111-1111-4111-8111-111111111111",
          company_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        },
      ]);
    }
    if (
      query.includes("FROM campaigns") ||
      query.includes("FROM campaign_deliverables") ||
      query.includes("FROM campaign_opportunities") ||
      query.includes("FROM campaign_hypotheses") ||
      query.includes("FROM campaign_experiments") ||
      query.includes("FROM campaign_template_instantiations") ||
      query.includes("FROM public_campaign_templates") ||
      query.includes("FROM application_campaign_templates")
    ) {
      return Promise.resolve([]);
    }
    if (query.includes("FROM release_artifacts")) {
      return Promise.resolve([]);
    }
    if (query.includes("FROM external_actions")) {
      return Promise.resolve([]);
    }
    if (
      query.includes("FROM evidence_records") &&
      query.includes("google-play-mcp:release-lifecycle")
    ) {
      return Promise.resolve(lifecycleRows);
    }
    throw new Error(`Unexpected campaign query: ${query}`);
  }) as unknown as Sql;
  return { sql, queries };
}

function listingSql(): { sql: Sql; queries: string[] } {
  const queries: string[] = [];
  const sql = ((strings: TemplateStringsArray) => {
    const query = strings.join("");
    queries.push(query);
    if (
      query.includes("SELECT company_id::text FROM applications WHERE id =")
    ) {
      return Promise.resolve([
        {
          company_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        },
      ]);
    }
    if (
      query.includes("SELECT configuration FROM application_configurations")
    ) {
      return Promise.resolve([{ configuration: null }]);
    }
    if (
      query.includes("SELECT app.id::text, app.name") &&
      !query.includes("application_controls")
    ) {
      return Promise.resolve([
        {
          id: "11111111-1111-4111-8111-111111111111",
          name: "Spore",
        },
      ]);
    }
    if (
      query.includes("FROM store_listing_snapshots") ||
      query.includes("FROM store_listing_proposals")
    ) {
      return Promise.resolve([]);
    }
    if (query.includes("FROM run_schedules schedule")) {
      const base = {
        operation: "market_map",
        enabled: true,
        next_run_at: new Date("2099-01-01T08:00:00Z"),
        latest_run_status: "completed",
        attempt_count: 1,
        last_attempt_at: new Date("2026-09-09T08:00:00Z"),
        last_success_at: new Date("2026-09-09T08:01:00Z"),
        observed_at: new Date("2026-09-09T08:00:30Z"),
        fresh_until: new Date("2099-01-01T00:00:00Z"),
        evidence_count: 1,
        rank_checkpoint_count: 10,
        observed_rank_count: 8,
        not_observed_rank_count: 2,
        coverage_limit: 200,
        error_code: null,
        error_message: null,
      };
      return Promise.resolve([
        { ...base, schedule_id: "scan-1", name: "Healthy scan" },
        {
          ...base,
          schedule_id: "scan-2",
          name: "Failed scan",
          latest_run_status: "failed",
          error_code: "UPSTREAM_TIMEOUT",
          error_message: "Timed out",
        },
        { ...base, schedule_id: "scan-3", name: "Paused scan", enabled: false },
        {
          ...base,
          schedule_id: "scan-4",
          name: "Running scan",
          latest_run_status: "running",
          last_success_at: null,
        },
        {
          ...base,
          schedule_id: "scan-5",
          name: "Stale scan",
          fresh_until: new Date("2020-01-01T00:00:00Z"),
        },
        {
          ...base,
          schedule_id: "scan-6",
          name: "Never scan",
          latest_run_status: null,
          last_attempt_at: null,
          last_success_at: null,
          observed_at: null,
          fresh_until: null,
          evidence_count: 0,
          rank_checkpoint_count: 0,
          observed_rank_count: 0,
          not_observed_rank_count: 0,
          coverage_limit: null,
        },
        {
          ...base,
          schedule_id: "scan-7",
          name: "Missing evidence scan",
          evidence_count: 0,
        },
      ]);
    }
    throw new Error(`Unexpected listing query: ${query}`);
  }) as unknown as Sql;
  sql.begin = ((_options: string, callback: (tx: Sql) => Promise<unknown>) =>
    callback(sql)) as unknown as Sql["begin"];
  sql.unsafe = ((source: string) => source) as unknown as Sql["unsafe"];
  return { sql, queries };
}

function measurementSql(): { sql: Sql; queries: string[] } {
  const queries: string[] = [];
  const sql = ((strings: TemplateStringsArray) => {
    const query = strings.join("");
    queries.push(query);
    if (
      query.includes("SELECT id, company_id, content, content_sha256") &&
      query.includes("FROM evidence_records")
    ) {
      return Promise.resolve([]);
    }
    if (
      query.includes("JOIN application_configurations config") &&
      query.includes("FROM applications app")
    ) {
      return Promise.resolve([
        {
          id: "11111111-1111-4111-8111-111111111111",
          company_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          status: "active",
          configuration: {
            productSummary: "A wellness application.",
            stores: { googlePlayPackage: "com.example.spore" },
          },
        },
      ]);
    }
    if (query.includes("SELECT cursor FROM collection_cursors"))
      return Promise.resolve([]);
    if (query.includes("FROM metric_observations observation"))
      return Promise.resolve([]);
    if (
      query.includes("SELECT app.id::text, app.name") &&
      query.includes("company_id") &&
      !query.includes("application_controls")
    ) {
      return Promise.resolve([
        {
          id: "11111111-1111-4111-8111-111111111111",
          name: "Spore",
          company_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        },
      ]);
    }
    if (query.includes("FROM collection_cursors")) {
      return Promise.resolve([
        {
          provider: "google-analytics-data",
          stream: "traffic",
          status: "failed",
          watermark_at: null,
          last_attempt_at: new Date("2026-09-07T08:00:00.000Z"),
          last_success_at: new Date("2026-09-06T08:00:00.000Z"),
          fresh_until: new Date("2026-09-07T08:00:00.000Z"),
          error_code: "provider_timeout",
          error_message: "Provider timeout",
        },
      ]);
    }
    if (query.includes("FROM integration_connections")) {
      return Promise.resolve([
        {
          id: "e1111111-1111-4111-8111-111111111111",
          scope: "application",
          provider: "google-analytics-data",
          display_name: "Spore GA4",
          account_identity: "properties/508823119",
          secret_ref: "SPORE_GA4_SERVICE_ACCOUNT_JSON",
          enabled: true,
          health_status: "healthy",
          last_checked_at: new Date("2026-09-03T00:00:00.000Z"),
        },
      ]);
    }
    throw new Error(`Unexpected measurement query: ${query}`);
  }) as unknown as Sql;
  return { sql, queries };
}

function setupSql(): { sql: Sql; queries: string[] } {
  const queries: string[] = [];
  const sql = ((strings: TemplateStringsArray) => {
    const query = strings.join("");
    queries.push(query);
    if (
      query.includes("JOIN application_controls") &&
      query.includes("company_id") &&
      query.includes("default_monthly_budget_micros")
    ) {
      return Promise.resolve([
        {
          id: "11111111-1111-4111-8111-111111111111",
          slug: "spore",
          name: "Spore",
          status: "active",
          configuration: { productSummary: "A wellness application." },
          monthly_limit_micros: "10000000",
          model_actions_enabled: true,
          external_actions_enabled: false,
          publishing_enabled: true,
          company_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        },
      ]);
    }
    if (query.includes("FROM integration_connections")) {
      return Promise.resolve([]);
    }
    if (
      query.includes("FROM run_schedules") ||
      query.includes("FROM repository_bindings")
    ) {
      return Promise.resolve([]);
    }
    throw new Error(`Unexpected setup query: ${query}`);
  }) as unknown as Sql;
  return { sql, queries };
}
