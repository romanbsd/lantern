import {
  ApplicationIdSchema,
  CreateReleaseTrainRequestSchema,
  RecordReleaseTrainGuardrailSampleRequestSchema,
  ReleaseTrainCommandRequestSchema,
  ReleaseTrainIdSchema,
  ReleaseTrainObservationRequestSchema,
  RequestReleaseTrainRollbackAuthorizationRequestSchema,
} from "@lantern/contracts";
import { Router } from "express";
import { operatorFrom } from "../http.js";
import type { ReleaseTrainCommandService } from "../release-train-command-service.js";

export function createReleaseTrainsRouter(
  commands: Pick<
    ReleaseTrainCommandService,
    | "listReleaseTrains"
    | "createReleaseTrain"
    | "getReleaseTrain"
    | "commandReleaseTrain"
    | "recordReleaseTrainObservation"
    | "recordReleaseTrainGuardrailSample"
    | "requestReleaseTrainRollbackAuthorization"
  >,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    response.json({
      trains: await commands.listReleaseTrains(applicationId),
    });
  });

  router.post<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const result = await commands.createReleaseTrain(
      applicationId,
      CreateReleaseTrainRequestSchema.parse(request.body),
      operatorFrom(response).id,
    );
    response.status(201).json(result);
  });

  router.get<{ applicationId: string; trainId: string }>(
    "/:trainId",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const trainId = ReleaseTrainIdSchema.parse(request.params.trainId);
      const detail = await commands.getReleaseTrain(applicationId, trainId);
      if (!detail) {
        response.status(404).json({ error: "ReleaseTrainNotFound" });
        return;
      }
      response.json(detail);
    },
  );

  router.post<{ applicationId: string; trainId: string }>(
    "/:trainId/commands",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const trainId = ReleaseTrainIdSchema.parse(request.params.trainId);
      const result = await commands.commandReleaseTrain(
        applicationId,
        trainId,
        ReleaseTrainCommandRequestSchema.parse(request.body),
        operatorFrom(response).id,
      );
      response.status(201).json(result);
    },
  );

  router.post<{ applicationId: string; trainId: string }>(
    "/:trainId/observations",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const trainId = ReleaseTrainIdSchema.parse(request.params.trainId);
      const result = await commands.recordReleaseTrainObservation(
        applicationId,
        trainId,
        ReleaseTrainObservationRequestSchema.parse(request.body),
        operatorFrom(response).id,
      );
      response.status(201).json(result);
    },
  );

  router.post<{ applicationId: string; trainId: string }>(
    "/:trainId/guardrail-samples",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const trainId = ReleaseTrainIdSchema.parse(request.params.trainId);
      const result = await commands.recordReleaseTrainGuardrailSample(
        applicationId,
        trainId,
        RecordReleaseTrainGuardrailSampleRequestSchema.parse(request.body),
        operatorFrom(response).id,
      );
      response.status(201).json(result);
    },
  );

  router.post<{ applicationId: string; trainId: string }>(
    "/:trainId/rollback-authorization",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const trainId = ReleaseTrainIdSchema.parse(request.params.trainId);
      const result = await commands.requestReleaseTrainRollbackAuthorization(
        applicationId,
        trainId,
        RequestReleaseTrainRollbackAuthorizationRequestSchema.parse(
          request.body,
        ),
        operatorFrom(response).id,
      );
      response.status(201).json(result);
    },
  );

  return router;
}
