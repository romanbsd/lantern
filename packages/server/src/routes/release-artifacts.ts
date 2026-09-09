import { Router } from "express";
import { z } from "zod";
import {
  ApplicationIdSchema,
  CampaignIdSchema,
  RegisterReleaseArtifactRequestSchema,
  ReleaseArtifactIdSchema,
  VerifyReleaseArtifactRequestSchema,
} from "@lantern/contracts";
import type { ReleaseArtifactStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { operatorFrom } from "../http.js";

const ListReleaseArtifactsQuerySchema = z
  .object({ campaignId: CampaignIdSchema.optional() })
  .strict();

export function createReleaseArtifactsRouter(
  store: ReleaseArtifactStore,
  audit: AuditRecorder,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const query = ListReleaseArtifactsQuerySchema.parse(request.query);
    response.json({
      artifacts: await store.list(applicationId, query.campaignId),
    });
  });

  router.post<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const actorId = operatorFrom(response).id;
    const artifact = await store.register(
      applicationId,
      RegisterReleaseArtifactRequestSchema.parse(request.body),
      actorId,
    );
    await audit({
      eventType: "release_artifact.registered",
      message: "Release artifact registered",
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        artifactId: artifact.id,
        campaignId: artifact.campaignId,
        platform: artifact.platform,
        version: artifact.version,
        build: artifact.build,
        sha256: artifact.sha256,
      },
    });
    response.status(201).json(artifact);
  });

  router.post<{ applicationId: string; artifactId: string }>(
    "/:artifactId/verifications",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const artifactId = ReleaseArtifactIdSchema.parse(
        request.params.artifactId,
      );
      const actorId = operatorFrom(response).id;
      const artifact = await store.verify(
        applicationId,
        artifactId,
        VerifyReleaseArtifactRequestSchema.parse(request.body),
        actorId,
      );
      await audit({
        eventType: `release_artifact.${artifact.status}`,
        message: `Release artifact ${artifact.status}`,
        applicationId,
        actor: { kind: "human", id: actorId },
        metadata: {
          artifactId: artifact.id,
          campaignId: artifact.campaignId,
          platform: artifact.platform,
          revision: artifact.revision,
        },
      });
      response.status(201).json(artifact);
    },
  );

  return router;
}
