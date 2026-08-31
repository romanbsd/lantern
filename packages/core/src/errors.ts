import type {
  BudgetScope,
  ExperimentStatus,
  ProjectId,
} from "@lantern/contracts";

export class ProjectScopeError extends Error {
  readonly expectedProjectId: ProjectId;
  readonly actualProjectId: ProjectId;

  constructor(expectedProjectId: ProjectId, actualProjectId: ProjectId) {
    super(
      `Project scope mismatch: expected ${expectedProjectId}, received ${actualProjectId}`,
    );
    this.name = "ProjectScopeError";
    this.expectedProjectId = expectedProjectId;
    this.actualProjectId = actualProjectId;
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
