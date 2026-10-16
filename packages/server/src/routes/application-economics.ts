import {
  ApplicationIdSchema,
  ApplicationEconomicsReportSchema,
  EconomicsQuerySchema,
  type ApplicationEconomicsReader,
} from "@lantern/contracts";
import { Router } from "express";

export function createApplicationEconomicsRouter(
  reader: ApplicationEconomicsReader,
): Router {
  const router = Router({ mergeParams: true });
  router.get<{ applicationId: string }>("/", async (request, response) => {
    response.set("Cache-Control", "no-store");
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const query = EconomicsQuerySchema.parse(request.query);
    const report = await reader.report(applicationId, query);
    if (!report) {
      response.status(404).json({ error: "ApplicationNotFound" });
      return;
    }
    const result = ApplicationEconomicsReportSchema.safeParse(report);
    if (
      !result.success ||
      result.data.applicationId !== applicationId ||
      Object.entries(query).some(
        ([key, value]) =>
          result.data.query[key as keyof typeof query] !== value,
      )
    )
      throw new Error(
        "Economics reader returned an invalid or mismatched report",
      );
    response.json(result.data);
  });
  return router;
}
