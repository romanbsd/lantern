import { Router } from "express";
import { z } from "zod";
import {
  ApplicationIdSchema,
  RunScheduleIdSchema,
  RunScheduleInputSchema,
  RunSchedulePatchSchema,
  ScheduleRunNowInputSchema,
} from "@lantern/contracts";
import type { RunScheduleStore } from "@lantern/db";
import { operatorFrom } from "../http.js";
import type { ScheduleCommandService } from "../schedule-command-service.js";

const UpdateScheduleBodySchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    patch: RunSchedulePatchSchema,
  })
  .strict();

export function createSchedulesRouter(
  store: RunScheduleStore,
  commands: ScheduleCommandService,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    response.json({ schedules: await store.list(applicationId) });
  });

  router.post<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const input = RunScheduleInputSchema.parse(request.body);
    response.status(201).json({
      schedule: await commands.createSchedule(
        applicationId,
        input,
        operatorFrom(response).id,
      ),
    });
  });

  router.patch<{ applicationId: string; scheduleId: string }>(
    "/:scheduleId",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const scheduleId = RunScheduleIdSchema.parse(request.params.scheduleId);
      const body = UpdateScheduleBodySchema.parse(request.body);
      response.json({
        schedule: await commands.updateSchedule(
          applicationId,
          scheduleId,
          body.patch,
          body.expectedVersion,
          operatorFrom(response).id,
        ),
      });
    },
  );

  router.post<{ applicationId: string; scheduleId: string }>(
    "/:scheduleId/run-now",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const scheduleId = RunScheduleIdSchema.parse(request.params.scheduleId);
      const input = ScheduleRunNowInputSchema.parse(request.body);
      response.status(202).json({
        run: await commands.runScheduleNow(
          applicationId,
          scheduleId,
          input,
          operatorFrom(response).id,
        ),
      });
    },
  );

  return router;
}
