import { Router } from "express";
import {
  OperatorBudgetReservationRequestSchema,
  BudgetSettlementRequestSchema,
  IdempotencyKeySchema,
  ApplicationIdSchema,
  type BudgetReservationRequest,
  type IdempotencyKey,
  type MoneyMicros,
  type ApplicationId,
} from "@lantern/contracts";
import type { StoredReservation } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { z } from "zod";

export interface BudgetReservationStore {
  reserve(
    request: BudgetReservationRequest,
    idempotencyKey: IdempotencyKey,
  ): Promise<StoredReservation>;
  settle(
    applicationId: ApplicationId,
    reservationId: string,
    actualCostMicros: MoneyMicros,
  ): Promise<StoredReservation>;
  release(
    applicationId: ApplicationId,
    reservationId: string,
  ): Promise<StoredReservation>;
}

export function createBudgetsRouter(
  budgetStore: BudgetReservationStore,
  recordAudit: AuditRecorder,
): Router {
  const router = Router({ mergeParams: true });

  router.post<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const body = OperatorBudgetReservationRequestSchema.parse({
      ...request.body,
      applicationId,
    });
    const idempotencyKey = IdempotencyKeySchema.parse(
      request.header("idempotency-key"),
    );
    const reservation = await budgetStore.reserve(body, idempotencyKey);
    await recordAudit({
      eventType: "budget.reserved",
      message: "Application budget was reserved",
      applicationId: applicationId,
      metadata: {
        reservationId: reservation.reservationId,
        estimatedCostMicros: reservation.estimatedCostMicros,
        agentId: body.agentId,
        toolId: body.toolId,
      },
    });
    response.status(201).json(reservation);
  });

  router.post<{ applicationId: string; reservationId: string }>(
    "/:reservationId/settle",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const reservationId = z.uuid().parse(request.params.reservationId);
      const { actualCostMicros } = BudgetSettlementRequestSchema.parse(
        request.body,
      );
      const reservation = await budgetStore.settle(
        applicationId,
        reservationId,
        actualCostMicros,
      );
      await recordAudit({
        eventType: "budget.settled",
        message: "Application budget reservation was settled",
        applicationId: applicationId,
        metadata: { reservationId, actualCostMicros },
      });
      response.json(reservation);
    },
  );

  router.post<{ applicationId: string; reservationId: string }>(
    "/:reservationId/release",
    async (request, response) => {
      const applicationId = ApplicationIdSchema.parse(
        request.params.applicationId,
      );
      const reservationId = z.uuid().parse(request.params.reservationId);
      const reservation = await budgetStore.release(
        applicationId,
        reservationId,
      );
      await recordAudit({
        eventType: "budget.released",
        message: "Application budget reservation was released",
        applicationId: applicationId,
        metadata: { reservationId },
      });
      response.json(reservation);
    },
  );

  return router;
}
