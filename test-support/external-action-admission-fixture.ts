import { randomUUID } from "node:crypto";
import {
  ExternalActionAdmissionHistorySchema,
  ExternalActionAdmissionSchema,
} from "../packages/contracts/src/external-action-autonomy.js";
import { deriveMastodonAutonomyProfile } from "../packages/core/src/external-action-autonomy.js";
import { actionAutonomyFixture } from "./external-action-autonomy-fixture.js";

export function externalActionAdmissionHistoryFixture(
  applicationId = "11111111-1111-4111-8111-111111111111",
) {
  const f = actionAutonomyFixture(applicationId);
  const at = "2026-10-07T12:00:00.000Z";
  const { proposal } = deriveMastodonAutonomyProfile(
    applicationId,
    f.action,
    f.action.requestSha256,
    f.revision,
  );
  const admission = ExternalActionAdmissionSchema.parse({
    id: randomUUID(),
    applicationId,
    companyId: f.action.companyId,
    actionId: f.action.id,
    leaseId: randomUUID(),
    attempt: 1,
    dispatchSequence: 1,
    requestSha256: f.action.requestSha256,
    profile: "mastodon_public_text_v1",
    package: {
      id: f.revision.packageId,
      revision: 1,
      sha256: f.revision.sha256,
    },
    proposal: { ...proposal, requestedAt: at, evidence: [] },
    evaluation: {
      disposition: "deny",
      reasons: ["external_action_guard_failed"],
      policyRevisionId: null,
      policySha256: null,
      constraints: {},
    },
    evidenceSnapshot: {
      source: "canonical_public_evidence",
      applicationId,
      capability: proposal.capability,
      actionType: proposal.actionType,
      asOf: at,
      available: true,
      references: [],
      unavailableIds: [],
      dispatchPermissionGranted: false,
    },
    guards: {
      applicationActive: true,
      actionExecuting: true,
      leaseCurrent: true,
      leaseFresh: true,
      approvalBound: true,
      dispatchSequenceValid: true,
      publishingEnabled: false,
      connectionAuthorized: true,
    },
    admitted: false,
    evaluatedAt: at,
  });
  return ExternalActionAdmissionHistorySchema.parse({
    applicationId,
    readCompletedAt: "2026-10-07T12:01:00.000Z",
    dispatchPermissionGranted: false,
    nextCursor: null,
    items: [
      {
        admission,
        currentAction: {
          id: f.action.id,
          applicationId,
          companyId: f.action.companyId,
          capability: f.action.capability,
          requestSha256: f.action.requestSha256,
          status: "reconciling",
          attemptCount: 1,
          completedAt: null,
          responseRecorded: false,
          providerReferenceRecorded: false,
        },
      },
    ],
  });
}
