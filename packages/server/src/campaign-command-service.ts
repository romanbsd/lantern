import {
  ApplicationIdSchema,
  CreateCampaignRequestSchema,
  CampaignStatusRequestSchema,
  CampaignDeliverableLinkRequestSchema,
  CampaignCalendarRequestSchema,
  CreateApplicationCampaignTemplateRequestSchema,
  CreatePublicCampaignTemplateRequestSchema,
  InstantiateCampaignTemplateRequestSchema,
  type ApplicationCampaignTemplate,
  type Campaign,
  type CampaignCalendarRequest,
  type CreateCampaignRequest,
  type CreateApplicationCampaignTemplateRequest,
  type CreatePublicCampaignTemplateRequest,
  type CampaignStatusRequest,
  type CampaignDeliverableLinkRequest,
  type InstantiateCampaignTemplateRequest,
  type PublicCampaignTemplate,
} from "@lantern/contracts";
import type { CampaignStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";

export class CampaignCommandService {
  constructor(
    private readonly audit: AuditRecorder,
    private readonly campaigns?: CampaignStore,
  ) {}
  private campaignStore(): CampaignStore {
    if (!this.campaigns) throw new Error("Campaign planning is not configured");
    return this.campaigns;
  }

  async createCampaign(
    applicationId: string,
    rawInput: CreateCampaignRequest,
    actorId: string,
  ): Promise<Campaign> {
    const input = CreateCampaignRequestSchema.parse(rawInput);
    const campaign = await this.campaignStore().create(
      ApplicationIdSchema.parse(applicationId),
      input,
      { id: actorId },
    );
    await this.audit({
      eventType: "campaign.created",
      message: "Campaign plan created",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        campaignId: campaign.id,
        deliverableCount: campaign.deliverables.length,
        requestId: input.requestId,
      },
    });
    return campaign;
  }
  async transitionCampaign(
    applicationId: string,
    campaignId: string,
    rawInput: CampaignStatusRequest,
    actorId: string,
  ): Promise<Campaign> {
    const input = CampaignStatusRequestSchema.parse(rawInput);
    const campaign = await this.campaignStore().transition(
      ApplicationIdSchema.parse(applicationId),
      campaignId,
      input,
      { id: actorId },
    );
    await this.audit({
      eventType: "campaign.status_changed",
      message: "Campaign status changed",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        campaignId,
        requestId: input.requestId,
        status: campaign.status,
        version: campaign.version,
      },
    });
    return campaign;
  }
  async linkCampaignDeliverable(
    applicationId: string,
    campaignId: string,
    deliverableId: string,
    rawInput: CampaignDeliverableLinkRequest,
    actorId: string,
  ): Promise<Campaign> {
    const input = CampaignDeliverableLinkRequestSchema.parse(rawInput);
    const campaign = await this.campaignStore().linkDeliverable(
      ApplicationIdSchema.parse(applicationId),
      campaignId,
      deliverableId,
      input,
      { id: actorId },
    );
    const deliverable = campaign.deliverables.find(
      (item) => item.id === deliverableId,
    );
    await this.audit({
      eventType: "campaign.deliverable_linked",
      message: "Campaign deliverable provenance links changed",
      applicationId,
      runId: input.runId,
      actor: { kind: "human", id: actorId },
      metadata: {
        assetId: input.assetId,
        campaignId,
        deliverableId,
        readiness: deliverable?.readiness.state,
        requestId: input.requestId,
      },
    });
    return campaign;
  }
  async createPublicCampaignTemplate(
    applicationId: string,
    rawInput: CreatePublicCampaignTemplateRequest,
    actorId: string,
  ): Promise<PublicCampaignTemplate> {
    const input = CreatePublicCampaignTemplateRequestSchema.parse(rawInput);
    const template = await this.campaignStore().createPublicTemplate(
      ApplicationIdSchema.parse(applicationId),
      input,
      { id: actorId },
    );
    await this.audit({
      eventType: "campaign_template.public_created",
      message: "Public placeholder-only campaign template created",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { requestId: input.requestId, templateId: template.id },
    });
    return template;
  }
  async createApplicationCampaignTemplate(
    applicationId: string,
    rawInput: CreateApplicationCampaignTemplateRequest,
    actorId: string,
  ): Promise<ApplicationCampaignTemplate> {
    const input =
      CreateApplicationCampaignTemplateRequestSchema.parse(rawInput);
    const template = await this.campaignStore().createApplicationTemplate(
      ApplicationIdSchema.parse(applicationId),
      input,
      { id: actorId },
    );
    await this.audit({
      eventType: "campaign_template.application_created",
      message: "Application-private campaign template created",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: { requestId: input.requestId, templateId: template.id },
    });
    return template;
  }
  async instantiateCampaignTemplate(
    applicationId: string,
    rawInput: InstantiateCampaignTemplateRequest,
    actorId: string,
  ): Promise<Campaign> {
    const input = InstantiateCampaignTemplateRequestSchema.parse(rawInput);
    const campaign = await this.campaignStore().instantiate(
      ApplicationIdSchema.parse(applicationId),
      input,
      { id: actorId },
    );
    await this.audit({
      eventType: "campaign.instantiated",
      message: "Campaign instantiated from a reusable template",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        campaignId: campaign.id,
        requestId: input.requestId,
        templateId: input.templateId,
        templateScope: input.scope,
      },
    });
    return campaign;
  }
  async updateCampaignCalendar(
    applicationId: string,
    campaignId: string,
    rawInput: CampaignCalendarRequest,
    actorId: string,
  ): Promise<Campaign> {
    const input = CampaignCalendarRequestSchema.parse(rawInput);
    const campaign = await this.campaignStore().updateCalendar(
      ApplicationIdSchema.parse(applicationId),
      campaignId,
      input,
      { id: actorId },
    );
    await this.audit({
      eventType: "campaign.calendar_changed",
      message: "Campaign calendar changed atomically",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        campaignId,
        deliverableIds: input.deliverables.map((item) => item.id),
        requestId: input.requestId,
      },
    });
    return campaign;
  }
}
