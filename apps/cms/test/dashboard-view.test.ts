import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DashboardSnapshot } from "@lantern/db";
import {
  ApplicationConfigurationSchema,
  AssetIdSchema,
  CampaignSchema,
  CreativeVariantOutcomeSchema,
  CreativeVariantSchema,
  EvidenceIdSchema,
  PayloadContentDraftSchema,
  PayloadPublicationRecordSchema,
  PublicCampaignTemplateSchema,
  StoreListingProposalSchema,
  StoreListingSnapshotSchema,
} from "@lantern/contracts";
import { DashboardSnapshotView } from "../src/components/DashboardSnapshotView.js";

const ready = {
  target: "activation" as const,
  ready: true,
  issues: [],
};
const pagespeedReady = {
  target: "evidence.collect.pagespeed" as const,
  ready: true,
  issues: [],
};
const configuration = ApplicationConfigurationSchema.parse({
  productSummary: "A test application.",
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    refresh: vi.fn(),
  }),
}));

const baselineSnapshot: DashboardSnapshot = {
  generatedAt: "2026-09-02T10:00:00.000Z",
  summary: {
    applications: 2,
    activeApplications: 1,
    pendingApprovals: 5,
    activeRuns: 3,
    attentionRequired: 2,
    openAlerts: 1,
    criticalAlerts: 1,
    staleCollections: 1,
    failedCollections: 0,
    pendingProjections: 6,
    deadLetteredProjections: 1,
    monthlyLimitMicros: "2500000000",
    spentMicros: "128400000",
    reservedMicros: "9000000",
  },
  applications: [
    {
      id: "app-1",
      slug: "alpha",
      name: "Alpha",
      status: "active",
      onboardingState: "active",
      readiness: { activation: ready, pagespeed: pagespeedReady },
      configuration,
      timezone: "UTC",
      monthlyLimitMicros: "4500000000",
      spentMicros: "120000000",
      reservedMicros: "4000000",
      controls: {
        modelActionsEnabled: true,
        externalActionsEnabled: false,
        publishingEnabled: true,
      },
      work: {
        queuedRuns: 4,
        activeRuns: 2,
        failedRuns: 0,
        pendingApprovals: 3,
        executingActions: 1,
        reconcilingActions: 1,
        failedActions: 1,
      },
      knowledge: {
        evidenceRecords: 42,
        activeMemoryRecords: 11,
      },
      measurement: {
        rawArtifacts: 4,
        series: 6,
        observations: 24,
        collections: [
          {
            provider: "fixture-provider",
            stream: "daily-users",
            status: "stale",
            watermarkAt: "2026-09-01T00:00:00.000Z",
            lastAttemptAt: "2026-09-02T00:00:00.000Z",
            lastSuccessAt: "2026-09-02T00:00:00.000Z",
            freshUntil: "2026-09-02T06:00:00.000Z",
            errorCode: null,
            errorMessage: null,
          },
        ],
      },
      marketing: {
        runningExperiments: 2,
        draftAssets: 4,
        publishedAssets: 3,
        publications: 3,
      },
      opportunityPlanning: { policy: null, rankings: [] },
      lifecycle: {
        observations: 6,
        opportunities: 4,
        hypotheses: 3,
        experiments: { draft: 2, running: 2, concluded: 1 },
        latestLearning: {
          experimentTitle: "Short onboarding",
          experimentStatus: "won",
          summary: "Activation improved without harming retention.",
        },
      },
      lastActivityAt: "2026-09-02T09:52:31.000Z",
      integrationConnections: [],
      schedules: [
        {
          id: "71717171-7171-4717-8717-717171717171",
          name: "Daily research",
          capability: "marketing.research",
          cronExpression: "0 9 * * *",
          timezone: "UTC",
          enabled: true,
          version: 1,
          nextRunAt: "2026-09-05T09:00:00.000Z",
          lastRunId: null,
          skippedOccurrences: "0",
        },
      ],
    },
    {
      id: "app-2",
      slug: "beta",
      name: "Beta",
      status: "paused",
      onboardingState: "paused",
      readiness: { activation: ready, pagespeed: pagespeedReady },
      configuration,
      timezone: "America/New_York",
      monthlyLimitMicros: "500000000",
      spentMicros: "84000000",
      reservedMicros: "5000000",
      controls: {
        modelActionsEnabled: false,
        externalActionsEnabled: false,
        publishingEnabled: false,
      },
      work: {
        queuedRuns: 1,
        activeRuns: 1,
        failedRuns: 2,
        pendingApprovals: 2,
        executingActions: 3,
        reconcilingActions: 2,
        failedActions: 0,
      },
      knowledge: {
        evidenceRecords: 7,
        activeMemoryRecords: 6,
      },
      measurement: {
        rawArtifacts: 0,
        series: 0,
        observations: 0,
        collections: [],
      },
      marketing: {
        runningExperiments: 0,
        draftAssets: 1,
        publishedAssets: 0,
        publications: 0,
      },
      opportunityPlanning: { policy: null, rankings: [] },
      lastActivityAt: null,
      integrationConnections: [],
      schedules: [],
    },
  ],
  pendingApprovals: [
    {
      kind: "asset",
      approvalId: "approval-asset-1",
      actionId: null,
      applicationId: "app-1",
      applicationName: "Alpha",
      subject: "Alpha launch deck",
      risk: "medium",
      requestedAt: "2026-09-02T09:45:00.000Z",
      requestSha256: "sha256:alpha-asset",
      previewDiff: null,
    },
  ],
  operationalAlerts: [
    {
      id: "alert-1",
      fingerprint: "memory-projection:41:failed",
      kind: "memory_projection.dead_lettered",
      severity: "critical",
      message: "Embedding provider rejected the record",
      applicationId: "app-1",
      applicationName: "Alpha",
      runId: null,
      occurrenceCount: 3,
      firstSeenAt: "2026-09-02T09:00:00.000Z",
      lastSeenAt: "2026-09-02T09:05:00.000Z",
    },
  ],
  contentReviews: [],
  contentDrafts: [],
  creativeVariants: [],
  creativeVariantOutcomes: [],
  storeListingSnapshots: [],
  storeListingProposals: [],
  productFeedback: [],
  publications: [],
  campaigns: [],
  campaignTemplates: [],
  recentActivity: [
    {
      id: "evt-1",
      occurredAt: "2026-09-02T10:00:00.000Z",
      level: "warn",
      eventType: "run.failed",
      service: "agent-runner",
      message: "Worker failed while processing 7 queued actions",
      applicationId: "app-2",
      applicationName: "Beta",
      runId: "run-77",
      actorKind: "agent",
      actorId: "growth-analyst",
    },
    {
      id: "evt-2",
      occurredAt: "2026-09-02T09:52:31.000Z",
      level: "info",
      eventType: "budget.updated",
      service: "budget-manager",
      message: "Monthly budget cap changed for Alpha",
      applicationId: "app-1",
      applicationName: "Alpha",
      runId: null,
      actorKind: "human",
      actorId: "payload-user:7",
    },
  ],
};

describe("DashboardSnapshotView", () => {
  it("renders portfolio totals and application operational detail", () => {
    const html = renderToStaticMarkup(
      createElement(DashboardSnapshotView, { snapshot: baselineSnapshot }),
    );

    expect(html).toContain("Operational snapshot");
    expect(html).toContain("Operational alerts");
    expect(html).toContain("Embedding provider rejected the record");
    expect(html).toContain("CRITICAL");
    expect(html).toContain("Applications / active</dt><dd>2 / 1</dd>");
    expect(html).toContain("Pending approvals</dt><dd>5</dd>");
    expect(html).toContain("Active runs</dt><dd>3</dd>");
    expect(html).toContain("Attention required</dt><dd>2</dd>");
    expect(html).toContain("Stale / failed collections</dt><dd>1 / 0</dd>");
    expect(html).toContain("fixture-provider / daily-users: stale");
    expect(html).toContain(
      'scope="col">Knowledge</th><th scope="col">Measurement freshness</th>',
    );
    expect(html.indexOf("11 active memories")).toBeLessThan(
      html.indexOf("fixture-provider / daily-users: stale"),
    );
    expect(html).toContain("Pending projections</dt><dd>6</dd>");
    expect(html).toContain("Dead-lettered projections</dt><dd>1</dd>");
    expect(html).toContain("Portfolio totals");
    expect(html).toContain("$2500");
    expect(html).toContain("Alpha</p>");
    expect(html).toContain("alpha");
    expect(html).toContain("Queued: 4 · Active: 2 · Failed: 0");
    expect(html).toContain(
      'Model actions: <span class="dashboard-snapshot__state on">Enabled</span>',
    );
    expect(html).toContain("42 evidence records");
    expect(html).toContain("2 running experiments");
    expect(html).toContain("4 draft assets · 3 published assets");
    expect(html).toContain("Observations: 6");
    expect(html).toContain("Experiments: Draft 2 · Running 2 · Concluded 1");
    expect(html).toContain("Learning: Short onboarding (won)");
    expect(html).toContain("Activation improved without harming retention.");
    expect(html).toContain("run.failed");
    expect(html).toContain("Worker failed while processing 7 queued actions");
    expect(html).toContain("run-77");
    expect(html).toContain("agent:growth-analyst");
    expect(html).toContain("Operator controls");
    expect(html).toContain("Alpha");
    expect(html).toContain("asset");
    expect(html).toContain("Alpha launch deck");
    expect(html).toContain("No activity yet");
  });

  it("preserves large micros values without numeric precision loss", () => {
    const precisionSnapshot: DashboardSnapshot = {
      ...baselineSnapshot,
      summary: {
        ...baselineSnapshot.summary,
        monthlyLimitMicros: "9007199254740993",
      },
      applications: [
        {
          ...baselineSnapshot.applications[0]!,
          monthlyLimitMicros: "9007199254740993",
          spentMicros: "9007199254740993",
          reservedMicros: "9007199254740993",
        },
        ...baselineSnapshot.applications.slice(1),
      ],
      contentReviews: [],
      recentActivity: [],
    };

    const html = renderToStaticMarkup(
      createElement(DashboardSnapshotView, { snapshot: precisionSnapshot }),
    );

    expect(html).toContain("$9007199254.740993");
    expect(html).toContain("9007199254.740993");
  });

  it("shows Payload draft revision, evidence, and authenticated preview", () => {
    const contentDraft = PayloadContentDraftSchema.parse({
      id: "41111111-1111-4111-8111-111111111111",
      applicationId: "41111111-2222-4222-8222-222222222222",
      assetId: "41111111-3333-4333-8333-333333333333",
      locale: "en-US",
      documentKey:
        "41111111-2222-4222-8222-222222222222:41111111-3333-4333-8333-333333333333:en-US",
      providerDocumentId: "payload-doc-7",
      remoteRevision: "2026-09-06T08:00:00.000Z",
      status: "draft",
      content: {
        locale: "en-US",
        slug: "safe-microdosing-journal",
        title: "A safer journaling routine",
        excerpt: null,
        body: "Draft body",
        seo: {
          title: "A safer journaling routine",
          description: "A bounded preview of a safer journaling routine.",
          canonicalPath: "/learn/safe-microdosing-journal",
          noIndex: true,
        },
        media: [],
      },
      contentSha256: "a".repeat(64),
      requestSha256: "b".repeat(64),
      lastIdempotencyKey: "payload-draft-create-0001",
      previewUrl:
        "http://localhost:3211/preview/learn/alpha/en-US/safe-microdosing-journal",
      previewEvidenceId: "41111111-4444-4444-8444-444444444444",
      createdAt: "2026-09-06T08:00:00.000Z",
      updatedAt: "2026-09-06T08:00:00.000Z",
    });
    const html = renderToStaticMarkup(
      createElement(DashboardSnapshotView, {
        snapshot: { ...baselineSnapshot, contentDrafts: [contentDraft] },
      }),
    );

    expect(html).toContain("Payload content drafts");
    expect(html).toContain("A safer journaling routine");
    expect(html).toContain("2026-09-06T08:00:00.000Z");
    expect(html).toContain("41111111-4444-4444-8444-444444444444");
    expect(html).toContain(
      'href="http://localhost:3211/preview/learn/alpha/en-US/safe-microdosing-journal"',
    );
  });

  it("renders public mutation and compensation history", () => {
    const publication = PayloadPublicationRecordSchema.parse({
      id: "42111111-1111-4111-8111-111111111111",
      applicationId: "42111111-6666-4666-8666-666666666666",
      actionId: "42111111-2222-4222-8222-222222222222",
      draftId: "42111111-3333-4333-8333-333333333333",
      operation: "unpublish",
      status: "draft",
      providerDocumentId: "payload-doc-7",
      remoteRevision: "revision-8",
      canonicalUrl: "https://content.example.test/learn/safe-routine",
      evidenceId: "42111111-4444-4444-8444-444444444444",
      compensatesActionId: "42111111-5555-4555-8555-555555555555",
      occurredAt: "2026-09-06T10:00:00.000Z",
    });
    const html = renderToStaticMarkup(
      createElement(DashboardSnapshotView, {
        snapshot: { ...baselineSnapshot, publications: [publication] },
      }),
    );

    expect(html).toContain("Payload publication history");
    expect(html).toContain("unpublish");
    expect(html).toContain("compensates");
    expect(html).toContain(publication.evidenceId);
    expect(html).toContain(`href="${publication.canonicalUrl}"`);
  });

  it("renders localized review state and attributable outcomes", () => {
    const applicationId = "43000000-0000-4000-8000-000000000000";
    const variantId = "43111111-1111-4111-8111-111111111111";
    const variant = CreativeVariantSchema.parse({
      id: variantId,
      applicationId,
      sourceAssetId: "43222222-2222-4222-8222-222222222222",
      sourceRevisionId: "43333333-3333-4333-8333-333333333333",
      sourceContentSha256: "a".repeat(64),
      locale: "de-DE",
      mode: "transcreation",
      content: {
        payload: {
          locale: "de-DE",
          slug: "lokalisierte-kampagne",
          title: "Lokalisierte Kampagne",
          excerpt: null,
          body: "Inhalt",
          seo: {
            title: "Lokalisierte Kampagne",
            description:
              "Eine sorgfaeltig lokalisierte Kampagne fuer diesen Markt.",
            canonicalPath: "/learn/lokalisierte-kampagne",
            noIndex: false,
          },
          media: [],
        },
        links: [],
      },
      contentSha256: "b".repeat(64),
      payloadContentSha256: "c".repeat(64),
      terminology: [],
      fallbackLocale: null,
      marketClaimEvidenceIds: [],
      status: "reviewed",
      reviewerId: "locale-reviewer",
      reviewedAt: "2026-09-06T09:00:00.000Z",
      createdAt: "2026-09-06T08:00:00.000Z",
      updatedAt: "2026-09-06T09:00:00.000Z",
    });
    const outcome = CreativeVariantOutcomeSchema.parse({
      applicationId,
      outcomeId: "43444444-4444-4444-8444-444444444444",
      variantId,
      publicationId: "43555555-5555-4555-8555-555555555555",
      experimentId: "43666666-6666-4666-8666-666666666666",
      metric: "signup_conversion",
      value: 0.12,
      confidence: 0.8,
      evidenceId: "43777777-7777-4777-8777-777777777777",
      measuredAt: "2026-09-06T10:00:00.000Z",
    });
    const html = renderToStaticMarkup(
      createElement(DashboardSnapshotView, {
        snapshot: {
          ...baselineSnapshot,
          creativeVariants: [variant],
          creativeVariantOutcomes: [outcome],
        },
      }),
    );

    expect(html).toContain("Localized creative variants");
    expect(html).toContain("Lokalisierte Kampagne");
    expect(html).toContain("reviewed");
    expect(html).toContain("signup_conversion: 0.12");
  });

  it("renders model critique provenance and exact superseded policy snapshots", () => {
    const currentPolicy =
      baselineSnapshot.applications[0]!.configuration.contentReviewPolicy;
    const reviewPolicy = {
      ...currentPolicy,
      prohibitedClaims: ["guaranteed cure"],
    };
    const snapshot: DashboardSnapshot = {
      ...baselineSnapshot,
      contentReviews: [
        {
          id: "31111111-1111-4111-8111-111111111111",
          applicationId: baselineSnapshot.applications[0]!.id,
          applicationName: "Alpha",
          assetId: "32222222-2222-4222-8222-222222222222",
          assetTitle: "Store listing",
          reviewKind: "model",
          verdict: "failed",
          reviewerId: "agent:quality-compliance-editor",
          model: "gpt-5.5",
          runId: "33333333-3333-4333-8333-333333333333",
          contentSha256: "a".repeat(64),
          policyRevision: "b".repeat(64),
          currentContentSha256: "c".repeat(64),
          currentPolicyRevision: "d".repeat(64),
          contentChanged: true,
          policyChanged: true,
          reviewPolicy,
          currentPolicy,
          critique: {
            assetId: AssetIdSchema.parse(
              "32222222-2222-4222-8222-222222222222",
            ),
            contentSha256: "a".repeat(64),
            policyRevision: "b".repeat(64),
            locale: "en",
            verdict: "escalated",
            summary: "The health claim needs human review.",
            confidence: 0.81,
            findings: [
              {
                category: "compliance",
                severity: "warning",
                field: "content",
                message: "Confirm the jurisdiction-specific qualifier.",
                evidenceIds: [],
              },
            ],
          },
          issues: [
            {
              fingerprint: "e".repeat(64),
              code: "required_disclaimer_missing",
              severity: "error",
              field: "content",
              message: "Required disclaimer is missing.",
              ruleId: "health-disclaimer",
            },
          ],
          createdAt: "2026-09-06T00:00:00.000Z",
        },
      ],
    };
    const html = renderToStaticMarkup(
      createElement(DashboardSnapshotView, { snapshot }),
    );
    expect(html).toContain("Content review timeline");
    expect(html).toContain("The health claim needs human review.");
    expect(html).toContain("superseded content");
    expect(html).toContain("Exact policy snapshots");
    expect(html).toContain("guaranteed cure");
    expect(html).toContain("Required disclaimer is missing.");
  });

  it("renders coordinated campaign deliverables with independent readiness", () => {
    const campaign = CampaignSchema.parse({
      id: "71111111-1111-4111-8111-111111111111",
      applicationId: "72222222-2222-4222-8222-222222222222",
      name: "Autumn launch",
      status: "active",
      version: 2,
      brief: {
        objective: "Increase qualified activation",
        audience: "New growers",
        message: "A measured first grow",
        offer: null,
        constraints: [],
      },
      opportunityIds: ["73333333-3333-4333-8333-333333333333"],
      hypothesisIds: ["74444444-4444-4444-8444-444444444444"],
      experimentIds: [],
      startsAt: null,
      endsAt: null,
      deliverables: [
        {
          id: "75555555-5555-4555-8555-555555555555",
          applicationId: "72222222-2222-4222-8222-222222222222",
          campaignId: "71111111-1111-4111-8111-111111111111",
          name: "Store listing",
          channel: "store",
          format: "listing",
          brief: "Update the value proposition",
          risk: "medium",
          distribution: {
            destination: "google-play:production",
            locale: "en-US",
            scheduledAt: null,
            notes: "",
          },
          targetMetric: {
            metricKey: "store_conversion",
            direction: "increase",
            baseline: 0.2,
            target: 0.24,
            unit: "ratio",
          },
          dueAt: null,
          assetId: null,
          assetRevisionId: null,
          runId: null,
          externalActionId: null,
          version: 1,
          readiness: {
            state: "pending_approval",
            issues: [],
            assetStatus: "pending_approval",
            currentContentSha256: "a".repeat(64),
            linkedContentSha256: "a".repeat(64),
            approvalStatus: "pending",
            externalActionStatus: null,
          },
          createdAt: "2026-09-06T00:00:00.000Z",
          updatedAt: "2026-09-06T00:00:00.000Z",
        },
      ],
      createdBy: "operator-1",
      createdAt: "2026-09-06T00:00:00.000Z",
      updatedAt: "2026-09-06T00:01:00.000Z",
    });
    const html = renderToStaticMarkup(
      createElement(DashboardSnapshotView, {
        snapshot: { ...baselineSnapshot, campaigns: [campaign] },
      }),
    );
    expect(html).toContain("Campaign plans");
    expect(html).toContain("Autumn launch");
    expect(html).toContain("Store listing");
    expect(html).toContain("pending_approval");
    expect(html).toContain("Increase qualified activation");
  });

  it("renders the scoped campaign template inventory", () => {
    const publicTemplate = PublicCampaignTemplateSchema.parse({
      scope: "public",
      id: "aaaaaaaa-1111-4111-8111-111111111111",
      key: "product-launch",
      parameters: [
        { key: "text_value", kind: "text" },
        { key: "number_value", kind: "number" },
      ],
      blueprint: {
        campaignNameParameter: "text_value",
        objectiveParameter: "text_value",
        audienceParameter: "text_value",
        messageParameter: "text_value",
        offerParameter: null,
        constraintsParameter: null,
        durationDays: 7,
        deliverables: [
          {
            key: "launch-page",
            channel: "web",
            format: "page",
            risk: "low",
            direction: "increase",
            nameParameter: "text_value",
            briefParameter: "text_value",
            destinationParameter: "text_value",
            localeParameter: "text_value",
            metricKeyParameter: "text_value",
            baselineParameter: null,
            targetParameter: "number_value",
            unitParameter: "text_value",
            dueOffsetDays: 2,
            scheduledOffsetDays: 3,
          },
        ],
      },
      version: 1,
      createdBy: "operator-1",
      createdAt: "2026-09-06T00:00:00.000Z",
    });
    const html = renderToStaticMarkup(
      createElement(DashboardSnapshotView, {
        snapshot: {
          ...baselineSnapshot,
          campaignTemplates: [
            {
              applicationId: baselineSnapshot.applications[0]!.id,
              templates: {
                publicTemplates: [publicTemplate],
                applicationTemplates: [],
              },
            },
          ],
        },
      }),
    );
    expect(html).toContain("Campaign templates");
    expect(html).toContain("product-launch");
    expect(html).toContain("public: 1");
  });

  it("renders versioned store listings and exact stale-aware proposals", () => {
    const applicationId = "11111111-1111-4111-8111-111111111111";
    const content = {
      defaultLocale: "en-US",
      localizations: [
        {
          locale: "en-US",
          name: "Spore",
          subtitle: "Mindful routines",
          shortDescription: null,
          fullDescription: "Build a consistent routine.",
          promotionalText: null,
          keywords: ["routine"],
          releaseNotes: null,
        },
      ],
      screenshots: [],
      rating: { average: 4.5, count: 20 },
      reviews: [],
    };
    const listing = StoreListingSnapshotSchema.parse({
      id: "12121212-1212-4212-8212-121212121212",
      applicationId,
      platform: "google_play",
      externalAppId: "com.example.spore",
      version: 2,
      sourceRevision: "play-edit-2",
      revisionSha256: "a".repeat(64),
      content,
      sourceUpdatedAt: "2026-09-05T08:00:00.000Z",
      collectedAt: "2026-09-05T09:00:00.000Z",
      evidenceIds: ["13131313-1313-4313-8313-131313131313"],
      createdBy: "collector",
      createdAt: "2026-09-05T09:00:01.000Z",
    });
    const proposal = StoreListingProposalSchema.parse({
      id: "14141414-1414-4414-8414-141414141414",
      applicationId,
      platform: "google_play",
      externalAppId: "com.example.spore",
      baseSnapshotId: listing.id,
      baseRevisionSha256: listing.revisionSha256,
      targetContent: content,
      targetContentSha256: "b".repeat(64),
      diff: [
        {
          type: "CHANGE",
          path: ["localizations", 0, "subtitle"],
          oldValue: "Mindful routines",
          value: "A mindful routine",
        },
      ],
      evidenceIds: listing.evidenceIds,
      opportunityIds: ["15151515-1515-4515-8515-151515151515"],
      status: "stale",
      createdBy: "operator-1",
      createdAt: "2026-09-05T10:00:00.000Z",
    });
    const html = renderToStaticMarkup(
      createElement(DashboardSnapshotView, {
        snapshot: {
          ...baselineSnapshot,
          storeListingSnapshots: [listing],
          storeListingProposals: [proposal],
        },
      }),
    );

    expect(html).toContain("Store listing workspace");
    expect(html).toContain("google_play · v2");
    expect(html).toContain("rating 4.50 (20)");
    expect(html).toContain("<strong>stale</strong> · 1 exact changes");
    expect(html).toContain("&quot;subtitle&quot;");
  });

  it("renders redacted product feedback workflow state and evidence linkage", () => {
    const html = renderToStaticMarkup(
      createElement(DashboardSnapshotView, {
        snapshot: {
          ...baselineSnapshot,
          productFeedback: [
            {
              id: "11111111-1111-4111-8111-111111111111",
              applicationId: "app-1",
              currentEvidenceId: EvidenceIdSchema.parse(
                "22222222-2222-4222-8222-222222222222",
              ),
              category: "feature_request",
              platform: "ios",
              locale: "en-US",
              appVersion: "2.4.0",
              status: "planned",
              priority: "high",
              version: 2,
              triageReason: "Validated customer need",
              submittedBy: "operator",
              occurredAt: "2026-09-06T10:00:00.000Z",
              createdAt: "2026-09-06T10:01:00.000Z",
              updatedAt: "2026-09-06T10:02:00.000Z",
              lifecycle: "active",
              text: "Please add calendar export",
              redactions: { email: 1 },
            },
          ],
        },
      }),
    );
    expect(html).toContain("Product feedback");
    expect(html).toContain("Please add calendar export");
    expect(html).toContain("planned");
    expect(html).toContain("Validated customer need");
    expect(html).toContain("22222222-2222-4222-8222-222222222222");
  });

  it("renders clear states when there is no application data or activity", () => {
    const emptySnapshot: DashboardSnapshot = {
      generatedAt: "2026-09-02T10:00:00.000Z",
      summary: {
        applications: 0,
        activeApplications: 0,
        pendingApprovals: 0,
        activeRuns: 0,
        attentionRequired: 0,
        openAlerts: 0,
        criticalAlerts: 0,
        staleCollections: 0,
        failedCollections: 0,
        pendingProjections: 0,
        deadLetteredProjections: 0,
        monthlyLimitMicros: "0",
        spentMicros: "0",
        reservedMicros: "0",
      },
      applications: [],
      pendingApprovals: [],
      operationalAlerts: [],
      contentReviews: [],
      contentDrafts: [],
      creativeVariants: [],
      creativeVariantOutcomes: [],
      storeListingSnapshots: [],
      storeListingProposals: [],
      productFeedback: [],
      publications: [],
      campaigns: [],
      campaignTemplates: [],
      recentActivity: [],
    };

    const html = renderToStaticMarkup(
      createElement(DashboardSnapshotView, { snapshot: emptySnapshot }),
    );

    expect(html).toContain(
      "No applications are currently reporting snapshots.",
    );
    expect(html).toContain("No recent audit activity is available.");
  });
});
