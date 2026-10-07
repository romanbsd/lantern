import {
  MastodonDispatchStartedSchema,
  MastodonDispatchResultSchema,
  MastodonDispatchOutcomeSchema,
  MastodonDispatchBeginInputSchema,
  type MastodonDispatchOutcome,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import { MastodonError, type MastodonStatus } from "@lantern/adapters";
import type { PostgresMastodonDispatchStore } from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import {
  ExternalActionExecutionError,
  type ExternalActionAdapterContext,
} from "./external-action-runtime.js";

export function isMastodonWriteOutcomeUnknown(error: unknown) {
  return (
    (error instanceof DOMException && error.name === "TimeoutError") ||
    (error instanceof MastodonError &&
      (error.kind === "network" ||
        (error.kind === "integrity" &&
          error.statusCode !== null &&
          error.statusCode >= 200 &&
          error.statusCode < 300)))
  );
}
export function mastodonDispatchFailure(
  error: unknown,
): MastodonDispatchOutcome {
  if (error instanceof MastodonError) {
    if (isMastodonWriteOutcomeUnknown(error))
      return {
        outcome: "uncertain",
        failureKind: error.kind,
        statusCode: error.statusCode,
        responseSha256: null,
      };
    if (error.kind === "dns" || error.kind === "unreachable")
      return {
        outcome: "not_sent",
        failureKind: error.kind,
        statusCode: null,
        responseSha256: null,
      };
    if (error.statusCode !== null && error.statusCode >= 400)
      return {
        outcome: "definite_rejection",
        failureKind: error.kind,
        statusCode: error.statusCode,
        responseSha256: null,
      };
  }
  return {
    outcome: "uncertain",
    failureKind: "unknown",
    statusCode: null,
    responseSha256: null,
  };
}
export function createMastodonDispatchRecorder(
  store: Pick<PostgresMastodonDispatchStore, "begin" | "finish">,
  logger: LanternLogger,
) {
  return async (
    context: ExternalActionAdapterContext,
    dispatchSequence: number,
    invoke: () => Promise<MastodonStatus>,
  ) => {
    const claim = context.executionClaim;
    const identity = {
      eventType: "social_publication.dispatch_checkpoint",
      applicationId: context.action.applicationId,
      companyId: context.action.companyId,
      actionId: context.action.id,
      actor: { kind: "service", id: "mastodon-publisher" },
      attempt: claim?.attempt,
      dispatchSequence,
    };
    if (!claim)
      throw new ExternalActionExecutionError(
        "Dispatch requires execution claim",
        "social_publication_checkpoint_unavailable",
        false,
      );
    let start;
    try {
      start = MastodonDispatchStartedSchema.parse(
        await store.begin(
          MastodonDispatchBeginInputSchema.parse({
            applicationId: context.action.applicationId,
            companyId: context.action.companyId,
            actionId: context.action.id,
            leaseId: claim.leaseId,
            attempt: claim.attempt,
            dispatchSequence,
            requestSha256: context.action.requestSha256,
          }),
        ),
      );
      if (
        start.applicationId !== context.action.applicationId ||
        start.companyId !== context.action.companyId ||
        start.actionId !== context.action.id ||
        start.leaseId !== claim.leaseId ||
        start.attempt !== claim.attempt ||
        start.dispatchSequence !== dispatchSequence ||
        start.requestSha256 !== context.action.requestSha256
      )
        throw new Error("Dispatch checkpoint scope mismatch");
    } catch (error) {
      logger.error(
        { ...identity, err: normalizeError(error) },
        "Dispatch intent unavailable; provider not invoked by this call",
      );
      throw new ExternalActionExecutionError(
        "Dispatch intent persistence uncertain; no replay",
        "social_publication_checkpoint_unavailable",
        false,
        true,
      );
    }
    logger.info(
      {
        ...identity,
        checkpointId: start.id,
        admissionId: start.admissionId,
        phase: start.phase,
      },
      "Local dispatch intent recorded; not provider receipt proof",
    );
    const finish = async (outcome: MastodonDispatchOutcome) => {
      try {
        const parsed = MastodonDispatchOutcomeSchema.parse(outcome);
        const r = MastodonDispatchResultSchema.parse(
          await store.finish({
            applicationId: start.applicationId,
            startedId: start.id,
            ...parsed,
          }),
        );
        if (
          r.applicationId !== start.applicationId ||
          r.companyId !== start.companyId ||
          r.actionId !== start.actionId ||
          r.admissionId !== start.admissionId ||
          r.startedId !== start.id ||
          r.leaseId !== start.leaseId ||
          r.attempt !== start.attempt ||
          r.dispatchSequence !== start.dispatchSequence ||
          r.requestSha256 !== start.requestSha256 ||
          r.outcome !== parsed.outcome ||
          r.failureKind !== parsed.failureKind ||
          r.statusCode !== parsed.statusCode ||
          r.responseSha256 !== parsed.responseSha256
        )
          throw new Error("Provider checkpoint identity or outcome mismatch");
        logger[r.outcome === "response_recorded" ? "info" : "warn"](
          {
            ...identity,
            checkpointId: r.id,
            admissionId: r.admissionId,
            phase: r.phase,
            ...parsed,
          },
          "Provider result checkpoint recorded; no replay permission",
        );
      } catch (error) {
        logger.error(
          {
            ...identity,
            startedId: start.id,
            ...outcome,
            err: normalizeError(error),
          },
          "Provider checkpoint persistence failed; reconcile without replay",
        );
        throw new ExternalActionExecutionError(
          "Provider checkpoint persistence uncertain",
          "social_publication_checkpoint_unavailable",
          false,
          true,
        );
      }
    };
    if (context.signal.aborted) {
      await finish({
        outcome: "not_sent",
        failureKind: "aborted",
        statusCode: null,
        responseSha256: null,
      });
      throw new ExternalActionExecutionError(
        "Dispatch aborted before invocation",
        "social_publication_admission_aborted",
        false,
      );
    }
    let response: MastodonStatus;
    try {
      response = await invoke();
    } catch (error) {
      const outcome = mastodonDispatchFailure(error);
      await finish(outcome);
      if (
        outcome.outcome === "uncertain" &&
        !isMastodonWriteOutcomeUnknown(error)
      )
        throw new ExternalActionExecutionError(
          "Provider outcome uncertain",
          "social_publication_outcome_unknown",
          false,
          true,
        );
      throw error;
    }
    await finish({
      outcome: "response_recorded",
      failureKind: null,
      statusCode: null,
      responseSha256: canonicalSha256(response),
    });
    return response;
  };
}
