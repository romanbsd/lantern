import type { Sql, TransactionSql } from "postgres";
import {
  parseCompanyDefinition,
  type Evidence,
  type JsonValue,
} from "@lantern/company-model";
import {
  MastodonRecoveryAcceptanceInputSchema,
  MastodonRecoveryAcceptanceReceiptSchema,
  MastodonRecoveryAttributionReceiptSchema,
  mastodonRecoveryAcceptanceSource,
  mastodonRecoveryAttributionSource,
  SocialPublicationActionRequestSchema,
  mastodonAccountsReadScope,
  mastodonStatusesReadScope,
  mastodonProvider,
  mastodonPublicationCapability,
  mastodonRecoveryVerificationMaxAgeMs,
  mastodonReconciliationClockSkewMs,
  type MastodonRecoveryAcceptanceInput,
} from "@lantern/contracts";
import {
  canonicalSha256,
  verifyMastodonRecoveryCandidate,
} from "@lantern/core";
import {
  readEvidenceInTransaction,
  recordEvidenceInTransaction,
  deriveIdempotentEvidenceId,
} from "./evidence-store.js";
import { readExternalAction } from "./external-action-store.js";
import { readConnectionForShareWithSql } from "./integration-connection-store.js";
import {
  MastodonDispatchStateError,
  readMastodonReconciliation,
  readUncertainDispatch,
  readClock,
} from "./mastodon-dispatch-store.js";
import { buildMastodonPublicationEvidence } from "./social-publication-evidence.js";
import { insertCompanyEvent } from "./company-event-store.js";
export class PostgresMastodonRecoveryAcceptanceStore {
  constructor(private readonly sql: Sql) {}
  async prepare(applicationId: string, raw: unknown, actorId: string) {
    const input = MastodonRecoveryAcceptanceInputSchema.parse(raw);
    actorId =
      MastodonRecoveryAcceptanceReceiptSchema.shape.actorId.parse(actorId);
    return this.sql.begin(async (tx) => {
      await lockRequest(tx, applicationId, input);
      const receipt = await replay(tx, applicationId, input, actorId);
      if (receipt) return { kind: "receipt" as const, receipt };
      return {
        kind: "target" as const,
        ...(await target(tx, applicationId, input)),
      };
    });
  }
  async materialize(
    applicationId: string,
    raw: unknown,
    actorId: string,
    verification: {
      status: unknown;
      verifiedAt: string;
      connectionSha256: string;
    },
  ) {
    const input = MastodonRecoveryAcceptanceInputSchema.parse(raw);
    actorId =
      MastodonRecoveryAcceptanceReceiptSchema.shape.actorId.parse(actorId);
    return this.sql.begin(async (tx) => {
      await lockRequest(tx, applicationId, input);
      const prior = await replay(tx, applicationId, input, actorId);
      if (prior) return prior;
      const { action, request, observation } = await target(
        tx,
        applicationId,
        input,
      );
      const connection = await readConnectionForShareWithSql(
        tx,
        applicationId,
        request.connectionId,
      );
      if (
        connection?.scope !== "application" ||
        connection.applicationId !== applicationId ||
        connection.companyId !== action.companyId ||
        connection.provider !== mastodonProvider ||
        !connection.enabled ||
        !connection.secretRef ||
        connection.accountIdentity !== request.accountIdentity ||
        !connection.grantedScopes.includes(mastodonAccountsReadScope) ||
        !connection.grantedScopes.includes(mastodonStatusesReadScope) ||
        canonicalSha256(connection) !== verification.connectionSha256
      )
        throw new MastodonDispatchStateError(
          "Recovery read connection changed",
        );
      const recordedAt = await readClock(tx);
      const age = Date.parse(recordedAt) - Date.parse(verification.verifiedAt);
      if (
        !Number.isFinite(age) ||
        age > mastodonRecoveryVerificationMaxAgeMs ||
        age < -mastodonReconciliationClockSkewMs
      )
        throw new MastodonDispatchStateError("Recovery verification expired");
      let publication: ReturnType<typeof verifyMastodonRecoveryCandidate>;
      try {
        publication = verifyMastodonRecoveryCandidate(
          request,
          observation,
          verification.status,
        );
      } catch {
        throw new MastodonDispatchStateError(
          "Recovery candidate verification mismatch",
        );
      }
      const official = buildMastodonPublicationEvidence(
        action,
        publication,
        recordedAt,
      );
      await recordEvidenceInTransaction(tx, official);
      const receipt = MastodonRecoveryAcceptanceReceiptSchema.parse({
        applicationId,
        evidenceId: acceptanceId(applicationId, input),
        publicationEvidenceId: official.id,
        actorId,
        input,
        observationId: observation.id,
        verifiedStatusSha256: observation.observedStatusSha256,
        verifiedAt: verification.verifiedAt,
        recordedAt,
        actionMaterialized: true,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      });
      const evidence = parseCompanyDefinition<Evidence>("Evidence", {
        id: receipt.evidenceId,
        type: "evidence",
        schemaVersion: "1.0.0",
        applicationId,
        companyId: action.companyId,
        createdAt: recordedAt,
        createdBy: { kind: "human", id: actorId },
        traceId: action.traceId,
        causationId: input.attributionEvidenceId,
        correlationId: action.correlationId ?? action.id,
        source: mastodonRecoveryAcceptanceSource,
        observedAt: verification.verifiedAt,
        content: receipt as JsonValue,
        contentSha256: canonicalSha256(receipt),
        confidence: 1,
        sensitivity: "internal",
        artifactId: null,
        expiresAt: null,
        provenance: [
          {
            kind: "tool",
            source: mastodonProvider,
            observedAt: verification.verifiedAt,
            contentSha256: receipt.verifiedStatusSha256,
          },
        ],
      });
      await recordEvidenceInTransaction(tx, evidence);
      await tx`UPDATE external_actions SET status='succeeded',response=${tx.json({ publication, evidenceId: official.id, recoveryAcceptanceEvidenceId: receipt.evidenceId })},provider_reference=${`${new URL(publication.statusUrl).host}:${publication.statusId}`},last_error_code=NULL,completed_at=${recordedAt},execution_lease_id=NULL,execution_lease_expires_at=NULL WHERE application_id=${applicationId} AND id=${action.id}`;
      await insertCompanyEvent(tx, {
        companyId: action.companyId,
        applicationId,
        runId: action.runId ?? null,
        eventType: "external_action.succeeded",
        aggregateType: "external_action",
        aggregateId: action.id,
        idempotencyKey: `${action.id}:succeeded:recovery:${input.requestId}`,
        payload: {
          attempt: observation.attempt,
          recoveryAcceptanceEvidenceId: receipt.evidenceId,
          publicationEvidenceId: official.id,
        },
        occurredAt: recordedAt,
      });
      return receipt;
    });
  }
}
async function lockRequest(
  tx: TransactionSql,
  app: string,
  input: MastodonRecoveryAcceptanceInput,
) {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`mastodon-acceptance:${app}:${input.requestId}`},0))`;
}
function acceptanceId(app: string, input: MastodonRecoveryAcceptanceInput) {
  return deriveIdempotentEvidenceId(
    app,
    mastodonRecoveryAcceptanceSource,
    input.requestId,
  );
}
async function replay(
  sql: Sql | TransactionSql,
  app: string,
  input: MastodonRecoveryAcceptanceInput,
  actorId: string,
) {
  const e = await readEvidenceInTransaction(sql, app, acceptanceId(app, input));
  if (!e) return null;
  const r = MastodonRecoveryAcceptanceReceiptSchema.parse(e.content);
  if (
    e.source !== mastodonRecoveryAcceptanceSource ||
    e.contentSha256 !== canonicalSha256(e.content) ||
    r.applicationId !== app ||
    r.evidenceId !== e.id ||
    r.actorId !== actorId ||
    canonicalSha256(r.input) !== canonicalSha256(input)
  )
    throw new MastodonDispatchStateError(
      "Recovery acceptance request conflicts",
    );
  return r;
}
async function target(
  tx: TransactionSql,
  app: string,
  input: MastodonRecoveryAcceptanceInput,
) {
  const [row] = await tx<
    { execution_attempt_count: number }[]
  >`SELECT a.execution_attempt_count FROM external_actions a JOIN applications p ON p.id=a.application_id AND p.company_id=a.company_id WHERE a.application_id=${app} AND a.id=${input.actionId} AND a.status='reconciling' AND p.status='active' FOR UPDATE OF a FOR SHARE OF p`;
  const action = await readExternalAction(tx, app, input.actionId);
  const e = await readEvidenceInTransaction(
    tx,
    app,
    input.attributionEvidenceId,
  );
  if (
    !row ||
    !action ||
    e?.source !== mastodonRecoveryAttributionSource ||
    e.companyId !== action.companyId ||
    e.contentSha256 !== canonicalSha256(e.content) ||
    e.contentSha256 !== input.expectedAttributionSha256
  )
    throw new MastodonDispatchStateError(
      "Current attributed recovery target unavailable",
    );
  const judgment = MastodonRecoveryAttributionReceiptSchema.parse(e.content);
  if (
    judgment.applicationId !== app ||
    judgment.evidenceId !== e.id ||
    judgment.input.actionId !== action.id
  )
    throw new MastodonDispatchStateError(
      "Recovery attribution identity mismatch",
    );
  const observation = await readMastodonReconciliation(
    tx,
    app,
    judgment.input.observationId,
  );
  const request = SocialPublicationActionRequestSchema.parse(action.request);
  if (
    observation?.companyId !== action.companyId ||
    observation.actionId !== action.id ||
    observation.attempt !== row.execution_attempt_count ||
    observation.requestSha256 !== action.requestSha256 ||
    observation.outcome !== "unique_candidate" ||
    observation.providerResultId === null ||
    canonicalSha256(observation) !== judgment.input.expectedObservationSha256 ||
    canonicalSha256(request) !== action.requestSha256 ||
    action.capability !== mastodonPublicationCapability
  )
    throw new MastodonDispatchStateError(
      "Recovery observation or action changed",
    );
  const pair = await readUncertainDispatch(tx, observation);
  if (
    pair.started.id !== observation.dispatchStartedId ||
    pair.result.id !== observation.providerResultId
  )
    throw new MastodonDispatchStateError("Recovery dispatch root mismatch");
  return { action, request, observation };
}
