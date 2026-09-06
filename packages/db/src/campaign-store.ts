import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import {
  CampaignDeliverableLinkRequestSchema,
  CampaignSchema,
  CampaignSnapshotSchema,
  CampaignStatusRequestSchema,
  CreateCampaignRequestSchema,
  type Campaign,
  type CampaignDeliverable,
  type CampaignDeliverableLinkRequest,
  type CampaignDeliverableReadiness,
  type CampaignSnapshot,
  type CampaignStatus,
  type CampaignStatusRequest,
  type CreateCampaignRequest,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import { insertCompanyEvent } from "./company-event-store.js";

export type CampaignActor = { id: string };

export interface CampaignStore {
  snapshot(applicationId: string): Promise<CampaignSnapshot>;
  snapshots(
    applicationIds: readonly string[],
  ): Promise<ReadonlyMap<string, CampaignSnapshot>>;
  create(
    applicationId: string,
    request: CreateCampaignRequest,
    actor: CampaignActor,
  ): Promise<Campaign>;
  transition(
    applicationId: string,
    campaignId: string,
    request: CampaignStatusRequest,
    actor: CampaignActor,
  ): Promise<Campaign>;
  linkDeliverable(
    applicationId: string,
    campaignId: string,
    deliverableId: string,
    request: CampaignDeliverableLinkRequest,
    actor: CampaignActor,
  ): Promise<Campaign>;
}

export class CampaignNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CampaignNotFoundError";
  }
}

export class CampaignConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CampaignConflictError";
  }
}

export class CampaignReferenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CampaignReferenceError";
  }
}

type CampaignRow = {
  application_id: string;
  id: string;
  name: string;
  status: CampaignStatus;
  version: number;
  brief: unknown;
  starts_at: Date | string | null;
  ends_at: Date | string | null;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
};

type DeliverableRow = {
  application_id: string;
  id: string;
  campaign_id: string;
  name: string;
  channel: "web" | "store" | "lifecycle" | "social";
  format: string;
  brief: string;
  risk: "low" | "medium" | "high" | "prohibited";
  distribution: unknown;
  target_metric: unknown;
  due_at: Date | string | null;
  asset_id: string | null;
  asset_revision_id: string | null;
  run_id: string | null;
  external_action_id: string | null;
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
  asset_status: string | null;
  current_content_sha256: string | null;
  linked_content_sha256: string | null;
  approval_status: "pending" | "approved" | "rejected" | null;
  external_action_status: string | null;
};

type ReferenceRow = {
  application_id: string;
  campaign_id: string;
  reference_id: string;
};

type MutationRow = {
  request_sha256: string;
  campaign_id: string;
  deliverable_id: string | null;
  kind: "create" | "status" | "link";
};

const statusTransitions: Readonly<
  Record<CampaignStatus, readonly CampaignStatus[]>
> = {
  draft: ["active", "cancelled"],
  active: ["paused", "completed", "cancelled"],
  paused: ["active", "completed", "cancelled"],
  completed: [],
  cancelled: [],
};

export class PostgresCampaignStore implements CampaignStore {
  constructor(private readonly sql: Sql) {}

  snapshot(applicationId: string): Promise<CampaignSnapshot> {
    return snapshotWith(this.sql, applicationId);
  }

  snapshots(
    applicationIds: readonly string[],
  ): Promise<ReadonlyMap<string, CampaignSnapshot>> {
    return snapshotManyWith(this.sql, applicationIds);
  }

  async create(
    applicationId: string,
    rawRequest: CreateCampaignRequest,
    actor: CampaignActor,
  ): Promise<Campaign> {
    const request = CreateCampaignRequestSchema.parse(rawRequest);
    const requestSha256 = canonicalSha256(request);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const repeated = await existingMutation(
        tx,
        applicationId,
        request.requestId,
        requestSha256,
        "create",
      );
      if (repeated)
        return requireCampaign(tx, applicationId, repeated.campaign_id);

      const companyId = await requireReferences(tx, applicationId, request);
      const campaignId = randomUUID();
      const now = new Date().toISOString();
      await tx`
        INSERT INTO campaigns (
          application_id, id, name, status, version, brief, starts_at, ends_at,
          created_by, created_at, updated_at
        ) VALUES (
          ${applicationId}, ${campaignId}, ${request.name}, 'draft', 1,
          ${tx.json(request.brief)}, ${request.startsAt}, ${request.endsAt},
          ${actor.id}, ${now}, ${now}
        )
      `;
      await tx`
        INSERT INTO campaign_opportunities
          (application_id, campaign_id, opportunity_id)
        SELECT ${applicationId}, ${campaignId}, id
          FROM unnest(${request.opportunityIds}::uuid[]) AS id
      `;
      await tx`
        INSERT INTO campaign_hypotheses
          (application_id, campaign_id, hypothesis_id)
        SELECT ${applicationId}, ${campaignId}, id
          FROM unnest(${request.hypothesisIds}::uuid[]) AS id
      `;
      if (request.experimentIds.length > 0) {
        await tx`
          INSERT INTO campaign_experiments
            (application_id, campaign_id, experiment_id)
          SELECT ${applicationId}, ${campaignId}, id
            FROM unnest(${request.experimentIds}::uuid[]) AS id
        `;
      }
      for (const item of request.deliverables) {
        await tx`
          INSERT INTO campaign_deliverables (
            application_id, id, campaign_id, name, channel, format, brief,
            risk, distribution, target_metric, due_at, version, created_at,
            updated_at
          ) VALUES (
            ${applicationId}, ${randomUUID()}, ${campaignId}, ${item.name},
            ${item.channel}, ${item.format}, ${item.brief}, ${item.risk},
            ${tx.json(item.distribution)}, ${tx.json(item.targetMetric)},
            ${item.dueAt}, 1, ${now}, ${now}
          )
        `;
      }
      await recordMutation(
        tx,
        applicationId,
        request.requestId,
        requestSha256,
        campaignId,
        null,
        "create",
      );
      await insertCompanyEvent(tx, {
        companyId,
        applicationId,
        runId: null,
        eventType: "campaign.created",
        aggregateType: "campaign",
        aggregateId: campaignId,
        idempotencyKey: request.requestId,
        payload: {
          actorId: actor.id,
          deliverableCount: request.deliverables.length,
          hypothesisIds: request.hypothesisIds,
          opportunityIds: request.opportunityIds,
        },
        occurredAt: now,
      });
      return requireCampaign(tx, applicationId, campaignId);
    });
  }

  async transition(
    applicationId: string,
    campaignId: string,
    rawRequest: CampaignStatusRequest,
    actor: CampaignActor,
  ): Promise<Campaign> {
    const request = CampaignStatusRequestSchema.parse(rawRequest);
    const requestSha256 = canonicalSha256({ campaignId, ...request });
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const repeated = await existingMutation(
        tx,
        applicationId,
        request.requestId,
        requestSha256,
        "status",
      );
      if (repeated) return requireCampaign(tx, applicationId, campaignId);
      const rows = await tx<CampaignRow[]>`
        SELECT * FROM campaigns
         WHERE application_id = ${applicationId} AND id = ${campaignId}
         FOR UPDATE
      `;
      const current = rows[0];
      if (!current) throw new CampaignNotFoundError("Campaign was not found");
      if (current.version !== request.expectedVersion) {
        throw new CampaignConflictError("Campaign version changed");
      }
      if (!statusTransitions[current.status].includes(request.status)) {
        throw new CampaignConflictError(
          `Campaign cannot transition from ${current.status} to ${request.status}`,
        );
      }
      if (request.status === "completed") {
        const campaign = await requireCampaign(tx, applicationId, campaignId);
        const incomplete = campaign.deliverables.filter(
          (item) => item.readiness.state !== "distributed",
        );
        if (incomplete.length > 0) {
          throw new CampaignConflictError(
            "Campaign cannot complete until every deliverable is distributed",
          );
        }
      }
      const now = new Date().toISOString();
      await tx`
        UPDATE campaigns
           SET status = ${request.status}, version = version + 1,
               updated_at = ${now}
         WHERE application_id = ${applicationId} AND id = ${campaignId}
      `;
      await recordMutation(
        tx,
        applicationId,
        request.requestId,
        requestSha256,
        campaignId,
        null,
        "status",
      );
      const companyId = await companyFor(tx, applicationId);
      await insertCompanyEvent(tx, {
        companyId,
        applicationId,
        runId: null,
        eventType: "campaign.status_changed",
        aggregateType: "campaign",
        aggregateId: campaignId,
        idempotencyKey: request.requestId,
        payload: {
          actorId: actor.id,
          fromStatus: current.status,
          reason: request.reason,
          toStatus: request.status,
        },
        occurredAt: now,
      });
      return requireCampaign(tx, applicationId, campaignId);
    });
  }

  async linkDeliverable(
    applicationId: string,
    campaignId: string,
    deliverableId: string,
    rawRequest: CampaignDeliverableLinkRequest,
    actor: CampaignActor,
  ): Promise<Campaign> {
    const request = CampaignDeliverableLinkRequestSchema.parse(rawRequest);
    const requestSha256 = canonicalSha256({
      campaignId,
      deliverableId,
      ...request,
    });
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const repeated = await existingMutation(
        tx,
        applicationId,
        request.requestId,
        requestSha256,
        "link",
      );
      if (repeated) {
        if (repeated.deliverable_id !== deliverableId) {
          throw new CampaignConflictError("Campaign request ID was reused");
        }
        return requireCampaign(tx, applicationId, campaignId);
      }
      const rows = await tx<Array<{ version: number }>>`
        SELECT version FROM campaign_deliverables
         WHERE application_id = ${applicationId}
           AND campaign_id = ${campaignId} AND id = ${deliverableId}
         FOR UPDATE
      `;
      const current = rows[0];
      if (!current)
        throw new CampaignNotFoundError("Campaign deliverable was not found");
      if (current.version !== request.expectedVersion) {
        throw new CampaignConflictError("Campaign deliverable version changed");
      }
      await requireLinkReferences(tx, applicationId, request);
      const now = new Date().toISOString();
      await tx`
        UPDATE campaign_deliverables
           SET asset_id = ${request.assetId},
               asset_revision_id = ${request.assetRevisionId},
               run_id = ${request.runId},
               external_action_id = ${request.externalActionId},
               version = version + 1, updated_at = ${now}
         WHERE application_id = ${applicationId}
           AND campaign_id = ${campaignId} AND id = ${deliverableId}
      `;
      await recordMutation(
        tx,
        applicationId,
        request.requestId,
        requestSha256,
        campaignId,
        deliverableId,
        "link",
      );
      const companyId = await companyFor(tx, applicationId);
      await insertCompanyEvent(tx, {
        companyId,
        applicationId,
        runId: request.runId,
        eventType: "campaign.deliverable_linked",
        aggregateType: "campaign_deliverable",
        aggregateId: deliverableId,
        idempotencyKey: request.requestId,
        payload: {
          actorId: actor.id,
          assetId: request.assetId,
          assetRevisionId: request.assetRevisionId,
          campaignId,
          externalActionId: request.externalActionId,
          runId: request.runId,
        },
        occurredAt: now,
      });
      return requireCampaign(tx, applicationId, campaignId);
    });
  }
}

async function snapshotWith(
  sql: Sql,
  applicationId: string,
): Promise<CampaignSnapshot> {
  const snapshots = await snapshotManyWith(sql, [applicationId]);
  return snapshots.get(applicationId) ?? { campaigns: [] };
}

async function snapshotManyWith(
  sql: Sql,
  applicationIds: readonly string[],
): Promise<ReadonlyMap<string, CampaignSnapshot>> {
  if (applicationIds.length === 0) return new Map();
  const [
    campaignRows,
    deliverableRows,
    opportunityRows,
    hypothesisRows,
    experimentRows,
  ] = await Promise.all([
    sql<CampaignRow[]>`
        SELECT * FROM campaigns
         WHERE application_id = ANY(${applicationIds}::uuid[])
         ORDER BY application_id, updated_at DESC, id
      `,
    sql<DeliverableRow[]>`
        SELECT deliverable.*,
               asset.status::text AS asset_status,
               asset.content_sha256 AS current_content_sha256,
               revision.content_sha256 AS linked_content_sha256,
               approval.status::text AS approval_status,
               action.status AS external_action_status
          FROM campaign_deliverables deliverable
          LEFT JOIN assets asset
            ON asset.application_id = deliverable.application_id
           AND asset.id = deliverable.asset_id
          LEFT JOIN asset_revisions revision
            ON revision.application_id = deliverable.application_id
           AND revision.id = deliverable.asset_revision_id
          LEFT JOIN LATERAL (
            SELECT status FROM approvals
             WHERE application_id = deliverable.application_id
               AND asset_id = deliverable.asset_id
             ORDER BY requested_at DESC, id DESC LIMIT 1
          ) approval ON true
          LEFT JOIN external_actions action
            ON action.application_id = deliverable.application_id
           AND action.id = deliverable.external_action_id
         WHERE deliverable.application_id = ANY(${applicationIds}::uuid[])
         ORDER BY deliverable.application_id, deliverable.campaign_id,
                  deliverable.due_at NULLS LAST,
                  deliverable.channel, deliverable.name, deliverable.id
      `,
    sql<ReferenceRow[]>`
      SELECT application_id, campaign_id, opportunity_id::text AS reference_id
        FROM campaign_opportunities
       WHERE application_id = ANY(${applicationIds}::uuid[])
       ORDER BY application_id, campaign_id, opportunity_id
    `,
    sql<ReferenceRow[]>`
      SELECT application_id, campaign_id, hypothesis_id::text AS reference_id
        FROM campaign_hypotheses
       WHERE application_id = ANY(${applicationIds}::uuid[])
       ORDER BY application_id, campaign_id, hypothesis_id
    `,
    sql<ReferenceRow[]>`
      SELECT application_id, campaign_id, experiment_id::text AS reference_id
        FROM campaign_experiments
       WHERE application_id = ANY(${applicationIds}::uuid[])
       ORDER BY application_id, campaign_id, experiment_id
    `,
  ]);
  const deliverables = groupDeliverables(deliverableRows);
  const opportunities = groupReferences(opportunityRows);
  const hypotheses = groupReferences(hypothesisRows);
  const experiments = groupReferences(experimentRows);
  return new Map(
    applicationIds.map((applicationId) => [
      applicationId,
      CampaignSnapshotSchema.parse({
        campaigns: campaignRows
          .filter((row) => row.application_id === applicationId)
          .map((row) => ({
            id: row.id,
            applicationId: row.application_id,
            name: row.name,
            status: row.status,
            version: row.version,
            brief: row.brief,
            opportunityIds:
              opportunities.get(scoped(row.application_id, row.id)) ?? [],
            hypothesisIds:
              hypotheses.get(scoped(row.application_id, row.id)) ?? [],
            experimentIds:
              experiments.get(scoped(row.application_id, row.id)) ?? [],
            startsAt: iso(row.starts_at),
            endsAt: iso(row.ends_at),
            deliverables:
              deliverables.get(scoped(row.application_id, row.id)) ?? [],
            createdBy: row.created_by,
            createdAt: iso(row.created_at),
            updatedAt: iso(row.updated_at),
          })),
      }),
    ]),
  );
}

function groupReferences(rows: readonly ReferenceRow[]): Map<string, string[]> {
  const grouped = new Map<string, string[]>();
  for (const row of rows) {
    const key = scoped(row.application_id, row.campaign_id);
    const values = grouped.get(key) ?? [];
    values.push(row.reference_id);
    grouped.set(key, values);
  }
  return grouped;
}

function groupDeliverables(
  rows: readonly DeliverableRow[],
): Map<string, CampaignDeliverable[]> {
  const grouped = new Map<string, CampaignDeliverable[]>();
  for (const row of rows) {
    const key = scoped(row.application_id, row.campaign_id);
    const values = grouped.get(key) ?? [];
    values.push(
      CampaignSchema.shape.deliverables.element.parse({
        id: row.id,
        applicationId: row.application_id,
        campaignId: row.campaign_id,
        name: row.name,
        channel: row.channel,
        format: row.format,
        brief: row.brief,
        risk: row.risk,
        distribution: row.distribution,
        targetMetric: row.target_metric,
        dueAt: iso(row.due_at),
        assetId: row.asset_id,
        assetRevisionId: row.asset_revision_id,
        runId: row.run_id,
        externalActionId: row.external_action_id,
        version: row.version,
        readiness: readiness(row),
        createdAt: iso(row.created_at),
        updatedAt: iso(row.updated_at),
      }),
    );
    grouped.set(key, values);
  }
  return grouped;
}

function readiness(row: DeliverableRow): CampaignDeliverableReadiness {
  const issues: string[] = [];
  let state: CampaignDeliverableReadiness["state"] = "unassigned";
  if (row.asset_id) {
    if (
      !row.linked_content_sha256 ||
      row.linked_content_sha256 !== row.current_content_sha256
    ) {
      state = "drifted";
      issues.push("The linked asset revision is not the current asset content");
    } else if (
      row.asset_status === "quality_rejected" ||
      row.approval_status === "rejected"
    ) {
      state = "blocked";
      issues.push("The asset failed review or approval");
    } else if (
      row.external_action_status === "succeeded" ||
      row.asset_status === "published"
    ) {
      state = "distributed";
    } else if (
      row.external_action_status &&
      ["failed", "dead_letter"].includes(row.external_action_status)
    ) {
      state = "blocked";
      issues.push("The linked external action failed");
    } else if (
      row.approval_status === "approved" ||
      row.asset_status === "approved"
    ) {
      state = "approved";
    } else if (
      row.approval_status === "pending" ||
      row.asset_status === "pending_approval"
    ) {
      state = "pending_approval";
    } else if (row.asset_status === "draft") {
      state = "needs_review";
    } else {
      state = "draft";
    }
  }
  return {
    state,
    issues,
    assetStatus: row.asset_status,
    currentContentSha256: row.current_content_sha256,
    linkedContentSha256: row.linked_content_sha256,
    approvalStatus: row.approval_status,
    externalActionStatus: row.external_action_status,
  };
}

async function requireCampaign(
  sql: Sql,
  applicationId: string,
  campaignId: string,
): Promise<Campaign> {
  const snapshot = await snapshotWith(sql, applicationId);
  const campaign = snapshot.campaigns.find((item) => item.id === campaignId);
  if (!campaign) throw new CampaignNotFoundError("Campaign was not found");
  return campaign;
}

async function existingMutation(
  sql: Sql,
  applicationId: string,
  requestId: string,
  requestSha256: string,
  kind: MutationRow["kind"],
): Promise<MutationRow | null> {
  const rows = await sql<MutationRow[]>`
    SELECT request_sha256, campaign_id, deliverable_id, kind
      FROM campaign_mutations
     WHERE application_id = ${applicationId} AND request_id = ${requestId}
  `;
  const row = rows[0];
  if (!row) return null;
  if (row.request_sha256 !== requestSha256 || row.kind !== kind) {
    throw new CampaignConflictError(
      "Campaign request ID was reused with different input",
    );
  }
  return row;
}

function recordMutation(
  sql: Sql,
  applicationId: string,
  requestId: string,
  requestSha256: string,
  campaignId: string,
  deliverableId: string | null,
  kind: MutationRow["kind"],
): Promise<unknown> {
  return sql`
    INSERT INTO campaign_mutations (
      application_id, request_id, request_sha256, campaign_id,
      deliverable_id, kind
    ) VALUES (
      ${applicationId}, ${requestId}, ${requestSha256}, ${campaignId},
      ${deliverableId}, ${kind}
    )
  `;
}

async function requireReferences(
  sql: Sql,
  applicationId: string,
  request: CreateCampaignRequest,
): Promise<string> {
  const companyId = await companyFor(sql, applicationId);
  const [opportunities, hypotheses, experiments, connectedHypotheses] =
    await Promise.all([
      countReferences(
        sql,
        "opportunities",
        applicationId,
        request.opportunityIds,
      ),
      countReferences(sql, "hypotheses", applicationId, request.hypothesisIds),
      countCampaignExperiments(
        sql,
        applicationId,
        request.experimentIds,
        request.hypothesisIds,
      ),
      sql<Array<{ count: number }>>`
        SELECT count(DISTINCT hypothesis_id)::int AS count
          FROM hypothesis_opportunities
         WHERE application_id = ${applicationId}
           AND hypothesis_id = ANY(${request.hypothesisIds}::uuid[])
           AND opportunity_id = ANY(${request.opportunityIds}::uuid[])
      `,
    ]);
  if (
    opportunities !== new Set(request.opportunityIds).size ||
    hypotheses !== new Set(request.hypothesisIds).size ||
    experiments !== new Set(request.experimentIds).size ||
    connectedHypotheses[0]?.count !== new Set(request.hypothesisIds).size
  ) {
    throw new CampaignReferenceError(
      "Campaign references must exist in the application and hypotheses must derive from selected opportunities",
    );
  }
  return companyId;
}

async function countReferences(
  sql: Sql,
  table: "opportunities" | "hypotheses" | "experiments",
  applicationId: string,
  ids: readonly string[],
): Promise<number> {
  if (ids.length === 0) return 0;
  const rows = await sql<Array<{ count: number }>>`
    SELECT count(*)::int AS count FROM ${sql(table)}
     WHERE application_id = ${applicationId} AND id = ANY(${ids}::uuid[])
  `;
  return rows[0]?.count ?? 0;
}

async function countCampaignExperiments(
  sql: Sql,
  applicationId: string,
  experimentIds: readonly string[],
  hypothesisIds: readonly string[],
): Promise<number> {
  if (experimentIds.length === 0) return 0;
  const rows = await sql<Array<{ count: number }>>`
    SELECT count(*)::int AS count FROM experiments
     WHERE application_id = ${applicationId}
       AND id = ANY(${experimentIds}::uuid[])
       AND hypothesis_id = ANY(${hypothesisIds}::uuid[])
  `;
  return rows[0]?.count ?? 0;
}

async function requireLinkReferences(
  sql: Sql,
  applicationId: string,
  request: CampaignDeliverableLinkRequest,
): Promise<void> {
  const checks: Promise<number>[] = [];
  if (request.assetId && request.assetRevisionId) {
    checks.push(
      countLinkedReference(
        sql,
        "asset_revisions",
        applicationId,
        request.assetRevisionId,
        request.assetId,
      ),
    );
  }
  if (request.runId)
    checks.push(
      countReference(sql, "agent_runs", applicationId, request.runId),
    );
  if (request.externalActionId) {
    checks.push(
      countReference(
        sql,
        "external_actions",
        applicationId,
        request.externalActionId,
      ),
    );
  }
  const results = await Promise.all(checks);
  if (results.some((count) => count !== 1)) {
    throw new CampaignReferenceError(
      "Deliverable links must belong to the same application",
    );
  }
}

async function countReference(
  sql: Sql,
  table: "agent_runs" | "external_actions",
  applicationId: string,
  id: string,
): Promise<number> {
  const rows = await sql<Array<{ count: number }>>`
    SELECT count(*)::int AS count FROM ${sql(table)}
     WHERE application_id = ${applicationId} AND id = ${id}
  `;
  return rows[0]?.count ?? 0;
}

async function countLinkedReference(
  sql: Sql,
  table: "asset_revisions",
  applicationId: string,
  id: string,
  assetId: string,
): Promise<number> {
  const rows = await sql<Array<{ count: number }>>`
    SELECT count(*)::int AS count FROM ${sql(table)}
     WHERE application_id = ${applicationId} AND id = ${id} AND asset_id = ${assetId}
  `;
  return rows[0]?.count ?? 0;
}

async function companyFor(sql: Sql, applicationId: string): Promise<string> {
  const rows = await sql<Array<{ company_id: string }>>`
    SELECT company_id FROM applications WHERE id = ${applicationId} FOR SHARE
  `;
  const companyId = rows[0]?.company_id;
  if (!companyId) throw new CampaignReferenceError("Application was not found");
  return companyId;
}

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function scoped(applicationId: string, campaignId: string): string {
  return `${applicationId}:${campaignId}`;
}
