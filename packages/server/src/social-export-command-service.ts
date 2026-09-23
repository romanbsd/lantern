import {
  ApplicationIdSchema,
  CampaignIdSchema,
  SocialExportPackageRequestSchema,
  SocialManualPublicationRequestSchema,
  type SocialExportPackage,
  type SocialExportPackageRevision,
  type SocialManualPublication,
} from "@lantern/contracts";
import type { SocialExportStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";

export class SocialExportCommandService {
  constructor(
    private readonly audit: AuditRecorder,
    private readonly socialExports?: SocialExportStore,
  ) {}
  private socialExportStore(): SocialExportStore {
    if (!this.socialExports)
      throw new Error("Social export packages are unavailable");
    return this.socialExports;
  }

  async listSocialExportPackages(
    rawApplicationId: string,
    rawCampaignId: string,
  ): Promise<readonly SocialExportPackage[]> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const campaignId = CampaignIdSchema.parse(rawCampaignId);
    return this.socialExportStore().listByCampaign(applicationId, campaignId);
  }
  async createSocialExportPackage(
    rawApplicationId: string,
    rawRequest: unknown,
    actorId: string,
  ): Promise<SocialExportPackageRevision> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const request = SocialExportPackageRequestSchema.parse(rawRequest);
    const revision = await this.socialExportStore().create(
      applicationId,
      request,
      actorId,
    );
    await this.audit({
      eventType: "social_export.revision_created",
      message: "Social export package revision created",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        packageId: revision.packageId,
        revision: revision.revision,
        campaignId: revision.campaignId,
        deliverableId: revision.deliverableId,
        constraintPackKey: revision.constraintPack.key,
        constraintPackRevision: revision.constraintPack.revision,
        sha256: revision.sha256,
        requestId: request.requestId,
      },
    });
    return revision;
  }
  async archiveSocialPublication(
    rawApplicationId: string,
    packageId: string,
    revision: number,
    rawRequest: unknown,
    actorId: string,
  ): Promise<SocialManualPublication> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const request = SocialManualPublicationRequestSchema.parse(rawRequest);
    const publication = await this.socialExportStore().archiveManualPublication(
      applicationId,
      packageId,
      revision,
      request,
      actorId,
    );
    await this.audit({
      eventType: "social_export.manual_publication_archived",
      message: "Manual publication archived against an exact package revision",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        packageId: publication.packageId,
        revision: publication.revision,
        packageSha256: publication.packageSha256,
        evidenceId: publication.evidenceId,
        requestId: request.requestId,
      },
    });
    return publication;
  }
}
