import {
  ExternalActionTriageSchema,
  type ExternalActionTriageInput,
} from "../packages/contracts/src/external-action-triage.js";
import { classifyExternalActionTriage } from "../packages/core/src/external-action-triage.js";
import { externalActionAdmissionHistoryFixture } from "./external-action-admission-fixture.js";
export function externalActionTriageFixture(
  applicationId = "11111111-1111-4111-8111-111111111111",
  actionId?: string,
  overrides: Partial<ExternalActionTriageInput> = {},
) {
  const h = externalActionAdmissionHistoryFixture(applicationId);
  const item = h.items[0];
  if (!item) throw new Error("Admission fixture item missing");
  const currentAction = {
    ...item.currentAction,
    ...(actionId ? { id: actionId } : {}),
    status: "failed" as const,
  };
  const input: ExternalActionTriageInput = {
    currentAction,
    lastFailureCode: "publication_disabled",
    currentAttemptAdmissions: [],
    hasOlderCurrentAttemptAdmissions: false,
    currentAttemptDispatches: [],
    hasOlderCurrentAttemptDispatches: false,
    currentAttemptReconciliations: [],
    hasOlderCurrentAttemptReconciliations: false,
    currentAttemptDispatchGaps: [],
    hasOlderCurrentAttemptDispatchGaps: false,
    ...overrides,
  };
  return ExternalActionTriageSchema.parse({
    ...input,
    version: "mastodon_refusal_triage_v1",
    classification: classifyExternalActionTriage(input),
    readCompletedAt: h.readCompletedAt,
    advisoryOnly: true,
    dispatchPermissionGranted: false,
    replayPermissionGranted: false,
  });
}
