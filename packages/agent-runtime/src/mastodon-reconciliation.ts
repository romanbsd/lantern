import { randomUUID } from "node:crypto";
import { z } from "zod";
import { MastodonError, type MastodonStatus } from "@lantern/adapters";
import {
  MastodonDispatchBeginInputSchema,
  MastodonDispatchStartedSchema,
  MastodonDispatchResultSchema,
  MastodonDispatchGapReceiptSchema,
  MastodonReconciliationRecordSchema,
  MastodonReconciliationObservationSchema,
  reconciliationObservationFields,
  mastodonReconciliationClockSkewMs,
  mastodonReconciliationWindowMs,
  mastodonReconciliationReadLimit,
  mastodonReconciliationReadTimeoutMs,
  maxMastodonReconciliationCandidates,
  MastodonReconciliationStatusIdSchema,
  type MastodonReconciliationObservation,
  type MastodonDispatchStarted,
  type MastodonDispatchResult,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import type { PostgresMastodonDispatchStore } from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import {
  ExternalActionExecutionError,
  type ExternalActionAdapterContext,
} from "./external-action-runtime.js";
import { mastodonPublisherActor } from "./mastodon-publisher-context.js";
import {
  normalizePlainStatusText,
  normalizeStatusText,
} from "./mastodon-status-text.js";

export type MastodonReconciliationTarget = {
  accountId: string;
  statusText: string;
};
const providerMetadata = z
  .array(
    z.looseObject({
      id: MastodonReconciliationStatusIdSchema,
      content: z.string(),
      created_at: z.iso.datetime({ offset: true }),
      account: z.looseObject({ id: z.string().min(1) }),
    }),
  )
  .max(maxMastodonReconciliationCandidates);

export function createMastodonReconciler(
  store: Pick<
    PostgresMastodonDispatchStore,
    "getUncertainDispatch" | "recordReconciliation"
  > &
    Partial<Pick<PostgresMastodonDispatchStore, "getGapDispatch">>,
  logger: LanternLogger,
  now: () => Date = () => new Date(),
) {
  return async (
    context: ExternalActionAdapterContext,
    dispatchSequence: number,
    target: MastodonReconciliationTarget,
    read: (signal: AbortSignal) => Promise<readonly MastodonStatus[]>,
    observationId?: string,
    dispatchGapId: string | null = null,
  ): Promise<MastodonStatus | null> => {
    const identity = {
      eventType: "social_publication.reconciliation_observed",
      applicationId: context.action.applicationId,
      companyId: context.action.companyId,
      actionId: context.action.id,
      actor: mastodonPublisherActor,
      attempt: context.executionClaim?.attempt,
      dispatchSequence,
    };
    let started: MastodonDispatchStarted;
    let result: MastodonDispatchResult | null;
    try {
      if (!context.executionClaim)
        throw new Error("Reconciliation execution claim missing");
      const expected = MastodonDispatchBeginInputSchema.parse({
        applicationId: context.action.applicationId,
        companyId: context.action.companyId,
        actionId: context.action.id,
        requestSha256: context.action.requestSha256,
        ...context.executionClaim,
        dispatchSequence,
      });
      if (dispatchGapId !== null && !store.getGapDispatch)
        throw new Error("Gap recovery store capability unavailable");
      const pair =
        dispatchGapId === null
          ? await store.getUncertainDispatch(expected)
          : await store.getGapDispatch?.(expected, dispatchGapId);
      if (!pair) throw new Error("Scoped recovery dispatch unavailable");
      started = MastodonDispatchStartedSchema.parse(pair.started);
      result =
        pair.result === null
          ? null
          : MastodonDispatchResultSchema.parse(pair.result);
      if (dispatchGapId !== null) {
        if (result !== null)
          throw new Error("Gap recovery must not carry a provider result");
        if (!("gap" in pair)) throw new Error("Gap provenance missing");
        const gap = MastodonDispatchGapReceiptSchema.parse(pair.gap);
        if (
          gap.evidenceId !== dispatchGapId ||
          gap.applicationId !== started.applicationId ||
          gap.companyId !== started.companyId ||
          gap.input.actionId !== started.actionId ||
          gap.input.dispatchStartedId !== started.id ||
          canonicalSha256(gap.started) !== canonicalSha256(started)
        )
          throw new Error("Gap recovery identity mismatch");
      }
      for (const key of MastodonDispatchBeginInputSchema.keyof().options)
        if (
          started[key] !== expected[key] ||
          (result !== null && result[key] !== expected[key])
        )
          throw new Error("Reconciliation dispatch identity mismatch");
      if (
        (dispatchGapId === null && result === null) ||
        (result !== null &&
          (result.outcome !== "uncertain" ||
            result.startedId !== started.id ||
            result.admissionId !== started.admissionId))
      )
        throw new Error("Reconciliation requires linked uncertain result");
    } catch (error) {
      logger.error(
        { ...identity, err: normalizeError(error) },
        "Scoped uncertain dispatch unavailable; recovery not accepted",
      );
      throw unavailable();
    }
    const id = observationId ?? randomUUID();
    const readStartedAt = now().toISOString();
    let recent: readonly MastodonStatus[] | null = null;
    let failureKind: MastodonReconciliationObservation["failureKind"] = null;
    try {
      // Read-only recovery deliberately survives an aborted original write signal.
      recent = await read(
        AbortSignal.timeout(mastodonReconciliationReadTimeoutMs),
      );
    } catch (error) {
      if (error instanceof DOMException && error.name === "TimeoutError")
        failureKind = "timeout";
      else if (error instanceof MastodonError) failureKind = error.kind;
      else failureKind = "unknown";
      logger.warn(
        {
          ...identity,
          observationId: id,
          errorCode: "mastodon_reconciliation_read_failed",
          failureKind,
          err: normalizeError(new Error("Mastodon recovery read failed")),
        },
        "Provider recovery read failed; not evidence of absence",
      );
    }
    const readCompletedAt = now().toISOString();
    const windowStartedAt = new Date(
      Date.parse(started.recordedAt) - mastodonReconciliationClockSkewMs,
    ).toISOString();
    const windowEndedAt = new Date(
      Math.min(
        Date.parse(started.recordedAt) + mastodonReconciliationWindowMs,
        Date.parse(readCompletedAt) + mastodonReconciliationClockSkewMs,
      ),
    ).toISOString();
    const base = {
      targetTextSha256: canonicalSha256(
        normalizePlainStatusText(target.statusText),
      ),
      readStartedAt,
      readCompletedAt,
      windowStartedAt,
      windowEndedAt,
    };
    let selected: MastodonStatus | null = null;
    let observation: MastodonReconciliationObservation;
    if (recent === null) {
      observation = {
        ...base,
        outcome: "read_failed",
        candidateCount: null,
        matchingCandidateCount: null,
        responseSha256: null,
        observedStatusId: null,
        observedStatusSha256: null,
        failureKind,
      };
    } else {
      const safe = providerMetadata.safeParse(recent);
      if (!safe.success) {
        observation = {
          ...base,
          outcome: "invalid_response",
          candidateCount: Math.min(
            recent.length,
            maxMastodonReconciliationCandidates,
          ),
          matchingCandidateCount: 0,
          responseSha256: null,
          observedStatusId: null,
          observedStatusSha256: null,
          failureKind: null,
        };
      } else {
        try {
          const matches = recent.filter(
            (s) =>
              s.account.id === target.accountId &&
              Date.parse(s.created_at) >= Date.parse(windowStartedAt) &&
              Date.parse(s.created_at) <= Date.parse(windowEndedAt) &&
              normalizeStatusText(s.content) ===
                normalizePlainStatusText(target.statusText),
          );
          let outcome: MastodonReconciliationObservation["outcome"];
          if (recent.length >= mastodonReconciliationReadLimit)
            outcome = "incomplete_response";
          else if (matches.length === 1) outcome = "unique_candidate";
          else if (matches.length === 0) outcome = "no_match";
          else outcome = "multiple_matches";
          selected =
            outcome === "unique_candidate" ? (matches[0] ?? null) : null;
          observation = {
            ...base,
            outcome,
            candidateCount: recent.length,
            matchingCandidateCount: matches.length,
            responseSha256: canonicalSha256(recent),
            observedStatusId: selected?.id ?? null,
            observedStatusSha256: selected ? canonicalSha256(selected) : null,
            failureKind: null,
          };
        } catch (error) {
          // An untrusted candidate can fail text decoding/hash normalization. Do not log its body.
          logger.warn(
            {
              ...identity,
              observationId: id,
              errorCode: "mastodon_reconciliation_invalid_response",
              errorType: error instanceof Error ? error.name : "unknown",
              err: normalizeError(
                new Error("Mastodon response normalization failed"),
              ),
            },
            "Provider response could not be safely normalized",
          );
          observation = {
            ...base,
            outcome: "invalid_response",
            candidateCount: recent.length,
            matchingCandidateCount: 0,
            responseSha256: null,
            observedStatusId: null,
            observedStatusSha256: null,
            failureKind: null,
          };
          selected = null;
        }
      }
    }
    try {
      const validated =
        MastodonReconciliationObservationSchema.parse(observation);
      const record = MastodonReconciliationRecordSchema.parse(
        await store.recordReconciliation({
          ...MastodonDispatchBeginInputSchema.parse({
            applicationId: started.applicationId,
            companyId: started.companyId,
            actionId: started.actionId,
            leaseId: started.leaseId,
            attempt: started.attempt,
            dispatchSequence: started.dispatchSequence,
            requestSha256: started.requestSha256,
          }),
          id,
          dispatchStartedId: started.id,
          providerResultId: result?.id ?? null,
          dispatchGapId,
          ...validated,
        }),
      );
      for (const key of MastodonDispatchBeginInputSchema.keyof().options)
        if (record[key] !== started[key])
          throw new Error("Recorded reconciliation scope mismatch");
      if (
        record.id !== id ||
        record.dispatchStartedId !== started.id ||
        record.providerResultId !== (result?.id ?? null) ||
        (record.dispatchGapId ?? null) !== dispatchGapId ||
        record.admissionId !== started.admissionId ||
        canonicalSha256(reconciliationObservationFields(record)) !==
          canonicalSha256(validated)
      )
        throw new Error("Recorded reconciliation observation mismatch");
      logger[record.outcome === "unique_candidate" ? "info" : "warn"](
        {
          ...identity,
          observationId: record.id,
          dispatchStartedId: started.id,
          providerResultId: result?.id ?? null,
          dispatchGapId,
          outcome: record.outcome,
          candidateCount: record.candidateCount,
          matchingCandidateCount: record.matchingCandidateCount,
          sourceClaim: true,
        },
        "Recovery observation recorded; no replay or business-outcome proof",
      );
      return selected;
    } catch (error) {
      logger.error(
        {
          ...identity,
          observationId: id,
          dispatchStartedId: started.id,
          providerResultId: result?.id ?? null,
          dispatchGapId,
          observedOutcome: observation.outcome,
          candidateCount: observation.candidateCount,
          matchingCandidateCount: observation.matchingCandidateCount,
          observedStatusId: observation.observedStatusId,
          responseSha256: observation.responseSha256,
          err: normalizeError(error),
        },
        "Recovery observation persistence uncertain; publication not materialized",
      );
      throw unavailable();
    }
  };
}
function unavailable() {
  return new ExternalActionExecutionError(
    "Mastodon reconciliation observation unavailable",
    "social_publication_reconciliation_unrecorded",
    false,
    true,
  );
}
