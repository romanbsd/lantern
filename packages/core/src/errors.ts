import type {
  BudgetScope,
  ExperimentStatus,
  ApplicationId,
} from "@lantern/contracts";

export class ApplicationScopeError extends Error {
  readonly expectedApplicationId: ApplicationId;
  readonly actualApplicationId: ApplicationId;

  constructor(
    expectedApplicationId: ApplicationId,
    actualApplicationId: ApplicationId,
  ) {
    super(
      `Application scope mismatch: expected ${expectedApplicationId}, received ${actualApplicationId}`,
    );
    this.name = "ApplicationScopeError";
    this.expectedApplicationId = expectedApplicationId;
    this.actualApplicationId = actualApplicationId;
  }
}

export class InvalidExperimentTransitionError extends Error {
  readonly from: ExperimentStatus;
  readonly to: ExperimentStatus;

  constructor(from: ExperimentStatus, to: ExperimentStatus) {
    super(`Experiment cannot transition from ${from} to ${to}`);
    this.name = "InvalidExperimentTransitionError";
    this.from = from;
    this.to = to;
  }
}

export type BudgetViolationDetails = {
  scope: BudgetScope;
  scopeId: string;
  limitMicros: bigint;
  currentMicros: bigint;
  requestedMicros: bigint;
};

export class BudgetExceededError extends Error {
  readonly violations: readonly BudgetViolationDetails[];

  constructor(violations: readonly BudgetViolationDetails[]) {
    super(
      `Budget exceeded for ${violations.map((violation) => `${violation.scope}:${violation.scopeId}`).join(", ")}`,
    );
    this.name = "BudgetExceededError";
    this.violations = violations;
  }
}
