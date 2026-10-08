import {
  ApplicationIdSchema,
  MastodonRecoveryAcceptanceInputSchema,
  mastodonAccountsReadScope,
  mastodonStatusesReadScope,
  mastodonProvider,
  parseMastodonAccountIdentity,
  mastodonReconciliationReadTimeoutMs,
  MastodonReconciliationStatusIdSchema,
} from "@lantern/contracts";
import {
  canonicalSha256,
  verifyMastodonRecoveryCandidate,
} from "@lantern/core";
import {
  MastodonDispatchStateError,
  type PostgresMastodonRecoveryAcceptanceStore,
  type PostgresIntegrationConnectionStore,
} from "@lantern/db";
import {
  MastodonClient,
  MastodonError,
  normalizeMastodonRecoveryCandidate,
} from "@lantern/adapters";
import { resolveSecret } from "@lantern/config";
import {
  normalizeError,
  type AuditRecorder,
  type LanternLogger,
} from "@lantern/observability";
export class MastodonRecoveryAcceptanceService {
  constructor(
    private readonly store: Pick<
      PostgresMastodonRecoveryAcceptanceStore,
      "prepare" | "materialize"
    >,
    private readonly connections: Pick<
      PostgresIntegrationConnectionStore,
      "get"
    >,
    private readonly audit: AuditRecorder,
    private readonly logger: LanternLogger,
    private readonly clientFor: (
      host: string,
      secretRef: string,
    ) => Pick<MastodonClient, "verifyCredentials" | "getStatus" | "close"> = (
      host,
      ref,
    ) =>
      new MastodonClient(
        host,
        resolveSecret(process.env, { name: ref, maxBytes: 65_536 }).reveal(),
      ),
  ) {}
  async accept(rawApp: string, raw: unknown, actorId: string) {
    const app = ApplicationIdSchema.parse(rawApp),
      input = MastodonRecoveryAcceptanceInputSchema.parse(raw);
    const prepared = await this.store.prepare(app, input, actorId);
    let receipt;
    if (prepared.kind === "receipt") receipt = prepared.receipt;
    else {
      const { action, request, observation } = prepared;
      const c = await this.connections.get(app, request.connectionId);
      if (
        c?.companyId !== action.companyId ||
        c.applicationId !== app ||
        c.scope !== "application" ||
        c.provider !== mastodonProvider ||
        !c.enabled ||
        !c.secretRef ||
        c.accountIdentity !== request.accountIdentity ||
        !c.grantedScopes.includes(mastodonAccountsReadScope) ||
        !c.grantedScopes.includes(mastodonStatusesReadScope)
      )
        throw new MastodonDispatchStateError(
          "Recovery read connection unauthorized",
        );
      const { host, accountId } = parseMastodonAccountIdentity(
        request.accountIdentity,
      );
      let status;
      let verifiedAt: string;
      try {
        const client = this.clientFor(host, c.secretRef);
        try {
          const signal = AbortSignal.timeout(
            mastodonReconciliationReadTimeoutMs,
          );
          const account = await client.verifyCredentials(signal);
          if (account.id !== accountId) throw new Error("Account mismatch");
          status = normalizeMastodonRecoveryCandidate(
            await client.getStatus(
              MastodonReconciliationStatusIdSchema.parse(
                observation.observedStatusId,
              ),
              signal,
            ),
          );
          verifyMastodonRecoveryCandidate(request, observation, status);
          verifiedAt = new Date().toISOString();
        } finally {
          await client.close();
        }
      } catch (error) {
        this.logger.warn(
          {
            eventType:
              "social_publication.recovery_acceptance.verification_failed",
            applicationId: app,
            companyId: action.companyId,
            connectionId: c.id,
            requestId: input.requestId,
            actionId: action.id,
            actor: { kind: "human", id: actorId },
            errorType: error instanceof Error ? error.name : "unknown",
            failureKind: error instanceof MastodonError ? error.kind : null,
            err: normalizeError(
              new Error("Recovery verification unavailable or mismatched"),
            ),
          },
          "Recovery verification refused; no publication or state change",
        );
        throw new MastodonDispatchStateError(
          "Recovery candidate verification unavailable or mismatched",
        );
      }
      receipt = await this.store.materialize(app, input, actorId, {
        status,
        verifiedAt,
        connectionSha256: canonicalSha256(c),
      });
    }
    await this.audit({
      eventType: "social_publication.recovery_acceptance.confirmed",
      level: "info",
      message:
        "Operator confirmed a verified historical publication acceptance receipt; no new publication was sent",
      applicationId: app,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId: input.actionId,
        requestId: input.requestId,
        evidenceId: receipt.evidenceId,
        publicationEvidenceId: receipt.publicationEvidenceId,
        deduplicationKey: `${app}:${receipt.evidenceId}`,
        confirmationOnly: true,
      },
    });
    return receipt;
  }
}
