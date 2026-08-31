import {
  AssetSchema,
  PublishRequestSchema,
  type Asset,
  type Publication,
  type PublishRequest,
} from "@lantern/contracts";

export type PublishProviderResult = {
  provider: "payload";
  providerPublicationId: string;
  canonicalUrl: string;
  publishedAt: string;
};

export interface Publisher {
  publish(asset: Asset, idempotencyKey: string): Promise<PublishProviderResult>;
}

export type PublishClaim =
  | { status: "claimed"; asset: Asset }
  | { status: "retry"; asset: Asset }
  | { status: "completed"; publication: Publication };

export interface PublicationRepository {
  claim(request: PublishRequest): Promise<PublishClaim>;
  complete(
    request: PublishRequest,
    result: PublishProviderResult,
  ): Promise<Publication>;
  fail(request: PublishRequest, errorCode: string): Promise<void>;
}

export class PublicationPolicyError extends Error {
  override readonly name = "PublicationPolicyError";
}

export class PublicationCoordinator {
  constructor(
    private readonly repository: PublicationRepository,
    private readonly publisher: Publisher,
  ) {}

  async publish(rawRequest: PublishRequest): Promise<Publication> {
    const request = PublishRequestSchema.parse(rawRequest);
    const claim = await this.repository.claim(request);
    if (claim.status === "completed") return claim.publication;

    const asset = AssetSchema.parse(claim.asset);
    if (asset.projectId !== request.projectId || asset.id !== request.assetId) {
      throw new PublicationPolicyError(
        "Claimed asset does not belong to the publish request project",
      );
    }
    if (asset.status !== "approved") {
      throw new PublicationPolicyError(
        "Only an approved asset may be published",
      );
    }
    if (asset.risk === "prohibited" || asset.risk === "high") {
      throw new PublicationPolicyError(
        "High-risk or prohibited assets cannot be published in L1 mode",
      );
    }

    try {
      const result = await this.publisher.publish(
        asset,
        request.idempotencyKey,
      );
      return await this.repository.complete(request, result);
    } catch (error) {
      const code = error instanceof Error ? error.name : "UnknownPublishError";
      await this.repository.fail(request, code);
      throw error;
    }
  }
}
