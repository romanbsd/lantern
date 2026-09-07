import {
  ApplicationConfigurationSchema,
  HostnamePattern,
  type ApplicationConfiguration,
  type OpportunityPlanningSnapshot,
  ContentReviewCritiqueSchema,
  ContentReviewIssueSchema,
  ContentReviewPolicySchema,
  type ContentReviewCritique,
  type ContentReviewPolicy,
  type ContentReviewIssue,
  type Campaign,
  type CampaignTemplateSnapshot,
  CreativeVariantOutcomeSchema,
  CreativeVariantSchema,
  type CreativeVariant,
  type CreativeVariantOutcome,
  PayloadContentDraftSchema,
  PayloadDraftDiffEntrySchema,
  PayloadPublicationRecordSchema,
  type PayloadContentDraft,
  type PayloadDraftDiffEntry,
  type PayloadPublicationRecord,
  type StoreListingProposal,
  type StoreListingSnapshot,
  type ProductFeedback,
} from "@lantern/contracts";
import {
  applicationOnboardingState,
  evaluateApplicationReadiness,
  canonicalSha256,
  type ApplicationOnboardingState,
  type ApplicationReadiness,
} from "@lantern/core";
import type { Sql } from "postgres";
import { PostgresOpportunityPlanningStore } from "./opportunity-planning-store.js";
import { PostgresCampaignStore } from "./campaign-store.js";
import { PostgresStoreListingStore } from "./store-listing-store.js";
import { PostgresProductFeedbackStore } from "./product-feedback-store.js";
import {
  deriveAttention,
  type AttentionApplication,
  type AttentionItem,
  type AttentionKind,
  type AttentionListingProposal,
  type AttentionProductFeedback,
  type AttentionSources,
  type DeadLetteredProjection,
} from "./operator-attention.js";
import {
  mapChartWindow,
  resolveChartRange,
  type ApplicationChartWindow,
  type ChartCollector,
  type MetricChartObservationSource,
  type SpendChartSource,
} from "./operator-charts.js";

export type DashboardApplication = {
  id: string;
  slug: string;
  name: string;
  status: "draft" | "active" | "paused" | "retired";
  onboardingState: ApplicationOnboardingState;
  readiness: {
    activation: ApplicationReadiness;
    pagespeed: ApplicationReadiness;
  };
  timezone: string;
  configuration: ApplicationConfiguration;
  monthlyLimitMicros: string;
  spentMicros: string;
  reservedMicros: string;
  controls: {
    modelActionsEnabled: boolean;
    externalActionsEnabled: boolean;
    publishingEnabled: boolean;
  };
  work: {
    queuedRuns: number;
    activeRuns: number;
    failedRuns: number;
    pendingApprovals: number;
    executingActions: number;
    reconcilingActions: number;
    failedActions: number;
  };
  knowledge: {
    evidenceRecords: number;
    activeMemoryRecords: number;
  };
  measurement: {
    rawArtifacts: number;
    series: number;
    observations: number;
    collections: readonly {
      provider: string;
      stream: string;
      status: "never" | "healthy" | "stale" | "failed";
      watermarkAt: string | null;
      lastAttemptAt: string;
      lastSuccessAt: string | null;
      freshUntil: string | null;
      errorCode: string | null;
      errorMessage: string | null;
    }[];
  };
  marketing: {
    runningExperiments: number;
    draftAssets: number;
    publishedAssets: number;
    publications: number;
  };
  lifecycle?: {
    observations: number;
    opportunities: number;
    hypotheses: number;
    experiments: {
      draft: number;
      running: number;
      concluded: number;
    };
    latestLearning: {
      experimentTitle: string;
      experimentStatus: string;
      summary: string;
    } | null;
  };
  opportunityPlanning: OpportunityPlanningSnapshot;
  lastActivityAt: string | null;
  integrationConnections: readonly {
    id: string;
    scope: "application" | "portfolio";
    provider: string;
    displayName: string;
    accountIdentity: string;
    secretRef: string | null;
    enabled: boolean;
    healthStatus: string;
    lastCheckedAt: string | null;
  }[];
  schedules: readonly {
    id: string;
    name: string;
    capability: string;
    cronExpression: string;
    timezone: string;
    enabled: boolean;
    version: number;
    nextRunAt: string;
    lastRunId: string | null;
    skippedOccurrences: string;
  }[];
};

export type DashboardActivity = {
  id: string;
  occurredAt: string;
  level: "info" | "warn" | "error";
  eventType: string;
  service: string;
  message: string;
  applicationId: string | null;
  applicationName: string | null;
  runId: string | null;
  actorKind: "human" | "agent" | "service" | "system" | null;
  actorId: string | null;
};

export type DashboardPendingApproval = {
  kind: "asset" | "external_action";
  approvalId: string;
  actionId: string | null;
  applicationId: string;
  applicationName: string;
  subject: string;
  risk: string;
  requestedAt: string;
  requestSha256: string | null;
  previewDiff: readonly PayloadDraftDiffEntry[] | null;
};

export type DashboardOperationalAlert = {
  id: string;
  fingerprint: string;
  kind: string;
  severity: "warning" | "error" | "critical";
  message: string;
  applicationId: string | null;
  applicationName: string | null;
  runId: string | null;
  occurrenceCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
};

export type DashboardContentReview = {
  id: string;
  applicationId: string;
  applicationName: string;
  assetId: string;
  assetTitle: string;
  reviewKind: "deterministic" | "model";
  verdict: "passed" | "failed";
  reviewerId: string;
  model: string | null;
  runId: string | null;
  contentSha256: string;
  policyRevision: string;
  currentContentSha256: string;
  currentPolicyRevision: string;
  contentChanged: boolean;
  policyChanged: boolean;
  reviewPolicy: ContentReviewPolicy;
  currentPolicy: ContentReviewPolicy;
  critique: ContentReviewCritique | null;
  issues: readonly ContentReviewIssue[];
  createdAt: string;
};

export type DashboardSnapshot = {
  generatedAt: string;
  summary: {
    applications: number;
    activeApplications: number;
    pendingApprovals: number;
    activeRuns: number;
    attentionRequired: number;
    openAlerts: number;
    criticalAlerts: number;
    staleCollections: number;
    failedCollections: number;
    pendingProjections: number;
    deadLetteredProjections: number;
    projectionLagSeconds?: number | null;
    projectionLatencyMs?: number | null;
    memoryIndexSize?: number;
    lastMemoryRebuildAt?: string | null;
    monthlyLimitMicros: string;
    spentMicros: string;
    reservedMicros: string;
  };
  applications: readonly DashboardApplication[];
  pendingApprovals: readonly DashboardPendingApproval[];
  operationalAlerts: readonly DashboardOperationalAlert[];
  contentReviews: readonly DashboardContentReview[];
  contentDrafts: readonly PayloadContentDraft[];
  publications: readonly PayloadPublicationRecord[];
  creativeVariants: readonly CreativeVariant[];
  creativeVariantOutcomes: readonly CreativeVariantOutcome[];
  storeListingSnapshots: readonly StoreListingSnapshot[];
  storeListingProposals: readonly StoreListingProposal[];
  productFeedback: readonly ProductFeedback[];
  campaigns: readonly Campaign[];
  campaignTemplates: readonly {
    applicationId: string;
    templates: CampaignTemplateSnapshot;
  }[];
  recentActivity: readonly DashboardActivity[];
};

export type PortfolioHome = {
  generatedAt: string;
  strip: {
    attentionCount: number;
    pendingApprovals: number;
    spentMicros: string;
    monthlyLimitMicros: string;
    criticalAlerts: number;
  };
  attention: ReturnType<typeof deriveAttention>;
  charts: {
    attentionByKind: readonly { kind: AttentionKind; count: number }[];
    spendByApplication: readonly {
      applicationId: string;
      name: string;
      spentMicros: string;
      reservedMicros: string;
      remainingMicros: string;
    }[];
    collectorHealth: { healthy: number; stale: number; failed: number };
    learning: {
      experimentsRunning: number;
      experimentsConcluded: number;
      applicationsWithoutLearning: number;
    };
  };
};

export type ApplicationCard = {
  id: string;
  name: string;
  slug: string;
  onboardingState: DashboardApplication["onboardingState"];
  attentionCount: number;
  spentMicros: string;
  monthlyLimitMicros: string;
  latestLearning: string | null;
};

export type ApplicationOverview = {
  id: string;
  name: string;
  slug: string;
  onboardingState: DashboardApplication["onboardingState"];
  controls: DashboardApplication["controls"];
  monthlyLimitMicros: string;
  spentMicros: string;
  reservedMicros: string;
  readiness: DashboardApplication["readiness"];
  latestLearning: NonNullable<
    DashboardApplication["lifecycle"]
  >["latestLearning"];
  topOpportunities: readonly {
    opportunityId: string;
    title: string;
    score: number;
  }[];
  nextDecision: AttentionItem | null;
  support: {
    staleOrFailedCollections: number;
    unreadyDeliverables: number;
    listingSummary: string | null;
    untriagedFeedback: number;
    collections: DashboardApplication["measurement"]["collections"];
  };
};

export type ApplicationLearning = {
  id: string;
  name: string;
  opportunityPlanning: OpportunityPlanningSnapshot;
  lifecycle: {
    experiments: NonNullable<DashboardApplication["lifecycle"]>["experiments"];
    latestLearning: NonNullable<
      DashboardApplication["lifecycle"]
    >["latestLearning"];
  };
  productFeedback: readonly ProductFeedback[];
  blockingReviews?: readonly {
    id: string;
    assetTitle: string;
    verdict: "failed";
  }[];
};

export type ApplicationCampaigns = {
  id: string;
  name: string;
  campaigns: readonly Campaign[];
  templates: CampaignTemplateSnapshot;
};

export type ApplicationListing = {
  id: string;
  name: string;
  snapshots: readonly StoreListingSnapshot[];
  proposals: readonly StoreListingProposal[];
};

export type ApplicationMeasurement = {
  id: string;
  name: string;
  collections: DashboardApplication["measurement"]["collections"];
  integrationConnections: DashboardApplication["integrationConnections"];
};

export type ApplicationSetup = {
  id: string;
  name: string;
  slug: string;
  status: DashboardApplication["status"];
  onboardingState: DashboardApplication["onboardingState"];
  configuration: DashboardApplication["configuration"];
  controls: DashboardApplication["controls"];
  monthlyLimitMicros: string;
  readiness: {
    activation: DashboardApplication["readiness"]["activation"];
  };
  integrationConnections: DashboardApplication["integrationConnections"];
  schedules: DashboardApplication["schedules"];
};

type OverviewIdentityRow = {
  id: string;
  slug: string;
  name: string;
  status: DashboardApplication["status"];
  configuration: unknown;
  model_actions_enabled: boolean;
  external_actions_enabled: boolean;
  publishing_enabled: boolean;
};

type ListingVersionRow = {
  platform: AttentionListingProposal["platform"];
  version: number;
};

type MeasurementCollectionRow = {
  provider: string;
  stream: string;
  status: DashboardApplication["measurement"]["collections"][number]["status"];
  watermark_at: Date | string | null;
  last_attempt_at: Date | string;
  last_success_at: Date | string | null;
  fresh_until: Date | string | null;
  error_code: string | null;
  error_message: string | null;
};

type MeasurementConnectionRow = {
  id: string;
  scope: "application" | "portfolio";
  provider: string;
  display_name: string;
  account_identity: string;
  secret_ref: string | null;
  enabled: boolean;
  health_status: string;
  last_checked_at: Date | string | null;
};

type SetupIdentityRow = {
  id: string;
  slug: string;
  name: string;
  status: DashboardApplication["status"];
  configuration: unknown;
  monthly_limit_micros: string;
  model_actions_enabled: boolean;
  external_actions_enabled: boolean;
  publishing_enabled: boolean;
  company_id: string;
};

type SetupScheduleRow = {
  id: string;
  name: string;
  capability: string | null;
  cron_expression: string;
  timezone: string;
  enabled: boolean;
  version: number;
  next_run_at: Date | string;
  last_run_id: string | null;
  skipped_occurrences: string;
};

type ApplicationRow = {
  id: string;
  slug: string;
  name: string;
  status: DashboardApplication["status"];
  configuration: unknown;
  timezone: string;
  monthly_limit_micros: string;
  spent_micros: string;
  reserved_micros: string;
  model_actions_enabled: boolean;
  external_actions_enabled: boolean;
  publishing_enabled: boolean;
  queued_runs: number;
  active_runs: number;
  failed_runs: number;
  pending_approvals: number;
  executing_actions: number;
  reconciling_actions: number;
  failed_actions: number;
  evidence_records: number;
  active_memory_records: number;
  raw_artifacts: number;
  metric_series: number;
  metric_observations: number;
  collection_freshness: DashboardApplication["measurement"]["collections"];
  running_experiments: number;
  draft_assets: number;
  published_assets: number;
  publications: number;
  observations: number;
  opportunities: number;
  hypotheses: number;
  experiments_draft: number;
  experiments_running: number;
  experiments_concluded: number;
  latest_learning_experiment_title: string | null;
  latest_learning_experiment_status: string | null;
  latest_learning_summary: string | null;
  last_activity_at: Date | null;
  integration_connections: Array<{
    id: string;
    scope: "application" | "portfolio";
    provider: string;
    displayName: string;
    accountIdentity: string;
    secretRef: string | null;
    enabled: boolean;
    healthStatus: string;
    lastCheckedAt: string | null;
  }>;
  schedules: DashboardApplication["schedules"];
};

type PortfolioApplicationRow = {
  id: string;
  slug: string;
  name: string;
  status: DashboardApplication["status"];
  configuration: unknown;
  monthly_limit_micros: string;
  spent_micros: string;
  reserved_micros: string;
  failed_runs: number;
  reconciling_actions: number;
  failed_actions: number;
  collection_freshness: DashboardApplication["measurement"]["collections"];
  experiments_running: number;
  experiments_concluded: number;
  latest_learning_experiment_title: string | null;
  latest_learning_experiment_status: string | null;
  latest_learning_summary: string | null;
  last_activity_at: Date | null;
};

type AttentionListingProposalRow = {
  id: string;
  application_id: string;
  platform: AttentionListingProposal["platform"];
  status: AttentionListingProposal["status"];
  created_at: Date;
};

type AttentionProductFeedbackRow = {
  id: string;
  application_id: string;
  category: string;
  status: AttentionProductFeedback["status"];
  priority: AttentionProductFeedback["priority"];
  lifecycle: AttentionProductFeedback["lifecycle"];
  occurred_at: Date;
  updated_at: Date;
};

type DeadLetteredProjectionRow = {
  application_id: string;
  application_name: string;
  count: number;
  occurred_at: Date;
};

type ProjectionRow = {
  pending_projections: number;
  dead_lettered_projections: number;
  projection_lag_seconds?: number | null;
  projection_latency_ms?: number | null;
  memory_index_size?: number;
  last_memory_rebuild_at?: Date | null;
};

type ActivityRow = {
  id: string;
  occurred_at: Date;
  level: DashboardActivity["level"];
  event_type: string;
  service: string;
  message: string;
  application_id: string | null;
  application_name: string | null;
  run_id: string | null;
  actor_kind: DashboardActivity["actorKind"];
  actor_id: string | null;
};

type PendingApprovalRow = {
  approval_kind: DashboardPendingApproval["kind"];
  approval_id: string;
  action_id: string | null;
  application_id: string;
  application_name: string;
  subject: string;
  risk: string;
  requested_at: Date;
  request_sha256: string | null;
  preview_diff: unknown;
};

type ChartApplicationRow = { timezone: string };
type ChartObservationRow = {
  series_id: string;
  metric: string;
  unit: string;
  window_start: Date;
  value: string;
  identity_coverage: number | null;
  attribution_confidence: number | null;
  normalized_at: Date;
};
type ChartSpendRow = { occurred_at: Date; actual_cost_micros: string };
type ChartCollectorRow = {
  provider: string;
  stream: string;
  status: ChartCollector["status"];
  last_success_at: Date | null;
  fresh_until: Date | null;
};

type PayloadContentDraftRow = {
  id: string;
  application_id: string;
  asset_id: string;
  locale: string;
  document_key: string;
  provider_document_id: string;
  remote_revision: string;
  status: string;
  content: unknown;
  content_sha256: string;
  request_sha256: string;
  last_idempotency_key: string;
  preview_url: string;
  preview_evidence_id: string;
  created_at: Date;
  updated_at: Date;
};

type PayloadPublicationRow = {
  id: string;
  application_id: string;
  action_id: string;
  draft_id: string;
  operation: string;
  status: string;
  provider_document_id: string;
  remote_revision: string;
  canonical_url: string;
  evidence_id: string;
  variant_id: string | null;
  compensates_action_id: string | null;
  occurred_at: Date;
};

type CreativeVariantRow = {
  id: string;
  application_id: string;
  source_asset_id: string;
  source_revision_id: string;
  source_content_sha256: string;
  locale: string;
  mode: string;
  content: unknown;
  content_sha256: string;
  payload_content_sha256: string;
  terminology: unknown;
  fallback_locale: string | null;
  status: string;
  reviewer_id: string | null;
  reviewed_at: Date | null;
  created_at: Date;
  updated_at: Date;
  evidence_ids: string[];
};

type CreativeVariantOutcomeRow = {
  application_id: string;
  outcome_id: string;
  variant_id: string;
  publication_id: string;
  experiment_id: string;
  metric: string;
  value: number;
  confidence: number;
  evidence_id: string;
  measured_at: Date;
};

type OperationalAlertRow = {
  id: string;
  fingerprint: string;
  kind: string;
  severity: DashboardOperationalAlert["severity"];
  message: string;
  application_id: string | null;
  application_name: string | null;
  run_id: string | null;
  occurrence_count: number;
  first_seen_at: Date;
  last_seen_at: Date;
};

type ContentReviewRow = {
  id: string;
  application_id: string;
  application_name: string;
  asset_id: string;
  asset_title: string;
  review_kind: DashboardContentReview["reviewKind"];
  verdict: DashboardContentReview["verdict"];
  reviewer_id: string;
  model: string | null;
  run_id: string | null;
  content_sha256: string;
  policy_revision_sha256: string;
  current_content_sha256: string;
  review_policy: unknown;
  current_configuration: unknown;
  critique: unknown;
  issues: unknown;
  created_at: Date;
};

export class PostgresDashboardStore {
  constructor(
    private readonly sql: Sql,
    private readonly mnemonSchema = "mnemon",
  ) {}

  async pendingApprovals(): Promise<readonly DashboardPendingApproval[]> {
    const rows = await this.sql<PendingApprovalRow[]>`
      SELECT 'asset'::text AS approval_kind, approval.id::text AS approval_id,
        NULL::text AS action_id, approval.application_id::text,
        app.name AS application_name, asset.title AS subject,
        asset.risk::text AS risk, approval.requested_at,
        NULL::text AS request_sha256, NULL::jsonb AS preview_diff
      FROM approvals approval
      JOIN applications app ON app.id = approval.application_id
      JOIN assets asset ON asset.id = approval.asset_id
        AND asset.application_id = approval.application_id
      WHERE approval.status = 'pending'
      UNION ALL
      SELECT 'external_action'::text AS approval_kind,
        approval.id::text AS approval_id, action.id::text AS action_id,
        approval.application_id::text, app.name AS application_name,
        action.action_type AS subject, action.risk_class::text AS risk,
        approval.requested_at, approval.request_sha256,
        action.request -> 'previewDiff' AS preview_diff
      FROM external_action_approvals approval
      JOIN applications app ON app.id = approval.application_id
      JOIN external_actions action ON action.id = approval.external_action_id
        AND action.application_id = approval.application_id
      WHERE approval.status = 'pending'
      ORDER BY requested_at DESC
      LIMIT 100
    `;
    return rows.map(mapPendingApproval);
  }

  async applicationChartWindow(
    rawApplicationId: string,
    range: { days?: number } = {},
  ): Promise<ApplicationChartWindow> {
    const applicationId = rawApplicationId.trim();
    if (!applicationId) throw new Error("applicationId is required");

    const applications = await this.sql<ChartApplicationRow[]>`
      SELECT timezone
      FROM applications
      WHERE id = ${applicationId}
      LIMIT 1
    `;
    const application = applications[0];
    if (!application) {
      throw new Error(`Application ${applicationId} was not found`);
    }

    const rangeEnd = new Date();
    const resolvedRange = resolveChartRange({
      timezone: application.timezone,
      ...(range.days === undefined ? {} : { rangeDays: range.days }),
      rangeEnd,
    });
    const [observationRows, spendRows, collectorRows] = await Promise.all([
      this.sql<ChartObservationRow[]>`
        SELECT observation.series_id::text, series.metric, series.unit,
          observation.window_start, observation.value::text,
          observation.identity_coverage,
          observation.attribution_confidence,
          observation.normalized_at
        FROM metric_observations observation
        JOIN metric_series series
          ON series.application_id = observation.application_id
          AND series.id = observation.series_id
        WHERE observation.application_id = ${applicationId}
          AND observation.window_start >= ${resolvedRange.start}
          AND observation.window_start < ${resolvedRange.end}
        ORDER BY observation.normalized_at DESC, observation.id
        LIMIT 5000
      `,
      this.sql<ChartSpendRow[]>`
        SELECT occurred_at, actual_cost_micros::text
        FROM budget_reservations
        WHERE application_id = ${applicationId}
          AND status = 'settled'
          AND actual_cost_micros IS NOT NULL
          AND occurred_at >= ${resolvedRange.start}
          AND occurred_at < ${resolvedRange.end}
        ORDER BY occurred_at, id
        LIMIT 5000
      `,
      this.sql<ChartCollectorRow[]>`
        SELECT provider, stream,
          CASE
            WHEN status = 'failed' THEN 'failed'
            WHEN last_success_at IS NULL THEN 'never'
            WHEN fresh_until <= now() THEN 'stale'
            ELSE 'healthy'
          END AS status,
          last_success_at, fresh_until
        FROM collection_cursors
        WHERE application_id = ${applicationId}
        ORDER BY provider, stream
        LIMIT 100
      `,
    ]);

    return mapChartWindow({
      applicationId,
      timezone: application.timezone,
      ...(range.days === undefined ? {} : { rangeDays: range.days }),
      rangeEnd,
      observations: observationRows.map(
        (row): MetricChartObservationSource => ({
          seriesId: row.series_id,
          metric: row.metric,
          unit: row.unit,
          windowStart: row.window_start.toISOString(),
          value: row.value,
          identityCoverage: row.identity_coverage,
          attributionConfidence: row.attribution_confidence,
          normalizedAt: row.normalized_at.toISOString(),
        }),
      ),
      spend: spendRows.map((row): SpendChartSource => ({
        occurredAt: row.occurred_at.toISOString(),
        actualCostMicros: row.actual_cost_micros,
      })),
      collectors: collectorRows.map((row) => ({
        provider: row.provider,
        stream: row.stream,
        status: row.status,
        lastSuccessAt: row.last_success_at?.toISOString() ?? null,
        freshUntil: row.fresh_until?.toISOString() ?? null,
      })),
    });
  }

  async portfolioHome(): Promise<PortfolioHome> {
    const sources = await this.portfolioSources();
    const attention = deriveAttention(sources);
    const attentionCounts = new Map<AttentionKind, number>();
    for (const item of attention) {
      attentionCounts.set(item.kind, (attentionCounts.get(item.kind) ?? 0) + 1);
    }

    return {
      generatedAt: sources.generatedAt,
      strip: {
        attentionCount: attention.length,
        pendingApprovals: sources.pendingApprovals.length,
        spentMicros: sumMicros(
          sources.applications.map((application) => application.spentMicros),
        ),
        monthlyLimitMicros: sumMicros(
          sources.applications.map(
            (application) => application.monthlyLimitMicros,
          ),
        ),
        criticalAlerts: sources.operationalAlerts.filter(
          (alert) => alert.severity === "critical",
        ).length,
      },
      attention,
      charts: {
        attentionByKind: attentionKindOrder.flatMap((kind) => {
          const count = attentionCounts.get(kind) ?? 0;
          return count > 0 ? [{ kind, count }] : [];
        }),
        spendByApplication: sources.applications.map((application) => ({
          applicationId: application.id,
          name: application.name,
          spentMicros: application.spentMicros,
          reservedMicros: application.reservedMicros,
          remainingMicros: remainingMicros(application),
        })),
        collectorHealth: sources.applications.reduce(
          (health, application) => {
            for (const collection of application.measurement.collections) {
              if (collection.status === "healthy") health.healthy += 1;
              else if (collection.status === "stale") health.stale += 1;
              else health.failed += 1;
            }
            return health;
          },
          { healthy: 0, stale: 0, failed: 0 },
        ),
        learning: sources.applications.reduce(
          (learning, application) => ({
            experimentsRunning:
              learning.experimentsRunning +
              (application.lifecycle?.experiments.running ?? 0),
            experimentsConcluded:
              learning.experimentsConcluded +
              (application.lifecycle?.experiments.concluded ?? 0),
            applicationsWithoutLearning:
              learning.applicationsWithoutLearning +
              (application.lifecycle?.latestLearning ? 0 : 1),
          }),
          {
            experimentsRunning: 0,
            experimentsConcluded: 0,
            applicationsWithoutLearning: 0,
          },
        ),
      },
    };
  }

  async applicationCards(): Promise<readonly ApplicationCard[]> {
    const sources = await this.portfolioSources();
    const attention = deriveAttention(sources);
    const attentionByApplication = new Map<string, number>();
    for (const item of attention) {
      if (!item.applicationId) continue;
      attentionByApplication.set(
        item.applicationId,
        (attentionByApplication.get(item.applicationId) ?? 0) + 1,
      );
    }
    return sources.applications.map((application) => ({
      id: application.id,
      name: application.name,
      slug: application.slug,
      onboardingState: application.onboardingState,
      attentionCount: attentionByApplication.get(application.id) ?? 0,
      spentMicros: application.spentMicros,
      monthlyLimitMicros: application.monthlyLimitMicros,
      latestLearning: application.lifecycle?.latestLearning?.summary ?? null,
    }));
  }

  async applicationOverview(
    rawApplicationId: string,
  ): Promise<ApplicationOverview | null> {
    const applicationId = rawApplicationId.trim();
    if (!applicationId) throw new Error("applicationId is required");

    const identityRows = await this.sql<OverviewIdentityRow[]>`
      SELECT app.id::text, app.slug, app.name, app.status,
             configuration.configuration,
             controls.model_actions_enabled,
             controls.external_actions_enabled,
             controls.publishing_enabled
        FROM applications app
        JOIN application_controls controls ON controls.application_id = app.id
        JOIN application_configurations configuration
          ON configuration.application_id = app.id
       WHERE app.id = ${applicationId}
       LIMIT 1
    `;
    const identity = identityRows[0];
    if (!identity) return null;

    const [sources, planning, listingVersions] = await Promise.all([
      this.portfolioSources(),
      new PostgresOpportunityPlanningStore(this.sql).snapshot(applicationId),
      this.sql<ListingVersionRow[]>`
        SELECT snapshot.platform, max(snapshot.version)::int AS version
          FROM store_listing_snapshots snapshot
         WHERE snapshot.application_id = ${applicationId}
         GROUP BY snapshot.platform
         ORDER BY snapshot.platform
      `,
    ]);

    const application = sources.applications.find(
      (item) => item.id === applicationId,
    );
    if (!application) return null;

    const configuration = ApplicationConfigurationSchema.parse(
      identity.configuration,
    );
    const collections = application.measurement.collections;
    const appCampaigns = sources.campaigns.filter(
      (campaign) => campaign.applicationId === applicationId,
    );
    const appProposals = sources.storeListingProposals.filter(
      (proposal) => proposal.applicationId === applicationId,
    );

    return {
      id: application.id,
      name: application.name,
      slug: application.slug,
      onboardingState: application.onboardingState,
      controls: {
        modelActionsEnabled: identity.model_actions_enabled,
        externalActionsEnabled: identity.external_actions_enabled,
        publishingEnabled: identity.publishing_enabled,
      },
      monthlyLimitMicros: application.monthlyLimitMicros,
      spentMicros: application.spentMicros,
      reservedMicros: application.reservedMicros,
      readiness: {
        activation: evaluateApplicationReadiness(configuration, "activation"),
        pagespeed: evaluateApplicationReadiness(
          configuration,
          "evidence.collect.pagespeed",
        ),
      },
      latestLearning: application.lifecycle?.latestLearning ?? null,
      topOpportunities: planning.rankings.slice(0, 3).map((ranking) => ({
        opportunityId: ranking.opportunityId,
        title: ranking.opportunity.topic,
        score: ranking.evaluation?.score ?? 0,
      })),
      nextDecision:
        deriveAttention(sources).find(
          (item) => item.applicationId === applicationId,
        ) ?? null,
      support: {
        staleOrFailedCollections: collections.filter(
          (collection) => collection.status !== "healthy",
        ).length,
        unreadyDeliverables: appCampaigns.reduce(
          (count, campaign) =>
            count +
            campaign.deliverables.filter(
              (deliverable) =>
                deliverable.readiness.state !== "approved" &&
                deliverable.readiness.state !== "distributed",
            ).length,
          0,
        ),
        listingSummary: listingSummary(listingVersions, appProposals.length),
        untriagedFeedback: sources.productFeedback.filter(
          (feedback) => feedback.applicationId === applicationId,
        ).length,
        collections,
      },
    };
  }

  async applicationLearning(
    rawApplicationId: string,
  ): Promise<ApplicationLearning | null> {
    const applicationId = rawApplicationId.trim();
    if (!applicationId) throw new Error("applicationId is required");

    const identityRows = await this.sql<Array<{ id: string; name: string }>>`
      SELECT app.id::text, app.name
        FROM applications app
       WHERE app.id = ${applicationId}
       LIMIT 1
    `;
    const identity = identityRows[0];
    if (!identity) return null;

    const [planning, productFeedback, lifecycleRows, blockingRows] =
      await Promise.all([
        new PostgresOpportunityPlanningStore(this.sql).snapshot(applicationId),
        new PostgresProductFeedbackStore(this.sql).list(applicationId),
        this.sql<
          Array<{
            experiments_draft: number;
            experiments_running: number;
            experiments_concluded: number;
            latest_learning_experiment_title: string | null;
            latest_learning_experiment_status: string | null;
            latest_learning_summary: string | null;
          }>
        >`
          SELECT
            count(*) FILTER (WHERE experiment.status = 'draft')::int
              AS experiments_draft,
            count(*) FILTER (WHERE experiment.status IN
              ('approved', 'running', 'insufficient_data', 'scaled'))::int
              AS experiments_running,
            count(*) FILTER (WHERE experiment.status IN
              ('won', 'lost', 'inconclusive', 'retired'))::int
              AS experiments_concluded,
            (array_agg(experiment.title ORDER BY experiment.updated_at DESC)
              FILTER (WHERE NULLIF(experiment.specification ->> 'learning', '')
                IS NOT NULL))[1] AS latest_learning_experiment_title,
            (array_agg(experiment.status::text ORDER BY experiment.updated_at DESC)
              FILTER (WHERE NULLIF(experiment.specification ->> 'learning', '')
                IS NOT NULL))[1] AS latest_learning_experiment_status,
            (array_agg(experiment.specification ->> 'learning'
              ORDER BY experiment.updated_at DESC)
              FILTER (WHERE NULLIF(experiment.specification ->> 'learning', '')
                IS NOT NULL))[1] AS latest_learning_summary
            FROM experiments experiment
           WHERE experiment.application_id = ${applicationId}
        `,
        this.sql<Array<{ id: string; asset_title: string; verdict: "failed" }>>`
          SELECT review.id::text, asset.title AS asset_title, review.verdict
            FROM asset_reviews review
            JOIN assets asset
              ON asset.application_id = review.application_id
             AND asset.id = review.asset_id
            JOIN approvals approval
              ON approval.application_id = review.application_id
             AND approval.asset_id = review.asset_id
             AND approval.status = 'pending'
           WHERE review.application_id = ${applicationId}
             AND review.verdict = 'failed'
           ORDER BY review.created_at DESC, review.id DESC
           LIMIT 20
        `,
      ]);

    const lifecycle = lifecycleRows[0];
    const learning: ApplicationLearning = {
      id: identity.id,
      name: identity.name,
      opportunityPlanning: planning,
      lifecycle: {
        experiments: {
          draft: lifecycle?.experiments_draft ?? 0,
          running: lifecycle?.experiments_running ?? 0,
          concluded: lifecycle?.experiments_concluded ?? 0,
        },
        latestLearning: lifecycle?.latest_learning_experiment_title
          ? {
              experimentTitle: lifecycle.latest_learning_experiment_title,
              experimentStatus:
                lifecycle.latest_learning_experiment_status ?? "",
              summary: lifecycle.latest_learning_summary ?? "",
            }
          : null,
      },
      productFeedback,
    };
    if (blockingRows.length > 0) {
      learning.blockingReviews = blockingRows.map((row) => ({
        id: row.id,
        assetTitle: row.asset_title,
        verdict: row.verdict,
      }));
    }
    return learning;
  }

  async applicationCampaigns(
    rawApplicationId: string,
  ): Promise<ApplicationCampaigns | null> {
    const applicationId = rawApplicationId.trim();
    if (!applicationId) throw new Error("applicationId is required");

    const identityRows = await this.sql<Array<{ id: string; name: string }>>`
      SELECT app.id::text, app.name
        FROM applications app
       WHERE app.id = ${applicationId}
       LIMIT 1
    `;
    const identity = identityRows[0];
    if (!identity) return null;

    const campaignStore = new PostgresCampaignStore(this.sql);
    const [snapshot, templateMap] = await Promise.all([
      campaignStore.snapshot(applicationId),
      campaignStore.templateSnapshots([applicationId]),
    ]);

    return {
      id: identity.id,
      name: identity.name,
      campaigns: snapshot.campaigns,
      templates: templateMap.get(applicationId) ?? {
        publicTemplates: [],
        applicationTemplates: [],
      },
    };
  }

  async applicationListing(
    rawApplicationId: string,
  ): Promise<ApplicationListing | null> {
    const applicationId = rawApplicationId.trim();
    if (!applicationId) throw new Error("applicationId is required");

    const identityRows = await this.sql<Array<{ id: string; name: string }>>`
      SELECT app.id::text, app.name
        FROM applications app
       WHERE app.id = ${applicationId}
       LIMIT 1
    `;
    const identity = identityRows[0];
    if (!identity) return null;

    const listingStore = new PostgresStoreListingStore(this.sql);
    const [snapshots, proposals] = await Promise.all([
      listingStore.listSnapshots(applicationId),
      listingStore.listProposals(applicationId),
    ]);

    return {
      id: identity.id,
      name: identity.name,
      snapshots,
      proposals,
    };
  }

  async applicationMeasurement(
    rawApplicationId: string,
  ): Promise<ApplicationMeasurement | null> {
    const applicationId = rawApplicationId.trim();
    if (!applicationId) throw new Error("applicationId is required");

    const identityRows = await this.sql<
      Array<{ id: string; name: string; company_id: string }>
    >`
      SELECT app.id::text, app.name, app.company_id::text
        FROM applications app
       WHERE app.id = ${applicationId}
       LIMIT 1
    `;
    const identity = identityRows[0];
    if (!identity) return null;

    const [collectionRows, connectionRows] = await Promise.all([
      this.sql<MeasurementCollectionRow[]>`
        SELECT cursor.provider, cursor.stream,
          CASE
            WHEN cursor.status = 'failed' THEN 'failed'
            WHEN cursor.last_success_at IS NULL THEN 'never'
            WHEN cursor.fresh_until <= now() THEN 'stale'
            ELSE 'healthy'
          END AS status,
          cursor.watermark_at, cursor.last_attempt_at, cursor.last_success_at,
          cursor.fresh_until, cursor.error_code, cursor.error_message
          FROM collection_cursors cursor
         WHERE cursor.application_id = ${applicationId}
         ORDER BY cursor.provider, cursor.stream
         LIMIT 100
      `,
      this.sql<MeasurementConnectionRow[]>`
        SELECT connection.id::text, connection.scope, connection.provider,
               connection.display_name, connection.account_identity,
               connection.secret_ref, connection.enabled,
               connection.health_status, connection.last_checked_at
          FROM integration_connections connection
         WHERE connection.company_id = ${identity.company_id}
           AND (connection.application_id = ${applicationId}
                OR connection.scope = 'portfolio')
         ORDER BY connection.scope, connection.provider
         LIMIT 100
      `,
    ]);

    return {
      id: identity.id,
      name: identity.name,
      collections: collectionRows.map(mapMeasurementCollection),
      integrationConnections: connectionRows.map(mapMeasurementConnection),
    };
  }

  async applicationSetup(
    rawApplicationId: string,
  ): Promise<ApplicationSetup | null> {
    const applicationId = rawApplicationId.trim();
    if (!applicationId) throw new Error("applicationId is required");

    const identityRows = await this.sql<SetupIdentityRow[]>`
      SELECT app.id::text, app.slug, app.name, app.status,
             configuration.configuration,
             app.default_monthly_budget_micros::text AS monthly_limit_micros,
             controls.model_actions_enabled,
             controls.external_actions_enabled,
             controls.publishing_enabled,
             app.company_id::text
        FROM applications app
        JOIN application_controls controls ON controls.application_id = app.id
        JOIN application_configurations configuration
          ON configuration.application_id = app.id
       WHERE app.id = ${applicationId}
       LIMIT 1
    `;
    const identity = identityRows[0];
    if (!identity) return null;

    const [connectionRows, scheduleRows] = await Promise.all([
      this.sql<MeasurementConnectionRow[]>`
        SELECT connection.id::text, connection.scope, connection.provider,
               connection.display_name, connection.account_identity,
               connection.secret_ref, connection.enabled,
               connection.health_status, connection.last_checked_at
          FROM integration_connections connection
         WHERE connection.company_id = ${identity.company_id}
           AND (connection.application_id = ${applicationId}
                OR connection.scope = 'portfolio')
         ORDER BY connection.scope, connection.provider
         LIMIT 100
      `,
      this.sql<SetupScheduleRow[]>`
        SELECT schedule.id::text, schedule.name,
               schedule.template ->> 'capability' AS capability,
               schedule.cron_expression, schedule.timezone, schedule.enabled,
               schedule.version, schedule.next_run_at,
               schedule.last_run_id::text,
               schedule.skipped_occurrences::text
          FROM run_schedules schedule
         WHERE schedule.application_id = ${applicationId}
         ORDER BY schedule.name, schedule.id
         LIMIT 100
      `,
    ]);

    const configuration = ApplicationConfigurationSchema.parse(
      identity.configuration,
    );
    const activation = evaluateApplicationReadiness(
      configuration,
      "activation",
    );
    return {
      id: identity.id,
      name: identity.name,
      slug: identity.slug,
      status: identity.status,
      onboardingState: applicationOnboardingState(
        identity.status,
        activation.ready,
      ),
      configuration,
      controls: {
        modelActionsEnabled: identity.model_actions_enabled,
        externalActionsEnabled: identity.external_actions_enabled,
        publishingEnabled: identity.publishing_enabled,
      },
      monthlyLimitMicros: identity.monthly_limit_micros,
      readiness: { activation },
      integrationConnections: connectionRows.map(mapMeasurementConnection),
      schedules: scheduleRows.map(mapSetupSchedule),
    };
  }

  private async portfolioSources(): Promise<AttentionSources> {
    const generatedAt = new Date().toISOString();
    const [
      applicationRows,
      approvalRows,
      alertRows,
      proposalRows,
      feedbackRows,
      deadLetterRows,
    ] = await Promise.all([
      this.sql<PortfolioApplicationRow[]>`
        SELECT app.id::text, app.slug, app.name, app.status,
               configuration.configuration,
               app.default_monthly_budget_micros::text AS monthly_limit_micros,
               COALESCE(budget.spent_micros, 0)::text AS spent_micros,
               COALESCE(budget.reserved_micros, 0)::text AS reserved_micros,
               COALESCE(runs.failed_runs, 0)::int AS failed_runs,
               COALESCE(actions.reconciling, 0)::int AS reconciling_actions,
               COALESCE(actions.failed, 0)::int AS failed_actions,
               COALESCE(measurement.collection_freshness, '[]'::jsonb)
                 AS collection_freshness,
               COALESCE(lifecycle.experiments_running, 0)::int
                 AS experiments_running,
               COALESCE(lifecycle.experiments_concluded, 0)::int
                 AS experiments_concluded,
               lifecycle.latest_learning_experiment_title,
               lifecycle.latest_learning_experiment_status,
               lifecycle.latest_learning_summary,
               activity.last_activity_at
          FROM applications app
          JOIN application_configurations configuration
            ON configuration.application_id = app.id
          LEFT JOIN LATERAL (
            SELECT
              COALESCE(sum(actual_cost_micros)
                FILTER (WHERE status = 'settled'), 0) AS spent_micros,
              COALESCE(sum(estimated_cost_micros)
                FILTER (WHERE status = 'reserved'), 0) AS reserved_micros
              FROM budget_reservations
             WHERE application_id = app.id
               AND billing_month = to_char(clock_timestamp(), 'YYYY-MM')
          ) budget ON true
          LEFT JOIN LATERAL (
            SELECT count(*) FILTER (WHERE status IN ('failed', 'dead_letter'))
                     AS failed_runs
              FROM agent_runs WHERE application_id = app.id
          ) runs ON true
          LEFT JOIN LATERAL (
            SELECT count(*) FILTER (WHERE status = 'reconciling') AS reconciling,
                   count(*) FILTER (WHERE status = 'failed') AS failed
              FROM external_actions WHERE application_id = app.id
          ) actions ON true
          LEFT JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object(
              'provider', cursor.provider,
              'stream', cursor.stream,
              'status', CASE
                WHEN cursor.status = 'failed' THEN 'failed'
                WHEN cursor.last_success_at IS NULL THEN 'never'
                WHEN cursor.fresh_until <= now() THEN 'stale'
                ELSE 'healthy'
              END,
              'watermarkAt', cursor.watermark_at,
              'lastAttemptAt', cursor.last_attempt_at,
              'lastSuccessAt', cursor.last_success_at,
              'freshUntil', cursor.fresh_until,
              'errorCode', cursor.error_code,
              'errorMessage', cursor.error_message
            ) ORDER BY cursor.provider, cursor.stream) AS collection_freshness
              FROM collection_cursors cursor
             WHERE cursor.application_id = app.id
          ) measurement ON true
          LEFT JOIN LATERAL (
            SELECT
              count(*) FILTER (WHERE experiment.status IN
                ('approved', 'running', 'insufficient_data', 'scaled'))
                AS experiments_running,
              count(*) FILTER (WHERE experiment.status IN
                ('won', 'lost', 'inconclusive', 'retired'))
                AS experiments_concluded,
              (array_agg(experiment.title ORDER BY experiment.updated_at DESC)
                FILTER (WHERE NULLIF(experiment.specification ->> 'learning', '')
                  IS NOT NULL))[1] AS latest_learning_experiment_title,
              (array_agg(experiment.status::text ORDER BY experiment.updated_at DESC)
                FILTER (WHERE NULLIF(experiment.specification ->> 'learning', '')
                  IS NOT NULL))[1] AS latest_learning_experiment_status,
              (array_agg(experiment.specification ->> 'learning'
                ORDER BY experiment.updated_at DESC)
                FILTER (WHERE NULLIF(experiment.specification ->> 'learning', '')
                  IS NOT NULL))[1] AS latest_learning_summary
              FROM experiments experiment
             WHERE experiment.application_id = app.id
          ) lifecycle ON true
          LEFT JOIN LATERAL (
            SELECT max(occurred_at) AS last_activity_at FROM audit_events
             WHERE application_id = app.id
          ) activity ON true
         ORDER BY app.slug
      `,
      this.pendingApprovals(),
      this.sql<OperationalAlertRow[]>`
        SELECT alert.id::text, alert.fingerprint, alert.kind, alert.severity,
               alert.message, alert.application_id::text,
               app.name AS application_name, alert.run_id::text,
               alert.occurrence_count, alert.first_seen_at, alert.last_seen_at
          FROM operational_alerts alert
          LEFT JOIN applications app ON app.id = alert.application_id
         WHERE alert.status = 'open'
         ORDER BY CASE alert.severity
                    WHEN 'critical' THEN 1 WHEN 'error' THEN 2 ELSE 3
                  END,
                  alert.last_seen_at DESC, alert.id DESC
         LIMIT 100
      `,
      this.sql<AttentionListingProposalRow[]>`
        SELECT proposal.id::text, proposal.application_id::text,
               proposal.platform,
               CASE WHEN proposal.base_revision_sha256 = latest.revision_sha256
                 THEN 'current' ELSE 'stale' END AS status,
               proposal.created_at
          FROM store_listing_proposals proposal
          JOIN LATERAL (
            SELECT snapshot.revision_sha256
              FROM store_listing_snapshots snapshot
             WHERE snapshot.application_id = proposal.application_id
               AND snapshot.platform = proposal.platform
               AND snapshot.external_app_id = proposal.external_app_id
             ORDER BY snapshot.version DESC LIMIT 1
          ) latest ON true
         ORDER BY proposal.created_at DESC, proposal.id DESC
         LIMIT 500
      `,
      this.sql<AttentionProductFeedbackRow[]>`
        SELECT feedback.id::text, feedback.application_id::text,
               feedback.category, feedback.status, feedback.priority,
               voice.lifecycle, feedback.occurred_at, feedback.updated_at
          FROM product_feedback_submissions feedback
          JOIN customer_voice_items voice
            ON voice.application_id = feedback.application_id
           AND voice.provider = feedback.provider
           AND voice.stream = feedback.stream
           AND voice.external_key_sha256 = feedback.external_key_sha256
         WHERE voice.lifecycle = 'active'
           AND (
             feedback.status = 'new'
             OR (
               feedback.status = 'considering'
               AND feedback.priority IN ('high', 'urgent')
             )
           )
         ORDER BY feedback.updated_at DESC, feedback.id
         LIMIT 500
      `,
      this.sql<DeadLetteredProjectionRow[]>`
        WITH dead_letters AS (
          SELECT event.application_id, event.dead_lettered_at AS occurred_at
            FROM company_events event
           WHERE event.application_id IS NOT NULL
             AND event.dead_lettered_at IS NOT NULL
          UNION ALL
          SELECT memory.application_id, outbox.dead_lettered_at AS occurred_at
            FROM memory_outbox outbox
            JOIN memory_records memory ON memory.id = outbox.memory_id
           WHERE outbox.dead_lettered_at IS NOT NULL
        )
        SELECT dead.application_id::text, app.name AS application_name,
               count(*)::int AS count, max(dead.occurred_at) AS occurred_at
          FROM dead_letters dead
          JOIN applications app ON app.id = dead.application_id
         GROUP BY dead.application_id, app.name
         ORDER BY max(dead.occurred_at) DESC, dead.application_id
      `,
    ]);

    const applications = applicationRows.map(mapPortfolioApplication);
    const campaignsByApplication = await new PostgresCampaignStore(
      this.sql,
    ).snapshots(applications.map((application) => application.id));

    return {
      generatedAt,
      applications,
      pendingApprovals: approvalRows,
      operationalAlerts: alertRows.map(mapOperationalAlert),
      campaigns: applications.flatMap(
        (application) =>
          campaignsByApplication.get(application.id)?.campaigns ?? [],
      ),
      storeListingProposals: proposalRows.map((row) => ({
        id: row.id,
        applicationId: row.application_id,
        platform: row.platform,
        status: row.status,
        createdAt: row.created_at.toISOString(),
      })),
      productFeedback: feedbackRows.map((row) => ({
        id: row.id,
        applicationId: row.application_id,
        category: row.category,
        status: row.status,
        priority: row.priority,
        lifecycle: row.lifecycle,
        occurredAt: row.occurred_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
      })),
      deadLetteredProjections: deadLetterRows.map(
        (row): DeadLetteredProjection => ({
          applicationId: row.application_id,
          applicationName: row.application_name,
          count: row.count,
          occurredAt: row.occurred_at.toISOString(),
        }),
      ),
    };
  }

  async snapshot(activityLimit = 30): Promise<DashboardSnapshot> {
    const limit = Math.min(Math.max(activityLimit, 1), 100);
    const [
      applicationRows,
      approvalRows,
      activityRows,
      projectionRows,
      alertRows,
      contentReviewRows,
      contentDraftRows,
      publicationRows,
      creativeVariantRows,
      creativeVariantOutcomeRows,
    ] = await Promise.all([
      this.sql<ApplicationRow[]>`
        SELECT app.id::text, app.slug, app.name, app.status, app.timezone,
               configuration.configuration,
               app.default_monthly_budget_micros::text AS monthly_limit_micros,
               COALESCE(budget.spent_micros, 0)::text AS spent_micros,
               COALESCE(budget.reserved_micros, 0)::text AS reserved_micros,
               controls.model_actions_enabled,
               controls.external_actions_enabled,
               controls.publishing_enabled,
               COALESCE(runs.queued_runs, 0)::int AS queued_runs,
               COALESCE(runs.active_runs, 0)::int AS active_runs,
               COALESCE(runs.failed_runs, 0)::int AS failed_runs,
               (COALESCE(asset_approvals.pending, 0) +
                COALESCE(action_approvals.pending, 0))::int AS pending_approvals,
               COALESCE(actions.executing, 0)::int AS executing_actions,
               COALESCE(actions.reconciling, 0)::int AS reconciling_actions,
               COALESCE(actions.failed, 0)::int AS failed_actions,
               COALESCE(evidence.total, 0)::int AS evidence_records,
               COALESCE(memory.total, 0)::int AS active_memory_records,
               COALESCE(measurement.raw_artifacts, 0)::int AS raw_artifacts,
               COALESCE(measurement.metric_series, 0)::int AS metric_series,
               COALESCE(measurement.metric_observations, 0)::int AS metric_observations,
               COALESCE(measurement.collection_freshness, '[]'::jsonb) AS collection_freshness,
               COALESCE(marketing.running_experiments, 0)::int AS running_experiments,
               COALESCE(marketing.draft_assets, 0)::int AS draft_assets,
               COALESCE(marketing.published_assets, 0)::int AS published_assets,
               COALESCE(marketing.publications, 0)::int AS publications,
               COALESCE(lifecycle.observations, 0)::int AS observations,
               COALESCE(lifecycle.opportunities, 0)::int AS opportunities,
               COALESCE(lifecycle.hypotheses, 0)::int AS hypotheses,
               COALESCE(lifecycle.experiments_draft, 0)::int AS experiments_draft,
               COALESCE(lifecycle.experiments_running, 0)::int AS experiments_running,
               COALESCE(lifecycle.experiments_concluded, 0)::int AS experiments_concluded,
               lifecycle.latest_learning_experiment_title,
               lifecycle.latest_learning_experiment_status,
               lifecycle.latest_learning_summary,
               activity.last_activity_at,
               COALESCE(connections.items, '[]'::jsonb) AS integration_connections,
               COALESCE(schedules.items, '[]'::jsonb) AS schedules
          FROM applications app
          JOIN application_controls controls ON controls.application_id = app.id
          JOIN application_configurations configuration
            ON configuration.application_id = app.id
          LEFT JOIN LATERAL (
            SELECT
              COALESCE(sum(actual_cost_micros) FILTER (WHERE status = 'settled'), 0) AS spent_micros,
              COALESCE(sum(estimated_cost_micros) FILTER (WHERE status = 'reserved'), 0) AS reserved_micros
              FROM budget_reservations
             WHERE application_id = app.id
               AND billing_month = to_char(clock_timestamp(), 'YYYY-MM')
          ) budget ON true
          LEFT JOIN LATERAL (
            SELECT count(*) FILTER (WHERE status = 'queued') AS queued_runs,
                   count(*) FILTER (WHERE status IN ('running', 'waiting')) AS active_runs,
                   count(*) FILTER (WHERE status IN ('failed', 'dead_letter')) AS failed_runs
              FROM agent_runs WHERE application_id = app.id
          ) runs ON true
          LEFT JOIN LATERAL (
            SELECT count(*) FILTER (WHERE status = 'executing') AS executing,
                   count(*) FILTER (WHERE status = 'reconciling') AS reconciling,
                   count(*) FILTER (WHERE status = 'failed') AS failed
              FROM external_actions WHERE application_id = app.id
          ) actions ON true
          LEFT JOIN LATERAL (
            SELECT count(*) FILTER (WHERE status = 'pending') AS pending
              FROM approvals WHERE application_id = app.id
          ) asset_approvals ON true
          LEFT JOIN LATERAL (
            SELECT count(*) FILTER (WHERE status = 'pending') AS pending
              FROM external_action_approvals WHERE application_id = app.id
          ) action_approvals ON true
          LEFT JOIN LATERAL (
            SELECT count(*) AS total FROM evidence_records
             WHERE application_id = app.id
          ) evidence ON true
          LEFT JOIN LATERAL (
            SELECT count(*) AS total FROM memory_records
             WHERE application_id = app.id AND invalidated_at IS NULL
          ) memory ON true
          LEFT JOIN LATERAL (
            SELECT
              (SELECT count(*) FROM raw_artifacts
                WHERE application_id = app.id) AS raw_artifacts,
              (SELECT count(*) FROM metric_series
                WHERE application_id = app.id) AS metric_series,
              (SELECT count(*) FROM metric_observations
                WHERE application_id = app.id) AS metric_observations,
              (SELECT jsonb_agg(jsonb_build_object(
                'provider', cursor.provider,
                'stream', cursor.stream,
                'status', CASE
                  WHEN cursor.status = 'failed' THEN 'failed'
                  WHEN cursor.last_success_at IS NULL THEN 'never'
                  WHEN cursor.fresh_until <= now() THEN 'stale'
                  ELSE 'healthy'
                END,
                'watermarkAt', cursor.watermark_at,
                'lastAttemptAt', cursor.last_attempt_at,
                'lastSuccessAt', cursor.last_success_at,
                'freshUntil', cursor.fresh_until,
                'errorCode', cursor.error_code,
                'errorMessage', cursor.error_message
              ) ORDER BY cursor.provider, cursor.stream)
                FROM collection_cursors cursor
               WHERE cursor.application_id = app.id) AS collection_freshness
          ) measurement ON true
          LEFT JOIN LATERAL (
            SELECT
              (SELECT count(*) FROM experiments
                WHERE application_id = app.id AND status = 'running') AS running_experiments,
              (SELECT count(*) FROM assets
                WHERE application_id = app.id AND status = 'draft') AS draft_assets,
              (SELECT count(*) FROM assets
                WHERE application_id = app.id AND status = 'published') AS published_assets,
              (SELECT count(*) FROM publications
                WHERE application_id = app.id) AS publications
          ) marketing ON true
          LEFT JOIN LATERAL (
            SELECT
              (SELECT count(*) FROM observations
                WHERE application_id = app.id) AS observations,
              (SELECT count(*) FROM opportunities
                WHERE application_id = app.id) AS opportunities,
              (SELECT count(*) FROM hypotheses
                WHERE application_id = app.id) AS hypotheses,
              count(*) FILTER (WHERE experiment.status = 'draft') AS experiments_draft,
              count(*) FILTER (WHERE experiment.status IN
                ('approved', 'running', 'insufficient_data', 'scaled')) AS experiments_running,
              count(*) FILTER (WHERE experiment.status IN
                ('won', 'lost', 'inconclusive', 'retired')) AS experiments_concluded,
              (array_agg(experiment.title ORDER BY experiment.updated_at DESC)
                FILTER (WHERE NULLIF(experiment.specification ->> 'learning', '') IS NOT NULL))[1]
                AS latest_learning_experiment_title,
              (array_agg(experiment.status::text ORDER BY experiment.updated_at DESC)
                FILTER (WHERE NULLIF(experiment.specification ->> 'learning', '') IS NOT NULL))[1]
                AS latest_learning_experiment_status,
              (array_agg(experiment.specification ->> 'learning' ORDER BY experiment.updated_at DESC)
                FILTER (WHERE NULLIF(experiment.specification ->> 'learning', '') IS NOT NULL))[1]
                AS latest_learning_summary
              FROM experiments experiment
             WHERE experiment.application_id = app.id
          ) lifecycle ON true
          LEFT JOIN LATERAL (
            SELECT max(occurred_at) AS last_activity_at FROM audit_events
             WHERE application_id = app.id
          ) activity ON true
          LEFT JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object(
              'id', connection.id::text,
              'scope', connection.scope,
              'provider', connection.provider,
              'displayName', connection.display_name,
              'accountIdentity', connection.account_identity,
              'secretRef', connection.secret_ref,
              'enabled', connection.enabled,
              'healthStatus', connection.health_status,
              'lastCheckedAt', connection.last_checked_at
            ) ORDER BY connection.scope, connection.provider) AS items
              FROM integration_connections connection
             WHERE connection.company_id = app.company_id
               AND (connection.application_id = app.id OR connection.scope = 'portfolio')
          ) connections ON true
          LEFT JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object(
              'id', schedule.id::text,
              'name', schedule.name,
              'capability', schedule.template ->> 'capability',
              'cronExpression', schedule.cron_expression,
              'timezone', schedule.timezone,
              'enabled', schedule.enabled,
              'version', schedule.version,
              'nextRunAt', schedule.next_run_at,
              'lastRunId', schedule.last_run_id::text,
              'skippedOccurrences', schedule.skipped_occurrences::text
            ) ORDER BY schedule.name, schedule.id) AS items
              FROM run_schedules schedule
             WHERE schedule.application_id = app.id
          ) schedules ON true
         ORDER BY app.slug
      `,
      this.pendingApprovals(),
      this.sql<ActivityRow[]>`
        SELECT audit.id::text, audit.occurred_at, audit.level, audit.event_type,
               audit.service, audit.message, audit.application_id::text,
               app.name AS application_name, audit.run_id::text,
               audit.actor_kind, audit.actor_id
          FROM audit_events audit
          LEFT JOIN applications app ON app.id = audit.application_id
         ORDER BY audit.occurred_at DESC, audit.id DESC
        LIMIT ${limit}
      `,
      this.sql<ProjectionRow[]>`
        SELECT (
          (SELECT count(*) FROM company_events
            WHERE published_at IS NULL AND dead_lettered_at IS NULL) +
          (SELECT count(*) FROM memory_outbox
            WHERE processed_at IS NULL AND dead_lettered_at IS NULL)
        )::int AS pending_projections,
        (
          (SELECT count(*) FROM company_events
            WHERE dead_lettered_at IS NOT NULL) +
          (SELECT count(*) FROM memory_outbox
            WHERE dead_lettered_at IS NOT NULL)
        )::int AS dead_lettered_projections,
        extract(epoch FROM now() - (
          SELECT min(created_at) FROM memory_outbox
           WHERE processed_at IS NULL AND dead_lettered_at IS NULL
        ))::float8 AS projection_lag_seconds,
        (SELECT avg(extract(epoch FROM processed_at - created_at) * 1000)::float8
           FROM memory_outbox WHERE processed_at IS NOT NULL) AS projection_latency_ms,
        COALESCE((SELECT n_live_tup FROM pg_stat_user_tables
          WHERE schemaname = ${this.mnemonSchema} AND relname = 'insights'), 0)::int AS memory_index_size,
        (SELECT max(processed_at) FROM memory_outbox
          WHERE operation = 'rebuild') AS last_memory_rebuild_at
      `,
      this.sql<OperationalAlertRow[]>`
        SELECT alert.id::text, alert.fingerprint, alert.kind, alert.severity,
               alert.message, alert.application_id::text,
               app.name AS application_name, alert.run_id::text,
               alert.occurrence_count, alert.first_seen_at, alert.last_seen_at
          FROM operational_alerts alert
          LEFT JOIN applications app ON app.id = alert.application_id
         WHERE alert.status = 'open'
         ORDER BY CASE alert.severity
                    WHEN 'critical' THEN 1 WHEN 'error' THEN 2 ELSE 3
                  END,
                  alert.last_seen_at DESC, alert.id DESC
         LIMIT 100
      `,
      this.sql<ContentReviewRow[]>`
        SELECT review.id::text, review.application_id::text,
               app.name AS application_name, review.asset_id::text,
               asset.title AS asset_title, review.review_kind, review.verdict,
               review.reviewer_id, review.model, review.run_id::text,
               revision.content_sha256, review.policy_revision_sha256,
               asset.content_sha256 AS current_content_sha256,
               policy.policy AS review_policy,
               configuration.configuration AS current_configuration,
               review.critique, review.issues, review.created_at
          FROM asset_reviews review
          JOIN applications app ON app.id = review.application_id
          JOIN assets asset
            ON asset.application_id = review.application_id
           AND asset.id = review.asset_id
          JOIN asset_revisions revision
            ON revision.application_id = review.application_id
           AND revision.id = review.asset_revision_id
          JOIN content_review_policies policy
            ON policy.application_id = review.application_id
           AND policy.revision_sha256 = review.policy_revision_sha256
          JOIN application_configurations configuration
            ON configuration.application_id = review.application_id
         ORDER BY review.created_at DESC, review.id DESC
         LIMIT 100
      `,
      this.sql<PayloadContentDraftRow[]>`
        SELECT id::text, application_id::text, asset_id::text, locale,
               document_key, provider_document_id, remote_revision, status,
               content, content_sha256, request_sha256, last_idempotency_key,
               preview_url, preview_evidence_id::text, created_at, updated_at
          FROM payload_content_drafts
         ORDER BY updated_at DESC, id DESC
         LIMIT 200
      `,
      this.sql<PayloadPublicationRow[]>`
        SELECT id::text, application_id::text, action_id::text, draft_id::text,
               operation, status, provider_document_id, remote_revision,
               canonical_url, evidence_id::text, variant_id::text,
               compensates_action_id::text,
               occurred_at
          FROM payload_publication_events
         ORDER BY occurred_at DESC, id DESC
         LIMIT 200
      `,
      this.sql<CreativeVariantRow[]>`
        SELECT variant.id::text, variant.application_id::text,
               variant.source_asset_id::text, variant.source_revision_id::text,
               variant.source_content_sha256, variant.locale, variant.mode,
               variant.content, variant.content_sha256,
               variant.payload_content_sha256, variant.terminology,
               variant.fallback_locale, variant.status, variant.reviewer_id,
               variant.reviewed_at, variant.created_at, variant.updated_at,
               COALESCE(array_agg(link.evidence_id::text ORDER BY link.evidence_id)
                 FILTER (WHERE link.evidence_id IS NOT NULL), ARRAY[]::text[]) AS evidence_ids
          FROM localized_creative_variants variant
          LEFT JOIN localized_creative_variant_evidence link
            ON link.application_id = variant.application_id
           AND link.variant_id = variant.id
         GROUP BY variant.application_id, variant.id
         ORDER BY variant.updated_at DESC, variant.id DESC
         LIMIT 200
      `,
      this.sql<CreativeVariantOutcomeRow[]>`
        SELECT application_id::text, id::text AS outcome_id, variant_id::text,
               publication_id::text, experiment_id::text, metric, value,
               confidence, evidence_id::text, measured_at
          FROM localized_creative_variant_outcomes
         ORDER BY measured_at DESC, id DESC
         LIMIT 200
      `,
    ]);

    const planningByApplication = await new PostgresOpportunityPlanningStore(
      this.sql,
    ).snapshots(applicationRows.map((row) => row.id));
    const campaignStore = new PostgresCampaignStore(this.sql);
    const campaignsByApplication = await campaignStore.snapshots(
      applicationRows.map((row) => row.id),
    );
    const templatesByApplication = await campaignStore.templateSnapshots(
      applicationRows.map((row) => row.id),
    );
    const campaignTemplates = applicationRows.map((row) => ({
      applicationId: row.id,
      templates: templatesByApplication.get(row.id) ?? {
        publicTemplates: [],
        applicationTemplates: [],
      },
    }));
    const storeListingStore = new PostgresStoreListingStore(this.sql);
    const storeListingWorkspaces = await Promise.all(
      applicationRows.map(async (row) => ({
        applicationId: row.id,
        snapshots: await storeListingStore.listSnapshots(row.id),
        proposals: await storeListingStore.listProposals(row.id),
      })),
    );
    const productFeedbackStore = new PostgresProductFeedbackStore(this.sql);
    const productFeedback = (
      await Promise.all(
        applicationRows.map((row) => productFeedbackStore.list(row.id)),
      )
    ).flat();
    const applications = applicationRows.map((row) =>
      mapApplication(
        row,
        planningByApplication.get(row.id) ?? { policy: null, rankings: [] },
      ),
    );
    const projection = projectionRows[0] ?? {
      pending_projections: 0,
      dead_lettered_projections: 0,
      projection_lag_seconds: null,
      projection_latency_ms: null,
      memory_index_size: 0,
      last_memory_rebuild_at: null,
    };
    const applicationSummary = summarize(applications);
    return {
      generatedAt: new Date().toISOString(),
      summary: {
        ...applicationSummary,
        attentionRequired:
          applicationSummary.attentionRequired + alertRows.length,
        openAlerts: alertRows.length,
        criticalAlerts: alertRows.filter((row) => row.severity === "critical")
          .length,
        staleCollections: applicationSummary.staleCollections,
        failedCollections: applicationSummary.failedCollections,
        pendingProjections: projection.pending_projections,
        deadLetteredProjections: projection.dead_lettered_projections,
        projectionLagSeconds: projection.projection_lag_seconds ?? null,
        projectionLatencyMs: projection.projection_latency_ms ?? null,
        memoryIndexSize: projection.memory_index_size ?? 0,
        lastMemoryRebuildAt:
          projection.last_memory_rebuild_at?.toISOString() ?? null,
      },
      applications,
      pendingApprovals: approvalRows,
      operationalAlerts: alertRows.map(mapOperationalAlert),
      contentReviews: contentReviewRows.map((row) => {
        const reviewPolicy = ContentReviewPolicySchema.parse(row.review_policy);
        const currentPolicy = ApplicationConfigurationSchema.parse(
          row.current_configuration,
        ).contentReviewPolicy;
        const currentPolicyRevision = canonicalSha256(currentPolicy);
        return {
          id: row.id,
          applicationId: row.application_id,
          applicationName: row.application_name,
          assetId: row.asset_id,
          assetTitle: row.asset_title,
          reviewKind: row.review_kind,
          verdict: row.verdict,
          reviewerId: row.reviewer_id,
          model: row.model,
          runId: row.run_id,
          contentSha256: row.content_sha256,
          policyRevision: row.policy_revision_sha256,
          currentContentSha256: row.current_content_sha256,
          currentPolicyRevision,
          contentChanged: row.content_sha256 !== row.current_content_sha256,
          policyChanged: row.policy_revision_sha256 !== currentPolicyRevision,
          reviewPolicy,
          currentPolicy,
          critique: ContentReviewCritiqueSchema.nullable().parse(row.critique),
          issues: ContentReviewIssueSchema.array().parse(row.issues),
          createdAt: row.created_at.toISOString(),
        };
      }),
      contentDrafts: contentDraftRows.map((row) =>
        PayloadContentDraftSchema.parse({
          id: row.id,
          applicationId: row.application_id,
          assetId: row.asset_id,
          locale: row.locale,
          documentKey: row.document_key,
          providerDocumentId: row.provider_document_id,
          remoteRevision: row.remote_revision,
          status: row.status,
          content: row.content,
          contentSha256: row.content_sha256,
          requestSha256: row.request_sha256,
          lastIdempotencyKey: row.last_idempotency_key,
          previewUrl: row.preview_url,
          previewEvidenceId: row.preview_evidence_id,
          createdAt: row.created_at.toISOString(),
          updatedAt: row.updated_at.toISOString(),
        }),
      ),
      publications: publicationRows.map((row) =>
        PayloadPublicationRecordSchema.parse({
          id: row.id,
          applicationId: row.application_id,
          actionId: row.action_id,
          draftId: row.draft_id,
          operation: row.operation,
          status: row.status,
          providerDocumentId: row.provider_document_id,
          remoteRevision: row.remote_revision,
          canonicalUrl: row.canonical_url,
          evidenceId: row.evidence_id,
          variantId: row.variant_id,
          compensatesActionId: row.compensates_action_id,
          occurredAt: row.occurred_at.toISOString(),
        }),
      ),
      creativeVariants: creativeVariantRows.map((row) =>
        CreativeVariantSchema.parse({
          id: row.id,
          applicationId: row.application_id,
          sourceAssetId: row.source_asset_id,
          sourceRevisionId: row.source_revision_id,
          sourceContentSha256: row.source_content_sha256,
          locale: row.locale,
          mode: row.mode,
          content: row.content,
          contentSha256: row.content_sha256,
          payloadContentSha256: row.payload_content_sha256,
          terminology: row.terminology,
          fallbackLocale: row.fallback_locale,
          marketClaimEvidenceIds: row.evidence_ids,
          status: row.status,
          reviewerId: row.reviewer_id,
          reviewedAt: row.reviewed_at?.toISOString() ?? null,
          createdAt: row.created_at.toISOString(),
          updatedAt: row.updated_at.toISOString(),
        }),
      ),
      creativeVariantOutcomes: creativeVariantOutcomeRows.map((row) =>
        CreativeVariantOutcomeSchema.parse({
          applicationId: row.application_id,
          outcomeId: row.outcome_id,
          variantId: row.variant_id,
          publicationId: row.publication_id,
          experimentId: row.experiment_id,
          metric: row.metric,
          value: row.value,
          confidence: row.confidence,
          evidenceId: row.evidence_id,
          measuredAt: row.measured_at.toISOString(),
        }),
      ),
      storeListingSnapshots: storeListingWorkspaces.flatMap(
        (workspace) => workspace.snapshots,
      ),
      storeListingProposals: storeListingWorkspaces.flatMap(
        (workspace) => workspace.proposals,
      ),
      productFeedback,
      campaigns: applicationRows.flatMap(
        (row) => campaignsByApplication.get(row.id)?.campaigns ?? [],
      ),
      campaignTemplates,
      recentActivity: activityRows.map((row) => ({
        id: row.id,
        occurredAt: row.occurred_at.toISOString(),
        level: row.level,
        eventType: row.event_type,
        service: row.service,
        message: row.message,
        applicationId: row.application_id,
        applicationName: row.application_name,
        runId: row.run_id,
        actorKind: row.actor_kind,
        actorId: row.actor_id,
      })),
    };
  }

  async applicationSlugForHost(
    rawHostname: string | null,
  ): Promise<string | null> {
    const hostname = rawHostname?.split(":")[0]?.trim().toLowerCase();
    if (!hostname || !HostnamePattern.test(hostname)) return null;
    const rows = await this.sql<Array<{ slug: string }>>`
      SELECT app.slug
        FROM applications app
        JOIN application_configurations configuration
          ON configuration.application_id = app.id
       WHERE app.status = 'active'
         AND (
           lower(COALESCE(
             configuration.configuration #>> '{hosts,primary}',
             configuration.configuration ->> 'publicHost'
           )) = ${hostname}
           OR EXISTS (
             SELECT 1
               FROM jsonb_array_elements_text(COALESCE(
                 configuration.configuration #> '{hosts,additional}',
                 '[]'::jsonb
               )) AS configured_host(host)
              WHERE lower(configured_host.host) = ${hostname}
           )
         )
       ORDER BY app.slug
       LIMIT 2
    `;
    if (rows.length > 1) {
      throw new Error(`Multiple active applications claim host ${hostname}`);
    }
    return rows[0]?.slug ?? null;
  }
}

const attentionKindOrder: readonly AttentionKind[] = [
  "approval",
  "alert",
  "collection",
  "failed_work",
  "blocked_deliverable",
  "listing_proposal",
  "stale_listing_proposal",
  "dead_letter",
  "ready_to_activate",
  "product_feedback",
];

function mapPortfolioApplication(
  row: PortfolioApplicationRow,
): AttentionApplication {
  const configuration = ApplicationConfigurationSchema.parse(row.configuration);
  const activation = evaluateApplicationReadiness(configuration, "activation");
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    onboardingState: applicationOnboardingState(row.status, activation.ready),
    monthlyLimitMicros: row.monthly_limit_micros,
    spentMicros: row.spent_micros,
    reservedMicros: row.reserved_micros,
    work: {
      queuedRuns: 0,
      activeRuns: 0,
      failedRuns: row.failed_runs,
      pendingApprovals: 0,
      executingActions: 0,
      reconcilingActions: row.reconciling_actions,
      failedActions: row.failed_actions,
    },
    measurement: {
      rawArtifacts: 0,
      series: 0,
      observations: 0,
      collections: row.collection_freshness.map((collection) => ({
        ...collection,
        watermarkAt: normalizeIso(collection.watermarkAt),
        lastAttemptAt:
          normalizeIso(collection.lastAttemptAt) ?? collection.lastAttemptAt,
        lastSuccessAt: normalizeIso(collection.lastSuccessAt),
        freshUntil: normalizeIso(collection.freshUntil),
      })),
    },
    lifecycle: {
      observations: 0,
      opportunities: 0,
      hypotheses: 0,
      experiments: {
        draft: 0,
        running: row.experiments_running,
        concluded: row.experiments_concluded,
      },
      latestLearning: row.latest_learning_experiment_title
        ? {
            experimentTitle: row.latest_learning_experiment_title,
            experimentStatus: row.latest_learning_experiment_status ?? "",
            summary: row.latest_learning_summary ?? "",
          }
        : null,
    },
    lastActivityAt: row.last_activity_at?.toISOString() ?? null,
  };
}

function mapPendingApproval(row: PendingApprovalRow): DashboardPendingApproval {
  return {
    kind: row.approval_kind,
    approvalId: row.approval_id,
    actionId: row.action_id,
    applicationId: row.application_id,
    applicationName: row.application_name,
    subject: row.subject,
    risk: row.risk,
    requestedAt: row.requested_at.toISOString(),
    requestSha256: row.request_sha256,
    previewDiff: PayloadDraftDiffEntrySchema.array()
      .nullable()
      .parse(row.preview_diff ?? null),
  };
}

function mapOperationalAlert(
  row: OperationalAlertRow,
): DashboardOperationalAlert {
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    kind: row.kind,
    severity: row.severity,
    message: row.message,
    applicationId: row.application_id,
    applicationName: row.application_name,
    runId: row.run_id,
    occurrenceCount: row.occurrence_count,
    firstSeenAt: row.first_seen_at.toISOString(),
    lastSeenAt: row.last_seen_at.toISOString(),
  };
}

function sumMicros(values: readonly string[]): string {
  return values.reduce((total, value) => total + BigInt(value), 0n).toString();
}

function remainingMicros(application: AttentionApplication): string {
  const remaining =
    BigInt(application.monthlyLimitMicros) -
    BigInt(application.spentMicros) -
    BigInt(application.reservedMicros);
  return (remaining > 0n ? remaining : 0n).toString();
}

function listingSummary(
  versions: readonly ListingVersionRow[],
  openProposalCount: number,
): string | null {
  const parts = versions.map((row) => {
    const platform =
      row.platform === "google_play" ? "Google Play" : "Apple App Store";
    return `${platform} v${String(row.version)}`;
  });
  if (openProposalCount > 0) {
    parts.push(
      `${String(openProposalCount)} open proposal${openProposalCount === 1 ? "" : "s"}`,
    );
  }
  return parts.length === 0 ? null : parts.join(" · ");
}

function mapApplication(
  row: ApplicationRow,
  opportunityPlanning: OpportunityPlanningSnapshot,
): DashboardApplication {
  const configuration = ApplicationConfigurationSchema.parse(row.configuration);
  const activation = evaluateApplicationReadiness(configuration, "activation");
  const pagespeed = evaluateApplicationReadiness(
    configuration,
    "evidence.collect.pagespeed",
  );
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    status: row.status,
    onboardingState: applicationOnboardingState(row.status, activation.ready),
    readiness: { activation, pagespeed },
    timezone: row.timezone,
    configuration,
    monthlyLimitMicros: row.monthly_limit_micros,
    spentMicros: row.spent_micros,
    reservedMicros: row.reserved_micros,
    controls: {
      modelActionsEnabled: row.model_actions_enabled,
      externalActionsEnabled: row.external_actions_enabled,
      publishingEnabled: row.publishing_enabled,
    },
    work: {
      queuedRuns: row.queued_runs,
      activeRuns: row.active_runs,
      failedRuns: row.failed_runs,
      pendingApprovals: row.pending_approvals,
      executingActions: row.executing_actions,
      reconcilingActions: row.reconciling_actions,
      failedActions: row.failed_actions,
    },
    knowledge: {
      evidenceRecords: row.evidence_records,
      activeMemoryRecords: row.active_memory_records,
    },
    measurement: {
      rawArtifacts: row.raw_artifacts,
      series: row.metric_series,
      observations: row.metric_observations,
      collections: row.collection_freshness.map((collection) => ({
        ...collection,
        watermarkAt: normalizeIso(collection.watermarkAt),
        lastAttemptAt:
          normalizeIso(collection.lastAttemptAt) ?? collection.lastAttemptAt,
        lastSuccessAt: normalizeIso(collection.lastSuccessAt),
        freshUntil: normalizeIso(collection.freshUntil),
      })),
    },
    marketing: {
      runningExperiments: row.running_experiments,
      draftAssets: row.draft_assets,
      publishedAssets: row.published_assets,
      publications: row.publications,
    },
    lifecycle: {
      observations: row.observations,
      opportunities: row.opportunities,
      hypotheses: row.hypotheses,
      experiments: {
        draft: row.experiments_draft,
        running: row.experiments_running,
        concluded: row.experiments_concluded,
      },
      latestLearning: row.latest_learning_experiment_title
        ? {
            experimentTitle: row.latest_learning_experiment_title,
            experimentStatus: row.latest_learning_experiment_status ?? "",
            summary: row.latest_learning_summary ?? "",
          }
        : null,
    },
    opportunityPlanning,
    lastActivityAt: row.last_activity_at?.toISOString() ?? null,
    integrationConnections: row.integration_connections,
    schedules: row.schedules.map((schedule) => ({
      ...schedule,
      nextRunAt: normalizeIso(schedule.nextRunAt) ?? schedule.nextRunAt,
    })),
  };
}

function mapMeasurementCollection(
  row: MeasurementCollectionRow,
): DashboardApplication["measurement"]["collections"][number] {
  return {
    provider: row.provider,
    stream: row.stream,
    status: row.status,
    watermarkAt: isoTimestamp(row.watermark_at),
    lastAttemptAt: requiredIso(row.last_attempt_at),
    lastSuccessAt: isoTimestamp(row.last_success_at),
    freshUntil: isoTimestamp(row.fresh_until),
    errorCode: row.error_code,
    errorMessage: row.error_message,
  };
}

function mapMeasurementConnection(
  row: MeasurementConnectionRow,
): DashboardApplication["integrationConnections"][number] {
  return {
    id: row.id,
    scope: row.scope,
    provider: row.provider,
    displayName: row.display_name,
    accountIdentity: row.account_identity,
    secretRef: row.secret_ref,
    enabled: row.enabled,
    healthStatus: row.health_status,
    lastCheckedAt: isoTimestamp(row.last_checked_at),
  };
}

function mapSetupSchedule(
  row: SetupScheduleRow,
): DashboardApplication["schedules"][number] {
  return {
    id: row.id,
    name: row.name,
    capability: row.capability ?? "",
    cronExpression: row.cron_expression,
    timezone: row.timezone,
    enabled: row.enabled,
    version: row.version,
    nextRunAt: requiredIso(row.next_run_at),
    lastRunId: row.last_run_id,
    skippedOccurrences: row.skipped_occurrences,
  };
}

function isoTimestamp(value: Date | string | null): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  return normalizeIso(value);
}

function requiredIso(value: Date | string): string {
  if (value instanceof Date) return value.toISOString();
  return normalizeIso(value) ?? value;
}

function normalizeIso(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

function summarize(
  applications: readonly DashboardApplication[],
): DashboardSnapshot["summary"] {
  return applications.reduce<DashboardSnapshot["summary"]>(
    (summary, application) => ({
      applications: summary.applications + 1,
      activeApplications:
        summary.activeApplications + (application.status === "active" ? 1 : 0),
      pendingApprovals:
        summary.pendingApprovals + application.work.pendingApprovals,
      activeRuns: summary.activeRuns + application.work.activeRuns,
      attentionRequired:
        summary.attentionRequired +
        application.work.failedRuns +
        application.work.failedActions +
        application.work.reconcilingActions +
        application.measurement.collections.filter(
          (item) => item.status === "stale" || item.status === "failed",
        ).length,
      openAlerts: summary.openAlerts,
      criticalAlerts: summary.criticalAlerts,
      staleCollections:
        summary.staleCollections +
        application.measurement.collections.filter(
          (item) => item.status === "stale",
        ).length,
      failedCollections:
        summary.failedCollections +
        application.measurement.collections.filter(
          (item) => item.status === "failed",
        ).length,
      pendingProjections: summary.pendingProjections,
      deadLetteredProjections: summary.deadLetteredProjections,
      projectionLagSeconds: summary.projectionLagSeconds ?? null,
      projectionLatencyMs: summary.projectionLatencyMs ?? null,
      memoryIndexSize: summary.memoryIndexSize ?? 0,
      lastMemoryRebuildAt: summary.lastMemoryRebuildAt ?? null,
      monthlyLimitMicros: addMicros(
        summary.monthlyLimitMicros,
        application.monthlyLimitMicros,
      ),
      spentMicros: addMicros(summary.spentMicros, application.spentMicros),
      reservedMicros: addMicros(
        summary.reservedMicros,
        application.reservedMicros,
      ),
    }),
    {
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
      projectionLagSeconds: null,
      projectionLatencyMs: null,
      memoryIndexSize: 0,
      lastMemoryRebuildAt: null,
      monthlyLimitMicros: "0",
      spentMicros: "0",
      reservedMicros: "0",
    },
  );
}

function addMicros(left: string, right: string): string {
  return (BigInt(left) + BigInt(right)).toString();
}
