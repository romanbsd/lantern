import { Router } from "express";
import type { AuditEventReader } from "@lantern/observability";
import { z } from "zod";

const AuditQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(500).optional(),
    level: z.enum(["info", "warn", "error"]).optional(),
    eventType: z.string().trim().min(3).max(120).optional(),
    applicationId: z.uuid().optional(),
    runId: z.uuid().optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    cursor: z.string().trim().min(1).max(500).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

export function createAuditEventsRouter(reader: AuditEventReader): Router {
  const router = Router();
  router.get("/", async (request, response) => {
    const query = AuditQuerySchema.parse(request.query);
    response.json(
      await reader.search({
        ...(query.q ? { text: query.q } : {}),
        ...(query.level ? { level: query.level } : {}),
        ...(query.eventType ? { eventType: query.eventType } : {}),
        ...(query.applicationId ? { applicationId: query.applicationId } : {}),
        ...(query.runId ? { runId: query.runId } : {}),
        ...(query.from ? { from: query.from } : {}),
        ...(query.to ? { to: query.to } : {}),
        ...(query.cursor ? { cursor: query.cursor } : {}),
        limit: query.limit,
      }),
    );
  });
  return router;
}
