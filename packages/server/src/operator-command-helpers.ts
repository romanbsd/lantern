import { knownCapabilities } from "@lantern/agent-runtime";
import type { RunSchedule, RunScheduleInput } from "@lantern/contracts";
import { parseGooglePlayAccountIdentity } from "@lantern/contracts";
import { canonicalJson } from "@lantern/core";
import { ApplicationNotFoundError, RunScheduleStateError } from "@lantern/db";
import { z } from "zod";
import { appMarketScanScheduleNames } from "./app-market-scan-plan.js";

export function missingApplication(
  applicationId: string,
): ApplicationNotFoundError {
  return new ApplicationNotFoundError(`Application ${applicationId} not found`);
}

export function assertKnownCapability(capability: string): void {
  z.enum(knownCapabilities).parse(capability);
}

export function assertSameAppMarketSchedule(
  existing: RunSchedule,
  expected: RunScheduleInput,
): void {
  if (
    !appMarketScanScheduleNames.includes(
      existing.name as (typeof appMarketScanScheduleNames)[number],
    ) ||
    canonicalJson(existing.template) !== canonicalJson(expected.template)
  ) {
    throw new RunScheduleStateError(
      `Schedule ${existing.name} already exists with different configuration`,
    );
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code: string }).code === "23505"
  );
}

/**
 * Namespace the plan-recording request id is derived from. It is deliberately
 * not an evidence source: a plan revision is a prediction, and predictions are
 * not evidence.
 */
export const LIFECYCLE_MEASUREMENT_PLAN_REQUEST_NAMESPACE =
  "lifecycle.measurement.plan";

export function safeGooglePlayPackage(accountIdentity: string): string | null {
  try {
    return parseGooglePlayAccountIdentity(accountIdentity).packageName;
  } catch {
    return null;
  }
}
