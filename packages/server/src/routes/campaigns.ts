import { Router } from "express";
import {
  ApplicationIdSchema,
  CampaignDeliverableIdSchema,
  CampaignDeliverableLinkRequestSchema,
  CampaignCalendarRequestSchema,
  CampaignIdSchema,
  CampaignStatusRequestSchema,
  CreateApplicationCampaignTemplateRequestSchema,
  CreateCampaignRequestSchema,
  CreatePublicCampaignTemplateRequestSchema,
  InstantiateCampaignTemplateRequestSchema,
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

  router.get<{ applicationId: string }>(
    "/templates",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      response.json(await store.templates(applicationId));
    },
  );

  router.post<{ applicationId: string }>(
    "/templates/public",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const input = CreatePublicCampaignTemplateRequestSchema.parse(
        request.body,
      );
      response
        .status(201)
        .json(
          await commands.createPublicCampaignTemplate(
            applicationId,
            input,
            operatorFrom(response).id,
          ),
        );
    },
  );

  router.post<{ applicationId: string }>(
    "/templates/application",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const input = CreateApplicationCampaignTemplateRequestSchema.parse(
        request.body,
      );
      response
        .status(201)
        .json(
          await commands.createApplicationCampaignTemplate(
            applicationId,
            input,
            operatorFrom(response).id,
          ),
        );
    },
  );

  router.post<{ applicationId: string }>(
    "/from-template",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const input = InstantiateCampaignTemplateRequestSchema.parse(
        request.body,
      );
      response
        .status(201)
        .json(
          await commands.instantiateCampaignTemplate(
            applicationId,
            input,
            operatorFrom(response).id,
          ),
        );
    },
  );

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

  router.put<{ applicationId: string; campaignId: string }>(
    "/:campaignId/calendar",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const campaignId = CampaignIdSchema.parse(request.params.campaignId);
      const input = CampaignCalendarRequestSchema.parse(request.body);
      response.json(
        await commands.updateCampaignCalendar(
          applicationId,
          campaignId,
          input,
          operatorFrom(response).id,
        ),
      );
    },
  );

  return router;
}
