import {
  BudgetExceededError,
  InvalidExperimentTransitionError,
} from "@lantern/core";
import {
  ApplicationConflictError,
  ApplicationNotFoundError,
  AssetApprovalStateError,
  ExternalActionApprovalStateError,
  ExternalActionConflictError,
  ExternalActionNotFoundError,
  IdempotencyConflictError,
  ReservationStateError,
  LifecycleConflictError,
  LifecycleNotFoundError,
  LifecycleReferenceError,
} from "@lantern/db";
import { ZodError } from "zod";

export type HttpErrorClassification = {
  status: 400 | 404 | 409;
  eventType:
    | "http.request.invalid"
    | "http.request.conflict"
    | "http.request.not_found"
    | "http.request.policy_rejected";
  logMessage: string;
  body: Record<string, unknown>;
};

export function classifyHttpError(
  error: unknown,
): HttpErrorClassification | null {
  if (error instanceof ZodError) {
    return {
      status: 400,
      eventType: "http.request.invalid",
      logMessage: "HTTP request validation failed",
      body: { error: "invalid_request", issues: error.issues },
    };
  }
  if (error instanceof ApplicationConflictError) {
    return knownError(
      error,
      409,
      "http.request.conflict",
      "HTTP request conflicted with current state",
    );
  }
  if (
    error instanceof ApplicationNotFoundError ||
    error instanceof ExternalActionNotFoundError ||
    error instanceof LifecycleNotFoundError
  ) {
    return knownError(
      error,
      404,
      "http.request.not_found",
      "HTTP resource was not found",
    );
  }
  if (
    error instanceof BudgetExceededError ||
    error instanceof IdempotencyConflictError ||
    error instanceof ReservationStateError ||
    error instanceof ExternalActionConflictError ||
    error instanceof ExternalActionApprovalStateError ||
    error instanceof AssetApprovalStateError ||
    error instanceof LifecycleConflictError ||
    error instanceof LifecycleReferenceError ||
    error instanceof InvalidExperimentTransitionError
  ) {
    return knownError(
      error,
      409,
      "http.request.policy_rejected",
      "HTTP request was rejected by policy",
    );
  }
  return null;
}

function knownError(
  error: Error,
  status: 404 | 409,
  eventType: HttpErrorClassification["eventType"],
  logMessage: string,
): HttpErrorClassification {
  return {
    status,
    eventType,
    logMessage,
    body: { error: error.name, message: error.message },
  };
}
