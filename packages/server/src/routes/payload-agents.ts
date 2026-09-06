import { Router } from "express";
import {
  EveFleetAgentKeySchema,
  eveFleetServiceName,
  type EveFleetAgentKey,
} from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";
import type { EveFleetService } from "../eve-fleet-service.js";
import type { RunWispUnixClient } from "@lantern/runwisp";
import { createPayloadServiceAuth } from "../payload-service-auth.js";

function parseAgentKey(raw: string): EveFleetAgentKey {
  return EveFleetAgentKeySchema.parse(raw);
}

type SessionSql = (
  strings: TemplateStringsArray,
  ...values: unknown[]
) => Promise<
  Array<{
    application_id: string;
    run_id: string;
    session_id: string | null;
    status: string;
    updated_at: Date;
  }>
>;

export function createPayloadAgentsRouter(options: {
  secrets: readonly string[];
  serviceId: string;
  fleet: EveFleetService;
  sql: SessionSql;
  runwisp: RunWispUnixClient;
  logger: LanternLogger;
}): Router {
  const router = Router();

  router.use(
    createPayloadServiceAuth({
      secrets: options.secrets,
      serviceId: options.serviceId,
      logger: options.logger,
      eventType: "payload.agents.unauthorized",
      message: "Rejected unauthenticated Payload agents request",
    }),
  );

  router.get("/", async (_request, response) => {
    response.json(await options.fleet.list());
  });

  router.get("/:key", async (request, response) => {
    const key = parseAgentKey(request.params.key);
    const agent = await options.fleet.get(key);
    if (!agent) {
      response.status(404).json({ error: "not_found" });
      return;
    }
    response.json({ agent });
  });

  router.get("/:key/runtime/status", async (request, response) => {
    const key = parseAgentKey(request.params.key);
    const status = await options.fleet.runtimeStatus(key);
    if (!status) {
      response.status(404).json({ error: "not_found" });
      return;
    }
    response.json({ status });
  });

  router.get("/:key/runtime/logs", async (request, response) => {
    const key = parseAgentKey(request.params.key);
    const serviceName = eveFleetServiceName(key);
    const latest = await options.runwisp.latestRun(serviceName);
    if (!latest) {
      response.status(404).json({ error: "no_runs" });
      return;
    }
    response.setHeader("content-type", "text/event-stream");
    response.setHeader("cache-control", "no-cache");
    response.setHeader("connection", "keep-alive");
    if (typeof response.flushHeaders === "function") {
      response.flushHeaders();
    }
    const abort = new AbortController();
    request.on("close", () => abort.abort());
    try {
      for await (const line of options.runwisp.streamRunLog(
        latest.id,
        abort.signal,
      )) {
        if (response.writableEnded) break;
        response.write(`data: ${JSON.stringify({ line })}\n\n`);
      }
    } catch (error) {
      if (!abort.signal.aborted) {
        options.logger.warn(
          {
            eventType: "payload.agents.logs_failed",
            key,
            err: error instanceof Error ? error.message : "unknown",
          },
          "Agent log stream failed",
        );
      }
    } finally {
      if (!response.writableEnded) response.end();
    }
  });

  router.get("/:key/sessions", async (request, response) => {
    const key = parseAgentKey(request.params.key);
    const rows = await options.sql`
      SELECT application_id, run_id, session_id, status, updated_at
        FROM eve_run_bindings
       WHERE agent_id = ${key}
       ORDER BY updated_at DESC
       LIMIT 50
    `;
    response.json({
      sessions: rows.map((row) => ({
        applicationId: row.application_id,
        runId: row.run_id,
        sessionId: row.session_id,
        status: row.status,
        updatedAt: row.updated_at.toISOString(),
      })),
    });
  });

  return router;
}
