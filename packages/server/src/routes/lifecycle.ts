import { randomUUID } from "node:crypto";
import { Router } from "express";
import {
  ApplicationIdSchema,
  ExperimentIdSchema,
  ExperimentOutcomeSchema,
  ExperimentStatusSchema,
  HypothesisSchema,
  ObservationSchema,
  OpportunitySchema,
  type Experiment,
} from "@lantern/contracts";
import type { LifecycleStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { z } from "zod";
import { operatorFrom } from "../http.js";

const ObservationInput = ObservationSchema.omit({
  id: true,
  applicationId: true,
});
const OpportunityInput = OpportunitySchema.omit({
  id: true,
  applicationId: true,
  derivation: true,
});
const HypothesisInput = HypothesisSchema.omit({
  id: true,
  applicationId: true,
  createdAt: true,
});
const ExperimentInput = z
  .object({
    hypothesisId: z.uuid(),
    title: z.string().min(1).max(500),
    audience: z.string().min(1).max(500),
    channel: z.string().min(1).max(120),
    message: z.string().min(1).max(2_000),
    mechanism: z.string().min(1).max(2_000),
    assetIds: z.array(z.uuid()).default([]),
    primaryMetric: z.string().min(1).max(300),
    guardrails: z.array(z.string().min(1).max(500)).default([]),
    baseline: z.number().nullable(),
    target: z.number(),
    minimumSample: z.number().int().positive(),
    timeboxDays: z.number().int().positive().max(365),
    budgetLimitMicros: z.string().regex(/^\d+$/),
  })
  .strict();
const TransitionInput = z.union([
  z
    .object({
      requestId: z.uuid(),
      toStatus: ExperimentStatusSchema.exclude(["won", "lost", "inconclusive"]),
    })
    .strict(),
  ExperimentOutcomeSchema.extend({ requestId: z.uuid() }).strict(),
]);

export function createLifecycleRouter(
  store: LifecycleStore,
  audit: AuditRecorder,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    response.json(await store.snapshot(applicationId));
  });

  router.post<{ applicationId: string }>(
    "/observations",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const input = ObservationInput.parse(request.body);
      const stored = await store.createObservation(
        ObservationSchema.parse({ ...input, id: randomUUID(), applicationId }),
      );
      await record(audit, "observation.recorded", applicationId, stored.id);
      response.status(201).json(stored);
    },
  );

  router.post<{ applicationId: string }>(
    "/opportunities",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const input = OpportunityInput.parse(request.body);
      const stored = await store.createOpportunity(
        OpportunitySchema.parse({ ...input, id: randomUUID(), applicationId }),
      );
      await record(audit, "opportunity.recorded", applicationId, stored.id);
      response.status(201).json(stored);
    },
  );

  router.post<{ applicationId: string }>(
    "/hypotheses",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const input = HypothesisInput.parse(request.body);
      const stored = await store.createHypothesis(
        HypothesisSchema.parse({
          ...input,
          id: randomUUID(),
          applicationId,
          createdAt: new Date().toISOString(),
        }),
      );
      await record(audit, "hypothesis.recorded", applicationId, stored.id);
      response.status(201).json(stored);
    },
  );

  router.post<{ applicationId: string }>(
    "/experiments",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const input = ExperimentInput.parse(request.body);
      const now = new Date().toISOString();
      const operator = operatorFrom(response);
      const experiment = {
        ...input,
        id: randomUUID(),
        applicationId,
        status: "draft",
        autonomyLevel: "L1",
        result: null,
        confidence: null,
        decision: "pending",
        learning: null,
        createdAt: now,
        updatedAt: now,
      } as Experiment;
      const stored = await store.createExperiment(experiment, {
        type: "operator",
        id: operator.id,
        requestId: randomUUID(),
      });
      await record(audit, "experiment.created", applicationId, stored.id);
      response.status(201).json(stored);
    },
  );

  router.post<{ applicationId: string; experimentId: string }>(
    "/experiments/:experimentId/transitions",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const experimentId = ExperimentIdSchema.parse(
        request.params.experimentId,
      );
      const { requestId, ...transition } = TransitionInput.parse(request.body);
      const operator = operatorFrom(response);
      const stored = await store.transitionExperiment(
        applicationId,
        experimentId,
        transition,
        { type: "operator", id: operator.id, requestId },
      );
      await record(audit, "experiment.transitioned", applicationId, stored.id, {
        status: stored.status,
        requestId,
      });
      response.json(stored);
    },
  );

  return router;
}

async function record(
  audit: AuditRecorder,
  eventType: string,
  applicationId: string,
  aggregateId: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await audit({
    eventType,
    message: eventType.replaceAll(".", " "),
    applicationId,
    metadata: { aggregateId, ...metadata },
  });
}
