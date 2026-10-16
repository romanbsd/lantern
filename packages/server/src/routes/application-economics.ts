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
    if (!result.success)
      throw new Error("Economics reader returned an invalid report", {
        cause: result.error,
      });
    if (result.data.applicationId !== applicationId)
      throw new Error("Economics reader returned foreign application scope");
    if (
      Object.entries(query).some(
        ([key, value]) =>
          result.data.query[key as keyof typeof query] !== value,
      )
    )
      throw new Error("Economics reader returned a mismatched query");
    response.json(result.data);
  });
  return router;
}
