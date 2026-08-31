import { Router } from "express";
import {
  BudgetReservationRequestSchema,
  BudgetSettlementRequestSchema,
  IdempotencyKeySchema,
  ProjectIdSchema,
  type BudgetReservationRequest,
  type IdempotencyKey,
  type MoneyMicros,
  type ProjectId,
} from "@lantern/contracts";
import type { StoredReservation } from "@lantern/db";
import { z } from "zod";

export interface BudgetReservationStore {
  reserve(
    request: BudgetReservationRequest,
    idempotencyKey: IdempotencyKey,
  ): Promise<StoredReservation>;
  settle(
    projectId: ProjectId,
    reservationId: string,
    actualCostMicros: MoneyMicros,
  ): Promise<StoredReservation>;
  release(
    projectId: ProjectId,
    reservationId: string,
  ): Promise<StoredReservation>;
}

export function createBudgetsRouter(
  budgetStore: BudgetReservationStore,
): Router {
  const router = Router({ mergeParams: true });

  router.post<{ projectId: string }>("/", async (request, response) => {
    const projectId = ProjectIdSchema.parse(request.params.projectId);
    const body = BudgetReservationRequestSchema.parse({
      ...request.body,
      projectId,
    });
    const idempotencyKey = IdempotencyKeySchema.parse(
      request.header("idempotency-key"),
    );
    response.status(201).json(await budgetStore.reserve(body, idempotencyKey));
  });

  router.post<{ projectId: string; reservationId: string }>(
    "/:reservationId/settle",
    async (request, response) => {
      const projectId = ProjectIdSchema.parse(request.params.projectId);
      const reservationId = z
        .string()
        .uuid()
        .parse(request.params.reservationId);
      const { actualCostMicros } = BudgetSettlementRequestSchema.parse(
        request.body,
      );
      response.json(
        await budgetStore.settle(projectId, reservationId, actualCostMicros),
      );
    },
  );

  router.post<{ projectId: string; reservationId: string }>(
    "/:reservationId/release",
    async (request, response) => {
      const projectId = ProjectIdSchema.parse(request.params.projectId);
      const reservationId = z
        .string()
        .uuid()
        .parse(request.params.reservationId);
      response.json(await budgetStore.release(projectId, reservationId));
    },
  );

  return router;
}
