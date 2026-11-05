import {
  PlayListingCsvReceiptSchema,
  playListingCsvProvider,
  playListingCsvStream,
  type PlayListingCsvReceipt,
} from "@lantern/contracts";
import type { PlayListingObservationPlanRead } from "@lantern/contracts";
import { PostgresPlayListingObservationPlanStore } from "./play-listing-observation-plan-store.js";
import {
  ApplicationIdSchema,
  ApplicationConfigurationSchema,
  type AppTweakCreditSummary,
  HostnamePattern,
  type ApplicationConfiguration,
  type OpportunityPlanningSnapshot,
  type Campaign,
  type CampaignTemplateSnapshot,
  PayloadDraftDiffEntrySchema,
  type PayloadDraftDiffEntry,
  type StoreListingProposal,
  type StoreListingSnapshot,
  type OwnedReviewCoverage,
  type ProductFeedback,
  type SupportRoadmapLineage,
  type RoadmapDecision,
  type RoadmapItem,
  type GoalCommitment,
  type MemoryRecallQualitySummary,
  type ExperimentDecisionRecord,
  type ExperimentDecisionMaterialization,
  ExperimentMeasurementBindingSchema,
  type ExperimentMeasurementBinding,
  ExperimentSchema,
  type Experiment,
  type ReleaseArtifact,
  type ReleaseCampaignReadiness,
  appMarketCollectionCapability,
  appTweakProvider,
  githubProvider,
  githubRepositoryReadScope,
  googlePlayOpenTestingPromotionCapability,
  repositoryCiEvidenceCollectionCapability,
  repositoryCiStreamPrefix,
  githubRepositoryIdentityPatternSource,
  GooglePlayReleaseLifecycleEvidenceContentSchema,
  googlePlayReleaseSubmissionCapability,
  githubIssueCreateCapability,
  type GooglePlayReleaseLifecycleEvidenceContent,
  type LearningPromotion,
} from "@lantern/contracts";
import type { ExternalAction, Run } from "@lantern/company-model";
import {
  applicationOnboardingState,
  evaluateApplicationReadiness,
  evaluateReleaseCampaignReadiness,
  gitHubIssueCreateRequestSha256,
  parseGitHubIssueCreateActionRequest,
  type ApplicationOnboardingState,
  type ApplicationReadiness,
} from "@lantern/core";
import type { Sql } from "postgres";
import { createLogger } from "@lantern/observability";
import { PostgresAppTweakCreditStore } from "./apptweak-credit-store.js";
import { PostgresOpportunityPlanningStore } from "./opportunity-planning-store.js";
import { PostgresCampaignStore } from "./campaign-store.js";
import { PostgresStoreListingStore } from "./store-listing-store.js";
import { PostgresCustomerVoiceStore } from "./customer-voice-store.js";
import { PostgresProductFeedbackStore } from "./product-feedback-store.js";
import { PostgresProductGoalCommitmentStore } from "./product-goal-commitment-store.js";
import { readSupportRoadmapLineage } from "./support-roadmap-lineage-read.js";
import { PostgresMemoryRecallQualityStore } from "./memory-recall-quality-store.js";
import { PostgresExperimentDecisionStore } from "./experiment-decision-store.js";
import { PostgresLearningPromotionStore } from "./learning-promotion-store.js";
import { PostgresLifecycleMeasurementStore } from "./lifecycle-measurement-store.js";
import {
  PostgresProductRoadmapDecisionStore,
  type RoadmapItemSummary,
} from "./product-roadmap-decision-store.js";
import { PostgresReleaseArtifactStore } from "./release-artifact-store.js";
import { PostgresExternalActionStore } from "./external-action-store.js";
import {
  deriveAttention,
  deriveRunFailureHistory,
  type RunFailureHistory,
  type AttentionApplication,
  summarizeMissionAttention,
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

const logger = createLogger({ service: "lantern-db" });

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
  githubIssuePreviewState: "valid" | "unavailable" | null;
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
  runFailureHistory?: readonly RunFailureHistory[];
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
  status: DashboardApplication["status"];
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
  runFailureHistory?: RunFailureHistory | null;
  support: {
    staleOrFailedCollections: number;
    unreadyDeliverables: number;
    listingSummary: string | null;
    untriagedFeedback: number;
    collections: DashboardApplication["measurement"]["collections"];
  };
};

export type ApplicationLearningExperimentOption = {
  id: string;
  title: string;
  status: Experiment["status"];
  binding: ExperimentMeasurementBinding | null;
  specification?: Experiment;
};

export type ApplicationLearningMeasurementPlanOption = {
  id: string;
  planKey: string;
  revision: number;
  createdAt: string;
};

export type ApplicationLearningAdmittedMeasurementOption = {
  evidenceId: string;
  planId: string;
  planKey: string;
  decision: string;
  admissible: boolean;
  observedAt: string;
  allowedUses: readonly string[];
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
  memoryQuality: MemoryRecallQualitySummary;
  experimentDecisions: readonly ExperimentDecisionRecord[];
  experimentDecisionMaterializations: readonly ExperimentDecisionMaterialization[];
  learningPromotions: readonly LearningPromotion[];
  listingProposals?: readonly Pick<
    StoreListingProposal,
    | "id"
    | "applicationId"
    | "platform"
    | "externalAppId"
    | "status"
    | "targetContentSha256"
    | "baseSnapshotId"
  >[];
  decisionWorkspace: {
    experiments: readonly ApplicationLearningExperimentOption[];
    measurementPlans: readonly ApplicationLearningMeasurementPlanOption[];
    admittedMeasurements: readonly ApplicationLearningAdmittedMeasurementOption[];
  };
  blockingReviews?: readonly {
    id: string;
    assetTitle: string;
    verdict: "failed";
  }[];
};

export type RoadmapEvidenceOption = {
  id: string;
  source: string;
  observedAt: string;
};

export type ApplicationRoadmap = {
  id: string;
  name: string;
  items: readonly RoadmapItemSummary[];
  evidenceOptions: readonly RoadmapEvidenceOption[];
  feedbackOptions?: readonly ProductFeedback[];
  goalCommitments?: readonly GoalCommitment[];
};

export type ApplicationRoadmapItem = {
  applicationId: string;
  applicationName: string;
  item: RoadmapItem;
  decisions: readonly RoadmapDecision[];
  evidenceOptions: readonly RoadmapEvidenceOption[];
  acceptanceTarget?: GoalCommitment | null;
  supportLineage: SupportRoadmapLineage | null;
};

export type ApplicationCampaigns = {
  id: string;
  name: string;
  configuration: ApplicationConfiguration;
  campaigns: readonly Campaign[];
  templates: CampaignTemplateSnapshot;
  releaseArtifacts: readonly ReleaseArtifact[];
  releaseReadiness: readonly ReleaseCampaignReadiness[];
  releaseActions: readonly ExternalAction[];
  releaseLifecycle: readonly {
    evidenceId: string;
    content: GooglePlayReleaseLifecycleEvidenceContent;
  }[];
};

export type ApplicationListing = {
  id: string;
  name: string;
  snapshots: readonly StoreListingSnapshot[];
  proposals: readonly StoreListingProposal[];
  marketScans: readonly AppMarketScanStatus[];
  ownedReviews: OwnedReviewCoverage;
};

export type AppMarketScanStatus = {
  scheduleId: string;
  name: string;
  operation: string;
  enabled: boolean;
  nextRunAt: string;
  state: "never" | "running" | "healthy" | "stale" | "failed" | "paused";
  latestRunStatus: string | null;
  attemptCount: number;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  observedAt: string | null;
  freshUntil: string | null;
  evidenceCount: number;
  rankCheckpointCount: number;
  observedRankCount: number;
  notObservedRankCount: number;
  coverageLimit: number | null;
  errorCode: string | null;
  errorMessage: string | null;
};

export type ApplicationMeasurement = {
  playListingObservationPlan: PlayListingObservationPlanRead;
  playListingCsvImport?: PlayListingCsvReceipt | null;
  id: string;
  name: string;
  collections: DashboardApplication["measurement"]["collections"];
  integrationConnections: DashboardApplication["integrationConnections"];
};

export type ApplicationSetup = {
  /** Absent only when no AppTweak binding exists. Never substitute a zero balance. */
  appTweakCredits?: AppTweakCreditSummary | null;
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
  repositoryBindings: readonly SetupRepositoryBinding[];
  /** Connections that satisfy the binding policy; never carries secretRef. */
  repositoryConnections: readonly {
    id: string;
    displayName: string;
    repositoryIdentity: string;
  }[];
};

export type SetupRepositoryBinding = {
  id: string;
  connectionId: string;
  connectionDisplayName: string;
  repositoryIdentity: string;
  owner: string;
  name: string;
  allowedBaseBranches: readonly string[];
  allowedWorkflows: readonly string[];
  issueProject: string | null;
  enabled: boolean;
  version: number;
  updatedAt: string;
  collection: DashboardApplication["measurement"]["collections"][number] | null;
  latestRun: { id: string; status: string; createdAt: string } | null;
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
  cursor_data?: unknown;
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

type SetupRepositoryBindingRow = {
  id: string;
  connection_id: string;
  connection_display_name: string;
  repository_identity: string;
  owner: string;
  name: string;
  allowed_base_branches: string[];
  allowed_workflows: string[];
  issue_project: string | null;
  enabled: boolean;
  version: number;
  updated_at: Date | string;
  run_id: string | null;
  run_status: string | null;
  run_created_at: Date | string | null;
} & {
  [K in keyof MeasurementCollectionRow as `cursor_${K}`]:
    MeasurementCollectionRow[K] | null;
};

type SetupRepositoryConnectionRow = {
  id: string;
  display_name: string;
  account_identity: string;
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

type AppMarketScanRow = {
  schedule_id: string;
  name: string;
  operation: string | null;
  enabled: boolean;
  next_run_at: Date | string;
  latest_run_status: string | null;
  attempt_count: number | null;
  last_attempt_at: Date | string | null;
  last_success_at: Date | string | null;
  observed_at: Date | string | null;
  fresh_until: Date | string | null;
  evidence_count: number;
  rank_checkpoint_count: number;
  observed_rank_count: number;
  not_observed_rank_count: number;
  coverage_limit: number | null;
  error_code: string | null;
  error_message: string | null;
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
  last_failed_run_at: Date | null;
  last_failed_run_id: string | null;
  mission_run_id: string | null;
  mission_application_id: string | null;
  mission_run_status: Run["status"] | null;
  mission_output: unknown;
  mission_assessed_at: Date | null;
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
  resolved: boolean;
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
  action_request: unknown;
  action_request_sha256: string | null;
  action_approval_id: string | null;
  action_status: string | null;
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

export class PostgresDashboardStore {
  constructor(private readonly sql: Sql) {}

  async applicationExists(rawApplicationId: string): Promise<boolean> {
    const applicationId = ApplicationIdSchema.parse(
      rawApplicationId.trim(),
    ).toLowerCase();
    const rows = await this.sql<Array<{ id: string }>>`
      SELECT id::text
        FROM applications
       WHERE id = ${applicationId}
       LIMIT 1
    `;
    return rows.length > 0;
  }

  async pendingApprovals(): Promise<readonly DashboardPendingApproval[]> {
    const rows = await this.sql<PendingApprovalRow[]>`
      SELECT 'asset'::text AS approval_kind, approval.id::text AS approval_id,
        NULL::text AS action_id, approval.application_id::text,
        app.name AS application_name, asset.title AS subject,
        asset.risk::text AS risk, approval.requested_at,
        NULL::text AS request_sha256, NULL::jsonb AS preview_diff,
        NULL::jsonb AS action_request, NULL::text AS action_request_sha256,
        NULL::text AS action_approval_id, NULL::text AS action_status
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
        action.request -> 'previewDiff' AS preview_diff,
        -- Match the mapper's GitHub integrity check; other full requests are private and may be large.
        CASE
          WHEN action.action_type = ${githubIssueCreateCapability}
          THEN action.request
          ELSE NULL::jsonb
        END AS action_request,
        action.request_sha256 AS action_request_sha256,
        action.approval_id::text AS action_approval_id,
        action.status AS action_status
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
      runFailureHistory: deriveRunFailureHistory(sources),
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
      status: identity.status,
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
      runFailureHistory:
        deriveRunFailureHistory(sources).find(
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

    const [
      planning,
      productFeedback,
      lifecycleRows,
      blockingRows,
      memoryQuality,
      experimentDecisions,
      experimentDecisionMaterializations,
      experimentRows,
      bindingRows,
      measurementPlans,
      measurementSnapshots,
      learningPromotions,
      listingProposals,
    ] = await Promise.all([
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
      new PostgresMemoryRecallQualityStore(this.sql).summary(applicationId),
      new PostgresExperimentDecisionStore(this.sql).list(
        applicationId,
        undefined,
        20,
      ),
      new PostgresExperimentDecisionStore(this.sql).listMaterializations(
        applicationId,
        undefined,
        20,
      ),
      this.sql<Array<{ specification: unknown }>>`
          SELECT specification
            FROM experiments
           WHERE application_id = ${applicationId}
             AND status IN (
               'draft', 'approved', 'running', 'insufficient_data'
             )
           ORDER BY updated_at DESC, id DESC
           LIMIT 50
        `,
      this.sql<
        Array<{
          id: string;
          application_id: string;
          experiment_id: string;
          measurement_plan_id: string;
          request_id: string;
          request_sha256: string;
          created_by: string;
          created_at: Date;
        }>
      >`
          SELECT id::text, application_id::text, experiment_id::text,
                 measurement_plan_id::text, request_id::text, request_sha256,
                 created_by, created_at
            FROM experiment_measurement_bindings
           WHERE application_id = ${applicationId}
           ORDER BY created_at DESC, id DESC
           LIMIT 100
        `,
      new PostgresLifecycleMeasurementStore(this.sql).listPlanRevisions(
        applicationId,
        50,
      ),
      new PostgresLifecycleMeasurementStore(this.sql).listSnapshots(
        applicationId,
        50,
      ),
      new PostgresLearningPromotionStore(this.sql).list(applicationId),
      new PostgresStoreListingStore(this.sql).listProposals(applicationId),
    ]);

    const bindingsByExperiment = new Map(
      bindingRows.map((row) => {
        const binding = ExperimentMeasurementBindingSchema.parse({
          id: row.id,
          applicationId: row.application_id,
          experimentId: row.experiment_id,
          measurementPlanId: row.measurement_plan_id,
          requestId: row.request_id,
          requestSha256: row.request_sha256,
          createdBy: row.created_by,
          createdAt: row.created_at.toISOString(),
        });
        return [binding.experimentId, binding] as const;
      }),
    );
    const decisionExperiments = experimentRows.map((row) => {
      const experiment = ExperimentSchema.parse(row.specification);
      if (experiment.applicationId !== applicationId)
        throw new Error("Experiment review application scope mismatch");
      return {
        id: experiment.id,
        title: experiment.title,
        status: experiment.status,
        binding: bindingsByExperiment.get(experiment.id) ?? null,
        specification: experiment,
      };
    });
    const measurementPlanOptions = measurementPlans.map((plan) => ({
      id: plan.id,
      planKey: plan.planKey,
      revision: plan.revision,
      createdAt: plan.createdAt,
    }));
    const admittedMeasurementOptions = measurementSnapshots
      .filter((snapshot) => snapshot.evidenceId)
      .map((snapshot) => ({
        evidenceId: snapshot.evidenceId,
        planId: snapshot.planId,
        planKey: snapshot.planKey,
        decision: snapshot.decision.decision,
        admissible: snapshot.decision.admissible,
        observedAt: snapshot.observedAt,
        allowedUses: snapshot.decision.allowedUses,
      }));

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
      memoryQuality,
      experimentDecisions,
      experimentDecisionMaterializations,
      learningPromotions,
      listingProposals: listingProposals.map(
        ({
          id,
          applicationId,
          platform,
          externalAppId,
          status,
          targetContentSha256,
          baseSnapshotId,
        }) => ({
          id,
          applicationId,
          platform,
          externalAppId,
          status,
          targetContentSha256,
          baseSnapshotId,
        }),
      ),
      decisionWorkspace: {
        experiments: decisionExperiments,
        measurementPlans: measurementPlanOptions,
        admittedMeasurements: admittedMeasurementOptions,
      },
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

  async applicationRoadmap(
    rawApplicationId: string,
  ): Promise<ApplicationRoadmap | null> {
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

    const [items, evidenceOptions, feedbackOptions, goalCommitments] =
      await Promise.all([
        new PostgresProductRoadmapDecisionStore(this.sql).listItems(
          applicationId,
        ),
        this.roadmapEvidenceOptions(applicationId),
        new PostgresProductFeedbackStore(this.sql).list(applicationId),
        new PostgresProductGoalCommitmentStore(this.sql).listCommitments(
          applicationId,
          undefined,
          500,
        ),
      ]);

    return {
      id: identity.id,
      name: identity.name,
      items,
      evidenceOptions,
      feedbackOptions: feedbackOptions.filter(
        (item) =>
          item.lifecycle === "active" &&
          item.text !== null &&
          item.status !== "dismissed" &&
          item.status !== "resolved",
      ),
      goalCommitments,
    };
  }

  async applicationRoadmapItem(
    rawApplicationId: string,
    rawRoadmapItemId: string,
  ): Promise<ApplicationRoadmapItem | null> {
    const applicationId = rawApplicationId.trim();
    const roadmapItemId = rawRoadmapItemId.trim();
    if (!applicationId || !roadmapItemId)
      throw new Error("applicationId and roadmapItemId are required");

    const identityRows = await this.sql<Array<{ id: string; name: string }>>`
      SELECT app.id::text, app.name
        FROM applications app
       WHERE app.id = ${applicationId}
       LIMIT 1
    `;
    const identity = identityRows[0];
    if (!identity) return null;

    const roadmapStore = new PostgresProductRoadmapDecisionStore(this.sql);
    const [item, decisions, evidenceOptions] = await Promise.all([
      roadmapStore.getItem(applicationId, roadmapItemId),
      roadmapStore.listDecisions(applicationId, roadmapItemId, 200),
      this.roadmapEvidenceOptions(applicationId),
    ]);
    if (!item) return null;

    const proposal = item.feedbackProposal;
    const [acceptanceTarget, supportLineage] = proposal
      ? await Promise.all([
          new PostgresProductGoalCommitmentStore(this.sql).getCommitment(
            applicationId,
            proposal.goalCommitmentId,
          ),
          this.sql.begin("isolation level repeatable read read only", (tx) =>
            readSupportRoadmapLineage(
              tx,
              identity.id,
              proposal,
              item.originEvidenceId,
            ),
          ),
        ])
      : ([null, null] as const);

    return {
      applicationId: identity.id,
      applicationName: identity.name,
      item,
      decisions,
      evidenceOptions,
      acceptanceTarget,
      supportLineage,
    };
  }

  // Bounded metadata only (id, source, observed_at) — evidence content never
  // leaves the database merely to populate a selector.
  private async roadmapEvidenceOptions(
    applicationId: string,
  ): Promise<readonly RoadmapEvidenceOption[]> {
    const rows = await this.sql<
      Array<{ id: string; source: string; observed_at: Date }>
    >`
      SELECT id::text, source, observed_at
      FROM evidence_records
      WHERE application_id = ${applicationId}
        AND (expires_at IS NULL OR expires_at > clock_timestamp())
      ORDER BY observed_at DESC, id
      LIMIT 200
    `;
    return rows.map((row) => ({
      id: row.id,
      source: row.source,
      observedAt: row.observed_at.toISOString(),
    }));
  }

  async applicationCampaigns(
    rawApplicationId: string,
  ): Promise<ApplicationCampaigns | null> {
    const applicationId = rawApplicationId.trim();
    if (!applicationId) throw new Error("applicationId is required");

    const identityRows = await this.sql<
      Array<{
        id: string;
        name: string;
        status: "draft" | "active" | "paused" | "retired";
        configuration: unknown;
        external_actions_enabled: boolean;
        publishing_enabled: boolean;
      }>
    >`
      SELECT app.id::text, app.name, app.status,
             configuration.configuration,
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

    const campaignStore = new PostgresCampaignStore(this.sql);
    const releaseArtifactStore = new PostgresReleaseArtifactStore(this.sql);
    const externalActionStore = new PostgresExternalActionStore(this.sql);
    const [
      snapshot,
      templateMap,
      releaseArtifacts,
      externalActions,
      lifecycleRows,
    ] = await Promise.all([
      campaignStore.snapshot(applicationId),
      campaignStore.templateSnapshots([applicationId]),
      releaseArtifactStore.list(applicationId),
      externalActionStore.list(applicationId),
      this.sql<Array<{ evidence_id: string; content: unknown }>>`
          SELECT id::text AS evidence_id, content
            FROM evidence_records
           WHERE application_id = ${applicationId}
             AND source = 'google-play-mcp:release-lifecycle'
           ORDER BY observed_at DESC, id DESC
           LIMIT 250
        `,
    ]);

    const configuration = ApplicationConfigurationSchema.parse(
      identity.configuration,
    );
    const campaignById = new Map(
      snapshot.campaigns.map((campaign) => [campaign.id, campaign]),
    );
    const releaseReadiness = releaseArtifacts.map((artifact) => {
      const campaign = campaignById.get(artifact.campaignId);
      if (!campaign) {
        throw new Error(
          `Release artifact ${artifact.id} references a missing campaign`,
        );
      }
      return evaluateReleaseCampaignReadiness({
        application: {
          id: identity.id,
          status: identity.status,
          controls: {
            externalActionsEnabled: identity.external_actions_enabled,
            publishingEnabled: identity.publishing_enabled,
          },
          stores: configuration.stores,
          packageIdentifiers: configuration.packageIdentifiers,
        },
        campaign,
        artifact,
      });
    });
    const releaseLifecycle = new Map<
      string,
      {
        evidenceId: string;
        content: GooglePlayReleaseLifecycleEvidenceContent;
      }
    >();
    for (const row of lifecycleRows) {
      const parsed = GooglePlayReleaseLifecycleEvidenceContentSchema.safeParse(
        row.content,
      );
      if (
        parsed.success &&
        !releaseLifecycle.has(parsed.data.promotionActionId)
      ) {
        releaseLifecycle.set(parsed.data.promotionActionId, {
          evidenceId: row.evidence_id,
          content: parsed.data,
        });
      }
    }

    return {
      id: identity.id,
      name: identity.name,
      configuration,
      campaigns: snapshot.campaigns,
      templates: templateMap.get(applicationId) ?? {
        publicTemplates: [],
        applicationTemplates: [],
      },
      releaseArtifacts,
      releaseReadiness,
      releaseActions: externalActions.filter((action) =>
        [
          googlePlayReleaseSubmissionCapability,
          googlePlayOpenTestingPromotionCapability,
        ].includes(action.capability),
      ),
      releaseLifecycle: [...releaseLifecycle.values()],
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
    const [snapshots, proposals, ownedReviews, marketScanRows] =
      await Promise.all([
        listingStore.listSnapshots(applicationId),
        listingStore.listProposals(applicationId),
        new PostgresCustomerVoiceStore(this.sql).ownedReviewCoverage(
          applicationId,
        ),
        this.sql<AppMarketScanRow[]>`
        SELECT schedule.id::text AS schedule_id,
               schedule.name,
               schedule.template -> 'input' -> 'operation' ->> 'kind' AS operation,
               schedule.enabled,
               schedule.next_run_at,
               latest.status::text AS latest_run_status,
               latest.attempt_count,
               COALESCE(latest.started_at, latest.created_at) AS last_attempt_at,
               successful.completed_at AS last_success_at,
               evidence.observed_at,
               evidence.fresh_until,
               COALESCE(evidence.evidence_count, 0)::int AS evidence_count,
               COALESCE(ranks.rank_checkpoint_count, 0)::int AS rank_checkpoint_count,
               COALESCE(ranks.observed_rank_count, 0)::int AS observed_rank_count,
               COALESCE(ranks.not_observed_rank_count, 0)::int AS not_observed_rank_count,
               ranks.coverage_limit,
               latest.error ->> 'code' AS error_code,
               latest.error ->> 'message' AS error_message
          FROM run_schedules schedule
          LEFT JOIN LATERAL (
            SELECT run.status, run.attempt_count, run.created_at, run.started_at, run.error
              FROM agent_runs run
             WHERE run.application_id = schedule.application_id
               AND run.capability = ${appMarketCollectionCapability}
               AND run.idempotency_key LIKE 'schedule:' || schedule.id::text || ':%'
             ORDER BY run.created_at DESC, run.id DESC
             LIMIT 1
          ) latest ON true
          LEFT JOIN LATERAL (
            SELECT run.id, run.completed_at
              FROM agent_runs run
             WHERE run.application_id = schedule.application_id
               AND run.capability = ${appMarketCollectionCapability}
               AND run.status = 'completed'
               AND run.idempotency_key LIKE 'schedule:' || schedule.id::text || ':%'
             ORDER BY run.completed_at DESC, run.id DESC
             LIMIT 1
          ) successful ON true
          LEFT JOIN LATERAL (
            SELECT count(*)::int AS evidence_count,
                   max(record.observed_at) AS observed_at,
                   max(record.expires_at) AS fresh_until
              FROM evidence_records record
             WHERE record.application_id = schedule.application_id
               AND record.causation_id = successful.id
               AND record.source LIKE 'aso:app_market:%'
          ) evidence ON true
          LEFT JOIN LATERAL (
            SELECT count(*)::int AS rank_checkpoint_count,
                   count(*) FILTER (WHERE checkpoint.status = 'observed')::int AS observed_rank_count,
                   count(*) FILTER (WHERE checkpoint.status = 'not_observed')::int AS not_observed_rank_count,
                   max(checkpoint.coverage_limit)::int AS coverage_limit
              FROM app_market_rank_checkpoints checkpoint
             WHERE checkpoint.application_id = schedule.application_id
               AND checkpoint.run_id = successful.id
          ) ranks ON true
         WHERE schedule.application_id = ${applicationId}
           AND schedule.template ->> 'capability' = ${appMarketCollectionCapability}
         ORDER BY schedule.name, schedule.id
         LIMIT 100
      `,
      ]);

    return {
      id: identity.id,
      name: identity.name,
      snapshots,
      proposals,
      marketScans: marketScanRows.map(mapAppMarketScan),
      ownedReviews,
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

    const [collectionRows, connectionRows, playListingObservationPlan] =
      await Promise.all([
        this.sql<MeasurementCollectionRow[]>`
        SELECT cursor.provider, cursor.stream,
          CASE
            WHEN cursor.status = 'failed' THEN 'failed'
            WHEN cursor.last_success_at IS NULL THEN 'never'
            WHEN cursor.fresh_until <= now() THEN 'stale'
            ELSE 'healthy'
          END AS status,
          cursor.watermark_at, cursor.last_attempt_at, cursor.last_success_at,
          cursor.fresh_until, cursor.error_code, cursor.error_message, cursor.cursor AS cursor_data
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
        new PostgresPlayListingObservationPlanStore(this.sql).read(
          applicationId,
        ),
      ]);

    const imported = collectionRows.find(
      (row) =>
        row.provider === playListingCsvProvider &&
        row.stream === playListingCsvStream,
    );
    const cursor = imported?.cursor_data as { receipt?: unknown } | undefined;
    const receipt = PlayListingCsvReceiptSchema.safeParse(cursor?.receipt);
    return {
      playListingCsvImport:
        receipt.success && receipt.data.applicationId === applicationId
          ? receipt.data
          : null,
      playListingObservationPlan,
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

    const [
      connectionRows,
      scheduleRows,
      repositoryBindingRows,
      repositoryConnectionRows,
    ] = await Promise.all([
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
      this.sql<SetupRepositoryBindingRow[]>`
        SELECT binding.id::text, binding.connection_id::text,
               connection.display_name AS connection_display_name,
               binding.repository_identity, binding.owner, binding.name,
               binding.allowed_base_branches, binding.allowed_workflows,
               binding.issue_project, binding.enabled, binding.version,
               binding.updated_at,
               cursor.provider AS cursor_provider,
               cursor.stream AS cursor_stream,
               CASE
                 WHEN cursor.stream IS NULL THEN NULL
                 WHEN cursor.status = 'failed' THEN 'failed'
                 WHEN cursor.last_success_at IS NULL THEN 'never'
                 WHEN cursor.fresh_until <= now() THEN 'stale'
                 ELSE 'healthy'
               END AS cursor_status,
               cursor.watermark_at AS cursor_watermark_at,
               cursor.last_attempt_at AS cursor_last_attempt_at,
               cursor.last_success_at AS cursor_last_success_at,
               cursor.fresh_until AS cursor_fresh_until,
               cursor.error_code AS cursor_error_code,
               cursor.error_message AS cursor_error_message,
               run.id::text AS run_id, run.status::text AS run_status,
               run.created_at AS run_created_at
          FROM repository_bindings binding
          JOIN integration_connections connection
            ON connection.application_id = binding.application_id
           AND connection.id = binding.connection_id
          LEFT JOIN collection_cursors cursor
            ON cursor.application_id = binding.application_id
           AND cursor.provider = ${githubProvider}
           AND cursor.stream = ${repositoryCiStreamPrefix} || binding.id::text
          LEFT JOIN LATERAL (
            SELECT candidate.id, candidate.status, candidate.created_at
              FROM agent_runs candidate
             WHERE candidate.application_id = binding.application_id
               AND candidate.capability = ${repositoryCiEvidenceCollectionCapability}
               AND candidate.input ->> 'bindingId' = binding.id::text
             ORDER BY candidate.created_at DESC, candidate.id DESC
             LIMIT 1
          ) run ON true
         WHERE binding.application_id = ${applicationId}
         ORDER BY binding.created_at, binding.id
         LIMIT 100
      `,
      // Mirrors the server binding policy so the form only offers usable
      // connections; the command service re-checks authoritatively.
      this.sql<SetupRepositoryConnectionRow[]>`
        SELECT connection.id::text, connection.display_name,
               connection.account_identity
          FROM integration_connections connection
         WHERE connection.application_id = ${applicationId}
           AND connection.scope = 'application'
           AND connection.provider = ${githubProvider}
           AND connection.enabled
           AND connection.account_identity
               ~ ${githubRepositoryIdentityPatternSource}
           AND connection.capabilities ? ${repositoryCiEvidenceCollectionCapability}
           AND connection.granted_scopes ? ${githubRepositoryReadScope}
           AND connection.secret_ref IS NOT NULL
         ORDER BY connection.display_name, connection.id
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
      appTweakCredits: connectionRows.some(
        (row) => row.provider === appTweakProvider,
      )
        ? await new PostgresAppTweakCreditStore(this.sql).summary(applicationId)
        : null,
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
      repositoryBindings: repositoryBindingRows.map(mapSetupRepositoryBinding),
      repositoryConnections: repositoryConnectionRows.map((row) => ({
        id: row.id,
        displayName: row.display_name,
        repositoryIdentity: row.account_identity,
      })),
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
               runs.last_failed_run_at,
               runs.last_failed_run_id,
               mission.id AS mission_run_id,
               mission.application_id::text AS mission_application_id,
               mission.status AS mission_run_status,
               mission.output AS mission_output,
               COALESCE(mission.completed_at, mission.started_at, mission.created_at)
                 AS mission_assessed_at,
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
                     AS failed_runs,
                   max(COALESCE(completed_at, started_at, created_at))
                     FILTER (WHERE status IN ('failed', 'dead_letter')) AS last_failed_run_at,
                   (array_agg(id ORDER BY COALESCE(completed_at, started_at, created_at) DESC, id DESC)
                     FILTER (WHERE status IN ('failed', 'dead_letter')))[1] AS last_failed_run_id
              FROM agent_runs WHERE application_id = app.id
          ) runs ON true
          LEFT JOIN LATERAL (
            SELECT id, application_id, status, output, completed_at, started_at, created_at
              FROM agent_runs
                WHERE application_id = app.id
                  AND capability = 'growth.mission.tick'
                  AND parent_run_id IS NULL
              ORDER BY created_at DESC, id DESC LIMIT 1
          ) mission ON true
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
                 proposal.created_at,
                 EXISTS (
                   SELECT 1
                     FROM external_actions action
                     JOIN external_action_approvals approval
                       ON approval.application_id = action.application_id
                      AND approval.external_action_id = action.id
                      AND approval.id = action.approval_id
                     JOIN experiments experiment
                       ON experiment.application_id = proposal.application_id
                      AND experiment.specification #>>
                        '{storeConversionPlan,binding,publicationTarget,proposalId}' = proposal.id::text
                    WHERE action.application_id = proposal.application_id
                      AND action.action_type = 'store_listing.publish.google_play'
                      AND action.status = 'succeeded'
                      AND action.completed_at IS NOT NULL
                      AND action.approved_request_sha256 = action.request_sha256
                      AND approval.status = 'approved'
                      AND approval.request_sha256 = action.request_sha256
                      AND action.causation_id = proposal.id
                      AND action.correlation_id = proposal.id
                      AND action.request #>> '{proposal,id}' = proposal.id::text
                      AND action.request #>> '{proposal,applicationId}' = proposal.application_id::text
                      AND action.request #>> '{proposal,platform}' = proposal.platform
                      AND action.request #>> '{proposal,externalAppId}' = proposal.external_app_id
                      AND action.request->>'packageName' = proposal.external_app_id
                 ) AS resolved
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
          resolved: row.resolved,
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
  "mission_input",
];

function mapPortfolioApplication(
  row: PortfolioApplicationRow,
): AttentionApplication {
  const configuration = ApplicationConfigurationSchema.parse(row.configuration);
  const activation = evaluateApplicationReadiness(configuration, "activation");
  const mission = summarizeMissionAttention(
    row.id,
    row.mission_run_id
      ? {
          id: row.mission_run_id,
          applicationId: row.mission_application_id ?? "",
          status: row.mission_run_status ?? "failed",
          output: row.mission_output,
          assessedAt: row.mission_assessed_at,
        }
      : null,
  );
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    onboardingState: applicationOnboardingState(row.status, activation.ready),
    monthlyLimitMicros: row.monthly_limit_micros,
    spentMicros: row.spent_micros,
    reservedMicros: row.reserved_micros,
    lastFailedRunAt: row.last_failed_run_at?.toISOString() ?? null,
    lastFailedRunId: row.last_failed_run_id,
    ...(mission ? { missionAttention: mission } : {}),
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
  const isGitHubIssue =
    row.approval_kind === "external_action" &&
    row.subject === githubIssueCreateCapability;
  let previewDiff: readonly PayloadDraftDiffEntry[] | null;
  let githubIssuePreviewState: DashboardPendingApproval["githubIssuePreviewState"] =
    null;

  if (isGitHubIssue) {
    try {
      const request = parseGitHubIssueCreateActionRequest(row.action_request);
      const digest = gitHubIssueCreateRequestSha256(request);
      if (
        request.applicationId !== row.application_id ||
        digest !== row.action_request_sha256 ||
        digest !== row.request_sha256 ||
        row.action_approval_id !== row.approval_id ||
        row.action_id === null ||
        row.action_status !== "pending_approval" ||
        row.risk !== "3"
      ) {
        throw new Error("GitHub issue approval integrity check failed");
      }
      previewDiff = request.previewDiff;
      githubIssuePreviewState = "valid";
    } catch {
      logger.warn(
        {
          eventType: "github_issue.approval_preview_unavailable",
          applicationId: row.application_id,
          actionId: row.action_id,
          approvalId: row.approval_id,
          actor: { kind: "system", id: "dashboard-read-model" },
          errorCode: "stored_request_integrity_check_failed",
        },
        "GitHub issue approval preview is unavailable",
      );
      previewDiff = null;
      githubIssuePreviewState = "unavailable";
    }
  } else {
    previewDiff = PayloadDraftDiffEntrySchema.array()
      .nullable()
      .parse(row.preview_diff ?? null);
  }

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
    previewDiff,
    githubIssuePreviewState,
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

function mapSetupRepositoryBinding(
  row: SetupRepositoryBindingRow,
): SetupRepositoryBinding {
  return {
    id: row.id,
    connectionId: row.connection_id,
    connectionDisplayName: row.connection_display_name,
    repositoryIdentity: row.repository_identity,
    owner: row.owner,
    name: row.name,
    allowedBaseBranches: row.allowed_base_branches,
    allowedWorkflows: row.allowed_workflows,
    issueProject: row.issue_project,
    enabled: row.enabled,
    version: row.version,
    updatedAt: requiredIso(row.updated_at),
    collection:
      row.cursor_provider &&
      row.cursor_stream &&
      row.cursor_status &&
      row.cursor_last_attempt_at
        ? mapMeasurementCollection({
            provider: row.cursor_provider,
            stream: row.cursor_stream,
            status: row.cursor_status,
            watermark_at: row.cursor_watermark_at,
            last_attempt_at: row.cursor_last_attempt_at,
            last_success_at: row.cursor_last_success_at,
            fresh_until: row.cursor_fresh_until,
            error_code: row.cursor_error_code,
            error_message: row.cursor_error_message,
          })
        : null,
    latestRun:
      row.run_id && row.run_status && row.run_created_at
        ? {
            id: row.run_id,
            status: row.run_status,
            createdAt: requiredIso(row.run_created_at),
          }
        : null,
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

function mapAppMarketScan(row: AppMarketScanRow): AppMarketScanStatus {
  const lastSuccessAt = isoTimestamp(row.last_success_at);
  const freshUntil = isoTimestamp(row.fresh_until);
  let state: AppMarketScanStatus["state"];
  if (!row.enabled) state = "paused";
  else if (
    ["queued", "running", "waiting"].includes(row.latest_run_status ?? "")
  )
    state = "running";
  else if (
    ["failed", "cancelled", "dead_letter"].includes(row.latest_run_status ?? "")
  )
    state = "failed";
  else if (!lastSuccessAt) state = "never";
  else if (row.evidence_count === 0) state = "failed";
  else if (freshUntil && Date.parse(freshUntil) <= Date.now()) state = "stale";
  else state = "healthy";

  return {
    scheduleId: row.schedule_id,
    name: row.name,
    operation: row.operation ?? "unknown",
    enabled: row.enabled,
    nextRunAt: requiredIso(row.next_run_at),
    state,
    latestRunStatus: row.latest_run_status,
    attemptCount: row.attempt_count ?? 0,
    lastAttemptAt: isoTimestamp(row.last_attempt_at),
    lastSuccessAt,
    observedAt: isoTimestamp(row.observed_at),
    freshUntil,
    evidenceCount: row.evidence_count,
    rankCheckpointCount: row.rank_checkpoint_count,
    observedRankCount: row.observed_rank_count,
    notObservedRankCount: row.not_observed_rank_count,
    coverageLimit: row.coverage_limit,
    errorCode: row.error_code,
    errorMessage: row.error_message,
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
