import {
  bigint,
  boolean,
  check,
  doublePrecision,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type {
  ApplicationConfiguration,
  CampaignBrief,
  CampaignTemplateBlueprint,
  CampaignTemplateParameter,
  CampaignTemplateValues,
  CampaignTargetMetric,
  CreativeVariant,
  CreativeVariantContent,
  DistributionPlan,
  JsonDiffEntry,
  LearningPromotion,
  MemoryRecallAssessment,
  MemoryContradictionAssessment,
  PayloadDraftContent,
  ProductFeedbackCategory,
  ProductFeedbackPriority,
  ProductFeedbackStatus,
  ReleaseCiProvenance,
  ReleaseTrainIntent,
  ReleaseTrainMetricSample,
  ReleaseTrainObservationAssessment,
  ReleaseTrainObservationSource,
  ReleaseTrainPauseReason,
  ReleaseTrainProviderState,
  ReleaseTrainRollbackApproval,
  ReleaseTrainState,
  ReleaseTrainTransitionAction,
  StoreListingContent,
  StoreProceedsSnapshot,
} from "@lantern/contracts";

export const applicationStatus = pgEnum("application_status", [
  "draft",
  "active",
  "paused",
  "retired",
]);
export const budgetScope = pgEnum("budget_scope", [
  "application",
  "agent",
  "experiment",
  "tool",
  "portfolio",
]);
export const reservationStatus = pgEnum("reservation_status", [
  "reserved",
  "settled",
  "released",
]);
export const experimentStatus = pgEnum("experiment_status", [
  "draft",
  "approved",
  "running",
  "insufficient_data",
  "won",
  "lost",
  "inconclusive",
  "scaled",
  "retired",
]);
export const approvalStatus = pgEnum("approval_status", [
  "pending",
  "approved",
  "rejected",
]);
export const riskLevel = pgEnum("risk_level", [
  "low",
  "medium",
  "high",
  "prohibited",
]);
export const assetStatus = pgEnum("asset_status", [
  "draft",
  "quality_rejected",
  "pending_approval",
  "approved",
  "published",
  "retired",
]);
export const campaignStatus = pgEnum("campaign_status", [
  "draft",
  "active",
  "paused",
  "completed",
  "cancelled",
]);
export const campaignChannel = pgEnum("campaign_channel", [
  "web",
  "store",
  "lifecycle",
  "social",
]);
export const agentRunStatus = pgEnum("agent_run_status", [
  "queued",
  "running",
  "waiting",
  "completed",
  "failed",
  "cancelled",
  "dead_letter",
]);
export const agentMessageKind = pgEnum("agent_message_kind", [
  "command",
  "progress",
  "result",
  "failure",
  "cancel",
  "input_request",
  "input_response",
]);
export const memoryClass = pgEnum("memory_class", [
  "episodic",
  "semantic",
  "procedural",
  "decision",
  "directive",
]);
export const memoryScope = pgEnum("memory_scope", [
  "company",
  "application",
  "department",
  "agent",
]);
export const dataSensitivity = pgEnum("data_sensitivity", [
  "public",
  "internal",
  "confidential",
  "restricted",
]);
export const integrationConnectionScope = pgEnum(
  "integration_connection_scope",
  ["application", "portfolio"],
);
export const integrationHealthStatus = pgEnum("integration_health_status", [
  "unchecked",
  "checking",
  "healthy",
  "expired",
  "under_scoped",
  "rate_limited",
  "misconfigured",
  "unavailable",
]);

export const companies = pgTable("companies", {
  id: uuid("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  status: text("status").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const workspaceSpendingControls = pgTable(
  "workspace_spending_controls",
  {
    companyId: uuid("company_id")
      .primaryKey()
      .references(() => companies.id, { onDelete: "restrict" }),
    monthlyLimitMicros: bigint("monthly_limit_micros", {
      mode: "bigint",
    }).notNull(),
    revision: uuid("revision").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "workspace_spending_controls_limit_nonnegative",
      sql`${table.monthlyLimitMicros} >= 0`,
    ),
  ],
);

export const applications = pgTable(
  "applications",
  {
    id: uuid("id").primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .default("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
      .references(() => companies.id, { onDelete: "restrict" }),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    status: applicationStatus("status").notNull(),
    defaultMonthlyBudgetMicros: bigint("default_monthly_budget_micros", {
      mode: "bigint",
    }).notNull(),
    timezone: text("timezone").notNull().default("UTC"),
    openSoulApplicationId: text("opensoul_application_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "applications_budget_nonnegative",
      sql`${table.defaultMonthlyBudgetMicros} >= 0`,
    ),
    unique("applications_company_id_id_unique").on(table.companyId, table.id),
    uniqueIndex("applications_opensoul_application_unique")
      .on(table.companyId, table.openSoulApplicationId)
      .where(sql`${table.openSoulApplicationId} IS NOT NULL`),
    unique("applications_company_id_unique").on(table.companyId, table.id),
  ],
);

export const openSoulCompanyBindings = pgTable("opensoul_company_bindings", {
  companyId: uuid("company_id")
    .primaryKey()
    .references(() => companies.id, { onDelete: "cascade" }),
  openSoulCompanyId: text("opensoul_company_id").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const openSoulAgentBindings = pgTable(
  "opensoul_agent_bindings",
  {
    companyId: uuid("company_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    openSoulAgentId: text("opensoul_agent_id").notNull(),
    lanternRole: text("lantern_role").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.openSoulAgentId] }),
    foreignKey({
      name: "opensoul_agents_application_fk",
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }).onDelete("cascade"),
  ],
);

export const openSoulRequestNonces = pgTable(
  "opensoul_request_nonces",
  {
    serviceId: text("service_id").notNull(),
    nonce: uuid("nonce").notNull(),
    requestSha256: text("request_sha256").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.serviceId, table.nonce] }),
    index("opensoul_request_nonces_expiry_idx").on(table.expiresAt),
  ],
);

export const applicationControls = pgTable("application_controls", {
  applicationId: uuid("application_id")
    .primaryKey()
    .references(() => applications.id, { onDelete: "cascade" }),
  externalActionsEnabled: boolean("external_actions_enabled")
    .notNull()
    .default(false),
  modelActionsEnabled: boolean("model_actions_enabled")
    .notNull()
    .default(false),
  publishingEnabled: boolean("publishing_enabled").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedBy: text("updated_by").notNull().default("system"),
});

export const applicationConfigurations = pgTable("application_configurations", {
  applicationId: uuid("application_id")
    .primaryKey()
    .references(() => applications.id, { onDelete: "cascade" }),
  configuration: jsonb("configuration")
    .$type<ApplicationConfiguration>()
    .notNull(),
  version: integer("version").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const integrationConnections = pgTable(
  "integration_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "cascade",
    }),
    scope: integrationConnectionScope("scope").notNull(),
    provider: text("provider").notNull(),
    displayName: text("display_name").notNull(),
    capabilities: jsonb("capabilities").$type<readonly string[]>().notNull(),
    secretRef: text("secret_ref"),
    grantedScopes: jsonb("granted_scopes").$type<readonly string[]>().notNull(),
    accountIdentity: text("account_identity").notNull(),
    manifestRevision: text("manifest_revision").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    healthStatus: integrationHealthStatus("health_status")
      .notNull()
      .default("unchecked"),
    healthCode: text("health_code"),
    healthMessage: text("health_message"),
    retryAt: timestamp("retry_at", { withTimezone: true }),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: text("created_by").notNull(),
    traceId: uuid("trace_id").notNull().defaultRandom(),
    version: integer("version").notNull().default(1),
  },
  (table) => [
    uniqueIndex("integration_connections_application_id_unique").on(
      table.applicationId,
      table.id,
    ),
    check(
      "integration_connections_scope_application_check",
      sql`(${table.scope} = 'application' AND ${table.applicationId} IS NOT NULL) OR (${table.scope} = 'portfolio' AND ${table.applicationId} IS NULL)`,
    ),
  ],
);

export const budgetLimits = pgTable(
  "budget_limits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "cascade",
    }),
    scope: budgetScope("scope").notNull(),
    scopeId: text("scope_id").notNull(),
    monthlyLimitMicros: bigint("monthly_limit_micros", {
      mode: "bigint",
    }).notNull(),
    warningPercent: integer("warning_percent").notNull().default(80),
    enabled: boolean("enabled").notNull().default(true),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("budget_limits_scope_unique").on(
      table.applicationId,
      table.scope,
      table.scopeId,
    ),
    check(
      "budget_limits_application_scope",
      sql`(${table.scope} = 'portfolio' AND ${table.applicationId} IS NULL) OR (${table.scope} <> 'portfolio' AND ${table.applicationId} IS NOT NULL)`,
    ),
    check(
      "budget_limits_amount_nonnegative",
      sql`${table.monthlyLimitMicros} >= 0`,
    ),
    check(
      "budget_limits_warning_range",
      sql`${table.warningPercent} BETWEEN 1 AND 99`,
    ),
  ],
);

export const budgetReservations = pgTable(
  "budget_reservations",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull().defaultRandom(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestSha256: text("request_sha256").notNull(),
    agentRunId: uuid("agent_run_id").notNull(),
    experimentId: uuid("experiment_id"),
    agentId: text("agent_id").notNull(),
    toolId: text("tool_id").notNull(),
    billingMonth: text("billing_month").notNull(),
    estimatedCostMicros: bigint("estimated_cost_micros", {
      mode: "bigint",
    }).notNull(),
    actualCostMicros: bigint("actual_cost_micros", { mode: "bigint" }),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    status: reservationStatus("status").notNull().default("reserved"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    unique("budget_reservations_idempotency_unique").on(
      table.applicationId,
      table.idempotencyKey,
    ),
    index("budget_reservations_month_idx").on(
      table.billingMonth,
      table.applicationId,
    ),
    check(
      "budget_reservations_estimate_positive",
      sql`${table.estimatedCostMicros} > 0`,
    ),
    check(
      "budget_reservations_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "budget_reservations_actual_nonnegative",
      sql`${table.actualCostMicros} IS NULL OR ${table.actualCostMicros} >= 0`,
    ),
  ],
);

export const workspaceSpendingAttributions = pgTable(
  "workspace_spending_attributions",
  {
    companyId: uuid("company_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    reservationId: uuid("reservation_id").notNull(),
    period: text("period").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.reservationId] }),
    foreignKey({
      name: "workspace_spending_attributions_company_application_fk",
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "workspace_spending_attributions_reservation_fk",
      columns: [table.applicationId, table.reservationId],
      foreignColumns: [budgetReservations.applicationId, budgetReservations.id],
    }).onDelete("restrict"),
    index("workspace_spending_attributions_company_period_idx").on(
      table.companyId,
      table.period,
    ),
    check(
      "workspace_spending_attributions_period",
      sql`${table.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`,
    ),
  ],
);

export const experiments = pgTable(
  "experiments",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    hypothesisId: uuid("hypothesis_id").notNull(),
    title: text("title").notNull(),
    status: experimentStatus("status").notNull().default("draft"),
    specification: jsonb("specification").notNull(),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    unique("experiments_application_hypothesis_unique").on(
      table.applicationId,
      table.hypothesisId,
    ),
    check("experiments_version_positive", sql`${table.version} > 0`),
  ],
);

export const observations = pgTable(
  "observations",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    specification: jsonb("specification").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.applicationId, table.id] })],
);

export const observationEvidence = pgTable(
  "observation_evidence",
  {
    applicationId: uuid("application_id").notNull(),
    observationId: uuid("observation_id").notNull(),
    evidenceId: uuid("evidence_id").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.applicationId, table.observationId, table.evidenceId],
    }),
    foreignKey({
      name: "observation_evidence_observation_fk",
      columns: [table.applicationId, table.observationId],
      foreignColumns: [observations.applicationId, observations.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "observation_evidence_evidence_fk",
      columns: [table.applicationId, table.evidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("no action"),
  ],
);

export const opportunities = pgTable(
  "opportunities",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    specification: jsonb("specification").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.applicationId, table.id] })],
);

export const opportunityObservations = pgTable(
  "opportunity_observations",
  {
    applicationId: uuid("application_id").notNull(),
    opportunityId: uuid("opportunity_id").notNull(),
    observationId: uuid("observation_id").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.applicationId, table.opportunityId, table.observationId],
    }),
    foreignKey({
      name: "opportunity_observations_opportunity_fk",
      columns: [table.applicationId, table.opportunityId],
      foreignColumns: [opportunities.applicationId, opportunities.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "opportunity_observations_observation_fk",
      columns: [table.applicationId, table.observationId],
      foreignColumns: [observations.applicationId, observations.id],
    }).onDelete("restrict"),
  ],
);

export const opportunityRankingPolicies = pgTable(
  "opportunity_ranking_policies",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    weights: jsonb("weights").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    createdBy: text("created_by").notNull(),
    requestId: uuid("request_id"),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.version] }),
    unique("opportunity_ranking_policies_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
  ],
);

export const opportunityRankingEvaluations = pgTable(
  "opportunity_ranking_evaluations",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull(),
    opportunityId: uuid("opportunity_id").notNull(),
    policyVersion: integer("policy_version").notNull(),
    dimensions: jsonb("dimensions").notNull(),
    weights: jsonb("weights").notNull(),
    score: doublePrecision("score").notNull(),
    observationIds: uuid("observation_ids").array().notNull(),
    evidenceIds: uuid("evidence_ids").array().notNull(),
    assessment: jsonb("assessment").notNull(),
    evaluatedAt: timestamp("evaluated_at", { withTimezone: true }).notNull(),
    evaluatedBy: text("evaluated_by").notNull(),
    requestId: uuid("request_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    unique("opportunity_ranking_evaluations_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    foreignKey({
      name: "opportunity_ranking_evaluation_opportunity_fk",
      columns: [table.applicationId, table.opportunityId],
      foreignColumns: [opportunities.applicationId, opportunities.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "opportunity_ranking_evaluation_policy_fk",
      columns: [table.applicationId, table.policyVersion],
      foreignColumns: [
        opportunityRankingPolicies.applicationId,
        opportunityRankingPolicies.version,
      ],
    }).onDelete("restrict"),
    index("opportunity_ranking_evaluations_latest_idx").on(
      table.applicationId,
      table.opportunityId,
      table.evaluatedAt,
      table.id,
    ),
  ],
);

export const opportunityDispositions = pgTable(
  "opportunity_dispositions",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull(),
    opportunityId: uuid("opportunity_id").notNull(),
    status: text("status").notNull(),
    reason: text("reason").notNull(),
    actorId: text("actor_id").notNull(),
    requestId: uuid("request_id").notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    unique("opportunity_dispositions_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    foreignKey({
      name: "opportunity_disposition_opportunity_fk",
      columns: [table.applicationId, table.opportunityId],
      foreignColumns: [opportunities.applicationId, opportunities.id],
    }).onDelete("cascade"),
    index("opportunity_dispositions_latest_idx").on(
      table.applicationId,
      table.opportunityId,
      table.decidedAt,
      table.id,
    ),
  ],
);

export const hypotheses = pgTable(
  "hypotheses",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    specification: jsonb("specification").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.applicationId, table.id] })],
);

export const hypothesisOpportunities = pgTable(
  "hypothesis_opportunities",
  {
    applicationId: uuid("application_id").notNull(),
    hypothesisId: uuid("hypothesis_id").notNull(),
    opportunityId: uuid("opportunity_id").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.applicationId, table.hypothesisId, table.opportunityId],
    }),
    foreignKey({
      name: "hypothesis_opportunities_hypothesis_fk",
      columns: [table.applicationId, table.hypothesisId],
      foreignColumns: [hypotheses.applicationId, hypotheses.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "hypothesis_opportunities_opportunity_fk",
      columns: [table.applicationId, table.opportunityId],
      foreignColumns: [opportunities.applicationId, opportunities.id],
    }).onDelete("restrict"),
  ],
);

export const experimentOutcomeEvidence = pgTable(
  "experiment_outcome_evidence",
  {
    applicationId: uuid("application_id").notNull(),
    experimentId: uuid("experiment_id").notNull(),
    evidenceId: uuid("evidence_id").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.applicationId, table.experimentId, table.evidenceId],
    }),
    foreignKey({
      name: "experiment_outcome_evidence_experiment_fk",
      columns: [table.applicationId, table.experimentId],
      foreignColumns: [experiments.applicationId, experiments.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "experiment_outcome_evidence_evidence_fk",
      columns: [table.applicationId, table.evidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("restrict"),
  ],
);

export const learningPromotions = pgTable(
  "learning_promotions",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    experimentId: uuid("experiment_id").notNull(),
    requestId: uuid("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    status: text("status").notNull(),
    memoryId: uuid("memory_id"),
    specification: jsonb("specification").$type<LearningPromotion>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    unique("learning_promotions_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    foreignKey({
      name: "learning_promotions_experiment_fk",
      columns: [table.applicationId, table.experimentId],
      foreignColumns: [experiments.applicationId, experiments.id],
    }).onDelete("restrict"),
    check(
      "learning_promotions_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "learning_promotions_status",
      sql`${table.status} IN ('pending', 'promoted', 'rejected', 'invalidation_pending', 'invalidated')`,
    ),
    uniqueIndex("learning_promotions_active_experiment_unique")
      .on(table.applicationId, table.experimentId)
      .where(
        sql`${table.status} IN ('pending', 'promoted', 'invalidation_pending')`,
      ),
    index("learning_promotions_application_created_idx").on(
      table.applicationId,
      table.createdAt,
      table.id,
    ),
  ],
);

export const memoryRecallEvents = pgTable(
  "memory_recall_events",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    runId: uuid("run_id"),
    requestId: uuid("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    querySha256: text("query_sha256").notNull(),
    intent: text("intent"),
    backend: text("backend").notNull(),
    candidateCount: integer("candidate_count").notNull(),
    returnedCount: integer("returned_count").notNull(),
    staleCandidateCount: integer("stale_candidate_count").notNull(),
    supersededCandidateCount: integer("superseded_candidate_count").notNull(),
    policyFilteredCandidateCount: integer(
      "policy_filtered_candidate_count",
    ).notNull(),
    returnedMemoryIds: uuid("returned_memory_ids").array().notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    unique("memory_recall_events_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    foreignKey({
      name: "memory_recall_events_run_fk",
      columns: [table.applicationId, table.runId],
      foreignColumns: [agentRuns.applicationId, agentRuns.id],
    }).onDelete("restrict"),
    check(
      "memory_recall_events_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "memory_recall_events_query_sha256",
      sql`${table.querySha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "memory_recall_events_backend",
      sql`${table.backend} IN ('postgres', 'mnemon', 'postgres_fallback')`,
    ),
    check(
      "memory_recall_events_counts",
      sql`${table.candidateCount} >= 0 AND ${table.returnedCount} >= 0 AND ${table.staleCandidateCount} >= 0 AND ${table.supersededCandidateCount} >= 0 AND ${table.policyFilteredCandidateCount} >= 0`,
    ),
    check(
      "memory_recall_events_returned_lte_candidates",
      sql`${table.returnedCount} <= ${table.candidateCount}`,
    ),
    check(
      "memory_recall_events_rejected_lte_candidates",
      sql`${table.staleCandidateCount} + ${table.supersededCandidateCount} + ${table.policyFilteredCandidateCount} <= ${table.candidateCount} - ${table.returnedCount}`,
    ),
    index("memory_recall_events_application_observed_idx").on(
      table.applicationId,
      table.observedAt,
      table.id,
    ),
  ],
);

export const memoryRecallAssessments = pgTable(
  "memory_recall_assessments",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull(),
    recallEventId: uuid("recall_event_id").notNull(),
    requestId: uuid("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    irrelevantMemoryIds: uuid("irrelevant_memory_ids").array().notNull(),
    contradictions: jsonb("contradictions")
      .$type<MemoryContradictionAssessment[]>()
      .notNull(),
    evaluatorId: text("evaluator_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    specification: jsonb("specification")
      .$type<MemoryRecallAssessment>()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "memory_recall_assessments_event_fk",
      columns: [table.applicationId, table.recallEventId],
      foreignColumns: [memoryRecallEvents.applicationId, memoryRecallEvents.id],
    }).onDelete("cascade"),
    unique("memory_recall_assessments_event_unique").on(
      table.applicationId,
      table.recallEventId,
    ),
    unique("memory_recall_assessments_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    check(
      "memory_recall_assessments_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "memory_recall_assessments_evaluator",
      sql`length(trim(${table.evaluatorId})) BETWEEN 1 AND 200`,
    ),
    index("memory_recall_assessments_application_created_idx").on(
      table.applicationId,
      table.createdAt,
      table.id,
    ),
  ],
);

export const experimentEvents = pgTable(
  "experiment_events",
  {
    sequence: bigint("sequence", {
      mode: "number",
    }).generatedAlwaysAsIdentity(),
    applicationId: uuid("application_id").notNull(),
    experimentId: uuid("experiment_id").notNull(),
    fromStatus: experimentStatus("from_status"),
    toStatus: experimentStatus("to_status").notNull(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id").notNull(),
    requestId: uuid("request_id").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    detail: jsonb("detail").notNull().default({}),
  },
  (table) => [
    primaryKey({ columns: [table.sequence] }),
    index("experiment_events_application_experiment_idx").on(
      table.applicationId,
      table.experimentId,
      table.sequence,
    ),
    uniqueIndex("experiment_events_application_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    foreignKey({
      name: "experiment_events_experiment_fk",
      columns: [table.applicationId, table.experimentId],
      foreignColumns: [experiments.applicationId, experiments.id],
    }).onDelete("cascade"),
  ],
);

export const assets = pgTable(
  "assets",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    experimentId: uuid("experiment_id").notNull(),
    status: assetStatus("status").notNull(),
    channel: text("channel").notNull(),
    format: text("format").notNull(),
    title: text("title").notNull(),
    content: text("content").notNull(),
    callToAction: text("call_to_action").notNull(),
    risk: riskLevel("risk").notNull(),
    contentSha256: text("content_sha256").notNull(),
    authorId: text("author_id").notNull().default("legacy-import"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "assets_experiment_fk",
      columns: [table.applicationId, table.experimentId],
      foreignColumns: [experiments.applicationId, experiments.id],
    }).onDelete("cascade"),
    check("assets_sha256", sql`${table.contentSha256} ~ '^[a-f0-9]{64}$'`),
  ],
);

export const contentReviewPolicies = pgTable(
  "content_review_policies",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    revisionSha256: text("revision_sha256").notNull(),
    policy: jsonb("policy").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.revisionSha256] }),
    check(
      "content_review_policies_sha256",
      sql`${table.revisionSha256} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const assetRevisions = pgTable(
  "asset_revisions",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    assetId: uuid("asset_id").notNull(),
    revision: integer("revision").notNull(),
    contentSha256: text("content_sha256").notNull(),
    snapshot: jsonb("snapshot").notNull(),
    authorId: text("author_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    check("asset_revisions_revision_positive", sql`${table.revision} > 0`),
    check(
      "asset_revisions_content_sha256",
      sql`${table.contentSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    foreignKey({
      name: "asset_revisions_asset_fk",
      columns: [table.applicationId, table.assetId],
      foreignColumns: [assets.applicationId, assets.id],
    }).onDelete("cascade"),
    uniqueIndex("asset_revisions_number_unique").on(
      table.applicationId,
      table.assetId,
      table.revision,
    ),
    uniqueIndex("asset_revisions_content_unique").on(
      table.applicationId,
      table.assetId,
      table.contentSha256,
    ),
    unique("asset_revisions_application_id_asset_unique").on(
      table.applicationId,
      table.id,
      table.assetId,
    ),
  ],
);

export const assetReviews = pgTable(
  "asset_reviews",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    requestId: uuid("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    assetId: uuid("asset_id").notNull(),
    assetRevisionId: uuid("asset_revision_id").notNull(),
    policyRevisionSha256: text("policy_revision_sha256").notNull(),
    locale: text("locale").notNull(),
    assetRisk: riskLevel("asset_risk").notNull(),
    verdict: text("verdict").notNull(),
    issues: jsonb("issues").notNull(),
    reviewKind: text("review_kind").notNull().default("deterministic"),
    runId: uuid("run_id"),
    responseId: text("response_id"),
    model: text("model"),
    roleRevision: text("role_revision"),
    critique: jsonb("critique"),
    reviewerId: text("reviewer_id").notNull(),
    previousReviewId: uuid("previous_review_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    check(
      "asset_reviews_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "asset_reviews_policy_sha256",
      sql`${table.policyRevisionSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "asset_reviews_verdict",
      sql`${table.verdict} IN ('passed', 'failed')`,
    ),
    check(
      "asset_reviews_kind",
      sql`${table.reviewKind} IN ('deterministic', 'model')`,
    ),
    check(
      "asset_reviews_provenance",
      sql`(${table.reviewKind} = 'deterministic' AND ${table.runId} IS NULL AND ${table.responseId} IS NULL AND ${table.model} IS NULL AND ${table.roleRevision} IS NULL AND ${table.critique} IS NULL) OR (${table.reviewKind} = 'model' AND ${table.runId} IS NOT NULL AND ${table.responseId} IS NOT NULL AND ${table.model} IS NOT NULL AND ${table.roleRevision} IS NOT NULL AND ${table.critique} IS NOT NULL)`,
    ),
    uniqueIndex("asset_reviews_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    foreignKey({
      name: "asset_reviews_asset_fk",
      columns: [table.applicationId, table.assetId],
      foreignColumns: [assets.applicationId, assets.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "asset_reviews_revision_fk",
      columns: [table.applicationId, table.assetRevisionId],
      foreignColumns: [assetRevisions.applicationId, assetRevisions.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "asset_reviews_policy_fk",
      columns: [table.applicationId, table.policyRevisionSha256],
      foreignColumns: [
        contentReviewPolicies.applicationId,
        contentReviewPolicies.revisionSha256,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "asset_reviews_previous_fk",
      columns: [table.applicationId, table.previousReviewId],
      foreignColumns: [table.applicationId, table.id],
    }).onDelete("restrict"),
    uniqueIndex("asset_reviews_run_unique")
      .on(table.applicationId, table.runId)
      .where(sql`${table.runId} IS NOT NULL`),
    index("asset_reviews_current_idx").on(
      table.applicationId,
      table.assetId,
      table.policyRevisionSha256,
      table.createdAt,
    ),
  ],
);

export const approvals = pgTable(
  "approvals",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    assetId: uuid("asset_id").notNull(),
    status: approvalStatus("status").notNull().default("pending"),
    requestedAt: timestamp("requested_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: text("resolved_by"),
    reason: text("reason"),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "approvals_asset_fk",
      columns: [table.applicationId, table.assetId],
      foreignColumns: [assets.applicationId, assets.id],
    }).onDelete("cascade"),
    index("approvals_asset_latest_idx").on(
      table.applicationId,
      table.assetId,
      table.requestedAt.desc(),
      table.id.desc(),
    ),
    index("approvals_pending_idx").on(
      table.applicationId,
      table.status,
      table.requestedAt,
    ),
    uniqueIndex("approvals_pending_asset_unique")
      .on(table.applicationId, table.assetId)
      .where(sql`${table.status} = 'pending'`),
  ],
);

export const publications = pgTable(
  "publications",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull().defaultRandom(),
    approvalId: uuid("approval_id").notNull(),
    assetId: uuid("asset_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    provider: text("provider").notNull(),
    providerPublicationId: text("provider_publication_id").notNull(),
    canonicalUrl: text("canonical_url").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "publications_approval_fk",
      columns: [table.applicationId, table.approvalId],
      foreignColumns: [approvals.applicationId, approvals.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "publications_asset_fk",
      columns: [table.applicationId, table.assetId],
      foreignColumns: [assets.applicationId, assets.id],
    }).onDelete("restrict"),
    unique("publications_idempotency_unique").on(
      table.applicationId,
      table.idempotencyKey,
    ),
    unique("publications_provider_unique").on(
      table.applicationId,
      table.provider,
      table.providerPublicationId,
    ),
  ],
);

export const externalActions = pgTable(
  "external_actions",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    runId: uuid("run_id"),
    approvalId: uuid("approval_id"),
    actionType: text("action_type").notNull(),
    riskClass: integer("risk_class").notNull().default(3),
    request: jsonb("request").notNull().default({}),
    idempotencyKey: text("idempotency_key").notNull(),
    requestSha256: text("request_sha256").notNull(),
    approvedRequestSha256: text("approved_request_sha256"),
    status: text("status").notNull(),
    response: jsonb("response"),
    lastErrorCode: text("last_error_code"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    traceId: uuid("trace_id").notNull(),
    causationId: uuid("causation_id"),
    correlationId: uuid("correlation_id"),
    provenance: jsonb("provenance").notNull().default([]),
    createdByKind: text("created_by_kind").notNull().default("agent"),
    createdById: text("created_by_id").notNull().default("lantern-worker"),
    providerReference: text("provider_reference"),
    executionAttemptCount: integer("execution_attempt_count")
      .notNull()
      .default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    executionLeaseId: uuid("execution_lease_id"),
    executionLeaseExpiresAt: timestamp("execution_lease_expires_at", {
      withTimezone: true,
    }),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    unique("external_actions_idempotency_unique").on(
      table.applicationId,
      table.actionType,
      table.idempotencyKey,
    ),
    check(
      "external_actions_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "external_actions_approval_digest_match",
      sql`${table.approvedRequestSha256} IS NULL OR ${table.approvedRequestSha256} = ${table.requestSha256}`,
    ),
    check(
      "external_actions_risk_class",
      sql`${table.riskClass} BETWEEN 0 AND 4`,
    ),
  ],
);

export const externalActionApprovals = pgTable(
  "external_action_approvals",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    externalActionId: uuid("external_action_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    status: approvalStatus("status").notNull().default("pending"),
    requestedAt: timestamp("requested_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: text("resolved_by"),
    reason: text("reason"),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "external_action_approvals_action_fk",
      columns: [table.applicationId, table.externalActionId],
      foreignColumns: [externalActions.applicationId, externalActions.id],
    }).onDelete("cascade"),
    unique("external_action_approvals_action_unique").on(
      table.applicationId,
      table.externalActionId,
    ),
    check(
      "external_action_approvals_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid("id").primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    parentRunId: uuid("parent_run_id"),
    role: text("role").notNull(),
    roleRevision: text("role_revision"),
    capability: text("capability").notNull(),
    status: agentRunStatus("status").notNull().default("queued"),
    input: jsonb("input").notNull(),
    output: jsonb("output"),
    error: jsonb("error"),
    idempotencyKey: text("idempotency_key").notNull(),
    queueJobId: uuid("queue_job_id"),
    traceId: uuid("trace_id").notNull(),
    causationId: uuid("causation_id"),
    correlationId: uuid("correlation_id"),
    requestedByKind: text("requested_by_kind").notNull(),
    requestedById: text("requested_by_id").notNull(),
    attemptCount: integer("attempt_count").notNull().default(0),
    cancelRequestedAt: timestamp("cancel_requested_at", {
      withTimezone: true,
    }),
    cancelledBy: text("cancelled_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "agent_runs_parent_fk",
      columns: [table.parentRunId],
      foreignColumns: [table.id],
    }).onDelete("set null"),
    unique("agent_runs_application_idempotency_unique").on(
      table.applicationId,
      table.capability,
      table.idempotencyKey,
    ),
    unique("agent_runs_application_id_unique").on(
      table.applicationId,
      table.id,
    ),
    unique("agent_runs_application_id_company_unique").on(
      table.applicationId,
      table.id,
      table.companyId,
    ),
    index("agent_runs_application_status_idx").on(
      table.applicationId,
      table.status,
      table.createdAt,
    ),
    index("agent_runs_parent_idx").on(table.applicationId, table.parentRunId),
  ],
);

export const eveRunBindings = pgTable(
  "eve_run_bindings",
  {
    applicationId: uuid("application_id").notNull(),
    runId: uuid("run_id").notNull(),
    agentId: text("agent_id").notNull(),
    agentRevision: text("agent_revision").notNull(),
    requestSha256: text("request_sha256").notNull(),
    sessionId: text("session_id"),
    turnId: text("turn_id"),
    status: text("status").notNull().default("creating"),
    modelClass: text("model_class").notNull(),
    toolGrants: jsonb("tool_grants").notNull().default([]),
    connectionGrants: jsonb("connection_grants").notNull().default([]),
    streamIndex: integer("stream_index").notNull().default(0),
    pendingInputRequests: jsonb("pending_input_requests").notNull().default([]),
    usageAccounting: jsonb("usage_accounting"),
    budgetAdmission: jsonb("budget_admission"),
    completedMessage: text("completed_message"),
    inputTokens: bigint("input_tokens", { mode: "number" })
      .notNull()
      .default(0),
    outputTokens: bigint("output_tokens", { mode: "number" })
      .notNull()
      .default(0),
    cacheReadTokens: bigint("cache_read_tokens", { mode: "number" })
      .notNull()
      .default(0),
    cacheWriteTokens: bigint("cache_write_tokens", { mode: "number" })
      .notNull()
      .default(0),
    costMicros: bigint("cost_micros", { mode: "number" }).notNull().default(0),
    output: jsonb("output"),
    error: jsonb("error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.runId] }),
    foreignKey({
      name: "eve_run_bindings_run_fk",
      columns: [table.applicationId, table.runId],
      foreignColumns: [agentRuns.applicationId, agentRuns.id],
    }).onDelete("cascade"),
    unique("eve_run_bindings_session_unique").on(table.sessionId),
    index("eve_run_bindings_recovery_idx").on(table.status, table.updatedAt),
    check(
      "eve_run_bindings_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "eve_run_bindings_status",
      sql`${table.status} IN ('creating', 'active', 'waiting', 'completed', 'failed', 'cancelled')`,
    ),
    check(
      "eve_run_bindings_model_class",
      sql`${table.modelClass} IN ('default', 'large')`,
    ),
    check(
      "eve_run_bindings_session_state",
      sql`(${table.status} = 'creating' AND ${table.sessionId} IS NULL) OR (${table.status} <> 'creating' AND ${table.sessionId} IS NOT NULL)`,
    ),
  ],
);

export const eveModelUsageObservations = pgTable(
  "eve_model_usage_observations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    runId: uuid("run_id").notNull(),
    sessionId: text("session_id"),
    turnId: text("turn_id"),
    streamIndex: integer("stream_index").notNull(),
    fact: jsonb("fact").notNull(),
    factSha256: text("fact_sha256").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("eve_model_usage_observations_stream_unique").on(
      table.applicationId,
      table.runId,
      table.streamIndex,
    ),
    foreignKey({
      name: "eve_model_usage_observations_binding_fk",
      columns: [table.applicationId, table.runId],
      foreignColumns: [eveRunBindings.applicationId, eveRunBindings.runId],
    }).onDelete("restrict"),
    foreignKey({
      name: "eve_model_usage_observations_run_company_fk",
      columns: [table.applicationId, table.runId, table.companyId],
      foreignColumns: [
        agentRuns.applicationId,
        agentRuns.id,
        agentRuns.companyId,
      ],
    }).onDelete("restrict"),
    check(
      "eve_model_usage_observations_stream_index",
      sql`${table.streamIndex} >= 0`,
    ),
    check(
      "eve_model_usage_observations_sha256",
      sql`${table.factSha256} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const appTweakCreditCalls = pgTable(
  "apptweak_credit_calls",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    runId: uuid("run_id").notNull(),
    companyId: uuid("company_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    accountIdentity: text("account_identity").notNull(),
    adapterRevision: text("adapter_revision").notNull(),
    requestSha256: text("request_sha256").notNull(),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    estimatedCredits: bigint("estimated_credits", { mode: "bigint" }).notNull(),
    reservedCredits: bigint("reserved_credits", { mode: "bigint" }).notNull(),
    limitAtAdmission: bigint("limit_at_admission", {
      mode: "bigint",
    }).notNull(),
    configurationVersion: integer("configuration_version").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    deadlineAt: timestamp("deadline_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.runId] }),
    foreignKey({
      name: "apptweak_credit_calls_company_application_fk",
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }),
    foreignKey({
      name: "apptweak_credit_calls_run_fk",
      columns: [table.applicationId, table.runId],
      foreignColumns: [agentRuns.applicationId, agentRuns.id],
    }),
    foreignKey({
      name: "apptweak_credit_calls_connection_fk",
      columns: [table.applicationId, table.connectionId],
      foreignColumns: [
        integrationConnections.applicationId,
        integrationConnections.id,
      ],
    }),
    index("apptweak_credit_call_period").on(
      table.applicationId,
      table.periodStart,
    ),
    check(
      "apptweak_credit_request_sha",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "apptweak_credit_reservation",
      sql`${table.estimatedCredits} > 0 AND ${table.reservedCredits} >= ${table.estimatedCredits} AND ${table.limitAtAdmission} >= ${table.reservedCredits}`,
    ),
    check(
      "apptweak_credit_configuration_version",
      sql`${table.configurationVersion} > 0`,
    ),
    check(
      "apptweak_credit_deadline",
      sql`${table.deadlineAt} > ${table.startedAt}`,
    ),
    check(
      "apptweak_credit_period",
      sql`${table.periodStart} = date_trunc('month', ${table.startedAt} AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
    ),
  ],
);
export const appTweakCreditOutcomes = pgTable(
  "apptweak_credit_outcomes",
  {
    applicationId: uuid("application_id").notNull(),
    runId: uuid("run_id").notNull(),
    outcomeSha256: text("outcome_sha256").notNull(),
    reportedCredits: bigint("reported_credits", { mode: "bigint" }),
    record: jsonb("record").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.runId] }),
    foreignKey({
      name: "apptweak_credit_outcomes_call_fk",
      columns: [table.applicationId, table.runId],
      foreignColumns: [
        appTweakCreditCalls.applicationId,
        appTweakCreditCalls.runId,
      ],
    }).onDelete("cascade"),
    check(
      "apptweak_credit_outcome_sha",
      sql`${table.outcomeSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check("apptweak_credit_reported", sql`${table.reportedCredits} >= 0`),
    check(
      "apptweak_credit_outcome_charge",
      sql`(${table.record}->>'creditsCharged')::bigint IS NOT DISTINCT FROM ${table.reportedCredits}`,
    ),
  ],
);
export const appTweakCreditSettlements = pgTable(
  "apptweak_credit_settlements",
  {
    applicationId: uuid("application_id").notNull(),
    runId: uuid("run_id").notNull(),
    sequence: bigint("sequence", {
      mode: "bigint",
    }).generatedAlwaysAsIdentity(),
    requestId: text("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    actualCredits: bigint("actual_credits", { mode: "bigint" }).notNull(),
    kind: text("kind").notNull(),
    outcomeSha256: text("outcome_sha256"),
    actorId: text("actor_id").notNull(),
    sourceReference: text("source_reference").notNull(),
    reason: text("reason").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.requestId] }),
    foreignKey({
      name: "apptweak_credit_settlements_call_fk",
      columns: [table.applicationId, table.runId],
      foreignColumns: [
        appTweakCreditCalls.applicationId,
        appTweakCreditCalls.runId,
      ],
    }).onDelete("cascade"),
    index("apptweak_credit_settlement_call").on(
      table.applicationId,
      table.runId,
      table.sequence.desc(),
    ),
    check(
      "apptweak_credit_settlement_request",
      sql`length(${table.requestId}) BETWEEN 1 AND 200 AND ${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "apptweak_credit_settlement_amount",
      sql`${table.actualCredits} >= 0`,
    ),
    check(
      "apptweak_credit_settlement_kind",
      sql`${table.kind} IN ('provider','operator')`,
    ),
    check(
      "apptweak_credit_settlement_outcome",
      sql`${table.outcomeSha256} IS NULL OR ${table.outcomeSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "apptweak_credit_settlement_actor",
      sql`length(${table.actorId}) BETWEEN 1 AND 200`,
    ),
    check(
      "apptweak_credit_settlement_reference",
      sql`length(${table.sourceReference}) BETWEEN 1 AND 500`,
    ),
    check(
      "apptweak_credit_settlement_reason",
      sql`length(${table.reason}) BETWEEN 1 AND 2000`,
    ),
  ],
);

export const billedToolCalls = pgTable(
  "billed_tool_calls",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull().defaultRandom(),
    runId: uuid("run_id").notNull(),
    sessionId: text("session_id").notNull(),
    callId: text("call_id").notNull(),
    toolId: text("tool_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    estimatedCostMicros: bigint("estimated_cost_micros", {
      mode: "bigint",
    }).notNull(),
    budgetReservationId: uuid("budget_reservation_id"),
    state: text("state").notNull().default("preparing"),
    outcomeSha256: text("outcome_sha256"),
    outcome: jsonb("outcome"),
    ambiguityReason: text("ambiguity_reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "billed_tool_calls_run_fk",
      columns: [table.applicationId, table.runId],
      foreignColumns: [agentRuns.applicationId, agentRuns.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "billed_tool_calls_connection_fk",
      columns: [table.applicationId, table.connectionId],
      foreignColumns: [
        integrationConnections.applicationId,
        integrationConnections.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "billed_tool_calls_budget_fk",
      columns: [table.applicationId, table.budgetReservationId],
      foreignColumns: [budgetReservations.applicationId, budgetReservations.id],
    }).onDelete("restrict"),
    unique("billed_tool_calls_invocation_unique").on(
      table.applicationId,
      table.sessionId,
      table.callId,
    ),
    index("billed_tool_calls_recovery_idx")
      .on(table.state, table.updatedAt)
      .where(
        sql`${table.state} IN ('preparing', 'authorized', 'executing', 'settling', 'ambiguous')`,
      ),
    index("billed_tool_calls_recovery_queue_idx")
      .on(table.applicationId, table.createdAt, table.id)
      .where(
        sql`${table.state} IN ('preparing', 'authorized', 'executing', 'settling', 'ambiguous')`,
      ),
    check(
      "billed_tool_calls_call_id",
      sql`${table.callId} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$' AND length(${table.callId}) <= 200`,
    ),
    check(
      "billed_tool_calls_tool_id",
      sql`${table.toolId} ~ '^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$' AND length(${table.toolId}) <= 200`,
    ),
    check(
      "billed_tool_calls_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "billed_tool_calls_outcome_sha256",
      sql`${table.outcomeSha256} IS NULL OR ${table.outcomeSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "billed_tool_calls_estimate_positive",
      sql`${table.estimatedCostMicros} > 0`,
    ),
    check(
      "billed_tool_calls_state",
      sql`${table.state} IN ('preparing', 'authorized', 'executing', 'settling', 'succeeded', 'failed', 'released', 'ambiguous')`,
    ),
    check(
      "billed_tool_calls_state_shape",
      sql`(
        (${table.state} = 'preparing' AND ${table.budgetReservationId} IS NULL AND ${table.outcomeSha256} IS NULL AND ${table.outcome} IS NULL AND ${table.ambiguityReason} IS NULL)
        OR (${table.state} IN ('authorized', 'executing') AND ${table.budgetReservationId} IS NOT NULL AND ${table.outcomeSha256} IS NULL AND ${table.outcome} IS NULL AND ${table.ambiguityReason} IS NULL)
        OR (${table.state} = 'ambiguous' AND ${table.budgetReservationId} IS NOT NULL AND ${table.outcomeSha256} IS NULL AND ${table.outcome} IS NULL AND ${table.ambiguityReason} IS NOT NULL)
        OR (${table.state} IN ('settling', 'succeeded', 'failed', 'released') AND ${table.budgetReservationId} IS NOT NULL AND ${table.outcomeSha256} IS NOT NULL AND ${table.outcome} IS NOT NULL AND ${table.ambiguityReason} IS NULL)
      )`,
    ),
  ],
);

/** Immutable identity of a cost; settlement remains in budgetReservations. */
export const budgetCallAttributions = pgTable(
  "budget_call_attributions",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    reservationId: uuid("reservation_id").notNull(),
    billedToolCallId: uuid("billed_tool_call_id").notNull(),
    capability: text("capability").notNull(),
    actionType: text("action_type").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.reservationId] }),
    unique("budget_call_attributions_call_unique").on(
      table.applicationId,
      table.billedToolCallId,
    ),
    foreignKey({
      columns: [table.applicationId, table.reservationId],
      foreignColumns: [budgetReservations.applicationId, budgetReservations.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.applicationId, table.billedToolCallId],
      foreignColumns: [billedToolCalls.applicationId, billedToolCalls.id],
    }).onDelete("cascade"),
    index("budget_call_attributions_tuple_idx").on(
      table.applicationId,
      table.capability,
      table.actionType,
    ),
    check(
      "budget_call_attributions_action_type_check",
      sql`${table.actionType} = 'billed_tool_call'`,
    ),
    check(
      "budget_call_attributions_capability_check",
      sql`length(${table.capability}) BETWEEN 1 AND 200 AND ${table.capability} ~ '^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$'`,
    ),
  ],
);

export const billedToolEvidenceReceipts = pgTable(
  "billed_tool_evidence_receipts",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    billedToolCallId: uuid("billed_tool_call_id").notNull(),
    reservationId: uuid("reservation_id").notNull(),
    inputSha256: text("input_sha256").notNull(),
    receiptSha256: text("receipt_sha256").notNull(),
    receipt: jsonb("receipt").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.billedToolCallId] }),
    index("billed_tool_evidence_receipts_reservation_idx").on(
      table.applicationId,
      table.reservationId,
    ),
    foreignKey({
      columns: [table.applicationId, table.billedToolCallId],
      foreignColumns: [billedToolCalls.applicationId, billedToolCalls.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.applicationId, table.reservationId],
      foreignColumns: [budgetReservations.applicationId, budgetReservations.id],
    }).onDelete("cascade"),
    check(
      "billed_tool_evidence_receipts_input_sha256_check",
      sql`${table.inputSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "billed_tool_evidence_receipts_receipt_sha256_check",
      sql`${table.receiptSha256} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);
export const billedToolEvidenceLinks = pgTable(
  "billed_tool_evidence_links",
  {
    applicationId: uuid("application_id").notNull(),
    billedToolCallId: uuid("billed_tool_call_id").notNull(),
    evidenceId: uuid("evidence_id").notNull(),
    observationId: uuid("observation_id").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.applicationId, table.billedToolCallId, table.evidenceId],
    }),
    index("billed_tool_evidence_links_observation_idx").on(
      table.applicationId,
      table.observationId,
      table.evidenceId,
    ),
    unique().on(
      table.applicationId,
      table.billedToolCallId,
      table.observationId,
    ),
    foreignKey({
      columns: [table.applicationId, table.billedToolCallId],
      foreignColumns: [
        billedToolEvidenceReceipts.applicationId,
        billedToolEvidenceReceipts.billedToolCallId,
      ],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.applicationId, table.observationId, table.evidenceId],
      foreignColumns: [
        observationEvidence.applicationId,
        observationEvidence.observationId,
        observationEvidence.evidenceId,
      ],
    }).onDelete("cascade"),
  ],
);

export const billedToolRecoveries = pgTable(
  "billed_tool_recoveries",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    requestId: uuid("request_id").notNull(),
    billedToolCallId: uuid("billed_tool_call_id").notNull(),
    reservationId: uuid("reservation_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    receipt: jsonb("receipt").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.requestId] }),
    index("billed_tool_recoveries_history_idx").on(
      table.applicationId,
      table.createdAt.desc(),
      table.requestId.desc(),
    ),
    unique().on(table.applicationId, table.billedToolCallId),
    foreignKey({
      columns: [table.applicationId, table.billedToolCallId],
      foreignColumns: [billedToolCalls.applicationId, billedToolCalls.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.applicationId, table.reservationId],
      foreignColumns: [budgetReservations.applicationId, budgetReservations.id],
    }).onDelete("cascade"),
    check(
      "billed_tool_recoveries_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const billedToolAdmissions = pgTable(
  "billed_tool_admissions",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    billedToolCallId: uuid("billed_tool_call_id").notNull(),
    reservationId: uuid("reservation_id"),
    requestSha256: text("request_sha256").notNull(),
    capability: text("capability").notNull(),
    policyRevisionId: uuid("policy_revision_id"),
    proposal: jsonb("proposal").notNull(),
    evaluation: jsonb("evaluation").notNull(),
    guards: jsonb("guards").notNull(),
    admitted: boolean("admitted").notNull(),
    evaluatedAt: timestamp("evaluated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      columns: [table.applicationId, table.billedToolCallId],
      foreignColumns: [billedToolCalls.applicationId, billedToolCalls.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.applicationId, table.reservationId],
      foreignColumns: [budgetReservations.applicationId, budgetReservations.id],
    }).onDelete("cascade"),
    // Policy revisions are SQL-only today; migration 0071 owns their scoped FK.
    index("billed_tool_admissions_call_idx").on(
      table.applicationId,
      table.billedToolCallId,
      table.evaluatedAt,
    ),
    check(
      "billed_tool_admissions_request_sha256_check",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "billed_tool_admissions_admitted_check",
      sql`${table.evaluation}->>'disposition' IS NOT NULL AND ${table.admitted} = (${table.evaluation}->>'disposition' = 'authorize_without_approval')`,
    ),
    check(
      "billed_tool_admissions_policy_revision_id_check",
      sql`(${table.evaluation}->>'policyRevisionId')::uuid IS NOT DISTINCT FROM ${table.policyRevisionId}`,
    ),
    check(
      "billed_tool_admissions_guards_check",
      sql`NOT ${table.admitted} OR (${table.reservationId} IS NOT NULL AND ${table.policyRevisionId} IS NOT NULL AND ${table.guards} = '{"supportedTool":true,"applicationActive":true,"runActive":true,"connectionAuthorized":true,"reservationHeld":true}'::jsonb)`,
    ),
  ],
);

export const budgetModelAttributions = pgTable(
  "budget_model_attributions",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    reservationId: uuid("reservation_id").notNull(),
    executor: text("executor").notNull(),
    model: text("model").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.reservationId] }),
    foreignKey({
      columns: [table.applicationId, table.reservationId],
      foreignColumns: [budgetReservations.applicationId, budgetReservations.id],
    }).onDelete("cascade"),
    check(
      "budget_model_attributions_executor_check",
      sql`${table.executor} = 'eve'`,
    ),
    check(
      "budget_model_attributions_model_check",
      sql`length(${table.model}) BETWEEN 1 AND 196`,
    ),
  ],
);

export const runSchedules = pgTable(
  "run_schedules",
  {
    id: uuid("id").primaryKey(),
    companyId: uuid("company_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    name: text("name").notNull(),
    cronExpression: text("cron_expression").notNull(),
    timezone: text("timezone").notNull(),
    jitterSeconds: integer("jitter_seconds").notNull().default(0),
    misfirePolicy: text("misfire_policy").notNull().default("latest"),
    misfireGraceSeconds: integer("misfire_grace_seconds")
      .notNull()
      .default(300),
    maxCatchUpRuns: integer("max_catch_up_runs").notNull().default(1),
    enabled: boolean("enabled").notNull().default(true),
    template: jsonb("template").notNull(),
    version: integer("version").notNull().default(1),
    nextScheduledAt: timestamp("next_scheduled_at", {
      withTimezone: true,
    }).notNull(),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull(),
    lastScheduledAt: timestamp("last_scheduled_at", { withTimezone: true }),
    lastRunId: uuid("last_run_id"),
    skippedOccurrences: bigint("skipped_occurrences", {
      mode: "bigint",
    })
      .notNull()
      .default(0n),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("run_schedules_application_unique").on(
      table.applicationId,
      table.id,
    ),
    unique("run_schedules_name_unique").on(table.applicationId, table.name),
    foreignKey({
      name: "run_schedules_application_fk",
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "run_schedules_last_run_fk",
      columns: [table.applicationId, table.lastRunId],
      foreignColumns: [agentRuns.applicationId, agentRuns.id],
    }).onDelete("restrict"),
    index("run_schedules_due_idx")
      .on(table.nextRunAt, table.applicationId)
      .where(sql`${table.enabled}`),
  ],
);

export const scheduleOccurrences = pgTable(
  "schedule_occurrences",
  {
    applicationId: uuid("application_id").notNull(),
    scheduleId: uuid("schedule_id").notNull(),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    state: text("state").notNull().default("pending"),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    attemptCount: integer("attempt_count").notNull().default(0),
    runId: uuid("run_id"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.applicationId, table.scheduleId, table.scheduledAt],
    }),
    foreignKey({
      name: "schedule_occurrences_schedule_fk",
      columns: [table.applicationId, table.scheduleId],
      foreignColumns: [runSchedules.applicationId, runSchedules.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "schedule_occurrences_run_fk",
      columns: [table.applicationId, table.runId],
      foreignColumns: [agentRuns.applicationId, agentRuns.id],
    }).onDelete("restrict"),
    uniqueIndex("schedule_occurrences_run_unique")
      .on(table.runId)
      .where(sql`${table.runId} IS NOT NULL`),
    index("schedule_occurrences_claim_idx")
      .on(table.state, table.leaseExpiresAt, table.dueAt)
      .where(sql`${table.state} IN ('pending', 'leasing')`),
  ],
);

export const openSoulTasks = pgTable(
  "opensoul_tasks",
  {
    companyId: uuid("company_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    openSoulTaskId: text("opensoul_task_id").notNull(),
    openSoulAgentId: text("opensoul_agent_id").notNull(),
    runId: uuid("run_id"),
    requestSha256: text("request_sha256").notNull(),
    command: jsonb("command").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.companyId, table.openSoulTaskId] }),
    unique("opensoul_tasks_run_unique").on(table.runId),
    foreignKey({
      name: "opensoul_tasks_application_fk",
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "opensoul_tasks_run_fk",
      columns: [table.applicationId, table.runId],
      foreignColumns: [agentRuns.applicationId, agentRuns.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "opensoul_tasks_agent_fk",
      columns: [table.applicationId, table.openSoulAgentId],
      foreignColumns: [
        openSoulAgentBindings.applicationId,
        openSoulAgentBindings.openSoulAgentId,
      ],
    }).onDelete("restrict"),
    index("opensoul_tasks_application_idx").on(
      table.applicationId,
      table.updatedAt,
    ),
  ],
);

export const agentLifecycleMaterializations = pgTable(
  "agent_lifecycle_materializations",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    runId: uuid("run_id").primaryKey(),
    resultSha256: text("result_sha256").notNull(),
    responseId: text("response_id").notNull(),
    model: text("model").notNull(),
    report: jsonb("report").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "agent_lifecycle_materializations_run_fk",
      columns: [table.applicationId, table.runId],
      foreignColumns: [agentRuns.applicationId, agentRuns.id],
    }).onDelete("cascade"),
    check(
      "agent_lifecycle_materializations_result_sha256",
      sql`${table.resultSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    index("agent_lifecycle_materializations_application_created_idx").on(
      table.applicationId,
      table.createdAt,
    ),
  ],
);

export const companyEvents = pgTable(
  "company_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "cascade",
    }),
    runId: uuid("run_id").references(() => agentRuns.id, {
      onDelete: "set null",
    }),
    eventType: text("event_type").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: uuid("aggregate_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    payload: jsonb("payload").notNull().default({}),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    publishAttemptCount: integer("publish_attempt_count").notNull().default(0),
    lastError: text("last_error"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lockedBy: text("locked_by"),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    deadLetteredAt: timestamp("dead_lettered_at", { withTimezone: true }),
  },
  (table) => [
    unique("company_events_idempotency_unique").on(
      table.companyId,
      table.eventType,
      table.idempotencyKey,
    ),
    index("company_events_pending_idx").on(table.occurredAt, table.id),
    index("company_events_application_idx").on(
      table.applicationId,
      table.occurredAt,
      table.id,
    ),
  ],
);

export const agentMessages = pgTable(
  "agent_messages",
  {
    id: uuid("id").primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    sender: text("sender").notNull(),
    recipient: text("recipient").notNull(),
    kind: agentMessageKind("kind").notNull(),
    capability: text("capability").notNull(),
    payload: jsonb("payload").notNull(),
    schemaRef: text("schema_ref").notNull(),
    schemaHash: text("schema_hash").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    sequence: bigint("sequence", { mode: "number" }).notNull(),
    deadline: timestamp("deadline", { withTimezone: true }),
    replyTo: uuid("reply_to"),
    traceId: uuid("trace_id").notNull(),
    causationId: uuid("causation_id"),
    correlationId: uuid("correlation_id"),
    createdByKind: text("created_by_kind").notNull(),
    createdById: text("created_by_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "agent_messages_reply_to_fk",
      columns: [table.replyTo],
      foreignColumns: [table.id],
    }).onDelete("set null"),
    unique("agent_messages_run_sequence_unique").on(
      table.runId,
      table.sequence,
    ),
    unique("agent_messages_idempotency_unique").on(
      table.runId,
      table.idempotencyKey,
    ),
    check(
      "agent_messages_schema_hash",
      sql`${table.schemaHash} ~ '^[a-f0-9]{64}$'`,
    ),
    index("agent_messages_run_created_idx").on(table.runId, table.createdAt),
  ],
);

export const evidenceRecords = pgTable(
  "evidence_records",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    source: text("source").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    content: jsonb("content").notNull(),
    contentSha256: text("content_sha256").notNull(),
    confidence: doublePrecision("confidence").notNull(),
    sensitivity: dataSensitivity("sensitivity").notNull(),
    artifactId: uuid("artifact_id"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    provenance: jsonb("provenance").notNull().default([]),
    traceId: uuid("trace_id").notNull(),
    causationId: uuid("causation_id"),
    correlationId: uuid("correlation_id"),
    createdByKind: text("created_by_kind").notNull(),
    createdById: text("created_by_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    unique("evidence_records_id_unique").on(table.id),
    check(
      "evidence_records_sha256",
      sql`${table.contentSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "evidence_records_confidence",
      sql`${table.confidence} BETWEEN 0 AND 1`,
    ),
    index("evidence_records_application_observed_idx").on(
      table.applicationId,
      table.observedAt,
      table.id,
    ),
  ],
);

export const localizedCreativeVariants = pgTable(
  "localized_creative_variants",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull(),
    sourceAssetId: uuid("source_asset_id").notNull(),
    sourceRevisionId: uuid("source_revision_id").notNull(),
    sourceContentSha256: text("source_content_sha256").notNull(),
    locale: text("locale").notNull(),
    mode: text("mode")
      .notNull()
      .$type<"translation" | "transcreation" | "market_claim">(),
    content: jsonb("content").notNull().$type<CreativeVariantContent>(),
    contentSha256: text("content_sha256").notNull(),
    payloadContentSha256: text("payload_content_sha256").notNull(),
    terminology: jsonb("terminology")
      .notNull()
      .$type<CreativeVariant["terminology"]>()
      .default([]),
    fallbackLocale: text("fallback_locale"),
    status: text("status")
      .notNull()
      .$type<"draft" | "reviewed" | "stale">()
      .default("draft"),
    reviewerId: text("reviewer_id"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "localized_creative_variants_source_fk",
      columns: [table.applicationId, table.sourceAssetId],
      foreignColumns: [assets.applicationId, assets.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "localized_creative_variants_source_revision_fk",
      columns: [
        table.applicationId,
        table.sourceRevisionId,
        table.sourceAssetId,
      ],
      foreignColumns: [
        assetRevisions.applicationId,
        assetRevisions.id,
        assetRevisions.assetId,
      ],
    }).onDelete("restrict"),
    unique("localized_creative_variants_locale_unique").on(
      table.applicationId,
      table.sourceAssetId,
      table.locale,
    ),
    check(
      "localized_creative_variants_mode",
      sql`${table.mode} IN ('translation', 'transcreation', 'market_claim')`,
    ),
    check(
      "localized_creative_variants_source_sha256",
      sql`${table.sourceContentSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "localized_creative_variants_content_sha256",
      sql`${table.contentSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "localized_creative_variants_payload_sha256",
      sql`${table.payloadContentSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "localized_creative_variants_fallback_distinct",
      sql`${table.fallbackLocale} IS NULL OR ${table.fallbackLocale} <> ${table.locale}`,
    ),
    check(
      "localized_creative_variants_review_state",
      sql`(${table.status} = 'reviewed' AND ${table.reviewerId} IS NOT NULL AND ${table.reviewedAt} IS NOT NULL) OR (${table.status} <> 'reviewed' AND ${table.reviewerId} IS NULL AND ${table.reviewedAt} IS NULL)`,
    ),
    index("localized_creative_variants_application_status_idx").on(
      table.applicationId,
      table.status,
      table.locale,
      table.updatedAt,
    ),
  ],
);

export const localizedCreativeVariantRevisions = pgTable(
  "localized_creative_variant_revisions",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    variantId: uuid("variant_id").notNull(),
    sourceRevisionId: uuid("source_revision_id").notNull(),
    sourceContentSha256: text("source_content_sha256").notNull(),
    contentSha256: text("content_sha256").notNull(),
    snapshot: jsonb("snapshot").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "localized_variant_revisions_variant_fk",
      columns: [table.applicationId, table.variantId],
      foreignColumns: [
        localizedCreativeVariants.applicationId,
        localizedCreativeVariants.id,
      ],
    }).onDelete("cascade"),
    unique("localized_variant_revisions_content_unique").on(
      table.applicationId,
      table.variantId,
      table.contentSha256,
    ),
  ],
);

export const localizedCreativeVariantEvidence = pgTable(
  "localized_creative_variant_evidence",
  {
    applicationId: uuid("application_id").notNull(),
    variantId: uuid("variant_id").notNull(),
    evidenceId: uuid("evidence_id").notNull(),
    purpose: text("purpose").notNull().$type<"market_claim">(),
  },
  (table) => [
    primaryKey({
      columns: [table.applicationId, table.variantId, table.evidenceId],
    }),
    foreignKey({
      name: "localized_variant_evidence_variant_fk",
      columns: [table.applicationId, table.variantId],
      foreignColumns: [
        localizedCreativeVariants.applicationId,
        localizedCreativeVariants.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "localized_variant_evidence_record_fk",
      columns: [table.applicationId, table.evidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("restrict"),
  ],
);

export const localizedCreativeVariantReviews = pgTable(
  "localized_creative_variant_reviews",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    variantId: uuid("variant_id").notNull(),
    sourceContentSha256: text("source_content_sha256").notNull(),
    contentSha256: text("content_sha256").notNull(),
    reviewerId: text("reviewer_id").notNull(),
    notes: text("notes"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "localized_variant_reviews_variant_fk",
      columns: [table.applicationId, table.variantId],
      foreignColumns: [
        localizedCreativeVariants.applicationId,
        localizedCreativeVariants.id,
      ],
    }).onDelete("cascade"),
  ],
);

export const payloadContentDrafts = pgTable(
  "payload_content_drafts",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull(),
    assetId: uuid("asset_id").notNull(),
    locale: text("locale").notNull(),
    documentKey: text("document_key").notNull(),
    providerDocumentId: text("provider_document_id").notNull(),
    remoteRevision: text("remote_revision").notNull(),
    status: text("status").notNull().$type<"draft" | "archived">(),
    content: jsonb("content").notNull().$type<PayloadDraftContent>(),
    contentSha256: text("content_sha256").notNull(),
    requestSha256: text("request_sha256").notNull(),
    lastIdempotencyKey: text("last_idempotency_key").notNull(),
    previewUrl: text("preview_url").notNull(),
    previewEvidenceId: uuid("preview_evidence_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "payload_content_drafts_asset_fk",
      columns: [table.applicationId, table.assetId],
      foreignColumns: [assets.applicationId, assets.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "payload_content_drafts_evidence_fk",
      columns: [table.applicationId, table.previewEvidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("restrict"),
    check(
      "payload_content_drafts_status",
      sql`${table.status} IN ('draft', 'archived')`,
    ),
    check(
      "payload_content_drafts_locale",
      sql`${table.locale} ~ '^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$'`,
    ),
    check(
      "payload_content_drafts_content_sha256",
      sql`${table.contentSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "payload_content_drafts_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    unique("payload_content_drafts_asset_locale_unique").on(
      table.applicationId,
      table.assetId,
      table.locale,
    ),
    unique("payload_content_drafts_document_key_unique").on(
      table.applicationId,
      table.documentKey,
    ),
    unique("payload_content_drafts_provider_document_unique").on(
      table.applicationId,
      table.providerDocumentId,
    ),
    index("payload_content_drafts_application_status_idx").on(
      table.applicationId,
      table.status,
      table.updatedAt,
      table.id,
    ),
  ],
);

export const payloadPublicationEvents = pgTable(
  "payload_publication_events",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull(),
    actionId: uuid("action_id").notNull(),
    draftId: uuid("draft_id").notNull(),
    operation: text("operation")
      .notNull()
      .$type<"publish" | "unpublish" | "restore">(),
    status: text("status").notNull().$type<"draft" | "published">(),
    providerDocumentId: text("provider_document_id").notNull(),
    remoteRevision: text("remote_revision").notNull(),
    canonicalUrl: text("canonical_url").notNull(),
    evidenceId: uuid("evidence_id").notNull(),
    variantId: uuid("variant_id"),
    compensatesActionId: uuid("compensates_action_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    unique("payload_publication_events_action_unique").on(
      table.applicationId,
      table.actionId,
    ),
    foreignKey({
      name: "payload_publication_events_action_fk",
      columns: [table.applicationId, table.actionId],
      foreignColumns: [externalActions.applicationId, externalActions.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "payload_publication_events_draft_fk",
      columns: [table.applicationId, table.draftId],
      foreignColumns: [
        payloadContentDrafts.applicationId,
        payloadContentDrafts.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "payload_publication_events_evidence_fk",
      columns: [table.applicationId, table.evidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "payload_publication_events_variant_fk",
      columns: [table.applicationId, table.variantId],
      foreignColumns: [
        localizedCreativeVariants.applicationId,
        localizedCreativeVariants.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "payload_publication_events_compensation_fk",
      columns: [table.applicationId, table.compensatesActionId],
      foreignColumns: [externalActions.applicationId, externalActions.id],
    }).onDelete("restrict"),
    check(
      "payload_publication_events_operation",
      sql`${table.operation} IN ('publish', 'unpublish', 'restore')`,
    ),
    check(
      "payload_publication_events_status",
      sql`${table.status} IN ('draft', 'published')`,
    ),
    index("payload_publication_events_application_time_idx").on(
      table.applicationId,
      table.occurredAt,
      table.id,
    ),
  ],
);

export const localizedCreativeVariantOutcomes = pgTable(
  "localized_creative_variant_outcomes",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull(),
    variantId: uuid("variant_id").notNull(),
    publicationId: uuid("publication_id").notNull(),
    experimentId: uuid("experiment_id").notNull(),
    metric: text("metric").notNull(),
    value: doublePrecision("value").notNull(),
    confidence: doublePrecision("confidence").notNull(),
    evidenceId: uuid("evidence_id").notNull(),
    measuredAt: timestamp("measured_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "localized_variant_outcomes_variant_fk",
      columns: [table.applicationId, table.variantId],
      foreignColumns: [
        localizedCreativeVariants.applicationId,
        localizedCreativeVariants.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "localized_variant_outcomes_publication_fk",
      columns: [table.applicationId, table.publicationId],
      foreignColumns: [
        payloadPublicationEvents.applicationId,
        payloadPublicationEvents.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "localized_variant_outcomes_experiment_fk",
      columns: [table.applicationId, table.experimentId],
      foreignColumns: [experiments.applicationId, experiments.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "localized_variant_outcomes_evidence_fk",
      columns: [table.applicationId, table.evidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("restrict"),
    check(
      "localized_variant_outcomes_confidence",
      sql`${table.confidence} BETWEEN 0 AND 1`,
    ),
    index("localized_creative_variant_outcomes_variant_idx").on(
      table.applicationId,
      table.variantId,
      table.measuredAt,
    ),
  ],
);

export const rawArtifacts = pgTable(
  "raw_artifacts",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    provider: text("provider").notNull(),
    stream: text("stream").notNull(),
    sourceId: text("source_id").notNull(),
    mediaType: text("media_type").notNull(),
    encoding: text("encoding").notNull(),
    content: text("content"),
    storageBackend: text("storage_backend"),
    storageKey: text("storage_key"),
    contentSha256: text("content_sha256").notNull(),
    byteSize: integer("byte_size").notNull(),
    collectedAt: timestamp("collected_at", { withTimezone: true }).notNull(),
    sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
    sensitivity: dataSensitivity("sensitivity").notNull(),
    provenance: jsonb("provenance").notNull().default([]),
    traceId: uuid("trace_id").notNull(),
    causationId: uuid("causation_id"),
    correlationId: uuid("correlation_id"),
    createdByKind: text("created_by_kind").notNull(),
    createdById: text("created_by_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "raw_artifacts_application_fk",
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }).onDelete("cascade"),
    uniqueIndex("raw_artifacts_source_content_unique").on(
      table.applicationId,
      table.provider,
      table.stream,
      table.sourceId,
      table.contentSha256,
    ),
    index("raw_artifacts_application_collected_idx").on(
      table.applicationId,
      table.collectedAt,
      table.id,
    ),
    check(
      "raw_artifacts_exactly_one_storage_location",
      sql`(${table.content} IS NOT NULL AND ${table.storageBackend} IS NULL AND ${table.storageKey} IS NULL)
          OR (${table.content} IS NULL AND ${table.storageBackend} = 's3' AND ${table.storageKey} IS NOT NULL)`,
    ),
    check(
      "raw_artifacts_byte_size_check",
      sql`${table.byteSize} BETWEEN 0 AND 1073741824`,
    ),
  ],
);

export const storeProceedsSnapshots = pgTable(
  "store_proceeds_snapshots",
  {
    applicationId: uuid("application_id").notNull(),
    companyId: uuid("company_id").notNull(),
    rawArtifactId: uuid("raw_artifact_id").notNull(),
    windowFrom: date("window_from").notNull(),
    windowTo: date("window_to").notNull(),
    manifest: jsonb("manifest").notNull().$type<StoreProceedsSnapshot>(),
    manifestSha256: text("manifest_sha256").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.rawArtifactId] }),
    foreignKey({
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }),
    foreignKey({
      columns: [table.applicationId, table.rawArtifactId],
      foreignColumns: [rawArtifacts.applicationId, rawArtifacts.id],
    }),
    index("store_proceeds_snapshots_window_idx").on(
      table.applicationId,
      table.windowFrom,
      table.windowTo,
    ),
    check(
      "store_proceeds_snapshots_window_check",
      sql`${table.windowTo} > ${table.windowFrom} AND ${table.windowTo} - ${table.windowFrom} <= 93`,
    ),
    check(
      "store_proceeds_snapshots_digest_check",
      sql`${table.manifestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "store_proceeds_snapshots_manifest_window_check",
      sql`${table.manifest}->>'from' = ${table.windowFrom}::text AND ${table.manifest}->>'to' = ${table.windowTo}::text`,
    ),
  ],
);

export const storeListingSnapshots = pgTable(
  "store_listing_snapshots",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    platform: text("platform")
      .notNull()
      .$type<"apple_app_store" | "google_play">(),
    externalAppId: text("external_app_id").notNull(),
    version: integer("version").notNull(),
    sourceRevision: text("source_revision").notNull(),
    revisionSha256: text("revision_sha256").notNull(),
    content: jsonb("content").notNull().$type<StoreListingContent>(),
    sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
    collectedAt: timestamp("collected_at", { withTimezone: true }).notNull(),
    requestSha256: text("request_sha256").notNull(),
    requestId: text("request_id").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    unique("store_listing_snapshots_version_unique").on(
      table.applicationId,
      table.platform,
      table.externalAppId,
      table.version,
    ),
    unique("store_listing_snapshots_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    index("store_listing_snapshots_latest_idx").on(
      table.applicationId,
      table.platform,
      table.externalAppId,
      table.version,
    ),
  ],
);

export const storeListingSnapshotEvidence = pgTable(
  "store_listing_snapshot_evidence",
  {
    applicationId: uuid("application_id").notNull(),
    snapshotId: uuid("snapshot_id").notNull(),
    evidenceId: uuid("evidence_id").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.applicationId, table.snapshotId, table.evidenceId],
    }),
    foreignKey({
      name: "store_listing_snapshot_evidence_snapshot_fk",
      columns: [table.applicationId, table.snapshotId],
      foreignColumns: [
        storeListingSnapshots.applicationId,
        storeListingSnapshots.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "store_listing_snapshot_evidence_record_fk",
      columns: [table.applicationId, table.evidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("restrict"),
  ],
);

export const storeListingProposals = pgTable(
  "store_listing_proposals",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    platform: text("platform")
      .notNull()
      .$type<"apple_app_store" | "google_play">(),
    externalAppId: text("external_app_id").notNull(),
    baseSnapshotId: uuid("base_snapshot_id").notNull(),
    baseRevisionSha256: text("base_revision_sha256").notNull(),
    targetContent: jsonb("target_content")
      .notNull()
      .$type<StoreListingContent>(),
    targetContentSha256: text("target_content_sha256").notNull(),
    diff: jsonb("diff").notNull().$type<JsonDiffEntry[]>(),
    requestSha256: text("request_sha256").notNull(),
    requestId: text("request_id").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "store_listing_proposals_base_snapshot_fk",
      columns: [table.applicationId, table.baseSnapshotId],
      foreignColumns: [
        storeListingSnapshots.applicationId,
        storeListingSnapshots.id,
      ],
    }).onDelete("restrict"),
    unique("store_listing_proposals_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    index("store_listing_proposals_created_idx").on(
      table.applicationId,
      table.createdAt,
      table.id,
    ),
  ],
);

export const storeListingProposalEvidence = pgTable(
  "store_listing_proposal_evidence",
  {
    applicationId: uuid("application_id").notNull(),
    proposalId: uuid("proposal_id").notNull(),
    evidenceId: uuid("evidence_id").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.applicationId, table.proposalId, table.evidenceId],
    }),
    foreignKey({
      name: "store_listing_proposal_evidence_proposal_fk",
      columns: [table.applicationId, table.proposalId],
      foreignColumns: [
        storeListingProposals.applicationId,
        storeListingProposals.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "store_listing_proposal_evidence_record_fk",
      columns: [table.applicationId, table.evidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("restrict"),
  ],
);

export const storeListingProposalOpportunities = pgTable(
  "store_listing_proposal_opportunities",
  {
    applicationId: uuid("application_id").notNull(),
    proposalId: uuid("proposal_id").notNull(),
    opportunityId: uuid("opportunity_id").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.applicationId, table.proposalId, table.opportunityId],
    }),
    foreignKey({
      name: "store_listing_proposal_opportunities_proposal_fk",
      columns: [table.applicationId, table.proposalId],
      foreignColumns: [
        storeListingProposals.applicationId,
        storeListingProposals.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "store_listing_proposal_opportunities_opportunity_fk",
      columns: [table.applicationId, table.opportunityId],
      foreignColumns: [opportunities.applicationId, opportunities.id],
    }).onDelete("restrict"),
  ],
);

export const metricSeries = pgTable(
  "metric_series",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    provider: text("provider").notNull(),
    stream: text("stream").notNull(),
    metric: text("metric").notNull(),
    unit: text("unit").notNull(),
    dimensions: jsonb("dimensions").notNull(),
    definitionSha256: text("definition_sha256").notNull(),
    provenance: jsonb("provenance").notNull().default([]),
    traceId: uuid("trace_id").notNull(),
    causationId: uuid("causation_id"),
    correlationId: uuid("correlation_id"),
    createdByKind: text("created_by_kind").notNull(),
    createdById: text("created_by_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "metric_series_application_fk",
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }).onDelete("cascade"),
    uniqueIndex("metric_series_definition_unique").on(
      table.applicationId,
      table.definitionSha256,
    ),
    index("metric_series_application_metric_idx").on(
      table.applicationId,
      table.metric,
      table.id,
    ),
  ],
);

export const metricObservations = pgTable(
  "metric_observations",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    seriesId: uuid("series_id").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    windowEnd: timestamp("window_end", { withTimezone: true }).notNull(),
    value: numeric("value").notNull(),
    identityCoverage: doublePrecision("identity_coverage").notNull(),
    attributionConfidence: doublePrecision("attribution_confidence").notNull(),
    rawArtifactId: uuid("raw_artifact_id").notNull(),
    normalizationRevision: text("normalization_revision").notNull(),
    normalizedAt: timestamp("normalized_at", { withTimezone: true }).notNull(),
    freshUntil: timestamp("fresh_until", { withTimezone: true }).notNull(),
    provenance: jsonb("provenance").notNull().default([]),
    traceId: uuid("trace_id").notNull(),
    causationId: uuid("causation_id"),
    correlationId: uuid("correlation_id"),
    createdByKind: text("created_by_kind").notNull(),
    createdById: text("created_by_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "metric_observations_application_fk",
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "metric_observations_series_fk",
      columns: [table.applicationId, table.seriesId],
      foreignColumns: [metricSeries.applicationId, metricSeries.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "metric_observations_artifact_fk",
      columns: [table.applicationId, table.rawArtifactId],
      foreignColumns: [rawArtifacts.applicationId, rawArtifacts.id],
    }).onDelete("restrict"),
    uniqueIndex("metric_observations_normalization_unique").on(
      table.applicationId,
      table.seriesId,
      table.windowStart,
      table.windowEnd,
      table.rawArtifactId,
      table.normalizationRevision,
    ),
    index("metric_observations_series_window_idx").on(
      table.applicationId,
      table.seriesId,
      table.windowEnd,
      table.id,
    ),
  ],
);

export const collectionCursors = pgTable(
  "collection_cursors",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    provider: text("provider").notNull(),
    stream: text("stream").notNull(),
    cursor: jsonb("cursor").notNull(),
    cursorSha256: text("cursor_sha256").notNull(),
    watermarkAt: timestamp("watermark_at", { withTimezone: true }),
    lastAttemptAt: timestamp("last_attempt_at", {
      withTimezone: true,
    }).notNull(),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    freshUntil: timestamp("fresh_until", { withTimezone: true }),
    status: text("status").notNull(),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    provenance: jsonb("provenance").notNull().default([]),
    traceId: uuid("trace_id").notNull(),
    causationId: uuid("causation_id"),
    correlationId: uuid("correlation_id"),
    createdByKind: text("created_by_kind").notNull(),
    createdById: text("created_by_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    version: integer("version").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "collection_cursors_application_fk",
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }).onDelete("cascade"),
    uniqueIndex("collection_cursors_stream_unique").on(
      table.applicationId,
      table.provider,
      table.stream,
    ),
    index("collection_cursors_freshness_idx").on(
      table.applicationId,
      table.freshUntil,
      table.provider,
      table.stream,
    ),
  ],
);

export const customerVoiceItems = pgTable(
  "customer_voice_items",
  {
    applicationId: uuid("application_id").notNull(),
    companyId: uuid("company_id").notNull(),
    provider: text("provider").notNull(),
    stream: text("stream").notNull(),
    connectionId: uuid("connection_id"),
    externalKeySha256: text("external_key_sha256").notNull(),
    currentEvidenceId: uuid("current_evidence_id").notNull(),
    lifecycle: text("lifecycle")
      .$type<"active" | "redacted" | "deleted">()
      .notNull(),
    sourceUpdatedAt: timestamp("source_updated_at", {
      withTimezone: true,
    }).notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.applicationId,
        table.provider,
        table.stream,
        table.externalKeySha256,
      ],
    }),
    foreignKey({
      name: "customer_voice_items_application_fk",
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "customer_voice_items_connection_fk",
      columns: [table.applicationId, table.connectionId],
      foreignColumns: [
        integrationConnections.applicationId,
        integrationConnections.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "customer_voice_items_evidence_fk",
      columns: [table.applicationId, table.currentEvidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("restrict"),
    check(
      "customer_voice_items_sha256",
      sql`${table.externalKeySha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "customer_voice_items_lifecycle",
      sql`${table.lifecycle} IN ('active', 'redacted', 'deleted')`,
    ),
    check(
      "customer_voice_items_connection_origin",
      sql`${table.connectionId} IS NOT NULL OR ${table.provider} = 'lantern-product-feedback'`,
    ),
    index("customer_voice_items_current_idx").on(
      table.applicationId,
      table.lifecycle,
      table.sourceUpdatedAt,
    ),
  ],
);

export const integrationConnectionEndpoints = pgTable(
  "integration_connection_endpoints",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    provider: text("provider").notNull(),
    endpointKind: text("endpoint_kind").$type<"support_inbox">().notNull(),
    externalAccountId: text("external_account_id").notNull(),
    externalEndpointId: text("external_endpoint_id").notNull(),
    authenticationScheme: text("authentication_scheme").notNull(),
    authenticationSecretRef: text("authentication_secret_ref").notNull(),
    revision: integer("revision").notNull().default(1),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: text("created_by").notNull(),
  },
  (table) => [
    foreignKey({
      name: "integration_connection_endpoints_application_fk",
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "integration_connection_endpoints_connection_fk",
      columns: [table.applicationId, table.connectionId],
      foreignColumns: [
        integrationConnections.applicationId,
        integrationConnections.id,
      ],
    }).onDelete("restrict"),
    unique("integration_connection_endpoints_application_unique").on(
      table.applicationId,
      table.id,
    ),
    index("integration_connection_endpoints_connection_idx").on(
      table.applicationId,
      table.connectionId,
      table.provider,
    ),
  ],
);

export const supportEventReceipts = pgTable(
  "support_event_receipts",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull(),
    companyId: uuid("company_id").notNull(),
    endpointId: uuid("endpoint_id").notNull(),
    endpointRevision: integer("endpoint_revision").notNull(),
    connectionId: uuid("connection_id").notNull(),
    provider: text("provider").notNull(),
    externalAccountId: text("external_account_id").notNull(),
    externalEndpointId: text("external_endpoint_id").notNull(),
    providerDeliveryId: text("provider_delivery_id"),
    replayFingerprintSha256: text("replay_fingerprint_sha256").notNull(),
    providerEventType: text("provider_event_type").notNull(),
    normalizedKind: text("normalized_kind")
      .$type<
        | "conversation_created"
        | "conversation_status_changed"
        | "conversation_updated"
        | "message_created"
        | "message_updated"
        | "unsupported"
      >()
      .notNull(),
    providerConversationId: text("provider_conversation_id"),
    providerMessageId: text("provider_message_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    providerUpdatedAt: timestamp("provider_updated_at", {
      withTimezone: true,
    }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    rawBodySha256: text("raw_body_sha256").notNull(),
    normalizedContentSha256: text("normalized_content_sha256"),
    lifecycle: text("lifecycle")
      .$type<"recorded" | "ignored" | "quarantined" | "failed">()
      .notNull(),
    contentState: text("content_state")
      .$type<"redacted" | "withheld" | "content_free" | "not_applicable">()
      .notNull(),
    evidenceId: uuid("evidence_id"),
    reasonCode: text("reason_code"),
    retentionDeadline: timestamp("retention_deadline", {
      withTimezone: true,
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "support_event_receipts_application_fk",
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "support_event_receipts_endpoint_fk",
      columns: [table.applicationId, table.endpointId],
      foreignColumns: [
        integrationConnectionEndpoints.applicationId,
        integrationConnectionEndpoints.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "support_event_receipts_connection_fk",
      columns: [table.applicationId, table.connectionId],
      foreignColumns: [
        integrationConnections.applicationId,
        integrationConnections.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "support_event_receipts_evidence_fk",
      columns: [table.applicationId, table.evidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("restrict"),
    unique("support_event_receipts_replay_unique").on(
      table.applicationId,
      table.provider,
      table.replayFingerprintSha256,
    ),
    index("support_event_receipts_endpoint_idx").on(
      table.applicationId,
      table.endpointId,
      table.receivedAt,
      table.id,
    ),
    index("support_event_receipts_lifecycle_idx").on(
      table.applicationId,
      table.lifecycle,
      table.receivedAt,
    ),
  ],
);

export const supportInvestigationReceipts = pgTable(
  "support_investigation_receipts",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull(),
    companyId: uuid("company_id").notNull(),
    endpointId: uuid("endpoint_id").notNull(),
    endpointRevision: integer("endpoint_revision").notNull(),
    connectionId: uuid("connection_id").notNull(),
    provider: text("provider").notNull(),
    investigationKind: text("investigation_kind")
      .$type<"conversation" | "message">()
      .notNull(),
    // Nullable: redacted to a non-sensitive tombstone once the receipt
    // expires (see purgeExpiredReceipts), though always populated on insert.
    providerConversationId: text("provider_conversation_id"),
    providerMessageId: text("provider_message_id"),
    requestedBy: text("requested_by"),
    traceId: text("trace_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    providerUpdatedAt: timestamp("provider_updated_at", { withTimezone: true }),
    contentState: text("content_state")
      .$type<"redacted" | "withheld" | "content_free" | "not_applicable">()
      .notNull(),
    isCorrection: boolean("is_correction").notNull().default(false),
    evidenceId: uuid("evidence_id"),
    reasonCode: text("reason_code"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    retentionDeadline: timestamp("retention_deadline", {
      withTimezone: true,
    }).notNull(),
    expiredAt: timestamp("expired_at", { withTimezone: true }),
    // Cleared with the rest of the sensitive receipt linkage at expiry so a
    // completed logical read can be retried only while its evidence remains
    // eligible for canonical hydration.
    idempotencyKey: text("idempotency_key"),
    requestSha256: text("request_sha256"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "support_investigation_receipts_application_fk",
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "support_investigation_receipts_endpoint_fk",
      columns: [table.applicationId, table.endpointId],
      foreignColumns: [
        integrationConnectionEndpoints.applicationId,
        integrationConnectionEndpoints.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "support_investigation_receipts_connection_fk",
      columns: [table.applicationId, table.connectionId],
      foreignColumns: [
        integrationConnections.applicationId,
        integrationConnections.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "support_investigation_receipts_evidence_fk",
      columns: [table.applicationId, table.evidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("restrict"),
    index("support_investigation_receipts_endpoint_idx").on(
      table.applicationId,
      table.endpointId,
      table.requestedAt,
      table.id,
    ),
    unique("support_investigation_receipts_idempotency_unique").on(
      table.applicationId,
      table.endpointId,
      table.investigationKind,
      table.idempotencyKey,
    ),
    check(
      "support_investigation_receipts_idempotency_key_check",
      sql`${table.idempotencyKey} IS NULL OR ${table.idempotencyKey} ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{15,199}$'`,
    ),
    check(
      "support_investigation_receipts_request_sha256_check",
      sql`${table.requestSha256} IS NULL OR ${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "support_investigation_receipts_idempotency_pair_check",
      sql`(${table.idempotencyKey} IS NULL) = (${table.requestSha256} IS NULL)`,
    ),
  ],
);

export const supportInvestigationMessageState = pgTable(
  "support_investigation_message_state",
  {
    applicationId: uuid("application_id").notNull(),
    provider: text("provider").notNull(),
    externalAccountId: text("external_account_id").notNull(),
    providerConversationId: text("provider_conversation_id").notNull(),
    providerMessageId: text("provider_message_id").notNull(),
    endpointId: uuid("endpoint_id").notNull(),
    providerUpdatedAt: timestamp("provider_updated_at", {
      withTimezone: true,
    }).notNull(),
    contentSha256: text("content_sha256").notNull(),
    evidenceId: uuid("evidence_id").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.applicationId,
        table.provider,
        table.externalAccountId,
        table.providerMessageId,
      ],
    }),
    foreignKey({
      name: "support_investigation_message_state_endpoint_fk",
      columns: [table.applicationId, table.endpointId],
      foreignColumns: [
        integrationConnectionEndpoints.applicationId,
        integrationConnectionEndpoints.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "support_investigation_message_state_evidence_fk",
      columns: [table.applicationId, table.evidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("restrict"),
  ],
);

export const productFeedbackSubmissions = pgTable(
  "product_feedback_submissions",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull(),
    requestId: uuid("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    provider: text("provider").notNull().default("lantern-product-feedback"),
    stream: text("stream")
      .notNull()
      .default("customer_voice.feedback.operator"),
    externalKeySha256: text("external_key_sha256").notNull(),
    category: text("category").$type<ProductFeedbackCategory>().notNull(),
    platform: text("platform").$type<"ios" | "android" | "web" | "other">(),
    locale: text("locale"),
    appVersion: text("app_version"),
    status: text("status")
      .$type<ProductFeedbackStatus>()
      .notNull()
      .default("new"),
    priority: text("priority")
      .$type<ProductFeedbackPriority>()
      .notNull()
      .default("normal"),
    version: integer("version").notNull().default(1),
    triageReason: text("triage_reason"),
    submittedBy: text("submitted_by").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "product_feedback_application_fk",
      columns: [table.applicationId],
      foreignColumns: [applications.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "product_feedback_voice_fk",
      columns: [
        table.applicationId,
        table.provider,
        table.stream,
        table.externalKeySha256,
      ],
      foreignColumns: [
        customerVoiceItems.applicationId,
        customerVoiceItems.provider,
        customerVoiceItems.stream,
        customerVoiceItems.externalKeySha256,
      ],
    }).onDelete("restrict"),
    unique("product_feedback_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    check(
      "product_feedback_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "product_feedback_external_sha256",
      sql`${table.externalKeySha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "product_feedback_provider",
      sql`${table.provider} = 'lantern-product-feedback'`,
    ),
    check(
      "product_feedback_stream",
      sql`${table.stream} = 'customer_voice.feedback.operator'`,
    ),
    check("product_feedback_version", sql`${table.version} > 0`),
    index("product_feedback_queue_idx").on(
      table.applicationId,
      table.status,
      table.priority,
      table.updatedAt,
      table.id,
    ),
  ],
);

export const productFeedbackEvents = pgTable(
  "product_feedback_events",
  {
    applicationId: uuid("application_id").notNull(),
    feedbackId: uuid("feedback_id").notNull(),
    sequence: integer("sequence").notNull(),
    requestId: uuid("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    kind: text("kind").$type<"submitted" | "triaged">().notNull(),
    status: text("status").$type<ProductFeedbackStatus>().notNull(),
    priority: text("priority").$type<ProductFeedbackPriority>().notNull(),
    reason: text("reason"),
    actorId: text("actor_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.applicationId, table.feedbackId, table.sequence],
    }),
    foreignKey({
      name: "product_feedback_events_feedback_fk",
      columns: [table.applicationId, table.feedbackId],
      foreignColumns: [
        productFeedbackSubmissions.applicationId,
        productFeedbackSubmissions.id,
      ],
    }).onDelete("cascade"),
    unique("product_feedback_events_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    check("product_feedback_events_sequence", sql`${table.sequence} > 0`),
    check(
      "product_feedback_events_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const customerVoicePrivacyRequests = pgTable(
  "customer_voice_privacy_requests",
  {
    requestId: uuid("request_id").primaryKey(),
    companyId: uuid("company_id").notNull(),
    applicationId: uuid("application_id").notNull(),
    provider: text("provider").notNull(),
    stream: text("stream").notNull(),
    externalKeySha256: text("external_key_sha256").notNull(),
    targetEvidenceId: uuid("target_evidence_id").notNull(),
    tombstoneEvidenceId: uuid("tombstone_evidence_id").notNull(),
    action: text("action").$type<"redact" | "delete">().notNull(),
    reason: text("reason").notNull(),
    requestedBy: text("requested_by").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    invalidatedMemoryCount: integer("invalidated_memory_count")
      .notNull()
      .default(0),
  },
  (table) => [
    foreignKey({
      name: "customer_voice_privacy_requests_application_fk",
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "customer_voice_privacy_requests_target_evidence_fk",
      columns: [table.applicationId, table.targetEvidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "customer_voice_privacy_requests_tombstone_evidence_fk",
      columns: [table.applicationId, table.tombstoneEvidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("restrict"),
    uniqueIndex("customer_voice_privacy_requests_target_action_unique").on(
      table.applicationId,
      table.targetEvidenceId,
      table.action,
    ),
    check(
      "customer_voice_privacy_requests_sha256",
      sql`${table.externalKeySha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "customer_voice_privacy_requests_action",
      sql`${table.action} IN ('redact', 'delete')`,
    ),
    check(
      "customer_voice_privacy_requests_reason",
      sql`length(trim(${table.reason})) BETWEEN 1 AND 2000`,
    ),
    check(
      "customer_voice_privacy_requests_memory_count",
      sql`${table.invalidatedMemoryCount} >= 0`,
    ),
    index("customer_voice_privacy_requests_item_idx").on(
      table.applicationId,
      table.provider,
      table.stream,
      table.externalKeySha256,
      table.requestedAt,
    ),
  ],
);

export const memoryRecords = pgTable(
  "memory_records",
  {
    id: uuid("id").primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "cascade",
    }),
    memoryClass: memoryClass("memory_class").notNull(),
    scope: memoryScope("scope").notNull(),
    scopeId: text("scope_id"),
    sensitivity: dataSensitivity("sensitivity").notNull(),
    content: text("content").notNull(),
    confidence: doublePrecision("confidence").notNull(),
    validFrom: timestamp("valid_from", { withTimezone: true }).notNull(),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    evidenceIds: uuid("evidence_ids").array().notNull().default([]),
    provenance: jsonb("provenance").notNull().default([]),
    supersedesId: uuid("supersedes_id"),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    invalidationReason: text("invalidation_reason"),
    traceId: uuid("trace_id").notNull(),
    causationId: uuid("causation_id"),
    correlationId: uuid("correlation_id"),
    createdByKind: text("created_by_kind").notNull(),
    createdById: text("created_by_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "memory_records_supersedes_fk",
      columns: [table.supersedesId],
      foreignColumns: [table.id],
    }).onDelete("restrict"),
    check(
      "memory_records_confidence",
      sql`${table.confidence} BETWEEN 0 AND 1`,
    ),
    check(
      "memory_records_scope_application",
      sql`(${table.scope} = 'company' AND ${table.applicationId} IS NULL) OR (${table.scope} <> 'company' AND ${table.applicationId} IS NOT NULL)`,
    ),
    uniqueIndex("memory_records_one_superseder")
      .on(table.supersedesId)
      .where(sql`${table.supersedesId} IS NOT NULL`),
    index("memory_records_recall_idx").on(
      table.companyId,
      table.applicationId,
      table.scope,
      table.scopeId,
      table.memoryClass,
      table.validFrom,
    ),
  ],
);

export const memoryEvidence = pgTable(
  "memory_evidence",
  {
    memoryId: uuid("memory_id")
      .notNull()
      .references(() => memoryRecords.id, { onDelete: "cascade" }),
    evidenceId: uuid("evidence_id")
      .notNull()
      .references(() => evidenceRecords.id, { onDelete: "restrict" }),
  },
  (table) => [primaryKey({ columns: [table.memoryId, table.evidenceId] })],
);

export const memoryOutbox = pgTable(
  "memory_outbox",
  {
    id: bigint("id", { mode: "number" }).generatedAlwaysAsIdentity(),
    memoryId: uuid("memory_id").references(() => memoryRecords.id, {
      onDelete: "cascade",
    }),
    operation: text("operation").notNull(),
    payload: jsonb("payload").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    attemptCount: integer("attempt_count").notNull().default(0),
    lastError: text("last_error"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lockedBy: text("locked_by"),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    deadLetteredAt: timestamp("dead_lettered_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.id] }),
    index("memory_outbox_pending_idx").on(table.createdAt, table.id),
  ],
);

export const operationalAlerts = pgTable(
  "operational_alerts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fingerprint: text("fingerprint").notNull().unique(),
    kind: text("kind").notNull(),
    severity: text("severity")
      .$type<"warning" | "error" | "critical">()
      .notNull(),
    status: text("status")
      .$type<"open" | "resolved">()
      .notNull()
      .default("open"),
    message: text("message").notNull(),
    companyId: uuid("company_id").references(() => companies.id, {
      onDelete: "set null",
    }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    runId: uuid("run_id").references(() => agentRuns.id, {
      onDelete: "set null",
    }),
    details: jsonb("details").notNull().default({}),
    occurrenceCount: integer("occurrence_count").notNull().default(1),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (table) => [
    index("operational_alerts_open_idx").on(table.severity, table.lastSeenAt),
    index("operational_alerts_application_idx").on(
      table.applicationId,
      table.status,
      table.lastSeenAt,
    ),
  ],
);

export const adapterManifests = pgTable(
  "adapter_manifests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adapterId: text("adapter_id").notNull(),
    adapterVersion: text("adapter_version").notNull(),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "cascade",
    }),
    manifest: jsonb("manifest").notNull(),
    manifestSha256: text("manifest_sha256").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "adapter_manifests_sha256",
      sql`${table.manifestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

// Better Auth's standard PostgreSQL model, retained as a separate authentication boundary.
export const authUsers = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});

export const accountWorkspaces = pgTable(
  "account_workspaces",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => authUsers.id, { onDelete: "restrict" }),
    companyId: uuid("company_id")
      .notNull()
      .unique()
      .references(() => companies.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("account_workspaces_user_company_unique").on(
      table.userId,
      table.companyId,
    ),
  ],
);

export const accountApplicationRequests = pgTable(
  "account_application_requests",
  {
    userId: text("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "restrict" }),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    requestId: uuid("request_id").notNull(),
    inputSha256: text("input_sha256").notNull(),
    applicationId: uuid("application_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("account_application_requests_user_company_request_unique").on(
      table.userId,
      table.companyId,
      table.requestId,
    ),
    foreignKey({
      name: "account_application_requests_owner_application_fk",
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "account_application_requests_workspace_owner_fk",
      columns: [table.userId, table.companyId],
      foreignColumns: [accountWorkspaces.userId, accountWorkspaces.companyId],
    }).onDelete("restrict"),
    check(
      "account_application_requests_input_sha256_format",
      sql`${table.inputSha256} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const platformOperatorGrants = pgTable("platform_operator_grants", {
  userId: text("user_id")
    .primaryKey()
    .references(() => authUsers.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const authSessions = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => authUsers.id, { onDelete: "cascade" }),
});

export const authAccounts = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", {
      withTimezone: true,
    }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
      withTimezone: true,
    }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("account_provider_unique").on(table.providerId, table.accountId),
  ],
);

export const authVerifications = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
});

export const campaigns = pgTable(
  "campaigns",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    name: text("name").notNull(),
    status: campaignStatus("status").notNull().default("draft"),
    version: integer("version").notNull().default(1),
    brief: jsonb("brief").$type<CampaignBrief>().notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    check("campaigns_name_nonempty", sql`length(${table.name}) > 0`),
    check("campaigns_version_positive", sql`${table.version} > 0`),
    check(
      "campaigns_schedule",
      sql`${table.startsAt} IS NULL OR ${table.endsAt} IS NULL OR ${table.endsAt} > ${table.startsAt}`,
    ),
    index("campaigns_application_status_idx").on(
      table.applicationId,
      table.status,
      table.updatedAt,
    ),
  ],
);

export const campaignOpportunities = pgTable(
  "campaign_opportunities",
  {
    applicationId: uuid("application_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    opportunityId: uuid("opportunity_id").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.applicationId, table.campaignId, table.opportunityId],
    }),
    foreignKey({
      name: "campaign_opportunities_campaign_fk",
      columns: [table.applicationId, table.campaignId],
      foreignColumns: [campaigns.applicationId, campaigns.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "campaign_opportunities_opportunity_fk",
      columns: [table.applicationId, table.opportunityId],
      foreignColumns: [opportunities.applicationId, opportunities.id],
    }).onDelete("restrict"),
  ],
);

export const campaignHypotheses = pgTable(
  "campaign_hypotheses",
  {
    applicationId: uuid("application_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    hypothesisId: uuid("hypothesis_id").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.applicationId, table.campaignId, table.hypothesisId],
    }),
    foreignKey({
      name: "campaign_hypotheses_campaign_fk",
      columns: [table.applicationId, table.campaignId],
      foreignColumns: [campaigns.applicationId, campaigns.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "campaign_hypotheses_hypothesis_fk",
      columns: [table.applicationId, table.hypothesisId],
      foreignColumns: [hypotheses.applicationId, hypotheses.id],
    }).onDelete("restrict"),
  ],
);

export const campaignExperiments = pgTable(
  "campaign_experiments",
  {
    applicationId: uuid("application_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    experimentId: uuid("experiment_id").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.applicationId, table.campaignId, table.experimentId],
    }),
    foreignKey({
      name: "campaign_experiments_campaign_fk",
      columns: [table.applicationId, table.campaignId],
      foreignColumns: [campaigns.applicationId, campaigns.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "campaign_experiments_experiment_fk",
      columns: [table.applicationId, table.experimentId],
      foreignColumns: [experiments.applicationId, experiments.id],
    }).onDelete("restrict"),
  ],
);

export const campaignDeliverables = pgTable(
  "campaign_deliverables",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    name: text("name").notNull(),
    channel: campaignChannel("channel").notNull(),
    format: text("format").notNull(),
    brief: text("brief").notNull(),
    risk: riskLevel("risk").notNull(),
    distribution: jsonb("distribution").$type<DistributionPlan>().notNull(),
    targetMetric: jsonb("target_metric")
      .$type<CampaignTargetMetric>()
      .notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }),
    assetId: uuid("asset_id"),
    assetRevisionId: uuid("asset_revision_id"),
    runId: uuid("run_id"),
    externalActionId: uuid("external_action_id"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    unique("campaign_deliverables_name_unique").on(
      table.applicationId,
      table.campaignId,
      table.channel,
      table.name,
    ),
    unique("campaign_deliverables_application_campaign_unique").on(
      table.applicationId,
      table.campaignId,
      table.id,
    ),
    foreignKey({
      name: "campaign_deliverables_campaign_fk",
      columns: [table.applicationId, table.campaignId],
      foreignColumns: [campaigns.applicationId, campaigns.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "campaign_deliverables_asset_fk",
      columns: [table.applicationId, table.assetId],
      foreignColumns: [assets.applicationId, assets.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "campaign_deliverables_revision_fk",
      columns: [table.applicationId, table.assetRevisionId, table.assetId],
      foreignColumns: [
        assetRevisions.applicationId,
        assetRevisions.id,
        assetRevisions.assetId,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "campaign_deliverables_run_fk",
      columns: [table.applicationId, table.runId],
      foreignColumns: [agentRuns.applicationId, agentRuns.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "campaign_deliverables_action_fk",
      columns: [table.applicationId, table.externalActionId],
      foreignColumns: [externalActions.applicationId, externalActions.id],
    }).onDelete("restrict"),
    check(
      "campaign_deliverables_name_nonempty",
      sql`length(${table.name}) > 0`,
    ),
    check(
      "campaign_deliverables_format_nonempty",
      sql`length(${table.format}) > 0`,
    ),
    check(
      "campaign_deliverables_brief_nonempty",
      sql`length(${table.brief}) > 0`,
    ),
    check("campaign_deliverables_version_positive", sql`${table.version} > 0`),
    check(
      "campaign_deliverables_revision_requires_asset",
      sql`${table.assetRevisionId} IS NULL OR ${table.assetId} IS NOT NULL`,
    ),
    index("campaign_deliverables_application_due_idx").on(
      table.applicationId,
      table.dueAt,
      table.campaignId,
    ),
  ],
);

export const campaignMutations = pgTable(
  "campaign_mutations",
  {
    applicationId: uuid("application_id").notNull(),
    requestId: uuid("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    deliverableId: uuid("deliverable_id"),
    kind: text("kind").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.requestId] }),
    check(
      "campaign_mutations_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "campaign_mutations_kind",
      sql`${table.kind} IN ('create', 'status', 'link', 'calendar', 'instantiate')`,
    ),
    foreignKey({
      name: "campaign_mutations_campaign_fk",
      columns: [table.applicationId, table.campaignId],
      foreignColumns: [campaigns.applicationId, campaigns.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "campaign_mutations_deliverable_fk",
      columns: [table.applicationId, table.deliverableId],
      foreignColumns: [
        campaignDeliverables.applicationId,
        campaignDeliverables.id,
      ],
    }).onDelete("cascade"),
  ],
);

export const publicCampaignTemplates = pgTable(
  "public_campaign_templates",
  {
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    templateKey: text("template_key").notNull(),
    parameters: jsonb("parameters")
      .$type<CampaignTemplateParameter[]>()
      .notNull(),
    blueprint: jsonb("blueprint").$type<CampaignTemplateBlueprint>().notNull(),
    version: integer("version").notNull().default(1),
    requestId: uuid("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.companyId, table.id] }),
    unique("public_campaign_templates_company_key_unique").on(
      table.companyId,
      table.templateKey,
    ),
    unique("public_campaign_templates_company_request_unique").on(
      table.companyId,
      table.requestId,
    ),
    check(
      "public_campaign_templates_key",
      sql`${table.templateKey} ~ '^[a-z][a-z0-9-]{0,99}$'`,
    ),
    check("public_campaign_templates_version", sql`${table.version} > 0`),
    check(
      "public_campaign_templates_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    index("public_campaign_templates_company_key_idx").on(
      table.companyId,
      table.templateKey,
    ),
  ],
);

export const applicationCampaignTemplates = pgTable(
  "application_campaign_templates",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    name: text("name").notNull(),
    parameters: jsonb("parameters")
      .$type<CampaignTemplateParameter[]>()
      .notNull(),
    blueprint: jsonb("blueprint").$type<CampaignTemplateBlueprint>().notNull(),
    defaults: jsonb("defaults").$type<CampaignTemplateValues>().notNull(),
    version: integer("version").notNull().default(1),
    requestId: uuid("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    unique("application_campaign_templates_application_name_unique").on(
      table.applicationId,
      table.name,
    ),
    unique("application_campaign_templates_application_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    check(
      "application_campaign_templates_name",
      sql`length(${table.name}) > 0`,
    ),
    check("application_campaign_templates_version", sql`${table.version} > 0`),
    check(
      "application_campaign_templates_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    index("application_campaign_templates_application_name_idx").on(
      table.applicationId,
      table.name,
    ),
  ],
);

export const campaignTemplateInstantiations = pgTable(
  "campaign_template_instantiations",
  {
    applicationId: uuid("application_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    companyId: uuid("company_id").notNull(),
    scope: text("scope").notNull(),
    publicTemplateId: uuid("public_template_id"),
    applicationTemplateId: uuid("application_template_id"),
    templateVersion: integer("template_version").notNull(),
    templateSha256: text("template_sha256").notNull(),
    instantiatedAt: timestamp("instantiated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.campaignId] }),
    check(
      "campaign_template_instantiations_scope",
      sql`(${table.scope} = 'public' AND ${table.publicTemplateId} IS NOT NULL AND ${table.applicationTemplateId} IS NULL) OR (${table.scope} = 'application' AND ${table.publicTemplateId} IS NULL AND ${table.applicationTemplateId} IS NOT NULL)`,
    ),
    check(
      "campaign_template_instantiations_version",
      sql`${table.templateVersion} > 0`,
    ),
    check(
      "campaign_template_instantiations_sha256",
      sql`${table.templateSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    foreignKey({
      name: "campaign_template_instantiations_campaign_fk",
      columns: [table.applicationId, table.campaignId],
      foreignColumns: [campaigns.applicationId, campaigns.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "campaign_template_instantiations_application_fk",
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "campaign_template_instantiations_public_fk",
      columns: [table.companyId, table.publicTemplateId],
      foreignColumns: [
        publicCampaignTemplates.companyId,
        publicCampaignTemplates.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "campaign_template_instantiations_private_fk",
      columns: [table.applicationId, table.applicationTemplateId],
      foreignColumns: [
        applicationCampaignTemplates.applicationId,
        applicationCampaignTemplates.id,
      ],
    }).onDelete("restrict"),
  ],
);

/**
 * Platform-scoped Eve worker fleet desired state (host infrastructure).
 * Not application product data — Payload is a view/command relay only.
 */
export const eveFleetAgents = pgTable(
  "eve_fleet_agents",
  {
    key: text("key").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    enabled: boolean("enabled").notNull().default(true),
    workerPath: text("worker_path").notNull(),
    port: integer("port").notNull(),
    runtimeProfile: text("runtime_profile"),
    xmppEnabled: boolean("xmpp_enabled").notNull().default(false),
    xmppJid: text("xmpp_jid"),
    desiredRevision: bigint("desired_revision", { mode: "number" })
      .notNull()
      .default(1),
    appliedRevision: bigint("applied_revision", { mode: "number" }),
    lastReconcileAt: timestamp("last_reconcile_at", { withTimezone: true }),
    lastReconcileStatus: text("last_reconcile_status"),
    lastReconcileError: text("last_reconcile_error"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("eve_fleet_agents_port_unique").on(table.port),
    check("eve_fleet_agents_key", sql`${table.key} ~ '^[a-z][a-z0-9-]*$'`),
    check(
      "eve_fleet_agents_name",
      sql`length(${table.name}) > 0 AND length(${table.name}) <= 200`,
    ),
    check(
      "eve_fleet_agents_desired_revision",
      sql`${table.desiredRevision} > 0`,
    ),
    check(
      "eve_fleet_agents_reconcile_status",
      sql`${table.lastReconcileStatus} IS NULL OR ${table.lastReconcileStatus} IN ('pending', 'applied', 'failed')`,
    ),
    index("eve_fleet_agents_enabled_idx").on(table.enabled),
  ],
);

export const appMarketRankCheckpoints = pgTable(
  "app_market_rank_checkpoints",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull(),
    companyId: uuid("company_id").notNull(),
    evidenceId: uuid("evidence_id").notNull(),
    runId: uuid("run_id").notNull(),
    storefront: text("storefront").notNull(),
    keyword: text("keyword").notNull(),
    appleAppId: text("apple_app_id").notNull(),
    status: text("status").notNull(),
    rank: integer("rank"),
    coverageLimit: integer("coverage_limit").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      columns: [table.companyId, table.applicationId],
      foreignColumns: [applications.companyId, applications.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.applicationId, table.evidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.applicationId, table.runId],
      foreignColumns: [agentRuns.applicationId, agentRuns.id],
    }).onDelete("restrict"),
    unique("app_market_rank_evidence_item_unique").on(
      table.applicationId,
      table.evidenceId,
      table.keyword,
      table.appleAppId,
    ),
    check(
      "app_market_rank_shape_check",
      sql`(${table.status} = 'observed' AND ${table.rank} BETWEEN 1 AND ${table.coverageLimit}) OR (${table.status} = 'not_observed' AND ${table.rank} IS NULL)`,
    ),
    index("app_market_rank_history_idx").on(
      table.applicationId,
      table.storefront,
      table.keyword,
      table.appleAppId,
      table.observedAt,
      table.id,
    ),
    index("app_market_rank_freshness_idx").on(
      table.applicationId,
      table.observedAt,
    ),
  ],
);

export const releaseArtifacts = pgTable(
  "release_artifacts",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    platform: text("platform")
      .notNull()
      .$type<"apple_app_store" | "google_play">(),
    kind: text("kind").notNull().$type<"ipa" | "aab">(),
    versionName: text("version_name").notNull(),
    buildNumber: text("build_number").notNull(),
    downloadUrl: text("download_url").notNull(),
    sha256: text("sha256").notNull(),
    byteSize: bigint("byte_size", { mode: "number" }).notNull(),
    ciProvenance: jsonb("ci_provenance").notNull().$type<ReleaseCiProvenance>(),
    status: text("status")
      .notNull()
      .default("unverified")
      .$type<"unverified" | "verified" | "rejected">(),
    revision: integer("revision").notNull().default(1),
    artifactEvidenceId: uuid("artifact_evidence_id"),
    testEvidenceIds: uuid("test_evidence_ids").array().notNull().default([]),
    observedSha256: text("observed_sha256"),
    observedByteSize: bigint("observed_byte_size", { mode: "number" }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    verifiedBy: text("verified_by"),
    requestId: text("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "release_artifacts_campaign_fk",
      columns: [table.applicationId, table.campaignId],
      foreignColumns: [campaigns.applicationId, campaigns.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "release_artifacts_artifact_evidence_fk",
      columns: [table.applicationId, table.artifactEvidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("restrict"),
    unique("release_artifacts_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    unique("release_artifacts_version_build_unique").on(
      table.applicationId,
      table.platform,
      table.versionName,
      table.buildNumber,
    ),
    index("release_artifacts_campaign_idx").on(
      table.applicationId,
      table.campaignId,
      table.createdAt,
      table.id,
    ),
    index("release_artifacts_status_idx").on(
      table.applicationId,
      table.status,
      table.createdAt,
      table.id,
    ),
  ],
);

export const releaseArtifactMutations = pgTable(
  "release_artifact_mutations",
  {
    applicationId: uuid("application_id").notNull(),
    artifactId: uuid("artifact_id").notNull(),
    requestId: text("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    operation: text("operation").notNull().$type<"verify">(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.requestId] }),
    foreignKey({
      name: "release_artifact_mutations_artifact_fk",
      columns: [table.applicationId, table.artifactId],
      foreignColumns: [releaseArtifacts.applicationId, releaseArtifacts.id],
    }).onDelete("cascade"),
  ],
);

export const releaseTrains = pgTable(
  "release_trains",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    artifactId: uuid("artifact_id").notNull(),
    requestId: text("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    state: text("state").notNull().default("draft").$type<ReleaseTrainState>(),
    revision: integer("revision").notNull().default(1),
    stageIndex: integer("stage_index").notNull().default(0),
    intent: jsonb("intent").notNull().$type<ReleaseTrainIntent>(),
    pauseReason: text("pause_reason").$type<ReleaseTrainPauseReason>(),
    rollbackReason: text("rollback_reason"),
    lastObservationAt: timestamp("last_observation_at", {
      withTimezone: true,
    }),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    foreignKey({
      name: "release_trains_campaign_fk",
      columns: [table.applicationId, table.campaignId],
      foreignColumns: [campaigns.applicationId, campaigns.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "release_trains_artifact_fk",
      columns: [table.applicationId, table.artifactId],
      foreignColumns: [releaseArtifacts.applicationId, releaseArtifacts.id],
    }).onDelete("restrict"),
    unique("release_trains_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    index("release_trains_state_idx").on(
      table.applicationId,
      table.state,
      table.createdAt,
      table.id,
    ),
  ],
);

export const releaseTrainTransitions = pgTable(
  "release_train_transitions",
  {
    applicationId: uuid("application_id").notNull(),
    trainId: uuid("train_id").notNull(),
    sequence: integer("sequence").notNull(),
    fromState: text("from_state").notNull().$type<ReleaseTrainState>(),
    toState: text("to_state").notNull().$type<ReleaseTrainState>(),
    action: text("action").notNull().$type<ReleaseTrainTransitionAction>(),
    reason: text("reason"),
    pauseReason: text("pause_reason").$type<ReleaseTrainPauseReason>(),
    stageIndex: integer("stage_index").notNull(),
    actorId: text("actor_id").notNull(),
    requestId: text("request_id").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    rollbackApproval: jsonb("rollback_approval")
      .$type<ReleaseTrainRollbackApproval>()
      .default(sql`NULL`),
  },
  (table) => [
    primaryKey({
      columns: [table.applicationId, table.trainId, table.sequence],
    }),
    foreignKey({
      name: "release_train_transitions_train_fk",
      columns: [table.applicationId, table.trainId],
      foreignColumns: [releaseTrains.applicationId, releaseTrains.id],
    }).onDelete("cascade"),
  ],
);

export const releaseTrainObservations = pgTable(
  "release_train_observations",
  {
    applicationId: uuid("application_id").notNull(),
    trainId: uuid("train_id").notNull(),
    observationId: uuid("observation_id").notNull(),
    requestId: text("request_id").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    stageKey: text("stage_key").notNull(),
    source: jsonb("source").notNull().$type<ReleaseTrainObservationSource>(),
    providerState: text("provider_state")
      .notNull()
      .$type<ReleaseTrainProviderState>(),
    providerReference: text("provider_reference"),
    metrics: jsonb("metrics").notNull().$type<ReleaseTrainMetricSample[]>(),
    assessment: jsonb("assessment")
      .notNull()
      .$type<ReleaseTrainObservationAssessment>(),
    actorId: text("actor_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.observationId] }),
    foreignKey({
      name: "release_train_observations_train_fk",
      columns: [table.applicationId, table.trainId],
      foreignColumns: [releaseTrains.applicationId, releaseTrains.id],
    }).onDelete("cascade"),
    unique("release_train_observations_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    index("release_train_observations_train_idx").on(
      table.applicationId,
      table.trainId,
      table.observedAt,
      table.observationId,
    ),
  ],
);

export const releaseTrainMutations = pgTable(
  "release_train_mutations",
  {
    applicationId: uuid("application_id").notNull(),
    requestId: text("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    trainId: uuid("train_id").notNull(),
    operation: text("operation")
      .notNull()
      .$type<ReleaseTrainTransitionAction | "create">(),
    result: jsonb("result").notNull(),
    resultRevision: integer("result_revision").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.requestId] }),
    foreignKey({
      name: "release_train_mutations_train_fk",
      columns: [table.applicationId, table.trainId],
      foreignColumns: [releaseTrains.applicationId, releaseTrains.id],
    }).onDelete("cascade"),
  ],
);

export const socialExportPackages = pgTable(
  "social_export_packages",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    deliverableId: uuid("deliverable_id").notNull(),
    requestId: uuid("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    unique("social_export_packages_deliverable_unique").on(
      table.applicationId,
      table.campaignId,
      table.deliverableId,
    ),
    check(
      "social_export_packages_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    foreignKey({
      name: "social_export_packages_campaign_fk",
      columns: [table.applicationId, table.campaignId],
      foreignColumns: [campaigns.applicationId, campaigns.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "social_export_packages_deliverable_fk",
      columns: [table.applicationId, table.campaignId, table.deliverableId],
      foreignColumns: [
        campaignDeliverables.applicationId,
        campaignDeliverables.campaignId,
        campaignDeliverables.id,
      ],
    }).onDelete("restrict"),
    index("social_export_packages_campaign_idx").on(
      table.applicationId,
      table.campaignId,
      table.createdAt,
      table.id,
    ),
  ],
);

export const socialExportPackageRevisions = pgTable(
  "social_export_package_revisions",
  {
    applicationId: uuid("application_id").notNull(),
    packageId: uuid("package_id").notNull(),
    campaignId: uuid("campaign_id").notNull(),
    deliverableId: uuid("deliverable_id").notNull(),
    revision: integer("revision").notNull(),
    packageSha256: text("package_sha256").notNull(),
    campaignRevision: integer("campaign_revision").notNull(),
    deliverableRevision: integer("deliverable_revision").notNull(),
    constraintPackKey: text("constraint_pack_key").notNull(),
    constraintPackRevision: integer("constraint_pack_revision").notNull(),
    constraintPackPlatform: text("constraint_pack_platform").notNull(),
    constraintPackPlacement: text("constraint_pack_placement").notNull(),
    accountRef: text("account_ref"),
    locale: text("locale").notNull(),
    copy: text("copy").notNull(),
    thread: jsonb("thread").notNull(),
    media: jsonb("media").notNull(),
    destination: jsonb("destination"),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    checklist: jsonb("checklist").notNull(),
    sourceEvidenceIds: uuid("source_evidence_ids").array().notNull(),
    requestId: uuid("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.applicationId, table.packageId, table.revision],
    }),
    unique("social_export_package_revisions_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    check(
      "social_export_package_revisions_sha256",
      sql`${table.packageSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "social_export_package_revisions_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "social_export_package_revisions_revision_positive",
      sql`${table.revision} > 0`,
    ),
    check(
      "social_export_package_revisions_campaign_revision_positive",
      sql`${table.campaignRevision} > 0`,
    ),
    check(
      "social_export_package_revisions_deliverable_revision_positive",
      sql`${table.deliverableRevision} > 0`,
    ),
    check(
      "social_export_package_revisions_constraint_revision_positive",
      sql`${table.constraintPackRevision} > 0`,
    ),
    check(
      "social_export_package_revisions_constraint_key",
      sql`length(${table.constraintPackKey}) BETWEEN 1 AND 80`,
    ),
    check(
      "social_export_package_revisions_account_ref",
      sql`${table.accountRef} IS NULL OR length(${table.accountRef}) BETWEEN 3 AND 80`,
    ),
    check(
      "social_export_package_revisions_locale",
      sql`length(${table.locale}) BETWEEN 2 AND 35`,
    ),
    check(
      "social_export_package_revisions_platform",
      sql`length(${table.constraintPackPlatform}) BETWEEN 1 AND 40`,
    ),
    check(
      "social_export_package_revisions_placement",
      sql`length(${table.constraintPackPlacement}) BETWEEN 1 AND 40`,
    ),
    foreignKey({
      name: "social_export_package_revisions_package_fk",
      columns: [table.applicationId, table.packageId],
      foreignColumns: [
        socialExportPackages.applicationId,
        socialExportPackages.id,
      ],
    }).onDelete("cascade"),
  ],
);

export const externalActionAdmissions = pgTable(
  "external_action_admissions",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    actionId: uuid("action_id").notNull(),
    leaseId: uuid("lease_id").notNull(),
    dispatchSequence: integer("dispatch_sequence").notNull(),
    requestSha256: text("request_sha256").notNull(),
    policyRevisionId: uuid("policy_revision_id"),
    admitted: boolean("admitted").notNull(),
    record: jsonb("record").notNull(),
    evaluatedAt: timestamp("evaluated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.applicationId, t.id] }),
    unique("external_action_admissions_dispatch_unique").on(
      t.applicationId,
      t.actionId,
      t.leaseId,
      t.dispatchSequence,
    ),
    foreignKey({
      columns: [t.applicationId, t.actionId],
      foreignColumns: [externalActions.applicationId, externalActions.id],
    }).onDelete("cascade"),
    // Policy tables are migration-owned; 0076 installs their scoped FK.
    index("external_action_admissions_history").on(
      t.applicationId,
      t.actionId,
      t.evaluatedAt.desc(),
      t.id.desc(),
    ),
    check(
      "external_action_admissions_dispatch_sequence_check",
      sql`${t.dispatchSequence} BETWEEN 1 AND 2`,
    ),
    check(
      "external_action_admissions_request_sha256_check",
      sql`${t.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "external_action_admissions_record_identity",
      sql`${t.record}->>'applicationId' IS NOT DISTINCT FROM ${t.applicationId}::text
        AND ${t.record}->>'id' IS NOT DISTINCT FROM ${t.id}::text
        AND ${t.record}->>'actionId' IS NOT DISTINCT FROM ${t.actionId}::text
        AND ${t.record}->>'leaseId' IS NOT DISTINCT FROM ${t.leaseId}::text
        AND ${t.record}->>'requestSha256' IS NOT DISTINCT FROM ${t.requestSha256}
        AND (${t.record}->>'dispatchSequence')::integer IS NOT DISTINCT FROM ${t.dispatchSequence}
        AND (${t.record}->>'admitted')::boolean IS NOT DISTINCT FROM ${t.admitted}
        AND (${t.record}->>'evaluatedAt')::timestamptz IS NOT DISTINCT FROM ${t.evaluatedAt}
        AND ${t.record}->'evaluation'->>'policyRevisionId' IS NOT DISTINCT FROM ${t.policyRevisionId}::text`,
    ),
    check(
      "external_action_admissions_admitted_guards",
      sql`NOT ${t.admitted} OR (${t.policyRevisionId} IS NOT NULL
        AND ${t.record}->'evaluation'->>'disposition' IN ('require_approval','authorize_without_approval')
        AND ${t.record}->'guards' = '{"applicationActive":true,"actionExecuting":true,"leaseCurrent":true,"leaseFresh":true,"approvalBound":true,"dispatchSequenceValid":true,"publishingEnabled":true,"connectionAuthorized":true}'::jsonb)`,
    ),
  ],
);

export const mastodonDispatchCheckpoints = pgTable(
  "mastodon_dispatch_checkpoints",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    actionId: uuid("action_id").notNull(),
    admissionId: uuid("admission_id").notNull(),
    phase: text("phase").notNull(),
    record: jsonb("record").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.applicationId, t.id] }),
    unique("mastodon_dispatch_phase_unique").on(
      t.applicationId,
      t.admissionId,
      t.phase,
    ),
    foreignKey({
      name: "mastodon_dispatch_action_fk",
      columns: [t.applicationId, t.actionId],
      foreignColumns: [externalActions.applicationId, externalActions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "mastodon_dispatch_admission_fk",
      columns: [t.applicationId, t.admissionId],
      foreignColumns: [
        externalActionAdmissions.applicationId,
        externalActionAdmissions.id,
      ],
    }),
    index("mastodon_dispatch_action_history").on(
      t.applicationId,
      t.actionId,
      t.recordedAt.desc(),
      t.id.desc(),
    ),
    check(
      "mastodon_dispatch_phase",
      sql`${t.phase} IN ('dispatch_started','provider_result','invocation_settled')`,
    ),
    check(
      "mastodon_dispatch_identity",
      sql`${t.record}->>'id' IS NOT DISTINCT FROM ${t.id}::text
    AND ${t.record}->>'applicationId' IS NOT DISTINCT FROM ${t.applicationId}::text
    AND ${t.record}->>'actionId' IS NOT DISTINCT FROM ${t.actionId}::text
    AND ${t.record}->>'admissionId' IS NOT DISTINCT FROM ${t.admissionId}::text
    AND ${t.record}->>'phase' IS NOT DISTINCT FROM ${t.phase}
    AND (${t.record}->>'recordedAt')::timestamptz IS NOT DISTINCT FROM ${t.recordedAt}`,
    ),
    check(
      "mastodon_dispatch_outcome",
      sql`${t.phase} IN ('dispatch_started','invocation_settled') OR (
    ${t.record}->>'outcome' IN ('response_recorded','definite_rejection','uncertain','not_sent')
    AND CASE WHEN ${t.record}->>'outcome'='response_recorded' THEN
      ${t.record}->>'responseSha256' ~ '^[a-f0-9]{64}$' AND ${t.record}->>'failureKind' IS NULL AND ${t.record}->>'statusCode' IS NULL
    ELSE ${t.record}->>'responseSha256' IS NULL AND ${t.record}->>'failureKind' IN
      ('authentication','authorization_scope','rate_limit','outage','integrity','network','dns','unreachable','aborted','unknown')
      AND (${t.record}->>'statusCode' IS NULL OR (${t.record}->>'statusCode')::integer BETWEEN 100 AND 599)
      AND (${t.record}->>'outcome'<>'definite_rejection' OR (${t.record}->>'statusCode')::integer>=400)
      AND (${t.record}->>'outcome'<>'not_sent' OR ${t.record}->>'statusCode' IS NULL) END
  ) IS TRUE`,
    ),
    check(
      "mastodon_dispatch_settlement",
      sql`${t.phase}<>'invocation_settled' OR (
        ${t.record}->>'invocationState'='settled'
        AND ${t.record}->>'scope'='local_invocation_only'
        AND ${t.record}->>'providerResultConfirmation'='unconfirmed'
        AND ${t.record}->'dispatchPermissionGranted'='false'::jsonb
        AND ${t.record}->'replayPermissionGranted'='false'::jsonb
        AND NOT (${t.record} ?| ARRAY['outcome','failureKind','statusCode','responseSha256'])
      ) IS TRUE`,
    ),
  ],
);

export const mastodonReconciliationObservations = pgTable(
  "mastodon_reconciliation_observations",
  {
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    id: uuid("id").notNull(),
    actionId: uuid("action_id").notNull(),
    dispatchStartedId: uuid("dispatch_started_id").notNull(),
    providerResultId: uuid("provider_result_id"),
    dispatchGapId: uuid("dispatch_gap_id"),
    record: jsonb("record").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.applicationId, t.id] }),
    foreignKey({
      name: "mastodon_reconciliation_action_fk",
      columns: [t.applicationId, t.actionId],
      foreignColumns: [externalActions.applicationId, externalActions.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "mastodon_reconciliation_start_fk",
      columns: [t.applicationId, t.dispatchStartedId],
      foreignColumns: [
        mastodonDispatchCheckpoints.applicationId,
        mastodonDispatchCheckpoints.id,
      ],
    }),
    foreignKey({
      name: "mastodon_reconciliation_result_fk",
      columns: [t.applicationId, t.providerResultId],
      foreignColumns: [
        mastodonDispatchCheckpoints.applicationId,
        mastodonDispatchCheckpoints.id,
      ],
    }),
    foreignKey({
      name: "mastodon_reconciliation_gap_fk",
      columns: [t.applicationId, t.dispatchGapId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }),
    index("mastodon_reconciliation_gap_idx").on(
      t.applicationId,
      t.dispatchGapId,
    ),
    check(
      "mastodon_reconciliation_gap_identity",
      sql`${t.record}->>'dispatchGapId' IS NOT DISTINCT FROM ${t.dispatchGapId}::text`,
    ),
    check(
      "mastodon_reconciliation_source",
      sql`(${t.providerResultId} IS NOT NULL AND ${t.dispatchGapId} IS NULL
      AND ${t.record}->>'version'='mastodon_reconciliation_observation_v1') OR
      (${t.providerResultId} IS NULL AND ${t.dispatchGapId} IS NOT NULL AND ${t.record}->>'version'='mastodon_reconciliation_observation_v2')`,
    ),
    index("mastodon_reconciliation_history").on(
      t.applicationId,
      t.actionId,
      t.recordedAt.desc(),
      t.id.desc(),
    ),
    check(
      "mastodon_reconciliation_identity",
      sql`${t.record}->>'id' IS NOT DISTINCT FROM ${t.id}::text
    AND ${t.record}->>'applicationId' IS NOT DISTINCT FROM ${t.applicationId}::text
    AND ${t.record}->>'actionId' IS NOT DISTINCT FROM ${t.actionId}::text
    AND ${t.record}->>'dispatchStartedId' IS NOT DISTINCT FROM ${t.dispatchStartedId}::text
    AND ${t.record}->>'providerResultId' IS NOT DISTINCT FROM ${t.providerResultId}::text
    AND (${t.record}->>'recordedAt')::timestamptz IS NOT DISTINCT FROM ${t.recordedAt}`,
    ),
    check(
      "mastodon_reconciliation_claim",
      sql`(${t.record}->>'phase'='reconciliation_observed'
        AND ${t.record}->>'version' IN ('mastodon_reconciliation_observation_v1','mastodon_reconciliation_observation_v2')
    AND ${t.record}->'sourceClaim'='true'::jsonb AND ${t.record}->'dispatchPermissionGranted'='false'::jsonb
    AND ${t.record}->'replayPermissionGranted'='false'::jsonb) IS TRUE`,
    ),
    check(
      "mastodon_reconciliation_outcome",
      sql`(${t.record}->>'outcome' IN ('unique_candidate','no_match','multiple_matches','incomplete_response','invalid_response','read_failed')
    AND ${t.record}->>'targetTextSha256' ~ '^[a-f0-9]{64}$'
    AND (${t.record}->>'readStartedAt')::timestamptz <= (${t.record}->>'readCompletedAt')::timestamptz
    AND (${t.record}->>'windowStartedAt')::timestamptz <= (${t.record}->>'windowEndedAt')::timestamptz
    AND CASE WHEN ${t.record}->>'outcome'='read_failed' THEN
      ${t.record}->>'failureKind' IN ('authentication','authorization_scope','rate_limit','outage','integrity','network','dns','unreachable','timeout','unknown')
      AND ${t.record}->>'candidateCount' IS NULL AND ${t.record}->>'matchingCandidateCount' IS NULL AND ${t.record}->>'responseSha256' IS NULL
      AND ${t.record}->>'observedStatusId' IS NULL AND ${t.record}->>'observedStatusSha256' IS NULL
    ELSE ${t.record}->>'failureKind' IS NULL AND (${t.record}->>'candidateCount')::integer BETWEEN 0 AND 200
      AND (${t.record}->>'matchingCandidateCount')::integer BETWEEN 0 AND (${t.record}->>'candidateCount')::integer
      AND CASE WHEN ${t.record}->>'outcome'='unique_candidate' THEN
        (${t.record}->>'candidateCount')::integer<20 AND (${t.record}->>'matchingCandidateCount')::integer=1
        AND ${t.record}->>'observedStatusId' ~ '^[A-Za-z0-9_-]{1,200}$' AND ${t.record}->>'observedStatusSha256' ~ '^[a-f0-9]{64}$'
        AND ${t.record}->>'responseSha256' ~ '^[a-f0-9]{64}$'
      ELSE ${t.record}->>'observedStatusId' IS NULL AND ${t.record}->>'observedStatusSha256' IS NULL
        AND (${t.record}->>'outcome'='invalid_response' OR (${t.record}->>'responseSha256' ~ '^[a-f0-9]{64}$'
          AND CASE ${t.record}->>'outcome' WHEN 'incomplete_response' THEN (${t.record}->>'candidateCount')::integer>=20
            WHEN 'no_match' THEN (${t.record}->>'matchingCandidateCount')::integer=0
            ELSE (${t.record}->>'matchingCandidateCount')::integer>1 END)) END END) IS TRUE`,
    ),
  ],
);

export const socialManualPublications = pgTable(
  "social_manual_publications",
  {
    applicationId: uuid("application_id").notNull(),
    id: uuid("id").notNull(),
    packageId: uuid("package_id").notNull(),
    revision: integer("revision").notNull(),
    packageSha256: text("package_sha256").notNull(),
    remoteUrl: text("remote_url").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull(),
    remotePostId: text("remote_post_id"),
    evidenceId: uuid("evidence_id").notNull(),
    requestId: uuid("request_id").notNull(),
    requestSha256: text("request_sha256").notNull(),
    archivedBy: text("archived_by").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.applicationId, table.id] }),
    unique("social_manual_publications_request_unique").on(
      table.applicationId,
      table.requestId,
    ),
    unique("social_manual_publications_revision_unique").on(
      table.applicationId,
      table.packageId,
      table.revision,
    ),
    check(
      "social_manual_publications_package_sha256",
      sql`${table.packageSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "social_manual_publications_request_sha256",
      sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "social_manual_publications_revision_positive",
      sql`${table.revision} > 0`,
    ),
    check(
      "social_manual_publications_remote_url",
      sql`${table.remoteUrl} LIKE 'https://%' AND length(${table.remoteUrl}) <= 2048`,
    ),
    check(
      "social_manual_publications_remote_post_id",
      sql`${table.remotePostId} IS NULL OR length(${table.remotePostId}) BETWEEN 1 AND 200`,
    ),
    foreignKey({
      name: "social_manual_publications_revision_fk",
      columns: [table.applicationId, table.packageId, table.revision],
      foreignColumns: [
        socialExportPackageRevisions.applicationId,
        socialExportPackageRevisions.packageId,
        socialExportPackageRevisions.revision,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "social_manual_publications_evidence_fk",
      columns: [table.applicationId, table.evidenceId],
      foreignColumns: [evidenceRecords.applicationId, evidenceRecords.id],
    }).onDelete("restrict"),
  ],
);
