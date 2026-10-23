import type { ApplicationCard } from "@lantern/db";
import type { StatusTone } from "./status-pill";

type OnboardingState = ApplicationCard["onboardingState"];

// Operator-facing wording for the raw lifecycle state. `valid` means setup
// checks passed but nothing runs until an operator activates it.
const display: Record<OnboardingState, { label: string; tone: StatusTone }> = {
  draft: { label: "Setup incomplete", tone: "warning" },
  valid: { label: "Ready to activate", tone: "info" },
  active: { label: "Active", tone: "success" },
  paused: { label: "Paused", tone: "warning" },
  archived: { label: "Archived", tone: "neutral" },
};

export function onboardingStateDisplay(state: OnboardingState) {
  return display[state];
}

// `valid` already passed setup; its next step is Activate in the workspace.
export function needsSetup(state: OnboardingState): boolean {
  return state === "draft";
}
