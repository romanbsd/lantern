import { describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { PostgresDashboardStore } from "../src/dashboard-store.js";

describe("PostgresDashboardStore", () => {
  it("loads and maps the bounded approvals inbox independently", async () => {
    const queries: string[] = [];
    const sql = ((strings: TemplateStringsArray) => {
      queries.push(strings.join(""));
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
      },
    ]);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain("LIMIT 100");
  });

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

  it("assembles learning from page-scoped rankings, outcomes, and feedback", async () => {
    const { sql, queries } = learningSql();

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
    });
    expect(learning?.blockingReviews).toBeUndefined();
    expect(
      queries.some((query) => query.includes("JOIN application_controls")),
    ).toBe(false);
    expect(queries.some((query) => query.includes("FROM experiments"))).toBe(
      true,
    );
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
      campaigns: [],
      templates: { publicTemplates: [], applicationTemplates: [] },
    });
    expect(queries.some((query) => query.includes("FROM campaigns"))).toBe(
      true,
    );
    expect(
      queries.some((query) => query.includes("JOIN application_controls")),
    ).toBe(false);
    expect(queries.some((query) => query.includes("FROM asset_reviews"))).toBe(
      false,
    );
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
    });
    expect(
      queries.some((query) => query.includes("FROM store_listing_snapshots")),
    ).toBe(true);
    expect(
      queries.some((query) => query.includes("FROM store_listing_proposals")),
    ).toBe(true);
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
    });
    expect(setup?.readiness.activation.ready).toBe(false);
    expect(
      queries.some((query) => query.includes("FROM integration_connections")),
    ).toBe(true);
    expect(queries.some((query) => query.includes("FROM run_schedules"))).toBe(
      true,
    );
  });

  it("maps application health and derives portfolio totals without losing bigint precision", async () => {
    const calls: unknown[][] = [];
    const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push(values);
      if (strings.join("").includes("opportunity_ranking_policies")) {
        return Promise.resolve([]);
      }
      if (strings.join("").includes("o.specification AS opportunity")) {
        return Promise.resolve([]);
      }
      if (strings.join("").includes("AS approval_kind")) {
        return Promise.resolve([
          {
            approval_kind: "external_action",
            approval_id: "99999999-9999-4999-8999-999999999999",
            action_id: "77777777-7777-4777-8777-777777777777",
            application_id: "11111111-1111-4111-8111-111111111111",
            application_name: "Spore",
            subject: "publisher.write",
            risk: "2",
            requested_at: new Date("2026-09-02T12:03:00Z"),
            request_sha256: "a".repeat(64),
            preview_diff: null,
          },
        ]);
      }
      if (strings.join("").includes("FROM audit_events audit")) {
        return Promise.resolve([
          {
            id: "88888888-8888-4888-8888-888888888888",
            occurred_at: new Date("2026-09-02T12:05:00Z"),
            level: "warn",
            event_type: "external_action.failed",
            service: "lantern-worker",
            message: "Provider rejected the request",
            application_id: "11111111-1111-4111-8111-111111111111",
            application_name: "Spore",
            run_id: "22222222-2222-4222-8222-222222222222",
            actor_kind: "human",
            actor_id: "payload-user:7",
          },
        ]);
      }
      if (strings.join("").includes("FROM company_events")) {
        return Promise.resolve([
          { pending_projections: 6, dead_lettered_projections: 2 },
        ]);
      }
      if (strings.join("").includes("FROM operational_alerts alert")) {
        return Promise.resolve([
          {
            id: "aaaaaaaa-1111-4111-8111-111111111111",
            fingerprint: "external-action:action-1:reconcile",
            kind: "external_action.reconciliation_required",
            severity: "critical",
            message: "Provider outcome is unknown",
            application_id: "11111111-1111-4111-8111-111111111111",
            application_name: "Spore",
            run_id: "22222222-2222-4222-8222-222222222222",
            occurrence_count: 2,
            first_seen_at: new Date("2026-09-02T12:01:00Z"),
            last_seen_at: new Date("2026-09-02T12:04:00Z"),
          },
        ]);
      }
      if (strings.join("").includes("FROM asset_reviews review")) {
        return Promise.resolve([]);
      }
      if (strings.join("").includes("FROM payload_content_drafts")) {
        return Promise.resolve([]);
      }
      if (strings.join("").includes("FROM payload_publication_events")) {
        return Promise.resolve([]);
      }
      if (strings.join("").includes("FROM localized_creative_variants")) {
        return Promise.resolve([]);
      }
      if (strings.join("").includes("FROM store_listing_snapshots")) {
        return Promise.resolve([]);
      }
      if (strings.join("").includes("FROM store_listing_proposals")) {
        return Promise.resolve([]);
      }
      if (strings.join("").includes("FROM product_feedback_submissions")) {
        return Promise.resolve([]);
      }
      if (
        strings.join("").includes("FROM localized_creative_variant_outcomes")
      ) {
        return Promise.resolve([]);
      }
      if (strings.join("").includes("FROM campaigns")) {
        return Promise.resolve([]);
      }
      if (strings.join("").includes("FROM campaign_")) {
        return Promise.resolve([]);
      }
      if (strings.join("").includes("FROM public_campaign_templates")) {
        return Promise.resolve([]);
      }
      if (strings.join("").includes("FROM application_campaign_templates")) {
        return Promise.resolve([]);
      }
      if (strings.join("").includes("SELECT company_id FROM applications")) {
        return Promise.resolve([
          { company_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
        ]);
      }
      if (strings.join("").includes("SELECT id::text, company_id::text")) {
        return Promise.resolve([
          {
            id: "11111111-1111-4111-8111-111111111111",
            company_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          },
          {
            id: "33333333-3333-4333-8333-333333333333",
            company_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          },
        ]);
      }
      return Promise.resolve([
        applicationRow({
          name: "Spore",
          slug: "spore",
          status: "active",
          monthly_limit_micros: "9007199254740993",
          spent_micros: "1500000",
          reserved_micros: "250000",
          pending_approvals: 2,
          active_runs: 1,
          failed_runs: 1,
          reconciling_actions: 1,
          integration_connections: [
            {
              id: "55555555-5555-4555-8555-555555555555",
              scope: "application",
              provider: "google-pagespeed-insights",
              displayName: "PageSpeed Insights",
              accountIdentity: "default",
              secretRef: "LANTERN_PAGESPEED_API_KEY",
              enabled: true,
              healthStatus: "healthy",
              lastCheckedAt: "2026-09-02T12:04:00.000Z",
            },
          ],
          schedules: [],
          raw_artifacts: 2,
          metric_series: 3,
          metric_observations: 8,
          collection_freshness: [
            {
              provider: "fixture-provider",
              stream: "daily-users",
              status: "stale",
              watermarkAt: "2026-09-01T00:00:00Z",
              lastAttemptAt: "2026-09-02T00:00:00Z",
              lastSuccessAt: "2026-09-02T00:00:00Z",
              freshUntil: "2026-09-02T06:00:00Z",
              errorCode: null,
              errorMessage: null,
            },
          ],
        }),
        applicationRow({
          id: "33333333-3333-4333-8333-333333333333",
          name: "Mycologist",
          slug: "mycologist",
          status: "paused",
          monthly_limit_micros: "7",
          spent_micros: "500000",
          failed_actions: 1,
        }),
      ]);
    }) as unknown as Sql;
    sql.unsafe = ((source: string) => source) as unknown as Sql["unsafe"];

    const snapshot = await new PostgresDashboardStore(sql).snapshot(500);

    expect(snapshot.summary).toEqual({
      applications: 2,
      activeApplications: 1,
      pendingApprovals: 2,
      activeRuns: 1,
      attentionRequired: 5,
      openAlerts: 1,
      criticalAlerts: 1,
      staleCollections: 1,
      failedCollections: 0,
      pendingProjections: 6,
      deadLetteredProjections: 2,
      projectionLagSeconds: null,
      projectionLatencyMs: null,
      memoryIndexSize: 0,
      lastMemoryRebuildAt: null,
      monthlyLimitMicros: "9007199254741000",
      spentMicros: "2000000",
      reservedMicros: "250000",
    });
    expect(snapshot.applications[0]).toMatchObject({
      name: "Spore",
      onboardingState: "active",
      readiness: {
        activation: { ready: false },
        pagespeed: { ready: false },
      },
      controls: {
        modelActionsEnabled: true,
        externalActionsEnabled: false,
        publishingEnabled: false,
      },
      integrationConnections: [
        expect.objectContaining({
          provider: "google-pagespeed-insights",
          healthStatus: "healthy",
          secretRef: "LANTERN_PAGESPEED_API_KEY",
        }),
      ],
      knowledge: { evidenceRecords: 4, activeMemoryRecords: 3 },
      measurement: {
        rawArtifacts: 2,
        series: 3,
        observations: 8,
        collections: [expect.objectContaining({ status: "stale" })],
      },
      marketing: {
        runningExperiments: 2,
        draftAssets: 3,
        publishedAssets: 4,
        publications: 5,
      },
      lifecycle: {
        observations: 6,
        opportunities: 5,
        hypotheses: 4,
        experiments: { draft: 10, running: 11, concluded: 12 },
        latestLearning: {
          experimentTitle: "Short onboarding",
          experimentStatus: "won",
          summary: "Activation improved without harming retention.",
        },
      },
      lastActivityAt: "2026-09-02T12:00:00.000Z",
    });
    expect(snapshot.recentActivity[0]).toEqual({
      id: "88888888-8888-4888-8888-888888888888",
      occurredAt: "2026-09-02T12:05:00.000Z",
      level: "warn",
      eventType: "external_action.failed",
      service: "lantern-worker",
      message: "Provider rejected the request",
      applicationId: "11111111-1111-4111-8111-111111111111",
      applicationName: "Spore",
      runId: "22222222-2222-4222-8222-222222222222",
      actorKind: "human",
      actorId: "payload-user:7",
    });
    expect(snapshot.pendingApprovals[0]).toEqual({
      kind: "external_action",
      approvalId: "99999999-9999-4999-8999-999999999999",
      actionId: "77777777-7777-4777-8777-777777777777",
      applicationId: "11111111-1111-4111-8111-111111111111",
      applicationName: "Spore",
      subject: "publisher.write",
      risk: "2",
      requestedAt: "2026-09-02T12:03:00.000Z",
      requestSha256: "a".repeat(64),
      previewDiff: null,
    });
    expect(snapshot.operationalAlerts[0]).toMatchObject({
      severity: "critical",
      occurrenceCount: 2,
      applicationName: "Spore",
    });
    expect(snapshot.storeListingSnapshots).toEqual([]);
    expect(snapshot.storeListingProposals).toEqual([]);
    expect(calls[2]).toEqual([100]);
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
});

function applicationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    slug: "application",
    name: "Application",
    status: "draft",
    configuration: { productSummary: "Application summary." },
    timezone: "UTC",
    monthly_limit_micros: "0",
    spent_micros: "0",
    reserved_micros: "0",
    model_actions_enabled: true,
    external_actions_enabled: false,
    publishing_enabled: false,
    queued_runs: 0,
    active_runs: 0,
    failed_runs: 0,
    pending_approvals: 0,
    executing_actions: 0,
    reconciling_actions: 0,
    failed_actions: 0,
    evidence_records: 4,
    active_memory_records: 3,
    raw_artifacts: 0,
    metric_series: 0,
    metric_observations: 0,
    collection_freshness: [],
    running_experiments: 2,
    draft_assets: 3,
    published_assets: 4,
    publications: 5,
    observations: 6,
    opportunities: 5,
    hypotheses: 4,
    experiments_draft: 10,
    experiments_running: 11,
    experiments_concluded: 12,
    latest_learning_experiment_title: "Short onboarding",
    latest_learning_experiment_status: "won",
    latest_learning_summary: "Activation improved without harming retention.",
    last_activity_at: new Date("2026-09-02T12:00:00Z"),
    integration_connections: [],
    schedules: [],
    ...overrides,
  };
}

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
    if (query.includes("FROM asset_reviews review")) {
      return Promise.resolve(options.blocking ?? []);
    }
    throw new Error(`Unexpected learning query: ${query}`);
  }) as unknown as Sql;
  sql.unsafe = ((source: string) => source) as unknown as Sql["unsafe"];
  return { sql, queries };
}

function campaignSql(): { sql: Sql; queries: string[] } {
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
    throw new Error(`Unexpected listing query: ${query}`);
  }) as unknown as Sql;
  sql.unsafe = ((source: string) => source) as unknown as Sql["unsafe"];
  return { sql, queries };
}

function measurementSql(): { sql: Sql; queries: string[] } {
  const queries: string[] = [];
  const sql = ((strings: TemplateStringsArray) => {
    const query = strings.join("");
    queries.push(query);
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
    if (query.includes("FROM run_schedules")) {
      return Promise.resolve([]);
    }
    throw new Error(`Unexpected setup query: ${query}`);
  }) as unknown as Sql;
  return { sql, queries };
}
