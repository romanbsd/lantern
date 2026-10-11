import { z } from "zod";
import { ExternalActionAdmissionSchema } from "./external-action-autonomy.js";
const a = ExternalActionAdmissionSchema.shape;
export const maxMastodonDispatchCheckpoints = 50;
const identity = {
  id: a.id,
  applicationId: a.applicationId,
  companyId: a.companyId,
  actionId: a.actionId,
  admissionId: a.id,
  leaseId: a.leaseId,
  attempt: a.attempt,
  dispatchSequence: a.dispatchSequence,
  requestSha256: a.requestSha256,
  recordedAt: z.iso.datetime(),
};
export const MastodonDispatchBeginInputSchema = z
  .object({
    applicationId: a.applicationId,
    companyId: a.companyId,
    actionId: a.actionId,
    leaseId: a.leaseId,
    attempt: a.attempt,
    dispatchSequence: a.dispatchSequence,
    requestSha256: a.requestSha256,
  })
  .strict();
export type MastodonDispatchBeginInput = z.infer<
  typeof MastodonDispatchBeginInputSchema
>;
export const MastodonDispatchStartedSchema = z
  .object({ ...identity, phase: z.literal("dispatch_started") })
  .strict();
export type MastodonDispatchStarted = z.infer<
  typeof MastodonDispatchStartedSchema
>;
export const MastodonDispatchOutcomeSchema = z
  .object({
    outcome: z.enum([
      "response_recorded",
      "definite_rejection",
      "uncertain",
      "not_sent",
    ]),
    failureKind: z
      .enum([
        "authentication",
        "authorization_scope",
        "rate_limit",
        "outage",
        "integrity",
        "network",
        "dns",
        "unreachable",
        "aborted",
        "unknown",
      ])
      .nullable(),
    statusCode: z.number().int().min(100).max(599).nullable(),
    responseSha256: a.requestSha256.nullable(),
  })
  .strict()
  .refine(
    (r) =>
      r.outcome === "response_recorded"
        ? r.responseSha256 !== null &&
          r.failureKind === null &&
          r.statusCode === null
        : r.responseSha256 === null &&
          r.failureKind !== null &&
          (r.outcome !== "definite_rejection" ||
            (r.statusCode !== null && r.statusCode >= 400)) &&
          (r.outcome !== "not_sent" || r.statusCode === null),
    "Outcome must preserve safe response or failure evidence",
  );
export type MastodonDispatchOutcome = z.infer<
  typeof MastodonDispatchOutcomeSchema
>;
function validOutcome(r: MastodonDispatchOutcome) {
  return MastodonDispatchOutcomeSchema.safeParse({
    outcome: r.outcome,
    failureKind: r.failureKind,
    statusCode: r.statusCode,
    responseSha256: r.responseSha256,
  }).success;
}
export const MastodonDispatchResultSchema = z
  .object({
    ...identity,
    phase: z.literal("provider_result"),
    startedId: a.id,
    ...MastodonDispatchOutcomeSchema.shape,
  })
  .strict()
  .refine(validOutcome, "Invalid provider checkpoint outcome");
export type MastodonDispatchResult = z.infer<
  typeof MastodonDispatchResultSchema
>;
/** A settled local promise, not a provider response or remote inactivity proof. */
export const MastodonInvocationSettlementSchema = z
  .object({
    ...identity,
    phase: z.literal("invocation_settled"),
    startedId: a.id,
    invocationState: z.literal("settled"),
    scope: z.literal("local_invocation_only"),
    providerResultConfirmation: z.literal("unconfirmed"),
    dispatchPermissionGranted: z.literal(false),
    replayPermissionGranted: z.literal(false),
  })
  .strict();
export type MastodonInvocationSettlement = z.infer<
  typeof MastodonInvocationSettlementSchema
>;
export const MastodonDispatchCheckpointSchema = z.discriminatedUnion("phase", [
  MastodonDispatchStartedSchema,
  MastodonDispatchResultSchema,
  MastodonInvocationSettlementSchema,
]);
export type MastodonDispatchCheckpoint = z.infer<
  typeof MastodonDispatchCheckpointSchema
>;
export const MastodonDispatchFinishInputSchema = z
  .object({
    applicationId: a.applicationId,
    startedId: a.id,
    ...MastodonDispatchOutcomeSchema.shape,
  })
  .strict()
  .refine(validOutcome, "Invalid dispatch finish input");
export type MastodonDispatchFinishInput = z.infer<
  typeof MastodonDispatchFinishInputSchema
>;
