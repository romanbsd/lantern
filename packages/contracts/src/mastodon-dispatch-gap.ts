import { z } from "zod";
import { MastodonDispatchStartedSchema } from "./mastodon-dispatch.js";

export const mastodonDispatchGapSource = "mastodon:dispatch_gap";
export const mastodonDispatchGapFailureCode =
  "mastodon_dispatch_result_missing";
export const maxMastodonDispatchGaps = 25;
export const MastodonDispatchGapInputSchema = z
  .object({
    requestId: z.uuid(),
    actionId: z.uuid(),
    dispatchStartedId: z.uuid(),
    expectedStartedSha256: z.string().regex(/^[a-f0-9]{64}$/),
    reason: z.string().trim().min(1).max(500),
    uncertaintyAcknowledged: z.literal(true),
  })
  .strict();
export type MastodonDispatchGapInput = z.infer<
  typeof MastodonDispatchGapInputSchema
>;
export const MastodonDispatchGapReceiptSchema = z
  .object({
    applicationId: z.uuid(),
    companyId: z.uuid(),
    evidenceId: z.uuid(),
    actorId: z.string().trim().min(1).max(200),
    input: MastodonDispatchGapInputSchema,
    started: MastodonDispatchStartedSchema,
    recordedAt: z.iso.datetime(),
    expirationBasis: z.enum([
      "current_expired_lease",
      "recorded_expired_lease_recovery",
    ]),
    expiredLeaseAt: z.iso.datetime().nullable(),
    leaseRecoveryEventId: z.uuid().nullable(),
    classification: z.literal("local_missing_result_inference"),
    actionQuarantined: z.literal(true),
    providerOutcomeKnown: z.literal(false),
    dispatchPermissionGranted: z.literal(false),
    replayPermissionGranted: z.literal(false),
  })
  .strict()
  .refine(
    (r) =>
      r.applicationId === r.started.applicationId &&
      r.companyId === r.started.companyId &&
      r.input.actionId === r.started.actionId &&
      r.input.dispatchStartedId === r.started.id &&
      (r.expirationBasis === "current_expired_lease"
        ? r.expiredLeaseAt !== null &&
          r.leaseRecoveryEventId === null &&
          Date.parse(r.expiredLeaseAt) <= Date.parse(r.recordedAt)
        : r.expiredLeaseAt === null && r.leaseRecoveryEventId !== null),
    "Gap receipt scope and expiration basis must agree",
  );
export type MastodonDispatchGapReceipt = z.infer<
  typeof MastodonDispatchGapReceiptSchema
>;
