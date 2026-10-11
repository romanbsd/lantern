import { MastodonClient, MastodonError } from "@lantern/adapters";
import { resolveSecret } from "@lantern/config";
import {
  MastodonRecoveryReadInputSchema,
  SocialPublicationActionRequestSchema,
  mastodonRecoveryReadCapability,
  mastodonProvider,
  mastodonAccountsReadScope,
  mastodonStatusesReadScope,
  mastodonReconciliationReadLimit,
  mastodonReconciliationReadTimeoutMs,
  parseMastodonAccountIdentity,
  type MastodonRecoveryReadInput,
} from "@lantern/contracts";
import {
  PostgresExternalActionStore,
  PostgresIntegrationConnectionStore,
  PostgresMastodonDispatchStore,
  canonicalSha256,
  type DatabaseClient,
} from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import type {
  AgentExecutionContext,
  AgentWorkerRuntime,
} from "./worker-runtime.js";
import { NonRetryableAgentError } from "./execution-error.js";
import { createMastodonReconciler } from "./mastodon-reconciliation.js";
import { mastodonPublicationStatusText } from "./social-publisher-actions.js";

export function createMastodonRecoveryReadHandler(dependencies: {
  dispatches: Pick<
    PostgresMastodonDispatchStore,
    | "recoveryTarget"
    | "getReconciliation"
    | "getUncertainDispatch"
    | "getGapDispatch"
    | "recordReconciliation"
  >;
  actions: Pick<PostgresExternalActionStore, "get">;
  connections: Pick<PostgresIntegrationConnectionStore, "get">;
  clientFor: (
    host: string,
    secretRef: string,
  ) => Pick<MastodonClient, "verifyCredentials" | "recentStatuses" | "close">;
  logger: LanternLogger;
}) {
  return async ({ run, isCancellationRequested }: AgentExecutionContext) => {
    const cancelled = (
      target: Pick<
        MastodonRecoveryReadInput,
        "actionId" | "dispatchStartedId"
      > | null,
      failureObservedAfterCancellation = false,
    ) => {
      dependencies.logger.info(
        {
          eventType: "social_publication.recovery_read.cancelled",
          applicationId: run.applicationId,
          companyId: run.companyId,
          runId: run.id,
          actor: run.createdBy,
          actionId: target?.actionId ?? null,
        },
        "Recovery read cancellation observed; original publication outcome unchanged",
      );
      return {
        disposition: "cancelled" as const,
        applicationId: run.applicationId,
        runId: run.id,
        actionId: target?.actionId ?? null,
        dispatchStartedId: target?.dispatchStartedId ?? null,
        observationId: null,
        failureObservedAfterCancellation,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      };
    };
    const parsedInput = MastodonRecoveryReadInputSchema.safeParse(run.input);
    if (!parsedInput.success) {
      dependencies.logger.warn(
        {
          eventType: "social_publication.recovery_read.invalid_input",
          applicationId: run.applicationId,
          companyId: run.companyId,
          runId: run.id,
          actor: run.createdBy,
        },
        "Recovery request invalid; no provider read performed",
      );
      if (await isCancellationRequested()) return cancelled(null);
      throw new NonRetryableAgentError("Recovery request invalid");
    }
    const input = parsedInput.data;
    const identity = {
      eventType: "social_publication.recovery_read",
      applicationId: run.applicationId,
      companyId: run.companyId,
      runId: run.id,
      actionId: input.actionId,
      dispatchGapId: input.dispatchGapId ?? null,
      actor: run.createdBy,
    };
    try {
      if (run.createdBy.kind !== "human")
        throw new NonRetryableAgentError(
          "Recovery read requires an operator request",
        );
      const prior = await dependencies.dispatches.getReconciliation(
        run.applicationId,
        run.id,
      );
      if (prior) {
        if (
          prior.companyId !== run.companyId ||
          prior.actionId !== input.actionId ||
          prior.dispatchStartedId !== input.dispatchStartedId ||
          (prior.dispatchGapId ?? null) !== (input.dispatchGapId ?? null)
        )
          throw new NonRetryableAgentError(
            "Recovery observation identity mismatch",
          );
        dependencies.logger.info(
          { ...identity, observationId: prior.id },
          "Returning recorded recovery observation; no provider read repeated",
        );
        return prior;
      }
      const { started } = await dependencies.dispatches.recoveryTarget(
        run.applicationId,
        input.actionId,
        input.dispatchStartedId,
        input.dispatchGapId,
      );
      const action = await dependencies.actions.get(
        run.applicationId,
        input.actionId,
      );
      if (
        action?.companyId !== run.companyId ||
        started.companyId !== run.companyId ||
        action.status !== "reconciling" ||
        action.requestSha256 !== started.requestSha256
      )
        throw new NonRetryableAgentError("Recovery action unavailable");
      const request = SocialPublicationActionRequestSchema.parse(
        action.request,
      );
      if (canonicalSha256(request) !== action.requestSha256)
        throw new NonRetryableAgentError("Recovery request integrity mismatch");
      const connection = await dependencies.connections.get(
        run.applicationId,
        request.connectionId,
      );
      if (
        connection?.companyId !== run.companyId ||
        connection.applicationId !== run.applicationId ||
        connection.scope !== "application" ||
        connection.provider !== mastodonProvider ||
        !connection.enabled ||
        !connection.secretRef ||
        connection.accountIdentity !== request.accountIdentity ||
        !connection.grantedScopes.includes(mastodonAccountsReadScope) ||
        !connection.grantedScopes.includes(mastodonStatusesReadScope)
      )
        throw new NonRetryableAgentError(
          "Recovery read connection unauthorized",
        );
      if (await isCancellationRequested()) return cancelled(input);
      const { host, accountId } = parseMastodonAccountIdentity(
        request.accountIdentity,
      );
      const client = dependencies.clientFor(host, connection.secretRef);
      try {
        const account = await client.verifyCredentials(
          AbortSignal.timeout(mastodonReconciliationReadTimeoutMs),
        );
        if (account.id !== accountId)
          throw new NonRetryableAgentError(
            "Recovery account identity mismatch",
          );
        if (await isCancellationRequested()) return cancelled(input);
        const text = mastodonPublicationStatusText(request.revision);
        await createMastodonReconciler(
          dependencies.dispatches,
          dependencies.logger,
        )(
          {
            action,
            idempotencyKey: action.idempotencyKey,
            signal: new AbortController().signal,
            executionClaim: {
              leaseId: started.leaseId,
              attempt: started.attempt,
            },
          },
          started.dispatchSequence,
          { accountId, statusText: text },
          (signal) =>
            client.recentStatuses(
              accountId,
              { limit: mastodonReconciliationReadLimit },
              signal,
            ),
          run.id,
          input.dispatchGapId,
        );
        const observation = await dependencies.dispatches.getReconciliation(
          run.applicationId,
          run.id,
        );
        if (!observation)
          throw new NonRetryableAgentError(
            "Recovery observation unavailable after recording",
          );
        dependencies.logger.info(
          {
            ...identity,
            observationId: observation.id,
            outcome: observation.outcome,
          },
          "Recovery read recorded; action and publishing authority unchanged",
        );
        return observation;
      } finally {
        await client.close();
      }
    } catch (error) {
      dependencies.logger.warn(
        {
          ...identity,
          err: normalizeError(new Error("Recovery read failed")),
          errorType: error instanceof Error ? error.name : "unknown",
          failureKind: error instanceof MastodonError ? error.kind : null,
        },
        "Recovery read failed; no mutation or replay authorized",
      );
      if (await isCancellationRequested()) return cancelled(input, true);
      if (error instanceof NonRetryableAgentError) throw error;
      throw new NonRetryableAgentError(
        "Recovery read unavailable; inspect diagnostics before requesting another read",
      );
    }
  };
}

export function registerMastodonRecoveryReadCapability(
  runtime: Pick<AgentWorkerRuntime, "register">,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  logger: LanternLogger,
) {
  runtime.register(
    mastodonRecoveryReadCapability,
    createMastodonRecoveryReadHandler({
      dispatches: new PostgresMastodonDispatchStore(database.sql),
      actions: new PostgresExternalActionStore(database.sql),
      connections: new PostgresIntegrationConnectionStore(database.sql),
      logger,
      clientFor: (host, secretRef) =>
        new MastodonClient(
          host,
          resolveSecret(environment, {
            name: secretRef,
            maxBytes: 65_536,
          }).reveal(),
        ),
    }),
  );
}
