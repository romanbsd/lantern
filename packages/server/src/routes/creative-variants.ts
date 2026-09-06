import { randomUUID } from "node:crypto";
import { Router } from "express";
import {
  ApplicationIdSchema,
  CreativeVariantOutcomeInputSchema,
  CreativeVariantReviewInputSchema,
  CreativeVariantUpsertInputSchema,
} from "@lantern/contracts";
import type { AuditRecorder } from "@lantern/observability";
import type { CreativeVariantStore } from "@lantern/publishing";
import { z } from "zod";
import { operatorFrom } from "../http.js";

const VariantIdSchema = z.uuid();
const OutcomeRequestSchema = CreativeVariantOutcomeInputSchema.omit({
  outcomeId: true,
});

export function createCreativeVariantsRouter(
  store: CreativeVariantStore,
  audit: AuditRecorder,
): Router {
  const router = Router({ mergeParams: true });

  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    response.json({ variants: await store.list(applicationId) });
  });

  router.put<{ applicationId: string; variantId: string }>(
    "/:variantId",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const variantId = VariantIdSchema.parse(request.params.variantId);
      const input = CreativeVariantUpsertInputSchema.parse({
        ...request.body,
        variantId,
      });
      const variant = await store.upsert(
        applicationId,
        input,
        operatorFrom(response).id,
      );
      await record(audit, "creative_variant.saved", applicationId, variant.id, {
        locale: variant.locale,
        mode: variant.mode,
        status: variant.status,
      });
      response.status(200).json(variant);
    },
  );

  router.post<{ applicationId: string; variantId: string }>(
    "/:variantId/reviews",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const variantId = VariantIdSchema.parse(request.params.variantId);
      const variant = await store.review(
        applicationId,
        variantId,
        CreativeVariantReviewInputSchema.parse(request.body),
        operatorFrom(response).id,
      );
      await record(
        audit,
        "creative_variant.reviewed",
        applicationId,
        variant.id,
        {
          locale: variant.locale,
        },
      );
      response.status(201).json(variant);
    },
  );

  router.get<{ applicationId: string }>(
    "/outcomes",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      response.json({ outcomes: await store.listOutcomes(applicationId) });
    },
  );

  router.post<{ applicationId: string; variantId: string }>(
    "/:variantId/outcomes",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const variantId = VariantIdSchema.parse(request.params.variantId);
      const outcome = await store.recordOutcome(
        applicationId,
        variantId,
        CreativeVariantOutcomeInputSchema.parse({
          ...OutcomeRequestSchema.parse(request.body),
          outcomeId: randomUUID(),
        }),
      );
      await record(
        audit,
        "creative_variant.outcome_recorded",
        applicationId,
        variantId,
        {
          outcomeId: outcome.outcomeId,
          metric: outcome.metric,
        },
      );
      response.status(201).json(outcome);
    },
  );

  return router;
}

async function record(
  audit: AuditRecorder,
  eventType: string,
  applicationId: string,
  aggregateId: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await audit({
    eventType,
    message: eventType.replaceAll(".", " "),
    applicationId,
    metadata: { aggregateId, ...metadata },
  });
}
