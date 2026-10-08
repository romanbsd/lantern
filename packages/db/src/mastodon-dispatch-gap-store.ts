import type { Sql, TransactionSql } from "postgres";
import {
  parseCompanyDefinition,
  type Evidence,
  type JsonValue,
} from "@lantern/company-model";
import {
  ApplicationIdSchema,
  ExternalActionAdmissionSchema,
  MastodonDispatchBeginInputSchema,
  MastodonDispatchGapInputSchema,
  MastodonDispatchGapReceiptSchema,
  SocialPublicationActionRequestSchema,
  mastodonDispatchGapSource,
  mastodonDispatchGapFailureCode,
  mastodonPublicationCapability,
  maxMastodonDispatchGaps,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import {
  deriveIdempotentEvidenceId,
  readEvidenceInTransaction,
  readEvidenceRecord,
  recordEvidenceInTransaction,
} from "./evidence-store.js";
import {
  MastodonDispatchStateError,
  readClock,
  readMastodonDispatchCheckpoint,
} from "./mastodon-dispatch-store.js";
import { insertCompanyEvent } from "./company-event-store.js";

/** Local absence-at-read-time inference, never a fabricated provider result. */
export class PostgresMastodonDispatchGapStore {
  constructor(private readonly sql: Sql) {}
  async quarantine(rawApplicationId: string, raw: unknown, rawActorId: string) {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = MastodonDispatchGapInputSchema.parse(raw);
    const actorId =
      MastodonDispatchGapReceiptSchema.shape.actorId.parse(rawActorId);
    const evidenceId = deriveIdempotentEvidenceId(
      applicationId,
      mastodonDispatchGapSource,
      input.requestId,
    );
    return this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`mastodon-gap:${applicationId}:${input.requestId}`},0))`;
      const prior = await readEvidenceInTransaction(
        tx,
        applicationId,
        evidenceId,
      );
      if (prior) {
        const receipt = MastodonDispatchGapReceiptSchema.parse(prior.content);
        if (
          prior.source !== mastodonDispatchGapSource ||
          prior.companyId !== receipt.companyId ||
          prior.contentSha256 !== canonicalSha256(receipt) ||
          receipt.applicationId !== applicationId ||
          receipt.evidenceId !== evidenceId ||
          receipt.actorId !== actorId ||
          canonicalSha256(receipt.input) !== canonicalSha256(input) ||
          canonicalSha256(receipt.started) !==
            receipt.input.expectedStartedSha256
        )
          throw new MastodonDispatchStateError(
            "Dispatch gap request conflicts",
          );
        return receipt;
      }
      // finish() owns the start lock and inserts an action FK (KEY SHARE).
      // Preserve that late result: serialize state without blocking its FK.
      const [action] = await tx<
        {
          company_id: string;
          request: unknown;
          request_sha256: string;
          status: string;
          execution_attempt_count: number;
          execution_lease_id: string | null;
          execution_lease_expires_at: Date | null;
          trace_id: string;
          correlation_id: string | null;
          run_id: string | null;
          last_error_code: string | null;
        }[]
      >`SELECT a.company_id,a.request,a.request_sha256,a.status,a.execution_attempt_count,
        a.execution_lease_id,a.execution_lease_expires_at,a.trace_id,a.correlation_id,a.run_id,a.last_error_code
        FROM external_actions a JOIN applications app ON app.id=a.application_id AND app.company_id=a.company_id
        WHERE a.application_id=${applicationId} AND a.id=${input.actionId} AND a.action_type=${mastodonPublicationCapability}
          AND a.status IN ('executing','reconciling') AND a.response IS NULL AND a.provider_reference IS NULL AND app.status='active'
        FOR NO KEY UPDATE OF a FOR SHARE OF app`;
      if (!action)
        throw new MastodonDispatchStateError(
          "Current unanswered Mastodon action unavailable",
        );
      const [row] = await tx<
        {
          id: string;
          application_id: string;
          action_id: string;
          admission_id: string;
          phase: string;
          record: unknown;
          recorded_at: Date;
        }[]
      >`SELECT * FROM mastodon_dispatch_checkpoints WHERE application_id=${applicationId}
        AND action_id=${input.actionId} AND id=${input.dispatchStartedId} AND phase='dispatch_started' FOR UPDATE`;
      if (!row)
        throw new MastodonDispatchStateError(
          "Scoped dispatch intent unavailable",
        );
      const started = readMastodonDispatchCheckpoint(row);
      const request = SocialPublicationActionRequestSchema.parse(
        action.request,
      );
      if (
        started.phase !== "dispatch_started" ||
        started.companyId !== action.company_id ||
        started.attempt !== action.execution_attempt_count ||
        started.requestSha256 !== action.request_sha256 ||
        canonicalSha256(request) !== action.request_sha256 ||
        canonicalSha256(started) !== input.expectedStartedSha256
      )
        throw new MastodonDispatchStateError(
          "Dispatch intent or current action changed",
        );
      const [admissionRow] = await tx<
        { record: unknown }[]
      >`SELECT record FROM external_action_admissions
        WHERE application_id=${applicationId} AND action_id=${input.actionId} AND id=${started.admissionId}
          AND record->>'companyId'=${action.company_id} AND admitted`;
      if (!admissionRow)
        throw new MastodonDispatchStateError("Dispatch admission unavailable");
      const admission = ExternalActionAdmissionSchema.parse(
        admissionRow.record,
      );
      if (
        !admission.admitted ||
        MastodonDispatchBeginInputSchema.keyof().options.some(
          (key) => admission[key] !== started[key],
        )
      )
        throw new MastodonDispatchStateError(
          "Dispatch admission scope mismatch",
        );
      const [result] =
        await tx`SELECT id FROM mastodon_dispatch_checkpoints WHERE application_id=${applicationId}
        AND admission_id=${started.admissionId} AND phase='provider_result'`;
      if (result)
        throw new MastodonDispatchStateError(
          "Provider result already recorded; use result-bound recovery",
        );
      const [existingGap] =
        await tx`SELECT id FROM evidence_records WHERE application_id=${applicationId}
        AND source=${mastodonDispatchGapSource} AND content->'input'->>'dispatchStartedId'=${started.id}`;
      if (existingGap)
        throw new MastodonDispatchStateError(
          "Dispatch gap already recorded; inspect its evidence receipt",
        );
      const recordedAt = await readClock(tx);
      let leaseRecoveryEventId: string | null = null;
      if (action.status === "executing") {
        if (
          action.execution_lease_id !== started.leaseId ||
          !action.execution_lease_expires_at ||
          !(await isMastodonDispatchGapLeaseExpiredAt(
            tx,
            applicationId,
            input.actionId,
            recordedAt,
          ))
        )
          throw new MastodonDispatchStateError(
            "Dispatch execution lease is not expired",
          );
      } else {
        const [event] = await tx<
          { id: string }[]
        >`SELECT id FROM company_events WHERE application_id=${applicationId}
          AND company_id=${action.company_id} AND aggregate_id=${input.actionId} AND aggregate_type='external_action'
          AND event_type='external_action.reconciling'
          AND idempotency_key=${`${input.actionId}:expired-lease:${String(started.attempt)}`}
          AND payload->>'errorCode'='execution_lease_expired' AND payload->>'attempt'=${String(started.attempt)}`;
        if (
          action.last_error_code !== "execution_lease_expired" ||
          action.execution_lease_id !== null ||
          action.execution_lease_expires_at !== null ||
          !event
        )
          throw new MastodonDispatchStateError(
            "Recorded expired-lease recovery unavailable",
          );
        leaseRecoveryEventId = event.id;
      }
      const receipt = MastodonDispatchGapReceiptSchema.parse({
        applicationId,
        companyId: action.company_id,
        evidenceId,
        actorId,
        input,
        started,
        recordedAt,
        expirationBasis:
          action.status === "executing"
            ? "current_expired_lease"
            : "recorded_expired_lease_recovery",
        expiredLeaseAt:
          action.execution_lease_expires_at?.toISOString() ?? null,
        leaseRecoveryEventId,
        classification: "local_missing_result_inference",
        actionQuarantined: true,
        providerOutcomeKnown: false,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      });
      const evidence = parseCompanyDefinition<Evidence>("Evidence", {
        id: evidenceId,
        type: "evidence",
        schemaVersion: "1.0.0",
        applicationId,
        companyId: action.company_id,
        createdAt: recordedAt,
        createdBy: { kind: "human", id: actorId },
        traceId: action.trace_id,
        causationId: started.id,
        correlationId: action.correlation_id ?? input.actionId,
        source: mastodonDispatchGapSource,
        observedAt: recordedAt,
        content: receipt as JsonValue,
        contentSha256: canonicalSha256(receipt),
        confidence: 1,
        sensitivity: "internal",
        artifactId: null,
        expiresAt: null,
        provenance: [
          {
            kind: "tool",
            source: "mastodon:dispatch_started",
            observedAt: started.recordedAt,
            contentSha256: input.expectedStartedSha256,
          },
        ],
      });
      await recordEvidenceInTransaction(tx, evidence);
      await tx`UPDATE external_actions SET status='reconciling',last_error_code=${mastodonDispatchGapFailureCode},
        execution_lease_id=NULL,execution_lease_expires_at=NULL,completed_at=NULL
        WHERE application_id=${applicationId} AND id=${input.actionId}`;
      await insertCompanyEvent(tx, {
        companyId: action.company_id,
        applicationId,
        runId: action.run_id,
        eventType: "external_action.reconciling",
        aggregateType: "external_action",
        aggregateId: input.actionId,
        idempotencyKey: `${applicationId}:${input.actionId}:dispatch-gap:${started.id}`,
        payload: {
          attempt: started.attempt,
          errorCode: mastodonDispatchGapFailureCode,
          evidenceId,
          dispatchStartedId: started.id,
        },
        occurredAt: recordedAt,
      });
      return receipt;
    });
  }
}

/** Match the trigger's raw timestamptz comparison, not a JS Date's ms floor. */
export async function isMastodonDispatchGapLeaseExpiredAt(
  sql: Sql | TransactionSql,
  applicationId: string,
  actionId: string,
  recordedAt: string,
) {
  const [row] = await sql<{ expired: boolean | null }[]>`
    SELECT execution_lease_expires_at <= ${recordedAt}::timestamptz AS expired
    FROM external_actions WHERE application_id=${applicationId} AND id=${actionId}`;
  return row?.expired === true;
}

export async function readMastodonDispatchGapSnapshot(
  tx: TransactionSql,
  applicationId: string,
  actionId: string,
  attempt: number,
) {
  const rows = await tx<
    Parameters<typeof readEvidenceRecord>[0][]
  >`SELECT * FROM evidence_records WHERE application_id=${applicationId}
    AND source=${mastodonDispatchGapSource} AND content->'input'->>'actionId'=${actionId}
    AND content->'started'->>'attempt'=${String(attempt)} ORDER BY created_at DESC,id DESC LIMIT ${maxMastodonDispatchGaps + 1}`;
  const currentAttemptDispatchGaps = [];
  for (const row of rows.slice(0, maxMastodonDispatchGaps)) {
    const evidence = readEvidenceRecord(row);
    const receipt = MastodonDispatchGapReceiptSchema.parse(evidence.content);
    if (
      receipt.evidenceId !== evidence.id ||
      receipt.companyId !== evidence.companyId ||
      receipt.applicationId !== applicationId ||
      receipt.input.actionId !== actionId ||
      receipt.started.attempt !== attempt ||
      canonicalSha256(receipt) !== evidence.contentSha256 ||
      canonicalSha256(receipt.started) !== receipt.input.expectedStartedSha256
    )
      throw new MastodonDispatchStateError(
        "Stored dispatch gap header mismatch",
      );
    currentAttemptDispatchGaps.push(receipt);
  }
  return {
    currentAttemptDispatchGaps,
    hasOlderCurrentAttemptDispatchGaps: rows.length > maxMastodonDispatchGaps,
  };
}
