import { randomUUID } from "node:crypto";
import {
  MastodonDispatchStartedSchema,
  MastodonDispatchResultSchema,
  MastodonReconciliationRecordSchema,
  type MastodonDispatchStarted,
} from "../packages/contracts/src/index.js";
import { createMastodonReconciler } from "../packages/agent-runtime/src/mastodon-reconciliation.js";
import { createLogger } from "../packages/observability/src/index.js";
/** Injectable unit port only; production PostgreSQL tests override this with the actual store. */
export function mastodonReconciliationPortFixture(
  now: () => Date,
): ReturnType<typeof createMastodonReconciler> {
  const starts = new Map<string, MastodonDispatchStarted>();
  const reconcile = createMastodonReconciler(
    {
      getUncertainDispatch: (input) => {
        const started = MastodonDispatchStartedSchema.parse({
          ...input,
          id: randomUUID(),
          admissionId: randomUUID(),
          phase: "dispatch_started",
          recordedAt: now().toISOString(),
        });
        starts.set(started.id, started);
        return Promise.resolve({
          started,
          result: MastodonDispatchResultSchema.parse({
            ...started,
            id: randomUUID(),
            phase: "provider_result",
            startedId: started.id,
            outcome: "uncertain",
            failureKind: "network",
            statusCode: null,
            responseSha256: null,
          }),
        });
      },
      recordReconciliation: (input) => {
        const started = starts.get(input.dispatchStartedId);
        if (!started) throw new Error("Unit dispatch fixture unavailable");
        return Promise.resolve(
          MastodonReconciliationRecordSchema.parse({
            ...started,
            ...input,
            phase: "reconciliation_observed",
            version: "mastodon_reconciliation_observation_v1",
            recordedAt: now().toISOString(),
            sourceClaim: true,
            dispatchPermissionGranted: false,
            replayPermissionGranted: false,
          }),
        );
      },
    },
    createLogger({ service: "reconciliation-port-test", level: "silent" }),
    now,
  );
  const port: ReturnType<typeof createMastodonReconciler> = (
    context,
    ...rest
  ) =>
    reconcile(
      {
        ...context,
        executionClaim: context.executionClaim ?? {
          leaseId: randomUUID(),
          attempt: 1,
        },
      },
      ...rest,
    );
  return port;
}
