import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BudgetExceededError } from "@lantern/core";
import { CapabilityAutonomySimulationConflictError } from "@lantern/agent-runtime";
import {
  GitHubIssueIntentAdmissionError,
  CapabilityAutonomyNotFoundError,
  CapabilityAutonomyRequestConflictError,
  CapabilityAutonomyStaleRevisionError,
  CapabilityAutonomyStaleKillControlError,
  CapabilityAutonomyTransitionError,
  CapabilityAutonomyAuthorityError,
  ApplicationConflictError,
  ApplicationNotFoundError,
  IdempotencyConflictError,
  ReservationStateError,
  CustomerVoiceConflictError,
  CustomerVoiceItemNotFoundError,
  OpportunityPlanningConflictError,
  OpportunityPlanningNotFoundError,
} from "@lantern/db";
import { classifyHttpError } from "../src/http-errors.js";
import { OneOffResearchRunStateError } from "../src/one-off-research-run-service.js";

describe("classifyHttpError", () => {
  it("returns a policy refusal when one-off research is disabled", () => {
    expect(
      classifyHttpError(
        new OneOffResearchRunStateError("Model actions are disabled"),
      ),
    ).toMatchObject({
      status: 409,
      eventType: "http.request.policy_rejected",
      body: { error: "OneOffResearchRunStateError" },
    });
  });
  it("maps GitHub issue admission refusals to a static policy response", () => {
    const classified = classifyHttpError(
      new GitHubIssueIntentAdmissionError(
        "private connection and parser details must stay internal",
      ),
    );
    expect(classified).toEqual({
      status: 409,
      eventType: "http.request.policy_rejected",
      logMessage: "GitHub issue intent admission refused",
      body: { error: "GitHubIssueIntentAdmissionRefused" },
    });
  });
  it.each(["draft_digest_mismatch", "ambiguous_active_policy"] as const)(
    "distinguishes simulation %s conflicts from request-id reuse",
    (reason) => {
      expect(
        classifyHttpError(
          new CapabilityAutonomySimulationConflictError(reason),
        ),
      ).toMatchObject({
        status: 409,
        body: { error: "CapabilityAutonomySimulationConflict", reason },
      });
    },
  );
  it.each([
    [
      new CapabilityAutonomyNotFoundError("missing"),
      404,
      "http.request.not_found",
    ],
    [
      new CapabilityAutonomyRequestConflictError("reused"),
      409,
      "http.request.conflict",
    ],
    [
      new CapabilityAutonomyStaleRevisionError(null),
      409,
      "http.request.conflict",
    ],
    [
      new CapabilityAutonomyStaleKillControlError(null),
      409,
      "http.request.conflict",
    ],
    [
      new CapabilityAutonomyTransitionError("revision_expired"),
      422,
      "http.request.policy_rejected",
    ],
    [
      new CapabilityAutonomyAuthorityError(["capability_enabled"]),
      403,
      "http.request.policy_rejected",
    ],
  ])(
    "classifies autonomy failure %s with its actual event taxonomy",
    (error, status, eventType) => {
      expect(classifyHttpError(error)).toMatchObject({ status, eventType });
    },
  );
  it.each<[Error, number, string]>([
    [new ApplicationConflictError("duplicate"), 409, "http.request.conflict"],
    [new ApplicationNotFoundError("missing"), 404, "http.request.not_found"],
    [
      new OpportunityPlanningNotFoundError("missing opportunity"),
      404,
      "http.request.not_found",
    ],
    [
      new CustomerVoiceItemNotFoundError("missing voice item"),
      404,
      "http.request.not_found",
    ],
    [
      new CustomerVoiceConflictError("reused request"),
      409,
      "http.request.policy_rejected",
    ],
    [
      new OpportunityPlanningConflictError("reused planning request"),
      409,
      "http.request.policy_rejected",
    ],
    [
      new IdempotencyConflictError("reused key"),
      409,
      "http.request.policy_rejected",
    ],
    [
      new ReservationStateError("already settled"),
      409,
      "http.request.policy_rejected",
    ],
    [new BudgetExceededError([]), 409, "http.request.policy_rejected"],
  ])("maps %s to a stable response", (error, status, eventType) => {
    expect(classifyHttpError(error)).toMatchObject({
      status,
      eventType,
      body: { error: error.name, message: error.message },
    });
  });

  it("keeps validation details for clients", () => {
    const error = captureError(() => z.uuid().parse("invalid"));
    expect(classifyHttpError(error)).toMatchObject({
      status: 400,
      eventType: "http.request.invalid",
      body: { error: "invalid_request" },
    });
  });

  it("leaves unexpected errors to the server's 500 path", () => {
    expect(classifyHttpError(new Error("unexpected"))).toBeNull();
  });
});

function captureError(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected operation to fail");
}
