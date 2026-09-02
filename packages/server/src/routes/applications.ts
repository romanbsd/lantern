import { Router } from "express";
import {
  CreateApplicationRequestSchema,
  ApplicationBudgetPatchSchema,
  ApplicationControlsPatchSchema,
  ApplicationIdSchema,
  UpdateApplicationConfigurationRequestSchema,
} from "@lantern/contracts";
import type { ApplicationStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { operatorFrom } from "../http.js";

export function createApplicationsRouter(
  applicationStore: ApplicationStore,
  recordAudit: AuditRecorder,
): Router {
  const router = Router();

  router.get("/", async (_request, response) => {
    response.json({ applications: await applicationStore.list() });
  });

  router.post("/", async (request, response) => {
    const input = CreateApplicationRequestSchema.parse(request.body);
    const application = await applicationStore.create(input);
    await recordAudit({
      eventType: "application.created",
      message: `Application ${application.slug} was created`,
      applicationId: application.id,
      metadata: { slug: application.slug, name: application.name },
    });
    response.status(201).json(application);
  });

  router.patch("/:applicationId/configuration", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const { configuration } = UpdateApplicationConfigurationRequestSchema.parse(
      request.body,
    );
    const updated = await applicationStore.updateConfiguration(
      applicationId,
      configuration,
    );
    if (!updated) {
      response.status(404).json({ error: "application_not_found" });
      return;
    }
    await recordAudit({
      eventType: "application.configuration.updated",
      message: "Application configuration was updated",
      applicationId: applicationId,
      metadata: { configuredKeys: Object.keys(configuration).sort() },
    });
    response.json({ configuration: updated });
  });

  router.patch("/:applicationId/controls", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const patch = ApplicationControlsPatchSchema.parse(request.body);
    const updated = await applicationStore.updateControls(
      applicationId,
      patch,
      operatorFrom(response).id,
    );
    if (!updated) {
      response.status(404).json({ error: "application_not_found" });
      return;
    }
    await recordAudit({
      eventType: "application.controls.updated",
      message: "Application execution controls were updated",
      applicationId: applicationId,
      metadata: { patch },
    });
    response.json({ controls: updated });
  });

  router.patch("/:applicationId/budget-limit", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const { monthlyLimitMicros } = ApplicationBudgetPatchSchema.parse(
      request.body,
    );
    const updated = await applicationStore.updateBudgetLimit(
      applicationId,
      monthlyLimitMicros,
    );
    if (!updated) {
      response.status(404).json({ error: "application_not_found" });
      return;
    }
    await recordAudit({
      eventType: "application.budget_limit.updated",
      message: "Application monthly spending ceiling was updated",
      applicationId: applicationId,
      metadata: { monthlyLimitMicros: updated },
    });
    response.json({ monthlyLimitMicros: updated });
  });

  return router;
}
