import { Router } from "express";
import {
  CreateApplicationRequestSchema,
  ProjectBudgetPatchSchema,
  ProjectControlsPatchSchema,
  ProjectIdSchema,
  UpdateApplicationConfigurationRequestSchema,
} from "@lantern/contracts";
import type { ProjectStore } from "@lantern/db";
import { operatorFrom } from "../http.js";

export function createProjectsRouter(projectStore: ProjectStore): Router {
  const router = Router();

  router.get("/", async (_request, response) => {
    response.json({ projects: await projectStore.list() });
  });

  router.post("/", async (request, response) => {
    const input = CreateApplicationRequestSchema.parse(request.body);
    response.status(201).json(await projectStore.create(input));
  });

  router.patch("/:projectId/configuration", async (request, response) => {
    const projectId = ProjectIdSchema.parse(request.params.projectId);
    const { configuration } = UpdateApplicationConfigurationRequestSchema.parse(
      request.body,
    );
    const updated = await projectStore.updateConfiguration(
      projectId,
      configuration,
    );
    if (!updated) {
      response.status(404).json({ error: "project_not_found" });
      return;
    }
    response.json({ configuration: updated });
  });

  router.patch("/:projectId/controls", async (request, response) => {
    const projectId = ProjectIdSchema.parse(request.params.projectId);
    const patch = ProjectControlsPatchSchema.parse(request.body);
    const updated = await projectStore.updateControls(
      projectId,
      patch,
      operatorFrom(response).id,
    );
    if (!updated) {
      response.status(404).json({ error: "project_not_found" });
      return;
    }
    response.json({ controls: updated });
  });

  router.patch("/:projectId/budget-limit", async (request, response) => {
    const projectId = ProjectIdSchema.parse(request.params.projectId);
    const { monthlyLimitMicros } = ProjectBudgetPatchSchema.parse(request.body);
    const updated = await projectStore.updateBudgetLimit(
      projectId,
      monthlyLimitMicros,
    );
    if (!updated) {
      response.status(404).json({ error: "project_not_found" });
      return;
    }
    response.json({ monthlyLimitMicros: updated });
  });

  return router;
}
