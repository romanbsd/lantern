import {
  bigint,
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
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
import type { ApplicationConfiguration } from "@lantern/contracts";

export const projectStatus = pgEnum("project_status", [
  "draft",
  "active",
  "paused",
  "retired",
]);
export const budgetScope = pgEnum("budget_scope", [
  "project",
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

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .default("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
      .references(() => companies.id, { onDelete: "restrict" }),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    status: projectStatus("status").notNull(),
    defaultMonthlyBudgetMicros: bigint("default_monthly_budget_micros", {
      mode: "bigint",
    }).notNull(),
    timezone: text("timezone").notNull().default("UTC"),
    openSoulProjectId: text("opensoul_project_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "projects_budget_nonnegative",
      sql`${table.defaultMonthlyBudgetMicros} >= 0`,
    ),
    uniqueIndex("projects_opensoul_project_unique")
      .on(table.companyId, table.openSoulProjectId)
      .where(sql`${table.openSoulProjectId} IS NOT NULL`),
  ],
);

export const projectControls = pgTable("project_controls", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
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

export const projectConfigurations = pgTable("project_configurations", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  configuration: jsonb("configuration")
    .$type<ApplicationConfiguration>()
    .notNull(),
  version: integer("version").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const budgetLimits = pgTable(
  "budget_limits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").references(() => projects.id, {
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
      table.projectId,
      table.scope,
      table.scopeId,
    ),
    check(
      "budget_limits_project_scope",
      sql`(${table.scope} = 'portfolio' AND ${table.projectId} IS NULL) OR (${table.scope} <> 'portfolio' AND ${table.projectId} IS NOT NULL)`,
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
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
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
    primaryKey({ columns: [table.projectId, table.id] }),
    unique("budget_reservations_idempotency_unique").on(
      table.projectId,
      table.idempotencyKey,
    ),
    index("budget_reservations_month_idx").on(
      table.billingMonth,
      table.projectId,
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

export const experiments = pgTable(
  "experiments",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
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
    primaryKey({ columns: [table.projectId, table.id] }),
    unique("experiments_project_hypothesis_unique").on(
      table.projectId,
      table.hypothesisId,
    ),
    check("experiments_version_positive", sql`${table.version} > 0`),
  ],
);

export const experimentEvents = pgTable(
  "experiment_events",
  {
    sequence: bigint("sequence", {
      mode: "number",
    }).generatedAlwaysAsIdentity(),
    projectId: uuid("project_id").notNull(),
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
    index("experiment_events_project_experiment_idx").on(
      table.projectId,
      table.experimentId,
      table.sequence,
    ),
    foreignKey({
      name: "experiment_events_experiment_fk",
      columns: [table.projectId, table.experimentId],
      foreignColumns: [experiments.projectId, experiments.id],
    }).onDelete("cascade"),
  ],
);

export const assets = pgTable(
  "assets",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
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
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.id] }),
    foreignKey({
      name: "assets_experiment_fk",
      columns: [table.projectId, table.experimentId],
      foreignColumns: [experiments.projectId, experiments.id],
    }).onDelete("cascade"),
    check("assets_sha256", sql`${table.contentSha256} ~ '^[a-f0-9]{64}$'`),
  ],
);

export const approvals = pgTable(
  "approvals",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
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
    primaryKey({ columns: [table.projectId, table.id] }),
    foreignKey({
      name: "approvals_asset_fk",
      columns: [table.projectId, table.assetId],
      foreignColumns: [assets.projectId, assets.id],
    }).onDelete("cascade"),
    index("approvals_pending_idx").on(
      table.projectId,
      table.status,
      table.requestedAt,
    ),
    uniqueIndex("approvals_pending_asset_unique")
      .on(table.projectId, table.assetId)
      .where(sql`${table.status} = 'pending'`),
  ],
);

export const publications = pgTable(
  "publications",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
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
    primaryKey({ columns: [table.projectId, table.id] }),
    foreignKey({
      name: "publications_approval_fk",
      columns: [table.projectId, table.approvalId],
      foreignColumns: [approvals.projectId, approvals.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "publications_asset_fk",
      columns: [table.projectId, table.assetId],
      foreignColumns: [assets.projectId, assets.id],
    }).onDelete("restrict"),
    unique("publications_idempotency_unique").on(
      table.projectId,
      table.idempotencyKey,
    ),
    unique("publications_provider_unique").on(
      table.projectId,
      table.provider,
      table.providerPublicationId,
    ),
  ],
);

export const externalActions = pgTable(
  "external_actions",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    id: uuid("id").notNull().defaultRandom(),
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
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.id] }),
    unique("external_actions_idempotency_unique").on(
      table.projectId,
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

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid("id").primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    parentRunId: uuid("parent_run_id"),
    role: text("role").notNull(),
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
    index("agent_runs_application_status_idx").on(
      table.applicationId,
      table.status,
      table.createdAt,
    ),
    index("agent_runs_parent_idx").on(table.parentRunId),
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
      .references(() => projects.id, { onDelete: "cascade" }),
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

export const memoryRecords = pgTable(
  "memory_records",
  {
    id: uuid("id").primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    applicationId: uuid("application_id").references(() => projects.id, {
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
  },
  (table) => [
    primaryKey({ columns: [table.id] }),
    index("memory_outbox_pending_idx").on(table.createdAt, table.id),
  ],
);

export const adapterManifests = pgTable(
  "adapter_manifests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adapterId: text("adapter_id").notNull(),
    adapterVersion: text("adapter_version").notNull(),
    applicationId: uuid("application_id").references(() => projects.id, {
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
