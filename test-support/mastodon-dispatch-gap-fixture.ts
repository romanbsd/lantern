import { MastodonDispatchGapReceiptSchema } from "../packages/contracts/src/mastodon-dispatch-gap.js";
import { canonicalSha256 } from "../packages/core/src/canonical-json.js";
const gapApplicationId = "11111111-1111-4111-8111-111111111111";
const gapActionId = "22222222-2222-4222-8222-222222222222";
const gapStartedId = "33333333-3333-4333-8333-333333333333";
export function dispatchGapFixture() {
  const started = {
    id: gapStartedId,
    applicationId: gapApplicationId,
    companyId: "44444444-4444-4444-8444-444444444444",
    actionId: gapActionId,
    admissionId: "55555555-5555-4555-8555-555555555555",
    leaseId: "66666666-6666-4666-8666-666666666666",
    attempt: 1,
    dispatchSequence: 1,
    requestSha256: "a".repeat(64),
    recordedAt: "2026-10-08T12:00:00.000Z",
    phase: "dispatch_started" as const,
  };
  return MastodonDispatchGapReceiptSchema.parse({
    applicationId: gapApplicationId,
    companyId: started.companyId,
    evidenceId: "77777777-7777-4777-8777-777777777777",
    actorId: "operator",
    input: {
      requestId: "88888888-8888-4888-8888-888888888888",
      actionId: gapActionId,
      dispatchStartedId: gapStartedId,
      expectedStartedSha256: canonicalSha256(started),
      reason: "Inspect unanswered intent",
      uncertaintyAcknowledged: true,
    },
    started,
    recordedAt: "2026-10-08T12:02:00.000Z",
    expirationBasis: "current_expired_lease",
    expiredLeaseAt: "2026-10-08T12:01:00.000Z",
    leaseRecoveryEventId: null,
    classification: "local_missing_result_inference",
    actionQuarantined: true,
    providerOutcomeKnown: false,
    dispatchPermissionGranted: false,
    replayPermissionGranted: false,
  });
}
