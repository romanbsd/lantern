import type { ApplicationLifecycleAction } from "@lantern/contracts";

export type ApplicationOperationalStatus =
  "draft" | "active" | "paused" | "retired";

export type ApplicationOnboardingState =
  "draft" | "valid" | "active" | "paused" | "archived";

export class InvalidApplicationLifecycleTransitionError extends Error {
  override readonly name = "InvalidApplicationLifecycleTransitionError";

  constructor(
    readonly currentStatus: ApplicationOperationalStatus,
    readonly action: ApplicationLifecycleAction,
  ) {
    super(`Cannot ${action} an application with status ${currentStatus}`);
  }
}

export function transitionApplicationLifecycle(
  currentStatus: ApplicationOperationalStatus,
  action: ApplicationLifecycleAction,
): ApplicationOperationalStatus {
  if (action === "activate" && ["draft", "paused"].includes(currentStatus)) {
    return "active";
  }
  if (action === "pause" && currentStatus === "active") return "paused";
  if (action === "archive" && currentStatus !== "retired") return "retired";
  throw new InvalidApplicationLifecycleTransitionError(currentStatus, action);
}

export function applicationOnboardingState(
  status: ApplicationOperationalStatus,
  activationReady: boolean,
): ApplicationOnboardingState {
  if (status === "retired") return "archived";
  if (status === "draft" && activationReady) return "valid";
  return status;
}
