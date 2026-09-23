import { Router } from "express";
import {
  CreateApplicationRequestSchema,
  ApplicationBudgetPatchSchema,
  ApplicationControlsPatchSchema,
  ApplicationIdSchema,
  ApplicationLifecycleTransitionRequestSchema,
  UpdateApplicationConfigurationRequestSchema,
} from "@lantern/contracts";
import type { ApplicationStore } from "@lantern/db";
import { operatorFrom } from "../http.js";
import type { ApplicationCommandService } from "../application-command-service.js";

export function createApplicationsRouter(
  applicationStore: ApplicationStore,
  commands: ApplicationCommandService,
): Router {
  const router = Router();

  router.get("/", async (_request, response) => {
    response.json({ applications: await applicationStore.list() });
  });

  router.post("/", async (request, response) => {
    const input = CreateApplicationRequestSchema.parse(request.body);
    const application = await commands.createApplication(
      input,
      operatorFrom(response).id,
    );
    response.status(201).json(application);
  });

  router.patch("/:applicationId/configuration", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const { configuration } = UpdateApplicationConfigurationRequestSchema.parse(
      request.body,
    );
    const updated = await commands.updateConfiguration(
      applicationId,
      configuration,
      operatorFrom(response).id,
    );
    response.json({ configuration: updated });
  });

  router.patch("/:applicationId/controls", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const patch = ApplicationControlsPatchSchema.parse(request.body);
    const updated = await commands.updateControls(
      applicationId,
      patch,
      operatorFrom(response).id,
    );
    response.json({ controls: updated });
  });

  router.patch("/:applicationId/budget-limit", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const { monthlyLimitMicros } = ApplicationBudgetPatchSchema.parse(
      request.body,
    );
    const updated = await commands.updateBudgetLimit(
      applicationId,
      { monthlyLimitMicros },
      operatorFrom(response).id,
    );
    response.json({ monthlyLimitMicros: updated });
  });

  router.post(
    "/:applicationId/lifecycle-transitions",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const { action } = ApplicationLifecycleTransitionRequestSchema.parse(
        request.body,
      );
      const application = await commands.transitionApplicationLifecycle(
        applicationId,
        action,
        operatorFrom(response).id,
      );
      response.json({ application });
    },
  );

  return router;
}
