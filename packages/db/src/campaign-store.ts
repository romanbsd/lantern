import { randomUUID } from "node:crypto";
import { addDays } from "date-fns";
import type { Sql } from "postgres";
import {
  ApplicationCampaignTemplateSchema,
  CampaignCalendarRequestSchema,
  CampaignDeliverableLinkRequestSchema,
  CampaignSchema,
  CampaignSnapshotSchema,
  CampaignStatusRequestSchema,
  CampaignTemplateSnapshotSchema,
  CreateApplicationCampaignTemplateRequestSchema,
  CreateCampaignRequestSchema,
  CreatePublicCampaignTemplateRequestSchema,
  DistributionPlanSchema,
  InstantiateCampaignTemplateRequestSchema,
  PublicCampaignTemplateSchema,
  type ApplicationCampaignTemplate,
  type Campaign,
  type CampaignCalendarRequest,
  type CampaignDeliverable,
  type CampaignDeliverableLinkRequest,
  type CampaignDeliverableReadiness,
  type CampaignSnapshot,
  type CampaignStatus,
  type CampaignStatusRequest,
  type CampaignTemplateBlueprint,
  type CampaignTemplateParameter,
  type CampaignTemplateSnapshot,
  type CampaignTemplateValues,
  type CreateApplicationCampaignTemplateRequest,
  type CreateCampaignRequest,
  type CreatePublicCampaignTemplateRequest,
  type InstantiateCampaignTemplateRequest,
  type PublicCampaignTemplate,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import { insertCompanyEvent } from "./company-event-store.js";

export type CampaignActor = { id: string };

export interface CampaignStore {
  snapshot(applicationId: string): Promise<CampaignSnapshot>;
  snapshots(
    applicationIds: readonly string[],
  ): Promise<ReadonlyMap<string, CampaignSnapshot>>;
  templates(applicationId: string): Promise<CampaignTemplateSnapshot>;
  templateSnapshots(
    applicationIds: readonly string[],
  ): Promise<ReadonlyMap<string, CampaignTemplateSnapshot>>;
  createPublicTemplate(
    applicationId: string,
    request: CreatePublicCampaignTemplateRequest,
    actor: CampaignActor,
  ): Promise<PublicCampaignTemplate>;
  createApplicationTemplate(
    applicationId: string,
    request: CreateApplicationCampaignTemplateRequest,
    actor: CampaignActor,
  ): Promise<ApplicationCampaignTemplate>;
  instantiate(
    applicationId: string,
    request: InstantiateCampaignTemplateRequest,
    actor: CampaignActor,
  ): Promise<Campaign>;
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
  updateCalendar(
    applicationId: string,
    campaignId: string,
    request: CampaignCalendarRequest,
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
  kind: "create" | "status" | "link" | "calendar" | "instantiate";
};

type PublicTemplateRow = {
  company_id: string;
  id: string;
  template_key: string;
  parameters: unknown;
  blueprint: unknown;
  version: number;
  request_id: string;
  request_sha256: string;
  created_by: string;
  created_at: Date | string;
};

type ApplicationTemplateRow = {
  application_id: string;
  id: string;
  name: string;
  parameters: unknown;
  blueprint: unknown;
  defaults: unknown;
  version: number;
  request_id: string;
  request_sha256: string;
  created_by: string;
  created_at: Date | string;
};

type TemplateUseRow = {
  application_id: string;
  campaign_id: string;
  scope: "public" | "application";
  template_id: string;
  template_version: number;
  template_sha256: string;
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

  async templates(applicationId: string): Promise<CampaignTemplateSnapshot> {
    const snapshots = await this.templateSnapshots([applicationId]);
    const snapshot = snapshots.get(applicationId);
    if (!snapshot)
      throw new CampaignReferenceError("Application was not found");
    return snapshot;
  }

  templateSnapshots(
    applicationIds: readonly string[],
  ): Promise<ReadonlyMap<string, CampaignTemplateSnapshot>> {
    return templateSnapshotsWith(this.sql, applicationIds);
  }

  async createPublicTemplate(
    applicationId: string,
    rawRequest: CreatePublicCampaignTemplateRequest,
    actor: CampaignActor,
  ): Promise<PublicCampaignTemplate> {
    const request = CreatePublicCampaignTemplateRequestSchema.parse(rawRequest);
    const requestSha256 = canonicalSha256(request);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const companyId = await companyFor(tx, applicationId);
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`campaign-template:public:${companyId}:${request.requestId}`}, 0))`;
      const existing = await tx<PublicTemplateRow[]>`
        SELECT * FROM public_campaign_templates
         WHERE company_id = ${companyId} AND request_id = ${request.requestId}
      `;
      if (existing[0]) {
        if (existing[0].request_sha256 !== requestSha256) {
          throw new CampaignConflictError(
            "Public template request ID was reused with different input",
          );
        }
        return mapPublicTemplate(existing[0]);
      }
      const id = randomUUID();
      const now = new Date().toISOString();
      const rows = await tx<PublicTemplateRow[]>`
        INSERT INTO public_campaign_templates (
          company_id, id, template_key, parameters, blueprint, version,
          request_id, request_sha256, created_by, created_at
        ) VALUES (
          ${companyId}, ${id}, ${request.key}, ${tx.json(request.parameters)},
          ${tx.json(request.blueprint)}, 1, ${request.requestId},
          ${requestSha256}, ${actor.id}, ${now}
        ) ON CONFLICT (company_id, template_key) DO NOTHING RETURNING *
      `;
      if (!rows[0]) {
        throw new CampaignConflictError("Public template key already exists");
      }
      await insertCompanyEvent(tx, {
        companyId,
        applicationId,
        runId: null,
        eventType: "campaign_template.public_created",
        aggregateType: "campaign_template",
        aggregateId: id,
        idempotencyKey: request.requestId,
        payload: { actorId: actor.id, key: request.key },
        occurredAt: now,
      });
      return mapPublicTemplate(rows[0]);
    });
  }

  async createApplicationTemplate(
    applicationId: string,
    rawRequest: CreateApplicationCampaignTemplateRequest,
    actor: CampaignActor,
  ): Promise<ApplicationCampaignTemplate> {
    const request =
      CreateApplicationCampaignTemplateRequestSchema.parse(rawRequest);
    const requestSha256 = canonicalSha256(request);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const companyId = await companyFor(tx, applicationId);
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`campaign-template:application:${applicationId}:${request.requestId}`}, 0))`;
      const existing = await tx<ApplicationTemplateRow[]>`
        SELECT * FROM application_campaign_templates
         WHERE application_id = ${applicationId}
           AND request_id = ${request.requestId}
      `;
      if (existing[0]) {
        if (existing[0].request_sha256 !== requestSha256) {
          throw new CampaignConflictError(
            "Application template request ID was reused with different input",
          );
        }
        return mapApplicationTemplate(existing[0]);
      }
      const id = randomUUID();
      const now = new Date().toISOString();
      const rows = await tx<ApplicationTemplateRow[]>`
        INSERT INTO application_campaign_templates (
          application_id, id, name, parameters, blueprint, defaults, version,
          request_id, request_sha256, created_by, created_at
        ) VALUES (
          ${applicationId}, ${id}, ${request.name},
          ${tx.json(request.parameters)}, ${tx.json(request.blueprint)},
          ${tx.json(request.defaults)}, 1, ${request.requestId},
          ${requestSha256}, ${actor.id}, ${now}
        ) ON CONFLICT (application_id, name) DO NOTHING RETURNING *
      `;
      if (!rows[0]) {
        throw new CampaignConflictError(
          "Application template name already exists",
        );
      }
      await insertCompanyEvent(tx, {
        companyId,
        applicationId,
        runId: null,
        eventType: "campaign_template.application_created",
        aggregateType: "campaign_template",
        aggregateId: id,
        idempotencyKey: request.requestId,
        payload: { actorId: actor.id, name: request.name },
        occurredAt: now,
      });
      return mapApplicationTemplate(rows[0]);
    });
  }

  async instantiate(
    applicationId: string,
    rawRequest: InstantiateCampaignTemplateRequest,
    actor: CampaignActor,
  ): Promise<Campaign> {
    const request = InstantiateCampaignTemplateRequestSchema.parse(rawRequest);
    const requestSha256 = canonicalSha256(request);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const repeated = await existingMutation(
        tx,
        applicationId,
        request.requestId,
        requestSha256,
        "instantiate",
      );
      if (repeated)
        return requireCampaign(tx, applicationId, repeated.campaign_id);
      const companyId = await companyFor(tx, applicationId);
      const template = await loadTemplate(
        tx,
        companyId,
        applicationId,
        request.scope,
        request.templateId,
      );
      const values = {
        ...(template.scope === "application" ? template.defaults : {}),
        ...request.values,
      };
      assertTemplateValues(template.parameters, values);
      const createRequest = materializeTemplate(
        request,
        template.blueprint,
        values,
      );
      await requireReferences(tx, applicationId, createRequest);
      const campaignId = await insertCampaign(
        tx,
        applicationId,
        createRequest,
        actor,
      );
      const templateSha256 = canonicalSha256(
        template.scope === "application"
          ? {
              parameters: template.parameters,
              blueprint: template.blueprint,
              defaults: template.defaults,
            }
          : {
              parameters: template.parameters,
              blueprint: template.blueprint,
            },
      );
      const publicTemplateId =
        request.scope === "public" ? request.templateId : null;
      const applicationTemplateId =
        request.scope === "application" ? request.templateId : null;
      const now = new Date().toISOString();
      await tx`
        INSERT INTO campaign_template_instantiations (
          application_id, campaign_id, company_id, scope, public_template_id,
          application_template_id, template_version, template_sha256,
          instantiated_at
        ) VALUES (
          ${applicationId}, ${campaignId}, ${companyId}, ${request.scope},
          ${publicTemplateId}, ${applicationTemplateId}, ${template.version},
          ${templateSha256}, ${now}
        )
      `;
      await recordMutation(
        tx,
        applicationId,
        request.requestId,
        requestSha256,
        campaignId,
        null,
        "instantiate",
      );
      await insertCompanyEvent(tx, {
        companyId,
        applicationId,
        runId: null,
        eventType: "campaign.instantiated",
        aggregateType: "campaign",
        aggregateId: campaignId,
        idempotencyKey: request.requestId,
        payload: {
          actorId: actor.id,
          templateId: request.templateId,
          templateScope: request.scope,
          templateVersion: template.version,
        },
        occurredAt: now,
      });
      return requireCampaign(tx, applicationId, campaignId);
    });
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
      const campaignId = await insertCampaign(
        tx,
        applicationId,
        request,
        actor,
      );
      const now = new Date().toISOString();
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

  async updateCalendar(
    applicationId: string,
    campaignId: string,
    rawRequest: CampaignCalendarRequest,
    actor: CampaignActor,
  ): Promise<Campaign> {
    const request = CampaignCalendarRequestSchema.parse(rawRequest);
    const requestSha256 = canonicalSha256({ campaignId, ...request });
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const repeated = await existingMutation(
        tx,
        applicationId,
        request.requestId,
        requestSha256,
        "calendar",
      );
      if (repeated) return requireCampaign(tx, applicationId, campaignId);
      const campaignRows = await tx<CampaignRow[]>`
        SELECT * FROM campaigns
         WHERE application_id = ${applicationId} AND id = ${campaignId}
         FOR UPDATE
      `;
      const campaign = campaignRows[0];
      if (!campaign) throw new CampaignNotFoundError("Campaign was not found");
      if (campaign.version !== request.expectedVersion) {
        throw new CampaignConflictError("Campaign version changed");
      }
      if (["completed", "cancelled"].includes(campaign.status)) {
        throw new CampaignConflictError(
          "Terminal campaign calendars cannot change",
        );
      }
      const ids = request.deliverables.map((item) => item.id);
      const rows = await tx<
        Array<{ id: string; version: number; distribution: unknown }>
      >`
        SELECT id, version, distribution FROM campaign_deliverables
         WHERE application_id = ${applicationId} AND campaign_id = ${campaignId}
           AND id = ANY(${ids}::uuid[])
         ORDER BY id FOR UPDATE
      `;
      if (rows.length !== ids.length) {
        throw new CampaignReferenceError(
          "Calendar deliverables must belong to the campaign application",
        );
      }
      const byId = new Map(rows.map((row) => [row.id, row]));
      for (const item of request.deliverables) {
        if (byId.get(item.id)?.version !== item.expectedVersion) {
          throw new CampaignConflictError(
            "Campaign deliverable version changed",
          );
        }
      }
      const now = new Date().toISOString();
      await tx`
        UPDATE campaigns SET starts_at = ${request.startsAt},
          ends_at = ${request.endsAt}, version = version + 1,
          updated_at = ${now}
         WHERE application_id = ${applicationId} AND id = ${campaignId}
      `;
      for (const item of request.deliverables) {
        const current = byId.get(item.id);
        if (!current) {
          throw new CampaignReferenceError(
            "Calendar deliverables must belong to the campaign application",
          );
        }
        const distribution = DistributionPlanSchema.parse(current.distribution);
        await tx`
          UPDATE campaign_deliverables
             SET due_at = ${item.dueAt},
                 distribution = ${tx.json({
                   ...distribution,
                   scheduledAt: item.scheduledAt,
                 })},
                 version = version + 1, updated_at = ${now}
           WHERE application_id = ${applicationId}
             AND campaign_id = ${campaignId} AND id = ${item.id}
        `;
      }
      await recordMutation(
        tx,
        applicationId,
        request.requestId,
        requestSha256,
        campaignId,
        null,
        "calendar",
      );
      const companyId = await companyFor(tx, applicationId);
      await insertCompanyEvent(tx, {
        companyId,
        applicationId,
        runId: null,
        eventType: "campaign.calendar_changed",
        aggregateType: "campaign",
        aggregateId: campaignId,
        idempotencyKey: request.requestId,
        payload: {
          actorId: actor.id,
          deliverableIds: ids,
          endsAt: request.endsAt,
          startsAt: request.startsAt,
        },
        occurredAt: now,
      });
      return requireCampaign(tx, applicationId, campaignId);
    });
  }
}

async function templateSnapshotsWith(
  sql: Sql,
  applicationIds: readonly string[],
): Promise<ReadonlyMap<string, CampaignTemplateSnapshot>> {
  if (applicationIds.length === 0) return new Map();
  const applications = await sql<Array<{ id: string; company_id: string }>>`
    SELECT id::text, company_id::text FROM applications
     WHERE id = ANY(${applicationIds}::uuid[]) ORDER BY id
  `;
  const companyIds = [...new Set(applications.map((row) => row.company_id))];
  const [publicRows, applicationRows] = await Promise.all([
    sql<PublicTemplateRow[]>`
      SELECT * FROM public_campaign_templates
       WHERE company_id = ANY(${companyIds}::uuid[])
       ORDER BY company_id, template_key, id
    `,
    sql<ApplicationTemplateRow[]>`
      SELECT * FROM application_campaign_templates
       WHERE application_id = ANY(${applicationIds}::uuid[])
       ORDER BY application_id, name, id
    `,
  ]);
  return new Map(
    applications.map((application) => [
      application.id,
      CampaignTemplateSnapshotSchema.parse({
        publicTemplates: publicRows
          .filter((row) => row.company_id === application.company_id)
          .map(mapPublicTemplate),
        applicationTemplates: applicationRows
          .filter((row) => row.application_id === application.id)
          .map(mapApplicationTemplate),
      }),
    ]),
  );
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
    templateUseRows,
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
    sql<TemplateUseRow[]>`
      SELECT application_id, campaign_id, scope,
             COALESCE(public_template_id, application_template_id)::text AS template_id,
             template_version, template_sha256
        FROM campaign_template_instantiations
       WHERE application_id = ANY(${applicationIds}::uuid[])
       ORDER BY application_id, campaign_id
    `,
  ]);
  const deliverables = groupDeliverables(deliverableRows);
  const opportunities = groupReferences(opportunityRows);
  const hypotheses = groupReferences(hypothesisRows);
  const experiments = groupReferences(experimentRows);
  const templateUses = new Map(
    templateUseRows.map((row) => [
      scoped(row.application_id, row.campaign_id),
      {
        scope: row.scope,
        templateId: row.template_id,
        version: row.template_version,
        sha256: row.template_sha256,
      },
    ]),
  );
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
            templateSource:
              templateUses.get(scoped(row.application_id, row.id)) ?? null,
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
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`campaign:${applicationId}:${requestId}`}, 0))`;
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

async function insertCampaign(
  sql: Sql,
  applicationId: string,
  request: CreateCampaignRequest,
  actor: CampaignActor,
): Promise<string> {
  const campaignId = randomUUID();
  const now = new Date().toISOString();
  await sql`
    INSERT INTO campaigns (
      application_id, id, name, status, version, brief, starts_at, ends_at,
      created_by, created_at, updated_at
    ) VALUES (
      ${applicationId}, ${campaignId}, ${request.name}, 'draft', 1,
      ${sql.json(request.brief)}, ${request.startsAt}, ${request.endsAt},
      ${actor.id}, ${now}, ${now}
    )
  `;
  await sql`
    INSERT INTO campaign_opportunities
      (application_id, campaign_id, opportunity_id)
    SELECT ${applicationId}, ${campaignId}, id
      FROM unnest(${request.opportunityIds}::uuid[]) AS id
  `;
  await sql`
    INSERT INTO campaign_hypotheses
      (application_id, campaign_id, hypothesis_id)
    SELECT ${applicationId}, ${campaignId}, id
      FROM unnest(${request.hypothesisIds}::uuid[]) AS id
  `;
  if (request.experimentIds.length > 0) {
    await sql`
      INSERT INTO campaign_experiments
        (application_id, campaign_id, experiment_id)
      SELECT ${applicationId}, ${campaignId}, id
        FROM unnest(${request.experimentIds}::uuid[]) AS id
    `;
  }
  for (const item of request.deliverables) {
    await sql`
      INSERT INTO campaign_deliverables (
        application_id, id, campaign_id, name, channel, format, brief,
        risk, distribution, target_metric, due_at, version, created_at,
        updated_at
      ) VALUES (
        ${applicationId}, ${randomUUID()}, ${campaignId}, ${item.name},
        ${item.channel}, ${item.format}, ${item.brief}, ${item.risk},
        ${sql.json(item.distribution)}, ${sql.json(item.targetMetric)},
        ${item.dueAt}, 1, ${now}, ${now}
      )
    `;
  }
  return campaignId;
}

function mapPublicTemplate(row: PublicTemplateRow): PublicCampaignTemplate {
  return PublicCampaignTemplateSchema.parse({
    scope: "public",
    id: row.id,
    key: row.template_key,
    parameters: row.parameters,
    blueprint: row.blueprint,
    version: row.version,
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
  });
}

function mapApplicationTemplate(
  row: ApplicationTemplateRow,
): ApplicationCampaignTemplate {
  return ApplicationCampaignTemplateSchema.parse({
    scope: "application",
    applicationId: row.application_id,
    id: row.id,
    name: row.name,
    parameters: row.parameters,
    blueprint: row.blueprint,
    defaults: row.defaults,
    version: row.version,
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
  });
}

async function loadTemplate(
  sql: Sql,
  companyId: string,
  applicationId: string,
  scope: "public" | "application",
  templateId: string,
): Promise<PublicCampaignTemplate | ApplicationCampaignTemplate> {
  if (scope === "public") {
    const rows = await sql<PublicTemplateRow[]>`
      SELECT * FROM public_campaign_templates
       WHERE company_id = ${companyId} AND id = ${templateId}
    `;
    if (rows[0]) return mapPublicTemplate(rows[0]);
  } else {
    const rows = await sql<ApplicationTemplateRow[]>`
      SELECT * FROM application_campaign_templates
       WHERE application_id = ${applicationId} AND id = ${templateId}
    `;
    if (rows[0]) return mapApplicationTemplate(rows[0]);
  }
  throw new CampaignReferenceError(
    "Campaign template is not available to this application",
  );
}

function assertTemplateValues(
  parameters: readonly CampaignTemplateParameter[],
  values: CampaignTemplateValues,
): void {
  const kinds = new Map(
    parameters.map((parameter) => [parameter.key, parameter.kind]),
  );
  for (const [key, value] of Object.entries(values)) {
    const kind = kinds.get(key);
    const matches =
      (kind === "text" && typeof value === "string") ||
      (kind === "number" && typeof value === "number") ||
      (kind === "text_list" && Array.isArray(value));
    if (!matches) {
      throw new CampaignReferenceError(
        `Template value ${key} is undeclared or has the wrong type`,
      );
    }
  }
  const missing = parameters.filter(
    (parameter) => values[parameter.key] === undefined,
  );
  if (missing.length > 0) {
    throw new CampaignReferenceError(
      `Template values are missing: ${missing.map((item) => item.key).join(", ")}`,
    );
  }
}

function materializeTemplate(
  request: InstantiateCampaignTemplateRequest,
  blueprint: CampaignTemplateBlueprint,
  values: CampaignTemplateValues,
): CreateCampaignRequest {
  const startsAt = new Date(request.startsAt);
  const atOffset = (offset: number | null): string | null =>
    offset === null ? null : addDays(startsAt, offset).toISOString();
  return CreateCampaignRequestSchema.parse({
    requestId: request.requestId,
    name: templateText(values, blueprint.campaignNameParameter),
    brief: {
      objective: templateText(values, blueprint.objectiveParameter),
      audience: templateText(values, blueprint.audienceParameter),
      message: templateText(values, blueprint.messageParameter),
      offer:
        blueprint.offerParameter === null
          ? null
          : templateText(values, blueprint.offerParameter),
      constraints:
        blueprint.constraintsParameter === null
          ? []
          : templateTextList(values, blueprint.constraintsParameter),
    },
    opportunityIds: request.opportunityIds,
    hypothesisIds: request.hypothesisIds,
    experimentIds: request.experimentIds,
    startsAt: request.startsAt,
    endsAt:
      blueprint.durationDays === null
        ? null
        : addDays(startsAt, blueprint.durationDays).toISOString(),
    deliverables: blueprint.deliverables.map((item) => ({
      name: templateText(values, item.nameParameter),
      channel: item.channel,
      format: item.format,
      brief: templateText(values, item.briefParameter),
      risk: item.risk,
      distribution: {
        destination: templateText(values, item.destinationParameter),
        locale: templateText(values, item.localeParameter),
        scheduledAt: atOffset(item.scheduledOffsetDays),
        notes: "",
      },
      targetMetric: {
        metricKey: templateText(values, item.metricKeyParameter),
        direction: item.direction,
        baseline:
          item.baselineParameter === null
            ? null
            : templateNumber(values, item.baselineParameter),
        target: templateNumber(values, item.targetParameter),
        unit: templateText(values, item.unitParameter),
      },
      dueAt: atOffset(item.dueOffsetDays),
    })),
  });
}

function templateText(values: CampaignTemplateValues, key: string): string {
  const value = values[key];
  if (typeof value !== "string") {
    throw new CampaignReferenceError(`Template value ${key} must be text`);
  }
  return value;
}

function templateNumber(values: CampaignTemplateValues, key: string): number {
  const value = values[key];
  if (typeof value !== "number") {
    throw new CampaignReferenceError(`Template value ${key} must be numeric`);
  }
  return value;
}

function templateTextList(
  values: CampaignTemplateValues,
  key: string,
): string[] {
  const value = values[key];
  if (!Array.isArray(value)) {
    throw new CampaignReferenceError(
      `Template value ${key} must be a text list`,
    );
  }
  return value;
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
