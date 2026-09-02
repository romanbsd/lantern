import { Router } from "express";
import { z } from "zod";
import {
  CompanySchemaId,
  companySchemaDocument,
  type Run,
} from "@lantern/company-model";
import { schemaHash, type CreateRunRequest } from "@lantern/agent-runtime";
import type { DatabaseClient } from "@lantern/db";
import { enrichLogContext, type AuditRecorder } from "@lantern/observability";
import { operatorFrom } from "../http.js";

const RunIdSchema = z.uuid();
const ApplicationIdSchema = z.uuid();
const CreateRunBodySchema = z
  .object({
    role: z.string().min(1).max(120),
    capability: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/),
    input: z.unknown(),
    recipient: z.string().min(1).max(200),
    idempotencyKey: z.string().min(16).max(200),
    parentRunId: z.uuid().nullable().optional(),
    deadline: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict();

export interface RunControl {
  create(request: CreateRunRequest): Promise<Run>;
  get(applicationId: string, runId: string): Promise<Run | null>;
  cancel(applicationId: string, runId: string, actorId: string): Promise<Run>;
}

export function createRunsRouter(
  database: DatabaseClient,
  control: RunControl,
  recordAudit: AuditRecorder,
): Router {
  const router = Router({ mergeParams: true });

  router.post<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const body = CreateRunBodySchema.parse(request.body);
    const applications = await database.sql<
      Array<{ company_id: string; status: string }>
    >`
      SELECT company_id, status FROM applications WHERE id = ${applicationId}
    `;
    const application = applications[0];
    if (!application) {
      response.status(404).json({ error: "ApplicationNotFound" });
      return;
    }
    if (application.status !== "active") {
      response.status(409).json({ error: "ApplicationNotActive" });
      return;
    }
    const operator = operatorFrom(response);
    const run = await control.create({
      companyId: application.company_id,
      applicationId,
      role: body.role,
      capability: body.capability,
      input: body.input,
      recipient: body.recipient,
      idempotencyKey: body.idempotencyKey,
      requestedBy: { kind: "human", id: operator.id },
      schemaRef: CompanySchemaId,
      schemaHash: schemaHash(companySchemaDocument()),
      parentRunId: body.parentRunId ?? null,
      deadline: body.deadline ?? null,
    });
    enrichLogContext({
      companyId: run.companyId,
      applicationId,
      runId: run.id,
      traceId: run.traceId,
      correlationId: run.correlationId ?? run.id,
    });
    await recordAudit({
      eventType: "run.queued",
      message: `Agent run was queued for ${run.capability}`,
      companyId: run.companyId,
      applicationId,
      runId: run.id,
      metadata: { role: run.role, capability: run.capability },
    });
    response.status(202).json({ run });
  });

  router.get<{ applicationId: string; runId: string }>(
    "/:runId",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const runId = RunIdSchema.parse(request.params.runId);
      const run = await control.get(applicationId, runId);
      if (!run) {
        response.status(404).json({ error: "RunNotFound" });
        return;
      }
      response.json({ run });
    },
  );

  router.post<{ applicationId: string; runId: string }>(
    "/:runId/cancel",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const runId = RunIdSchema.parse(request.params.runId);
      const operator = operatorFrom(response);
      const existing = await control.get(applicationId, runId);
      if (!existing) {
        response.status(404).json({ error: "RunNotFound" });
        return;
      }
      const run = await control.cancel(applicationId, runId, operator.id);
      enrichLogContext({
        companyId: run.companyId,
        applicationId,
        runId,
        traceId: run.traceId,
        correlationId: run.correlationId ?? run.id,
      });
      await recordAudit({
        eventType: "run.cancelled",
        message: "Agent run cancellation was requested",
        companyId: run.companyId,
        applicationId,
        runId,
        metadata: { capability: run.capability },
      });
      response.json({ run });
    },
  );

  return router;
}
