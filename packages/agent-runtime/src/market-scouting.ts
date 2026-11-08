import { randomUUID } from "node:crypto";
import {
  MarketScoutingCycleReceiptSchema,
  MarketScoutingRunInputSchema,
  MarketScoutingSourceReceiptSchema,
  marketScoutingCapability,
  type MarketScoutingCycleReceipt,
  type MarketScoutingSourcePolicy,
  type MarketScoutingSourceReceipt,
} from "@lantern/contracts";
import {
  PostgresMarketScoutingStore,
  PostgresPlatformEmergencyStopStore,
  type DatabaseClient,
  type MarketScoutingPolicyHead,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import { loadApplicationExecutionState } from "./application-execution-state.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

export type MarketScoutingSourceExecutionResult = {
  outcome: MarketScoutingSourceReceipt["outcome"];
  coverage: MarketScoutingSourceReceipt["coverage"];
  searchCount: number;
  pageReadCount: number;
  candidateCount: number;
  duplicateCount: number;
  costStatus: MarketScoutingSourceReceipt["costStatus"];
  costMicros: string | null;
  sourceRevision: string | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  latestSourceAt: string | null;
  evidenceIds: string[];
  errorCode: string | null;
  errorSummary: string | null;
};

export type MarketScoutingSourceExecutor = {
  executeSource(input: {
    applicationId: string;
    companyId: string;
    runId: string;
    cycleKey: string;
    policyRevision: number;
    policyDigest: string;
    source: MarketScoutingSourcePolicy;
    remaining: {
      searches: number;
      pageReads: number;
      candidates: number;
      maxCostMicros: string;
    };
    signal: AbortSignal;
  }): Promise<MarketScoutingSourceExecutionResult>;
};

export type MarketScoutingSourceAuthority = {
  resolve(input: {
    applicationId: string;
    source: MarketScoutingSourcePolicy;
  }): Promise<{
    readiness: "ready" | "access_needed" | "unsupported";
    authorityRevision: string | null;
    reason: string | null;
  }>;
};

type MarketScoutingStore = Pick<
  PostgresMarketScoutingStore,
  | "getPolicy"
  | "admitCycle"
  | "getCycleState"
  | "updateCycleProgress"
  | "settleCycle"
  | "advanceNextDue"
>;

const hourMs = 60 * 60 * 1_000;
type DispatchBlockReason = {
  readiness: "configured" | "access_needed" | "unsupported";
  outcome: "blocked" | "not_attempted";
  errorCode: string;
  errorSummary: string;
};
type SourceAuthorityResolution = {
  readiness: "ready" | "access_needed" | "unsupported";
  authorityRevision: string | null;
  reason: string | null;
  errorCode?: string;
};
const blankSourceReceipt = (input: {
  policy: MarketScoutingPolicyHead;
  source: MarketScoutingSourcePolicy;
  readiness: MarketScoutingSourceReceipt["readiness"];
  outcome: MarketScoutingSourceReceipt["outcome"];
  now: string;
  errorCode: string | null;
  errorSummary: string | null;
}): MarketScoutingSourceReceipt => ({
  sourceId: input.source.sourceId,
  channel: input.source.channel,
  provider: input.source.provider,
  connectionId: input.source.connectionId,
  sourceRevision: null,
  authorityRevision: null,
  readiness: input.readiness,
  outcome: input.outcome,
  coverage: "none",
  queryCount: 0,
  pageReadCount: 0,
  candidateCount: 0,
  duplicateCount: 0,
  costStatus: "confirmed",
  costMicros: "0",
  lastAttemptAt: null,
  lastSuccessAt: null,
  latestSourceAt: null,
  evidenceIds: [],
  nextDueAt: null,
  errorCode: input.errorCode,
  errorSummary: input.errorSummary,
  policyDigest: input.policy.policyDigest,
});

function toProgressReceipt(
  policy: MarketScoutingPolicyHead,
  input: {
    id: string;
    runId: string;
    cycleKey: string;
    scheduleId: string | null;
    startedAt: string;
    nextDueAt: string;
    sources: MarketScoutingSourceReceipt[];
  },
): MarketScoutingCycleReceipt {
  const searchCount = input.sources.reduce(
    (sum, source) => sum + source.queryCount,
    0,
  );
  const pageReadCount = input.sources.reduce(
    (sum, source) => sum + source.pageReadCount,
    0,
  );
  const candidateCount = input.sources.reduce(
    (sum, source) => sum + source.candidateCount,
    0,
  );
  const duplicateCount = input.sources.reduce(
    (sum, source) => sum + source.duplicateCount,
    0,
  );
  const unknownCost = input.sources.some(
    (source) => source.costStatus === "unknown",
  );
  const costMicros = unknownCost
    ? null
    : input.sources
        .reduce((sum, source) => sum + BigInt(source.costMicros ?? "0"), 0n)
        .toString();
  return MarketScoutingCycleReceiptSchema.parse({
    id: input.id,
    applicationId: policy.applicationId,
    policyRevision: policy.revision,
    cycleKey: input.cycleKey,
    scheduleId: input.scheduleId,
    runId: input.runId,
    status: "executing",
    startedAt: input.startedAt,
    finishedAt: null,
    nextDueAt: input.nextDueAt,
    searchCount,
    pageReadCount,
    candidateCount,
    duplicateCount,
    costStatus: unknownCost ? "unknown" : "confirmed",
    costMicros,
    policyDigest: policy.policyDigest,
    sources: input.sources,
  });
}

export function createMarketScoutingHandler(deps: {
  store: MarketScoutingStore;
  loadApplication: (
    applicationId: string,
  ) => ReturnType<typeof loadApplicationExecutionState>;
  isStopped: () => Promise<boolean>;
  logger: LanternLogger;
  executor?: MarketScoutingSourceExecutor;
  sourceAuthority?: MarketScoutingSourceAuthority;
  projectPendingFindings?: () => Promise<void>;
  now?: () => Date;
}): AgentCapabilityHandler {
  return async ({ run, isCancellationRequested }) => {
    MarketScoutingRunInputSchema.parse(run.input);
    const now = (deps.now ?? (() => new Date()))();
    const app = await deps.loadApplication(run.applicationId);
    if (app?.companyId !== run.companyId)
      throw new Error("Market scouting application scope mismatch");
    const policy = await deps.store.getPolicy(run.applicationId);
    if (policy?.lifecycle !== "active")
      return { state: "blocked", reason: "market_scouting_policy_inactive" };
    if (app.status !== "active" || !app.controls.externalActionsEnabled)
      return {
        state: "blocked",
        reason: "application_external_reads_disabled",
      };
    if (await deps.isStopped())
      return { state: "blocked", reason: "platform_stop_enabled" };

    const dueAtMs = policy.nextDueAt
      ? Date.parse(policy.nextDueAt)
      : now.getTime();
    if (now.getTime() < dueAtMs)
      return { state: "not_due", nextDueAt: policy.nextDueAt };
    const cycleKey = new Date(dueAtMs).toISOString();
    const nextDueAt = new Date(
      dueAtMs + policy.config.cadenceHours * hourMs,
    ).toISOString();
    const cycleId = randomUUID();
    const admitted = await deps.store.admitCycle({
      id: cycleId,
      applicationId: run.applicationId,
      companyId: run.companyId,
      policyRevision: policy.revision,
      policyDigest: policy.policyDigest,
      cycleKey,
      runId: run.id,
      scheduleId: policy.scheduleId,
      status: "executing",
      startedAt: now.toISOString(),
      finishedAt: null,
      nextDueAt,
      progress: {},
    });
    if (!admitted) {
      const existing = await deps.store.getCycleState(
        run.applicationId,
        policy.revision,
        cycleKey,
      );
      if (
        existing &&
        ["completed", "partial", "failed", "unknown"].includes(existing.status)
      ) {
        await deps.store.advanceNextDue({
          applicationId: run.applicationId,
          expectedRevision: policy.revision,
          nextDueAt: existing.nextDueAt ?? nextDueAt,
          now: now.toISOString(),
        });
      }
      return {
        state: "already_admitted",
        status: existing?.status ?? "unknown",
        cycleId: existing?.id ?? null,
        nextDueAt: existing?.nextDueAt ?? nextDueAt,
      };
    }

    const context = {
      id: cycleId,
      runId: run.id,
      cycleKey,
      scheduleId: null,
      startedAt: now.toISOString(),
      nextDueAt,
    };
    const sources: MarketScoutingSourceReceipt[] = [];
    let searches = 0;
    let pageReads = 0;
    let candidates = 0;
    let uncertain = false;
    const resolveAuthority = async (
      source: MarketScoutingSourcePolicy,
    ): Promise<SourceAuthorityResolution> => {
      if (!deps.sourceAuthority) {
        return {
          readiness: "access_needed",
          authorityRevision: null,
          reason: "Source authority registry is unavailable",
          errorCode: "source_authority_unavailable",
        };
      }
      try {
        return await deps.sourceAuthority.resolve({
          applicationId: run.applicationId,
          source,
        });
      } catch (error) {
        deps.logger.warn(
          {
            eventType: "market_scouting.source_authority_failed",
            applicationId: run.applicationId,
            companyId: run.companyId,
            runId: run.id,
            sourceId: source.sourceId,
            err: normalizeError(error),
          },
          "Market scouting source authority lookup failed before provider dispatch",
        );
        return {
          readiness: "access_needed",
          authorityRevision: null,
          reason: "Source authority resolution failed",
          errorCode: "source_authority_unavailable",
        };
      }
    };
    const dispatchBlock = async (): Promise<DispatchBlockReason | null> => {
      const currentPolicy = await deps.store.getPolicy(run.applicationId);
      if (
        currentPolicy?.lifecycle !== "active" ||
        currentPolicy.revision !== policy.revision ||
        currentPolicy.policyDigest !== policy.policyDigest ||
        currentPolicy.applicationId !== run.applicationId ||
        currentPolicy.companyId !== run.companyId
      ) {
        return {
          readiness: "configured" as const,
          outcome: "blocked" as const,
          errorCode: "policy_changed",
          errorSummary: "The active scouting policy changed before dispatch",
        };
      }
      const liveApplication = await deps.loadApplication(run.applicationId);
      if (
        liveApplication?.companyId !== run.companyId ||
        liveApplication.status !== "active" ||
        !liveApplication.controls.externalActionsEnabled
      ) {
        return {
          readiness: "access_needed" as const,
          outcome: "blocked" as const,
          errorCode: "external_reads_disabled",
          errorSummary: "Application read controls stopped dispatch",
        };
      }
      if (await deps.isStopped()) {
        return {
          readiness: "access_needed" as const,
          outcome: "blocked" as const,
          errorCode: "platform_stop_enabled",
          errorSummary: "Platform emergency stop stopped dispatch",
        };
      }
      if (await isCancellationRequested()) {
        return {
          readiness: "configured" as const,
          outcome: "not_attempted" as const,
          errorCode: "cancelled_before_dispatch",
          errorSummary: "The run was cancelled before source dispatch",
        };
      }
      return null;
    };
    const checkDispatchBlock =
      async (): Promise<DispatchBlockReason | null> => {
        try {
          return await dispatchBlock();
        } catch (error) {
          deps.logger.warn(
            {
              eventType: "market_scouting.dispatch_guard_failed",
              applicationId: run.applicationId,
              companyId: run.companyId,
              runId: run.id,
              cycleId,
              sourceId: sources.at(-1)?.sourceId,
              err: normalizeError(error),
            },
            "Market scouting dispatch guard failed closed",
          );
          return {
            readiness: "access_needed",
            outcome: "blocked",
            errorCode: "dispatch_guard_unavailable",
            errorSummary: "Current dispatch controls could not be verified",
          };
        }
      };
    const persistProgress = async (progress: MarketScoutingCycleReceipt) => {
      const persisted = await deps.store.updateCycleProgress({
        applicationId: run.applicationId,
        cycleId,
        progress,
        status: "executing",
        nextDueAt,
        now: (deps.now ?? (() => new Date()))().toISOString(),
      });
      if (persisted) return;
      const error = new Error(
        "Market scouting executing receipt was not conditionally persisted",
      );
      deps.logger.error(
        {
          eventType: "market_scouting.dispatch_fenced",
          applicationId: run.applicationId,
          companyId: run.companyId,
          runId: run.id,
          cycleId,
          sourceId: sources.at(-1)?.sourceId,
          err: normalizeError(error),
        },
        "Market scouting source dispatch stopped because its executing receipt was not persisted",
      );
      throw error;
    };
    const recordBlockedBeforeDispatch = async (input: {
      source: MarketScoutingSourcePolicy;
      authorityRevision: string | null;
      reason: DispatchBlockReason | null;
    }) => {
      if (!input.reason) return;
      const blocked = MarketScoutingSourceReceiptSchema.parse({
        ...blankSourceReceipt({
          policy,
          source: input.source,
          readiness: input.reason.readiness,
          outcome: input.reason.outcome,
          now: (deps.now ?? (() => new Date()))().toISOString(),
          errorCode: input.reason.errorCode,
          errorSummary: input.reason.errorSummary,
        }),
        authorityRevision: input.authorityRevision,
        nextDueAt,
      });
      if (sources.at(-1)?.outcome === "executing") {
        sources[sources.length - 1] = blocked;
        await persistProgress(
          MarketScoutingCycleReceiptSchema.parse({
            ...toProgressReceipt(policy, { ...context, sources }),
            status: "executing",
          }),
        );
      } else {
        sources.push(blocked);
      }
    };
    for (const source of policy.config.sources) {
      const beforeAuthorityBlock = await checkDispatchBlock();
      if (beforeAuthorityBlock) {
        await recordBlockedBeforeDispatch({
          source,
          authorityRevision: null,
          reason: beforeAuthorityBlock,
        });
        break;
      }
      let authority = await resolveAuthority(source);
      const afterAuthorityBlock = await checkDispatchBlock();
      if (afterAuthorityBlock) {
        await recordBlockedBeforeDispatch({
          source,
          authorityRevision: authority.authorityRevision,
          reason: afterAuthorityBlock,
        });
        break;
      }
      const readiness =
        source.provider === "public-forum"
          ? authority.readiness
          : "access_needed";
      if (readiness !== "ready" || !deps.executor) {
        sources.push(
          blankSourceReceipt({
            policy,
            source,
            readiness: readiness === "ready" ? "access_needed" : readiness,
            outcome: "blocked",
            now: (deps.now ?? (() => new Date()))().toISOString(),
            errorCode:
              authority.errorCode ??
              (readiness === "unsupported"
                ? "source_unsupported"
                : "source_access_needed"),
            errorSummary:
              authority.reason ??
              (readiness === "unsupported"
                ? "No supported source executor is registered"
                : "Source access or the production reader is unavailable"),
          }),
        );
        continue;
      }
      const remaining = {
        searches: Math.max(
          0,
          Math.min(
            source.maxSearches,
            policy.config.limits.maxSearches - searches,
          ),
        ),
        pageReads: Math.max(
          0,
          Math.min(
            source.maxPageReads,
            policy.config.limits.maxPageReads - pageReads,
          ),
        ),
        candidates: Math.max(
          0,
          Math.min(
            source.maxCandidates,
            policy.config.limits.maxCandidates - candidates,
          ),
        ),
        maxCostMicros: policy.config.limits.maxCycleCostMicros,
      };
      if (remaining.searches === 0 && remaining.pageReads === 0) {
        sources.push(
          blankSourceReceipt({
            policy,
            source,
            readiness,
            outcome: "blocked",
            now: (deps.now ?? (() => new Date()))().toISOString(),
            errorCode: "cycle_limits_exhausted",
            errorSummary: "The cycle has no remaining retrieval allowance",
          }),
        );
        continue;
      }
      const executingSource: MarketScoutingSourceReceipt = {
        ...blankSourceReceipt({
          policy,
          source,
          readiness: "ready",
          outcome: "executing",
          now: (deps.now ?? (() => new Date()))().toISOString(),
          errorCode: null,
          errorSummary: null,
        }),
        authorityRevision: authority.authorityRevision,
        costStatus: "unknown",
        costMicros: null,
        lastAttemptAt: (deps.now ?? (() => new Date()))().toISOString(),
        nextDueAt,
      };
      sources.push(executingSource);
      const executing = MarketScoutingCycleReceiptSchema.parse({
        ...toProgressReceipt(policy, { ...context, sources }),
        status: "executing",
      });
      await persistProgress(executing);
      authority = await resolveAuthority(source);
      const refreshedReadiness =
        source.provider === "public-forum"
          ? authority.readiness
          : "access_needed";
      const afterPersistBlock = await checkDispatchBlock();
      const authorityChanged =
        refreshedReadiness !== "ready" ||
        authority.authorityRevision !== executingSource.authorityRevision;
      if (afterPersistBlock || authorityChanged) {
        await recordBlockedBeforeDispatch({
          source,
          authorityRevision: authority.authorityRevision,
          reason: afterPersistBlock ?? {
            readiness:
              refreshedReadiness === "unsupported"
                ? ("unsupported" as const)
                : ("access_needed" as const),
            outcome: "blocked" as const,
            errorCode:
              authority.errorCode ??
              (refreshedReadiness === "unsupported"
                ? "source_unsupported"
                : "source_authority_changed"),
            errorSummary:
              authority.reason ?? "Source authority changed before dispatch",
          },
        });
        break;
      }
      const controller = new AbortController();
      const timer = setInterval(() => {
        void isCancellationRequested()
          .then((cancelled) => {
            if (cancelled) controller.abort();
          })
          .catch((error: unknown) => {
            deps.logger.warn(
              {
                eventType: "market_scouting.cancellation_check_failed",
                applicationId: run.applicationId,
                companyId: run.companyId,
                runId: run.id,
                err: normalizeError(error),
              },
              "Market scouting cancellation check failed",
            );
          });
      }, 250);
      try {
        const result = await deps.executor.executeSource({
          applicationId: run.applicationId,
          companyId: run.companyId,
          runId: run.id,
          cycleKey,
          policyRevision: policy.revision,
          policyDigest: policy.policyDigest,
          source,
          remaining,
          signal: controller.signal,
        });
        if (
          result.searchCount > remaining.searches ||
          result.pageReadCount > remaining.pageReads ||
          result.candidateCount > remaining.candidates ||
          (result.costMicros !== null && BigInt(result.costMicros) > 0n)
        ) {
          throw new Error(
            "Source result exceeded the free retrieval allowance",
          );
        }
        const receipt: MarketScoutingSourceReceipt =
          MarketScoutingSourceReceiptSchema.parse({
            sourceId: source.sourceId,
            channel: source.channel,
            provider: source.provider,
            connectionId: source.connectionId,
            sourceRevision: result.sourceRevision,
            authorityRevision: authority.authorityRevision,
            readiness,
            outcome: result.outcome,
            coverage: result.coverage,
            queryCount: result.searchCount,
            pageReadCount: result.pageReadCount,
            candidateCount: result.candidateCount,
            duplicateCount: result.duplicateCount,
            costStatus: result.costStatus,
            costMicros: result.costMicros,
            lastAttemptAt: result.lastAttemptAt,
            lastSuccessAt: result.lastSuccessAt,
            latestSourceAt: result.latestSourceAt,
            evidenceIds: result.evidenceIds,
            nextDueAt,
            errorCode: result.errorCode,
            errorSummary: result.errorSummary,
            policyDigest: policy.policyDigest,
          });
        sources[sources.length - 1] = receipt;
        searches += result.searchCount;
        pageReads += result.pageReadCount;
        candidates += result.candidateCount;
        if (result.costStatus === "unknown" || result.outcome === "unknown") {
          uncertain = true;
          break;
        }
      } catch (error) {
        deps.logger.warn(
          {
            eventType: "market_scouting.source_failed",
            applicationId: run.applicationId,
            companyId: run.companyId,
            runId: run.id,
            sourceId: source.sourceId,
            err: normalizeError(error),
          },
          "Market scouting source call failed with an uncertain outcome",
        );
        uncertain = true;
        sources[sources.length - 1] = {
          ...blankSourceReceipt({
            policy,
            source,
            readiness,
            outcome: "unknown",
            now: (deps.now ?? (() => new Date()))().toISOString(),
            errorCode: "source_outcome_unknown",
            errorSummary:
              "The reader outcome requires reconciliation; it will not be replayed",
          }),
          costStatus: "unknown",
          costMicros: null,
        };
        break;
      } finally {
        clearInterval(timer);
      }
    }
    const finishedAt = (deps.now ?? (() => new Date()))().toISOString();
    const failed = sources.some((source) =>
      ["blocked", "failed", "unknown"].includes(source.outcome),
    );
    const settled = MarketScoutingCycleReceiptSchema.parse({
      ...toProgressReceipt(policy, { ...context, sources }),
      status: uncertain ? "unknown" : failed ? "partial" : "completed",
      finishedAt,
      searchCount: searches,
      pageReadCount: pageReads,
      candidateCount: candidates,
      costStatus: uncertain ? "unknown" : "confirmed",
      costMicros: uncertain
        ? null
        : sources
            .reduce((sum, source) => sum + BigInt(source.costMicros ?? "0"), 0n)
            .toString(),
    });
    await deps.store.settleCycle(settled);
    await deps.projectPendingFindings?.();
    await deps.store.advanceNextDue({
      applicationId: run.applicationId,
      expectedRevision: policy.revision,
      nextDueAt,
      now: finishedAt,
    });
    deps.logger.info(
      {
        eventType: "market_scouting.cycle_settled",
        applicationId: run.applicationId,
        companyId: run.companyId,
        runId: run.id,
        cycleId,
        policyRevision: policy.revision,
        status: settled.status,
        sourceCount: sources.length,
      },
      "Market scouting cycle settled",
    );
    return settled;
  };
}

export function registerMarketScouting(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  logger: LanternLogger,
  executor?: MarketScoutingSourceExecutor,
  sourceAuthority?: MarketScoutingSourceAuthority,
  projectPendingFindings?: () => Promise<void>,
) {
  const store = new PostgresMarketScoutingStore(database.sql);
  runtime.register(
    marketScoutingCapability,
    createMarketScoutingHandler({
      store,
      loadApplication: (id) => loadApplicationExecutionState(database, id),
      isStopped: () =>
        new PostgresPlatformEmergencyStopStore(database.sql).isStopped(),
      logger,
      ...(executor ? { executor } : {}),
      ...(sourceAuthority ? { sourceAuthority } : {}),
      ...(projectPendingFindings ? { projectPendingFindings } : {}),
    }),
  );
}
