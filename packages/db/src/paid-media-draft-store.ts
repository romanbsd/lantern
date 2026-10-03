import { randomUUID } from "node:crypto";
import type {
  PaidMediaDraftSpec,
  PaidMediaDraftState,
  PaidMediaUpstreamProvider,
} from "@lantern/contracts";
import { ApplicationConfigurationSchema } from "@lantern/contracts";
import { PAID_MEDIA_SPEND_SEMANTICS } from "@lantern/core";
import type { PaidMediaSimulation } from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";
import type { BudgetQuote } from "./budget-store.js";

/**
 * M12-S02a Lantern-local paid-media drafts. Append-only revision chains with
 * immutable eligible simulation snapshots; nothing here contacts a provider,
 * reserves budget, or creates an ExternalAction.
 */

export class PaidMediaDraftNotFoundError extends Error {
  override readonly name = "PaidMediaDraftNotFoundError";
}

/** requestId reuse with different input, a changed reference, or withdrawal. */
export class PaidMediaDraftConflictError extends Error {
  override readonly name = "PaidMediaDraftConflictError";
}

export class PaidMediaDraftStaleRevisionError extends Error {
  override readonly name = "PaidMediaDraftStaleRevisionError";
  constructor(
    readonly expectedRevision: number,
    readonly currentRevision: number,
  ) {
    super(
      `Expected current revision ${String(expectedRevision)} but found ${String(currentRevision)}`,
    );
  }
}

export type PaidMediaDraftRevision = {
  applicationId: string;
  companyId: string;
  draftId: string;
  revisionId: string;
  revision: number;
  supersedesRevisionId: string | null;
  state: PaidMediaDraftState;
  bindingId: string;
  campaignId: string;
  requestId: string;
  requestSha256: string;
  upstreamProvider: PaidMediaUpstreamProvider;
  accountIdentity: string;
  currency: string;
  reportingTimezone: string;
  spec: PaidMediaDraftSpec;
  simulation: PaidMediaSimulation;
  simulationSha256: string;
  policyRevision: string;
  budgetQuote: BudgetQuote;
  evaluatedAt: string;
  createdBy: string;
  createdAt: string;
};

/** Bounded operator projection; intentionally omits the full audience/spec. */
export type PaidMediaDraftSummary = {
  applicationId: string;
  draftId: string;
  revisionId: string;
  revision: number;
  state: PaidMediaDraftState;
  bindingId: string;
  campaignId: string;
  currency: string;
  startsAt: string;
  endsAt: string;
  maxAuthorizedSpendMicros: string;
  effectiveWorstCaseSpendMicros: string;
  scheduledDays: number;
  createdAt: string;
};

/** Bounded, application-owned references for composing a local draft. */
export type PaidMediaDraftCatalog = {
  campaigns: readonly { id: string; name: string; status: string }[];
  creatives: readonly { id: string; title: string; contentSha256: string }[];
  metrics: readonly {
    id: string;
    metric: string;
    unit: string;
    freshUntil: string | null;
  }[];
  destinationHosts: readonly string[];
  conversionEvents: readonly string[];
  spendSemantics: readonly {
    provider: PaidMediaUpstreamProvider;
    revision: string;
  }[];
  truncated: { campaigns: boolean; creatives: boolean; metrics: boolean };
};

export type PaidMediaDraftWithdrawal = {
  applicationId: string;
  draftId: string;
  revisionId: string;
  requestId: string;
  requestSha256: string;
  reason: string;
  createdBy: string;
  createdAt: string;
};

export type PaidMediaDraftRevisionInput = {
  applicationId: string;
  companyId: string;
  requestId: string;
  requestSha256: string;
  upstreamProvider: PaidMediaUpstreamProvider;
  accountIdentity: string;
  currency: string;
  reportingTimezone: string;
  spec: PaidMediaDraftSpec;
  simulation: PaidMediaSimulation;
  policyRevision: string;
  budgetQuote: BudgetQuote;
  evaluatedAt: string;
  createdBy: string;
};

export type PaidMediaDraftRequest =
  | {
      kind: "revision";
      requestSha256: string;
      revision: PaidMediaDraftRevision;
    }
  | {
      kind: "withdrawal";
      requestSha256: string;
      withdrawal: PaidMediaDraftWithdrawal;
    };

/** Authoritative, application-scoped facts for readiness evaluation. */
export type PaidMediaDraftHydration = {
  application: {
    companyId: string;
    status: string;
    configuration: unknown;
  } | null;
  campaign: { name: string; status: string } | null;
  experimentInCampaign: boolean;
  creatives: ReadonlyArray<{
    assetId: string;
    status: string;
    contentSha256: string;
    latestApprovalStatus: string | null;
  }>;
  metrics: ReadonlyArray<{
    seriesId: string;
    latestNormalizedAt: string | null;
    latestFreshUntil: string | null;
  }>;
};

type RevisionRow = {
  application_id: string;
  company_id: string;
  draft_id: string;
  id: string;
  revision: number;
  supersedes_revision_id: string | null;
  binding_id: string;
  campaign_id: string;
  request_id: string;
  request_sha256: string;
  upstream_provider: PaidMediaUpstreamProvider;
  account_identity: string;
  currency: string;
  reporting_timezone: string;
  spec: PaidMediaDraftSpec;
  simulation_sha256: string;
  created_by: string;
  created_at: Date;
  result: PaidMediaSimulation;
  policy_revision: string;
  budget_quote: BudgetQuote;
  evaluated_at: Date;
  withdrawn: boolean;
  superseded: boolean;
};

type WithdrawalRow = {
  application_id: string;
  draft_id: string;
  revision_id: string;
  request_id: string;
  request_sha256: string;
  reason: string;
  created_by: string;
  created_at: Date;
};

function draftState(row: RevisionRow): PaidMediaDraftState {
  if (row.withdrawn) return "withdrawn";
  if (row.superseded) return "superseded";
  return "current";
}

function mapRevision(row: RevisionRow): PaidMediaDraftRevision {
  return {
    applicationId: row.application_id,
    companyId: row.company_id,
    draftId: row.draft_id,
    revisionId: row.id,
    revision: row.revision,
    supersedesRevisionId: row.supersedes_revision_id,
    state: draftState(row),
    bindingId: row.binding_id,
    campaignId: row.campaign_id,
    requestId: row.request_id,
    requestSha256: row.request_sha256,
    upstreamProvider: row.upstream_provider,
    accountIdentity: row.account_identity,
    currency: row.currency,
    reportingTimezone: row.reporting_timezone,
    spec: row.spec,
    simulation: row.result,
    simulationSha256: row.simulation_sha256,
    policyRevision: row.policy_revision,
    budgetQuote: row.budget_quote,
    evaluatedAt: row.evaluated_at.toISOString(),
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  };
}

function mapWithdrawal(row: WithdrawalRow): PaidMediaDraftWithdrawal {
  return {
    applicationId: row.application_id,
    draftId: row.draft_id,
    revisionId: row.revision_id,
    requestId: row.request_id,
    requestSha256: row.request_sha256,
    reason: row.reason,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  };
}

function revisionSelect(sql: Sql | TransactionSql) {
  return sql`
    SELECT r.application_id::text, r.company_id::text, r.draft_id::text,
           r.id::text, r.revision,
           r.supersedes_revision_id::text, r.binding_id::text,
           r.campaign_id::text, r.request_id::text, r.request_sha256,
           r.upstream_provider, r.account_identity, r.currency,
           r.reporting_timezone, r.spec, r.simulation_sha256, r.created_by,
           r.created_at, s.result, s.policy_revision, s.budget_quote,
           s.evaluated_at,
           EXISTS (
             SELECT 1 FROM paid_media_draft_events e
              WHERE e.application_id = r.application_id AND e.revision_id = r.id
           ) AS withdrawn,
           EXISTS (
             SELECT 1 FROM paid_media_draft_revisions n
              WHERE n.application_id = r.application_id
                AND n.supersedes_revision_id = r.id
           ) AS superseded
      FROM paid_media_draft_revisions r
      JOIN paid_media_draft_simulations s
        ON s.application_id = r.application_id AND s.revision_id = r.id
  `;
}

function lock(tx: TransactionSql, key: string) {
  return tx`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

export class PostgresPaidMediaDraftStore {
  constructor(private readonly sql: Sql) {}

  async catalog(applicationId: string): Promise<PaidMediaDraftCatalog> {
    const pageSize = 200;
    const fetchLimit = pageSize + 1;
    const [campaigns, creatives, metrics, configurations] = await Promise.all([
      this.sql<Array<{ id: string; name: string; status: string }>>`
        SELECT id::text, name, status::text FROM campaigns
         WHERE application_id = ${applicationId}
           AND status NOT IN ('completed', 'cancelled')
         ORDER BY name, id LIMIT ${fetchLimit}`,
      this.sql<Array<{ id: string; title: string; content_sha256: string }>>`
        SELECT a.id::text, a.title, a.content_sha256 FROM assets a
         JOIN LATERAL (
           SELECT p.status FROM approvals p
            WHERE p.application_id = a.application_id AND p.asset_id = a.id
            ORDER BY p.requested_at DESC, p.id DESC LIMIT 1
         ) latest_approval ON latest_approval.status = 'approved'
         WHERE a.application_id = ${applicationId}
           AND a.status IN ('approved', 'published')
         ORDER BY a.title, a.id LIMIT ${fetchLimit}`,
      this.sql<
        Array<{
          id: string;
          metric: string;
          unit: string;
          fresh_until: Date | null;
        }>
      >`
        SELECT m.id::text, m.metric, m.unit, o.fresh_until
          FROM metric_series m
          LEFT JOIN LATERAL (
            SELECT fresh_until FROM metric_observations
             WHERE application_id = m.application_id AND series_id = m.id
             ORDER BY window_end DESC, normalized_at DESC, id DESC LIMIT 1
          ) o ON true
         WHERE m.application_id = ${applicationId}
         ORDER BY m.metric, m.id LIMIT ${fetchLimit}`,
      this.sql<Array<{ configuration: unknown }>>`
        SELECT configuration FROM application_configurations
         WHERE application_id = ${applicationId}`,
    ]);
    const parsedConfiguration = configurations[0]
      ? ApplicationConfigurationSchema.safeParse(
          configurations[0].configuration,
        )
      : null;
    const configuration = parsedConfiguration?.success
      ? parsedConfiguration.data
      : null;
    return {
      campaigns: campaigns.slice(0, pageSize),
      creatives: creatives.slice(0, pageSize).map((row) => ({
        id: row.id,
        title: row.title,
        contentSha256: row.content_sha256,
      })),
      metrics: metrics.slice(0, pageSize).map((row) => ({
        id: row.id,
        metric: row.metric,
        unit: row.unit,
        freshUntil: row.fresh_until?.toISOString() ?? null,
      })),
      destinationHosts: configuration
        ? [
            ...new Set(
              [
                configuration.hosts.primary ?? configuration.publicHost ?? null,
                ...configuration.hosts.additional,
              ].filter((host): host is string => host !== null),
            ),
          ]
        : [],
      conversionEvents:
        configuration?.analytics.posthogEventSchema?.events ?? [],
      spendSemantics: Object.values(PAID_MEDIA_SPEND_SEMANTICS).map(
        ({ provider, revision }) => ({ provider, revision }),
      ),
      truncated: {
        campaigns: campaigns.length > pageSize,
        creatives: creatives.length > pageSize,
        metrics: metrics.length > pageSize,
      },
    };
  }

  async listSummaries(
    applicationId: string,
    limit: number,
  ): Promise<readonly PaidMediaDraftSummary[]> {
    const rows = await this.sql<
      Array<{
        application_id: string;
        draft_id: string;
        revision_id: string;
        revision: number;
        withdrawn: boolean;
        binding_id: string;
        campaign_id: string;
        currency: string;
        starts_at: Date;
        ends_at: Date;
        max_authorized_spend_micros: string;
        effective_worst_case_spend_micros: string;
        scheduled_days: number;
        created_at: Date;
      }>
    >`
      SELECT r.application_id::text, r.draft_id::text,
             r.id::text AS revision_id, r.revision,
             EXISTS (
               SELECT 1 FROM paid_media_draft_events e
                WHERE e.application_id = r.application_id
                  AND e.revision_id = r.id AND e.kind = 'withdrawn'
             ) AS withdrawn,
             r.binding_id::text, r.campaign_id::text, r.currency,
             r.starts_at, r.ends_at,
             r.max_authorized_spend_micros::text,
             s.effective_worst_case_spend_micros::text,
             s.scheduled_days, r.created_at
        FROM paid_media_draft_revisions r
        JOIN paid_media_draft_simulations s
          ON s.application_id = r.application_id AND s.revision_id = r.id
       WHERE r.application_id = ${applicationId}
         AND NOT EXISTS (
           SELECT 1 FROM paid_media_draft_revisions successor
            WHERE successor.application_id = r.application_id
              AND successor.supersedes_revision_id = r.id
         )
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT ${limit}
    `;
    return rows.map((row) => ({
      applicationId: row.application_id,
      draftId: row.draft_id,
      revisionId: row.revision_id,
      revision: row.revision,
      state: row.withdrawn ? "withdrawn" : "current",
      bindingId: row.binding_id,
      campaignId: row.campaign_id,
      currency: row.currency,
      startsAt: row.starts_at.toISOString(),
      endsAt: row.ends_at.toISOString(),
      maxAuthorizedSpendMicros: row.max_authorized_spend_micros,
      effectiveWorstCaseSpendMicros: row.effective_worst_case_spend_micros,
      scheduledDays: row.scheduled_days,
      createdAt: row.created_at.toISOString(),
    }));
  }

  async hydrate(
    applicationId: string,
    references: {
      campaignId: string;
      experimentId: string | null;
      assetIds: readonly string[];
      seriesIds: readonly string[];
    },
  ): Promise<PaidMediaDraftHydration> {
    const [application] = await this.sql<
      Array<{ company_id: string; status: string; configuration: unknown }>
    >`
      SELECT a.company_id::text, a.status::text, c.configuration
        FROM applications a
        JOIN application_configurations c ON c.application_id = a.id
       WHERE a.id = ${applicationId}
    `;
    const [campaign] = await this.sql<Array<{ name: string; status: string }>>`
      SELECT name, status::text FROM campaigns
       WHERE application_id = ${applicationId} AND id = ${references.campaignId}
    `;
    const experiment = references.experimentId
      ? await this.sql`
          SELECT 1 FROM campaign_experiments
           WHERE application_id = ${applicationId}
             AND campaign_id = ${references.campaignId}
             AND experiment_id = ${references.experimentId}
        `
      : [];
    const creatives = await this.sql<
      Array<{
        id: string;
        status: string;
        content_sha256: string;
        approval_status: string | null;
      }>
    >`
      SELECT a.id::text, a.status::text, a.content_sha256,
             (SELECT p.status::text FROM approvals p
               WHERE p.application_id = a.application_id AND p.asset_id = a.id
               ORDER BY p.requested_at DESC, p.id DESC LIMIT 1) AS approval_status
        FROM assets a
       WHERE a.application_id = ${applicationId}
         AND a.id = ANY(${[...references.assetIds]}::uuid[])
    `;
    const metrics = await this.sql<
      Array<{
        id: string;
        normalized_at: Date | null;
        fresh_until: Date | null;
      }>
    >`
      SELECT m.id::text, o.normalized_at, o.fresh_until
        FROM metric_series m
        LEFT JOIN LATERAL (
          SELECT normalized_at, fresh_until FROM metric_observations
           WHERE application_id = m.application_id AND series_id = m.id
           ORDER BY window_end DESC, normalized_at DESC, id DESC LIMIT 1
        ) o ON true
       WHERE m.application_id = ${applicationId}
         AND m.id = ANY(${[...references.seriesIds]}::uuid[])
    `;
    return {
      application: application
        ? {
            companyId: application.company_id,
            status: application.status,
            configuration: application.configuration,
          }
        : null,
      campaign: campaign
        ? { name: campaign.name, status: campaign.status }
        : null,
      experimentInCampaign: experiment.length > 0,
      creatives: creatives.map((row) => ({
        assetId: row.id,
        status: row.status,
        contentSha256: row.content_sha256,
        latestApprovalStatus: row.approval_status,
      })),
      metrics: metrics.map((row) => ({
        seriesId: row.id,
        latestNormalizedAt: row.normalized_at?.toISOString() ?? null,
        latestFreshUntil: row.fresh_until?.toISOString() ?? null,
      })),
    };
  }

  async findRequest(
    applicationId: string,
    requestId: string,
  ): Promise<PaidMediaDraftRequest | null> {
    return this.findRequestIn(this.sql, applicationId, requestId);
  }

  private async findRequestIn(
    sql: Sql | TransactionSql,
    applicationId: string,
    requestId: string,
  ): Promise<PaidMediaDraftRequest | null> {
    const revisions = await sql<RevisionRow[]>`
      ${revisionSelect(sql)}
       WHERE r.application_id = ${applicationId} AND r.request_id = ${requestId}
    `;
    if (revisions[0])
      return {
        kind: "revision",
        requestSha256: revisions[0].request_sha256,
        revision: mapRevision(revisions[0]),
      };
    const withdrawals = await sql<WithdrawalRow[]>`
      SELECT application_id::text, draft_id::text, revision_id::text,
             request_id::text, request_sha256, reason, created_by, created_at
        FROM paid_media_draft_events
       WHERE application_id = ${applicationId} AND request_id = ${requestId}
         AND kind = 'withdrawn'
    `;
    return withdrawals[0]
      ? {
          kind: "withdrawal",
          requestSha256: withdrawals[0].request_sha256,
          withdrawal: mapWithdrawal(withdrawals[0]),
        }
      : null;
  }

  /** Creates draft identity + revision 1, or replays an identical request. */
  create(
    input: PaidMediaDraftRevisionInput,
  ): Promise<{ revision: PaidMediaDraftRevision; replayed: boolean }> {
    return this.sql.begin(async (tx) => {
      const replay = await this.lockRequest(tx, input);
      if (replay) return { revision: replay, replayed: true };
      const draftId = randomUUID();
      await tx`
        INSERT INTO paid_media_drafts (
          application_id, id, company_id, binding_id, campaign_id, created_by
        ) VALUES (
          ${input.applicationId}, ${draftId}, ${input.companyId},
          ${input.spec.bindingId}, ${input.spec.campaignId}, ${input.createdBy}
        )
      `;
      const revision = await this.insertRevision(tx, input, draftId, 1, null);
      return { revision, replayed: false };
    });
  }

  /** Appends revision N+1 when the draft's current revision is `expected`. */
  append(
    input: PaidMediaDraftRevisionInput & {
      draftId: string;
      expectedCurrentRevision: number;
    },
  ): Promise<{ revision: PaidMediaDraftRevision; replayed: boolean }> {
    return this.sql.begin(async (tx) => {
      const replay = await this.lockRequest(tx, input);
      if (replay) return { revision: replay, replayed: true };
      const current = await this.lockCurrent(
        tx,
        input.applicationId,
        input.draftId,
        input.expectedCurrentRevision,
      );
      if (
        current.binding_id !== input.spec.bindingId ||
        current.campaign_id !== input.spec.campaignId
      )
        throw new PaidMediaDraftConflictError(
          "A draft's binding and campaign cannot change; create a new draft",
        );
      const revision = await this.insertRevision(
        tx,
        input,
        input.draftId,
        current.revision + 1,
        current.id,
      );
      return { revision, replayed: false };
    });
  }

  /** Additive, terminal withdrawal of the current revision. */
  withdraw(input: {
    applicationId: string;
    draftId: string;
    requestId: string;
    requestSha256: string;
    expectedCurrentRevision: number;
    reason: string;
    createdBy: string;
  }): Promise<{ withdrawal: PaidMediaDraftWithdrawal; replayed: boolean }> {
    return this.sql.begin(async (tx) => {
      await lock(
        tx,
        `paid-media-draft-request:${input.applicationId}:${input.requestId}`,
      );
      const existing = await this.findRequestIn(
        tx,
        input.applicationId,
        input.requestId,
      );
      if (existing) {
        if (
          existing.kind !== "withdrawal" ||
          existing.requestSha256 !== input.requestSha256
        )
          throw new PaidMediaDraftConflictError(
            "requestId was already used with different input",
          );
        return { withdrawal: existing.withdrawal, replayed: true };
      }
      const current = await this.lockCurrent(
        tx,
        input.applicationId,
        input.draftId,
        input.expectedCurrentRevision,
      );
      const [row] = await tx<WithdrawalRow[]>`
        INSERT INTO paid_media_draft_events (
          application_id, draft_id, revision_id, kind, request_id,
          request_sha256, reason, created_by
        ) VALUES (
          ${input.applicationId}, ${input.draftId}, ${current.id}, 'withdrawn',
          ${input.requestId}, ${input.requestSha256}, ${input.reason},
          ${input.createdBy}
        )
        RETURNING application_id::text, draft_id::text, revision_id::text,
                  request_id::text, request_sha256, reason, created_by, created_at
      `;
      if (!row) throw new Error("Withdrawal insert returned no row");
      return { withdrawal: mapWithdrawal(row), replayed: false };
    });
  }

  async history(
    applicationId: string,
    draftId: string,
  ): Promise<readonly PaidMediaDraftRevision[]> {
    const rows = await this.sql<RevisionRow[]>`
      ${revisionSelect(this.sql)}
       WHERE r.application_id = ${applicationId} AND r.draft_id = ${draftId}
       ORDER BY r.revision
    `;
    return rows.map(mapRevision);
  }

  async withdrawal(
    applicationId: string,
    draftId: string,
  ): Promise<PaidMediaDraftWithdrawal | null> {
    const [row] = await this.sql<WithdrawalRow[]>`
      SELECT application_id::text, draft_id::text, revision_id::text,
             request_id::text, request_sha256, reason, created_by, created_at
        FROM paid_media_draft_events
       WHERE application_id = ${applicationId} AND draft_id = ${draftId}
         AND kind = 'withdrawn'
    `;
    return row ? mapWithdrawal(row) : null;
  }

  /** Serializes one requestId and returns the replayed revision, if any. */
  private async lockRequest(
    tx: TransactionSql,
    input: PaidMediaDraftRevisionInput,
  ): Promise<PaidMediaDraftRevision | null> {
    await lock(
      tx,
      `paid-media-draft-request:${input.applicationId}:${input.requestId}`,
    );
    const existing = await this.findRequestIn(
      tx,
      input.applicationId,
      input.requestId,
    );
    if (!existing) return null;
    if (
      existing.kind !== "revision" ||
      existing.requestSha256 !== input.requestSha256
    )
      throw new PaidMediaDraftConflictError(
        "requestId was already used with different input",
      );
    return existing.revision;
  }

  private async lockCurrent(
    tx: TransactionSql,
    applicationId: string,
    draftId: string,
    expectedRevision: number,
  ) {
    await lock(tx, `paid-media-draft:${applicationId}:${draftId}`);
    const [current] = await tx<
      Array<{
        id: string;
        revision: number;
        binding_id: string;
        campaign_id: string;
        withdrawn: boolean;
      }>
    >`
      SELECT r.id::text, r.revision, r.binding_id::text, r.campaign_id::text,
             EXISTS (
               SELECT 1 FROM paid_media_draft_events e
                WHERE e.application_id = r.application_id
                  AND e.draft_id = r.draft_id
             ) AS withdrawn
        FROM paid_media_draft_revisions r
       WHERE r.application_id = ${applicationId} AND r.draft_id = ${draftId}
       ORDER BY r.revision DESC
       LIMIT 1
    `;
    if (!current)
      throw new PaidMediaDraftNotFoundError("Paid-media draft was not found");
    if (current.withdrawn)
      throw new PaidMediaDraftConflictError("Paid-media draft is withdrawn");
    if (current.revision !== expectedRevision)
      throw new PaidMediaDraftStaleRevisionError(
        expectedRevision,
        current.revision,
      );
    return current;
  }

  private async insertRevision(
    tx: TransactionSql,
    input: PaidMediaDraftRevisionInput,
    draftId: string,
    revisionNumber: number,
    supersedesRevisionId: string | null,
  ): Promise<PaidMediaDraftRevision> {
    const { spec, simulation } = input;
    if (
      simulation.decision !== "eligible" ||
      simulation.scheduledDays === null ||
      simulation.effectiveWorstCaseSpendMicros === null ||
      simulation.projectedBindingMonthSpendMicros === null
    )
      throw new Error("Only eligible simulations may be persisted");
    const revisionId = randomUUID();
    await tx`
      INSERT INTO paid_media_draft_revisions (
        application_id, id, company_id, draft_id, revision,
        supersedes_revision_id, binding_id, campaign_id, experiment_id,
        request_id, request_sha256, upstream_provider, account_identity,
        currency, reporting_timezone, starts_at, ends_at, daily_budget_micros,
        lifetime_budget_micros, max_authorized_spend_micros,
        spend_semantics_revision, spec, simulation_sha256, created_by
      ) VALUES (
        ${input.applicationId}, ${revisionId}, ${input.companyId}, ${draftId},
        ${revisionNumber}, ${supersedesRevisionId}, ${spec.bindingId},
        ${spec.campaignId}, ${spec.experimentId}, ${input.requestId},
        ${input.requestSha256}, ${input.upstreamProvider},
        ${input.accountIdentity}, ${input.currency}, ${input.reportingTimezone},
        ${spec.startsAt}, ${spec.endsAt}, ${spec.dailyBudgetMicros},
        ${spec.lifetimeBudgetMicros}, ${spec.maxAuthorizedSpendMicros},
        ${spec.spendSemanticsRevision}, ${tx.json(spec)},
        ${simulation.digest}, ${input.createdBy}
      )
    `;
    for (const [position, creative] of spec.creatives.entries())
      await tx`
        INSERT INTO paid_media_draft_revision_creatives (
          application_id, revision_id, asset_id, position, content_sha256
        ) VALUES (
          ${input.applicationId}, ${revisionId}, ${creative.assetId},
          ${position}, ${creative.contentSha256}
        )
      `;
    for (const [seriesId, role] of [
      [spec.primaryMetricSeriesId, "primary"],
      ...spec.guardrailMetricSeriesIds.map((id) => [id, "guardrail"]),
    ] as const)
      await tx`
        INSERT INTO paid_media_draft_revision_metrics (
          application_id, revision_id, series_id, role
        ) VALUES (${input.applicationId}, ${revisionId}, ${seriesId}, ${role})
      `;
    await tx`
      INSERT INTO paid_media_draft_simulations (
        application_id, revision_id, simulation_sha256, simulator_revision,
        policy_revision, decision, delivering, scheduled_days,
        effective_worst_case_spend_micros,
        projected_binding_month_spend_micros, result, budget_quote,
        budget_observed_at, budget_expires_at, evaluated_at
      ) VALUES (
        ${input.applicationId}, ${revisionId}, ${simulation.digest},
        ${simulation.simulatorRevision}, ${input.policyRevision},
        ${simulation.decision}, ${simulation.delivering},
        ${simulation.scheduledDays},
        ${simulation.effectiveWorstCaseSpendMicros},
        ${simulation.projectedBindingMonthSpendMicros},
        ${tx.json(simulation)}, ${tx.json(input.budgetQuote)},
        ${input.budgetQuote.observedAt}, ${input.budgetQuote.expiresAt},
        ${input.evaluatedAt}
      )
    `;
    const [row] = await tx<RevisionRow[]>`
      ${revisionSelect(tx)}
       WHERE r.application_id = ${input.applicationId} AND r.id = ${revisionId}
    `;
    if (!row) throw new Error("Revision insert returned no row");
    return mapRevision(row);
  }
}
