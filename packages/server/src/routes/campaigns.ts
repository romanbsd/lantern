import { Router } from "express";
import {
  ApplicationIdSchema,
  CampaignDeliverableIdSchema,
  CampaignDeliverableLinkRequestSchema,
  CampaignIdSchema,
  CampaignStatusRequestSchema,
  CreateCampaignRequestSchema,
} from "@lantern/contracts";
import type { CampaignStore } from "@lantern/db";
import { operatorFrom } from "../http.js";
import type { OperatorCommandService } from "../operator-command-service.js";

export function createCampaignsRouter(
  store: CampaignStore,
  commands: OperatorCommandService,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    response.json(await store.snapshot(applicationId));
  });

  router.post<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const input = CreateCampaignRequestSchema.parse(request.body);
    const campaign = await commands.createCampaign(
      applicationId,
      input,
      operatorFrom(response).id,
    );
    response.status(201).json(campaign);
  });

  router.post<{ applicationId: string; campaignId: string }>(
    "/:campaignId/transitions",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const campaignId = CampaignIdSchema.parse(request.params.campaignId);
      const input = CampaignStatusRequestSchema.parse(request.body);
      response
        .status(201)
        .json(
          await commands.transitionCampaign(
            applicationId,
            campaignId,
            input,
            operatorFrom(response).id,
          ),
        );
    },
  );

  router.put<{
    applicationId: string;
    campaignId: string;
    deliverableId: string;
  }>(
    "/:campaignId/deliverables/:deliverableId/links",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const campaignId = CampaignIdSchema.parse(request.params.campaignId);
      const deliverableId = CampaignDeliverableIdSchema.parse(
        request.params.deliverableId,
      );
      const input = CampaignDeliverableLinkRequestSchema.parse(request.body);
      response.json(
        await commands.linkCampaignDeliverable(
          applicationId,
          campaignId,
          deliverableId,
          input,
          operatorFrom(response).id,
        ),
      );
    },
  );

  return router;
}
