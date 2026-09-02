import {
  AssetSchema,
  PublishRequestSchema,
  type Asset,
  type Publication,
  type PublishRequest,
} from "@lantern/contracts";
import { normalizeError, type LanternLogger } from "@lantern/observability";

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
    private readonly logger?: LanternLogger,
  ) {}

  async publish(rawRequest: PublishRequest): Promise<Publication> {
    const request = PublishRequestSchema.parse(rawRequest);
    const claim = await this.repository.claim(request);
    if (claim.status === "completed") {
      this.logger?.info(
        {
          eventType: "publication.idempotent_replay",
          applicationId: request.applicationId,
          assetId: request.assetId,
          publicationId: claim.publication.id,
        },
        "Returning an existing publication for an idempotent request",
      );
      return claim.publication;
    }

    const asset = AssetSchema.parse(claim.asset);
    if (
      asset.applicationId !== request.applicationId ||
      asset.id !== request.assetId
    ) {
      throw new PublicationPolicyError(
        "Claimed asset does not belong to the publish request application",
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
      this.logger?.info(
        {
          eventType: "publication.started",
          applicationId: request.applicationId,
          assetId: request.assetId,
        },
        "Publication started",
      );
      const result = await this.publisher.publish(
        asset,
        request.idempotencyKey,
      );
      const publication = await this.repository.complete(request, result);
      this.logger?.info(
        {
          eventType: "publication.completed",
          applicationId: request.applicationId,
          assetId: request.assetId,
          publicationId: publication.id,
          provider: result.provider,
        },
        "Publication completed",
      );
      return publication;
    } catch (error) {
      const code = error instanceof Error ? error.name : "UnknownPublishError";
      try {
        await this.repository.fail(request, code);
      } catch (recordingError) {
        this.logger?.error(
          {
            err: normalizeError(recordingError),
            originalError: normalizeError(error),
            eventType: "publication.failure_recording_failed",
            applicationId: request.applicationId,
            assetId: request.assetId,
          },
          "Publication failed and its failure state could not be recorded",
        );
        throw new AggregateError(
          [normalizeError(error), normalizeError(recordingError)],
          "Publication failed and its failure state could not be recorded",
          { cause: recordingError },
        );
      }
      this.logger?.error(
        {
          err: normalizeError(error),
          eventType: "publication.failed",
          applicationId: request.applicationId,
          assetId: request.assetId,
          failureCode: code,
        },
        "Publication failed",
      );
      throw error;
    }
  }
}
