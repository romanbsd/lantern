import {
  ExternalActionAdmissionInputSchema,
  ExternalActionAdmissionSchema,
} from "@lantern/contracts";
import type { PostgresExternalActionAdmissionStore } from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { mastodonPublisherActor } from "./mastodon-publisher-context.js";
import {
  ExternalActionExecutionError,
  type ExternalActionAdapterContext,
} from "./external-action-runtime.js";

export function createMastodonAdmissionGate(
  store: Pick<PostgresExternalActionAdmissionStore, "admit">,
  logger: LanternLogger,
) {
  return async (
    context: ExternalActionAdapterContext,
    dispatchSequence: number,
    verifiedSecretRef: string,
  ): Promise<void> => {
    if (!context.executionClaim)
      throw new ExternalActionExecutionError(
        "Publication requires a canonical execution claim",
        "social_publication_admission_claim_missing",
        false,
      );
    // Deliberate boundary validation: the injectable store port is not trusted
    // to return a valid receipt or accept a valid dispatch sequence.
    const { admission: rawAdmission, replayed } = await store.admit(
      ExternalActionAdmissionInputSchema.parse({
        applicationId: context.action.applicationId,
        actionId: context.action.id,
        expectedRequestSha256: context.action.requestSha256,
        verifiedSecretRef,
        leaseId: context.executionClaim.leaseId,
        attempt: context.executionClaim.attempt,
        dispatchSequence,
      }),
    );
    const admission = ExternalActionAdmissionSchema.parse(rawAdmission);
    const identity = {
      actor: mastodonPublisherActor,
      applicationId: context.action.applicationId,
      companyId: context.action.companyId,
      actionId: context.action.id,
      admissionId: admission.id,
      leaseId: context.executionClaim.leaseId,
      attempt: context.executionClaim.attempt,
      dispatchSequence,
    };
    if (
      admission.applicationId !== context.action.applicationId ||
      admission.actionId !== context.action.id ||
      admission.companyId !== context.action.companyId ||
      admission.requestSha256 !== context.action.requestSha256 ||
      admission.leaseId !== context.executionClaim.leaseId ||
      admission.attempt !== context.executionClaim.attempt ||
      admission.dispatchSequence !== dispatchSequence
    ) {
      logger.error(
        {
          ...identity,
          eventType: "external_action.dispatch_admission_identity_mismatch",
          reasons: admission.evaluation.reasons,
        },
        "Publication admission identity mismatch; no dispatch permission granted",
      );
      throw new ExternalActionExecutionError(
        "Publication admission identity mismatch",
        "social_publication_admission_identity_mismatch",
        false,
      );
    }
    logger[admission.admitted && !replayed ? "info" : "warn"](
      {
        ...identity,
        eventType: "external_action.dispatch_admission",
        guards: admission.guards,
        admitted: admission.admitted,
        replayed,
        reasons: admission.evaluation.reasons,
      },
      "Mastodon dispatch admission recorded",
    );
    if (!admission.admitted || replayed)
      throw new ExternalActionExecutionError(
        "Mastodon dispatch admission refused; review current policy, evidence, approval and lease",
        replayed
          ? "social_publication_admission_replay"
          : "social_publication_admission_refused",
        false,
      );
  };
}
