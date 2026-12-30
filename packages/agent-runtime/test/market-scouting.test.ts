import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { parseCompanyDefinition, type Run } from "@lantern/company-model";
import {
  MarketScoutingPolicyConfigSchema,
  marketScoutingCapability,
} from "@lantern/contracts";
import type { ApplicationExecutionState } from "../src/application-execution-state.js";
import {
  createMarketScoutingHandler,
  registerMarketScouting,
} from "../src/market-scouting.js";
import type { AgentExecutionContext } from "../src/worker-runtime.js";

const applicationId = "20000000-0000-4000-8000-000000000001";
const companyId = "30000000-0000-4000-8000-000000000001";
const policyDigest = "a".repeat(64);
const dueAt = "2026-11-08T06:00:00.000Z";
const policy = {
  applicationId,
  companyId,
  revision: 1,
  policyDigest,
  config: MarketScoutingPolicyConfigSchema.parse({
    schemaVersion: 1,
    cadenceHours: 6,
    sources: [
      {
        sourceId: "public-forum:permies",
        channel: "forums",
        provider: "public-forum",
        connectionId: "40000000-0000-4000-8000-000000000001",
        allowedHosts: ["permies.com"],
        discoveryUrls: ["https://permies.com/forums"],
        queries: ["mushroom grow journal"],
        maxSearches: 12,
        maxPageReads: 20,
        maxCandidates: 50,
      },
    ],
    limits: {
      maxSearches: 12,
      maxPageReads: 20,
      maxCandidates: 50,
      maxCycleCostMicros: "500000",
      maxDailyCostMicros: "1000000",
    },
  }),
  lifecycle: "active" as const,
  scheduleId: "50000000-0000-4000-8000-000000000001",
  nextDueAt: dueAt,
  activationRequestId: "60000000-0000-4000-8000-000000000001",
  previewDigest: "b".repeat(64),
  createdAt: dueAt,
  updatedAt: dueAt,
};
const app = {
  id: applicationId,
  companyId,
  status: "active",
  controls: {
    modelActionsEnabled: true,
    externalActionsEnabled: true,
    publishingEnabled: false,
  },
  configuration: {},
} as ApplicationExecutionState;

function executionContext(): AgentExecutionContext {
  const run = parseCompanyDefinition<Run>("Run", {
    id: randomUUID(),
    type: "run",
    schemaVersion: "1.0.0",
    applicationId,
    companyId,
    createdAt: dueAt,
    createdBy: { kind: "service", id: "schedule" },
    traceId: randomUUID(),
    causationId: null,
    correlationId: randomUUID(),
    provenance: [],
    role: "growth-scout",
    capability: marketScoutingCapability,
    status: "running",
    input: { schemaVersion: 1 },
    output: null,
    error: null,
    parentRunId: null,
    roleRevision: null,
    startedAt: dueAt,
    completedAt: null,
  });
  return {
    run,
    progress: vi.fn(async () => {}),
    isCancellationRequested: vi.fn(async () => false),
  };
}

describe("market scouting worker handler", () => {
  it("records an honest access-needed receipt without dispatch when no source port is registered", async () => {
    const store = {
      getPolicy: vi.fn(async () => policy),
      admitCycle: vi.fn(async () => true),
      getCycleState: vi.fn(async () => null),
      updateCycleProgress: vi.fn(async () => true),
      settleCycle: vi.fn(async () => {}),
      advanceNextDue: vi.fn(async () => true),
    };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const handler = createMarketScoutingHandler({
      store: store as never,
      loadApplication: async () => app,
      isStopped: async () => false,
      logger: logger as never,
    });

    const result = (await handler(executionContext())) as {
      status: string;
      sources: Array<{
        readiness: string;
        outcome: string;
        costMicros: string | null;
      }>;
      pageReadCount: number;
    };
    expect(result.status).toBe("partial");
    expect(result.sources).toEqual([
      expect.objectContaining({
        readiness: "access_needed",
        outcome: "blocked",
        costMicros: "0",
      }),
    ]);
    expect(result.pageReadCount).toBe(0);
    expect(store.admitCycle).toHaveBeenCalledOnce();
    expect(store.settleCycle).toHaveBeenCalledOnce();
    expect(store.advanceNextDue).toHaveBeenCalledOnce();
  });

  it("settles a thrown reader call as unknown without replayable evidence", async () => {
    const store = {
      getPolicy: vi.fn(async () => policy),
      admitCycle: vi.fn(async () => true),
      getCycleState: vi.fn(async () => null),
      updateCycleProgress: vi.fn(async () => true),
      settleCycle: vi.fn(async () => {}),
      advanceNextDue: vi.fn(async () => true),
    };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const executor = {
      executeSource: vi.fn(async () => {
        throw new Error("reader timed out after dispatch");
      }),
    };
    const handler = createMarketScoutingHandler({
      store: store as never,
      loadApplication: async () => app,
      isStopped: async () => false,
      logger: logger as never,
      executor,
      sourceAuthority: {
        resolve: async () => ({
          readiness: "ready",
          authorityRevision: "permies-authority-timeout",
          reason: null,
        }),
      },
    });

    const result = (await handler(executionContext())) as {
      status: string;
      costStatus: string;
      costMicros: string | null;
      sources: Array<{
        outcome: string;
        costStatus: string;
        evidenceIds: string[];
        errorCode: string | null;
      }>;
    };

    expect(result).toMatchObject({
      status: "unknown",
      costStatus: "unknown",
      costMicros: null,
      sources: [
        {
          outcome: "unknown",
          costStatus: "unknown",
          evidenceIds: [],
          errorCode: "source_outcome_unknown",
        },
      ],
    });
    expect(executor.executeSource).toHaveBeenCalledOnce();
    expect(store.settleCycle).toHaveBeenCalledWith(
      expect.objectContaining({ status: "unknown", costMicros: null }),
    );
    expect(store.advanceNextDue).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "market_scouting.source_failed" }),
      expect.any(String),
    );
  });

  it("never replays an existing executing logical cycle after a duplicate tick", async () => {
    const store = {
      getPolicy: vi.fn(async () => policy),
      admitCycle: vi.fn(async () => false),
      getCycleState: vi.fn(async () => ({
        id: randomUUID(),
        status: "executing",
        nextDueAt: "2026-11-08T12:00:00.000Z",
      })),
      updateCycleProgress: vi.fn(async () => true),
      settleCycle: vi.fn(async () => {}),
      advanceNextDue: vi.fn(async () => true),
    };
    const executor = { executeSource: vi.fn() };
    const handler = createMarketScoutingHandler({
      store: store as never,
      loadApplication: async () => app,
      isStopped: async () => false,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      executor,
      sourceAuthority: {
        resolve: async () => ({
          readiness: "ready",
          authorityRevision: "permies-v1",
          reason: null,
        }),
      },
      now: () => new Date("2026-11-08T06:05:00.000Z"),
    });

    const result = (await handler(executionContext())) as { state: string };
    expect(result.state).toBe("already_admitted");
    expect(executor.executeSource).not.toHaveBeenCalled();
    expect(store.settleCycle).not.toHaveBeenCalled();
  });

  it("does not replay a completed provider call when cycle settlement is uncertain", async () => {
    const storedExecutingCycle = {
      id: "70000000-0000-4000-8000-000000000001",
      status: "executing",
      nextDueAt: "2026-11-08T12:00:00.000Z",
    };
    const store = {
      getPolicy: vi.fn(async () => policy),
      admitCycle: vi
        .fn()
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false),
      getCycleState: vi.fn(async () => storedExecutingCycle),
      updateCycleProgress: vi.fn(async () => true),
      settleCycle: vi.fn().mockRejectedValueOnce(new Error("database timeout")),
      advanceNextDue: vi.fn(async () => true),
    };
    const executor = {
      executeSource: vi.fn(async () => ({
        outcome: "succeeded" as const,
        coverage: "full" as const,
        searchCount: 1,
        pageReadCount: 2,
        candidateCount: 3,
        duplicateCount: 0,
        costStatus: "confirmed" as const,
        costMicros: "0",
        sourceRevision: "retrieval-8",
        lastAttemptAt: "2026-11-08T06:05:00.000Z",
        lastSuccessAt: "2026-11-08T06:05:00.000Z",
        latestSourceAt: "2026-11-08T06:00:00.000Z",
        evidenceIds: ["80000000-0000-4000-8000-000000000001"],
        errorCode: null,
        errorSummary: null,
      })),
    };
    const handler = createMarketScoutingHandler({
      store: store as never,
      loadApplication: async () => app,
      isStopped: async () => false,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      executor,
      sourceAuthority: {
        resolve: async () => ({
          readiness: "ready",
          authorityRevision: "permies-authority-8",
          reason: null,
        }),
      },
      now: () => new Date("2026-11-08T06:05:00.000Z"),
    });

    await expect(handler(executionContext())).rejects.toThrow(
      "database timeout",
    );
    expect(store.settleCycle).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "completed",
        searchCount: 1,
        pageReadCount: 2,
        candidateCount: 3,
        costStatus: "confirmed",
        sources: [
          expect.objectContaining({
            outcome: "succeeded",
            sourceRevision: "retrieval-8",
            evidenceIds: ["80000000-0000-4000-8000-000000000001"],
          }),
        ],
      }),
    );
    const duplicate = (await handler(executionContext())) as {
      state: string;
      status: string;
    };
    expect(duplicate).toMatchObject({
      state: "already_admitted",
      status: "executing",
    });
    expect(executor.executeSource).toHaveBeenCalledOnce();
    expect(store.settleCycle).toHaveBeenCalledOnce();
    expect(store.advanceNextDue).not.toHaveBeenCalled();
  });

  it("registers the market scouting capability with the worker runtime", async () => {
    const runtime = { register: vi.fn() };
    const sql = vi.fn(async (parts: TemplateStringsArray) => {
      const query = parts.join(" ");
      if (query.includes("FROM applications app")) {
        return [
          {
            id: applicationId,
            company_id: companyId,
            status: "active",
            controls: {
              modelActionsEnabled: true,
              externalActionsEnabled: false,
              publishingEnabled: false,
            },
            configuration: { productSummary: "scoped test application" },
          },
        ];
      }
      if (query.includes("FROM market_scouting_policy_heads head")) {
        return [
          {
            application_id: applicationId,
            company_id: companyId,
            revision: 1,
            policy_digest: policyDigest,
            config: policy.config,
            lifecycle: "active",
            schedule_id: policy.scheduleId,
            next_due_at: new Date(dueAt),
            activation_request_id: policy.activationRequestId,
            preview_digest: policy.previewDigest,
            created_at: new Date(dueAt),
            updated_at: new Date(dueAt),
          },
        ];
      }
      return [];
    });
    const database = { sql };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    registerMarketScouting(
      runtime as never,
      database as never,
      logger as never,
    );

    expect(runtime.register).toHaveBeenCalledOnce();
    const [capability, handler] = runtime.register.mock.calls[0] ?? [];
    expect(capability).toBe(marketScoutingCapability);
    expect(handler).toEqual(expect.any(Function));

    const result = await (
      handler as (context: AgentExecutionContext) => Promise<unknown>
    )(executionContext());
    expect(result).toEqual({
      state: "blocked",
      reason: "application_external_reads_disabled",
    });
    expect(sql).toHaveBeenCalledTimes(2);
    expect(logger.info).not.toHaveBeenCalled();
  });
  it("rechecks application and platform stop controls immediately before source dispatch", async () => {
    const store = {
      getPolicy: vi.fn(async () => policy),
      admitCycle: vi.fn(async () => true),
      getCycleState: vi.fn(async () => null),
      updateCycleProgress: vi.fn(async () => true),
      settleCycle: vi.fn(async () => {}),
      advanceNextDue: vi.fn(async () => true),
    };
    const stopped = vi.fn(async () => false);
    const executor = { executeSource: vi.fn() };
    const loadApplication = vi
      .fn()
      .mockResolvedValueOnce(app)
      .mockResolvedValueOnce({
        ...app,
        controls: { ...app.controls, externalActionsEnabled: false },
      });
    const handler = createMarketScoutingHandler({
      store: store as never,
      loadApplication,
      isStopped: stopped,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      executor,
      sourceAuthority: {
        resolve: async () => ({
          readiness: "ready",
          authorityRevision: "permies-v1",
          reason: null,
        }),
      },
      now: () => new Date("2026-11-08T06:05:00.000Z"),
    });

    const result = (await handler(executionContext())) as {
      status: string;
      sources: Array<{ outcome: string; lastAttemptAt: string | null }>;
    };

    expect(executor.executeSource).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: "partial",
      sources: [{ outcome: "blocked", lastAttemptAt: null }],
    });
  });

  it("aborts an in-flight forum read after cancellation and records an unknown outcome", async () => {
    vi.useFakeTimers();
    let started!: () => void;
    const sourceStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let cancellationChecks = 0;
    const store = {
      getPolicy: vi.fn(async () => policy),
      admitCycle: vi.fn(async () => true),
      getCycleState: vi.fn(async () => null),
      updateCycleProgress: vi.fn(async () => true),
      settleCycle: vi.fn(async () => {}),
      advanceNextDue: vi.fn(async () => true),
    };
    const executor = {
      executeSource: vi.fn(
        async ({ signal }: { signal: AbortSignal }) =>
          new Promise<never>((_resolve, reject) => {
            started();
            signal.addEventListener(
              "abort",
              () => reject(new Error("reader aborted")),
              { once: true },
            );
          }),
      ),
    };
    const handler = createMarketScoutingHandler({
      store: store as never,
      loadApplication: async () => app,
      isStopped: async () => false,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      executor,
      sourceAuthority: {
        resolve: async () => ({
          readiness: "ready",
          authorityRevision: "permies-authority-9",
          reason: null,
        }),
      },
      now: () => new Date("2026-11-08T06:05:00.000Z"),
    });

    try {
      const operation = handler({
        ...executionContext(),
        isCancellationRequested: async () => {
          cancellationChecks += 1;
          return cancellationChecks >= 4;
        },
      });
      await sourceStarted;
      await vi.advanceTimersByTimeAsync(250);
      const result = (await operation) as {
        status: string;
        costStatus: string;
        costMicros: string | null;
        sources: Array<{ outcome: string; costStatus: string }>;
      };

      expect(result).toMatchObject({
        status: "unknown",
        costStatus: "unknown",
        costMicros: null,
        sources: [{ outcome: "unknown", costStatus: "unknown" }],
      });
      expect(executor.executeSource).toHaveBeenCalledOnce();
      expect(store.settleCycle).toHaveBeenCalledOnce();
      expect(store.advanceNextDue).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("logs a failed cancellation poll and retains the completed retrieval", async () => {
    vi.useFakeTimers();
    let started!: () => void;
    let complete!: (result: {
      outcome: "succeeded";
      coverage: "full";
      searchCount: number;
      pageReadCount: number;
      candidateCount: number;
      duplicateCount: number;
      costStatus: "confirmed";
      costMicros: string;
      sourceRevision: string;
      lastAttemptAt: string;
      lastSuccessAt: string;
      latestSourceAt: string;
      evidenceIds: string[];
      errorCode: null;
      errorSummary: null;
    }) => void;
    const sourceStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const store = {
      getPolicy: vi.fn(async () => policy),
      admitCycle: vi.fn(async () => true),
      getCycleState: vi.fn(async () => null),
      updateCycleProgress: vi.fn(async () => true),
      settleCycle: vi.fn(async () => {}),
      advanceNextDue: vi.fn(async () => true),
    };
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const result = {
      outcome: "succeeded" as const,
      coverage: "full" as const,
      searchCount: 1,
      pageReadCount: 2,
      candidateCount: 3,
      duplicateCount: 0,
      costStatus: "confirmed" as const,
      costMicros: "0",
      sourceRevision: "poll-recovery-1",
      lastAttemptAt: "2026-11-08T06:05:00.000Z",
      lastSuccessAt: "2026-11-08T06:05:00.000Z",
      latestSourceAt: "2026-11-08T06:00:00.000Z",
      evidenceIds: ["80000000-0000-4000-8000-000000000002"],
      errorCode: null,
      errorSummary: null,
    };
    const executor = {
      executeSource: vi.fn(
        () =>
          new Promise<typeof result>((resolve) => {
            started();
            complete = resolve;
          }),
      ),
    };
    const handler = createMarketScoutingHandler({
      store: store as never,
      loadApplication: async () => app,
      isStopped: async () => false,
      logger: logger as never,
      executor,
      sourceAuthority: {
        resolve: async () => ({
          readiness: "ready",
          authorityRevision: "permies-authority-poll",
          reason: null,
        }),
      },
      now: () => new Date("2026-11-08T06:05:00.000Z"),
    });

    try {
      let cancellationChecks = 0;
      const operation = handler({
        ...executionContext(),
        isCancellationRequested: async () => {
          cancellationChecks += 1;
          if (cancellationChecks >= 4)
            throw new Error("cancellation status temporarily unavailable");
          return false;
        },
      });
      await sourceStarted;
      await vi.advanceTimersByTimeAsync(250);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "market_scouting.cancellation_check_failed",
        }),
        expect.any(String),
      );
      complete(result);
      const settled = (await operation) as {
        status: string;
        sources: Array<{ outcome: string; evidenceIds: string[] }>;
      };
      expect(settled).toMatchObject({
        status: "completed",
        sources: [
          {
            outcome: "succeeded",
            evidenceIds: ["80000000-0000-4000-8000-000000000002"],
          },
        ],
      });
      expect(store.settleCycle).toHaveBeenCalledWith(
        expect.objectContaining({ status: "completed" }),
      );
      expect(executor.executeSource).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
  it("reloads registered source authority and settles bounded free retrieval receipts", async () => {
    const persistedProgressSnapshots: unknown[] = [];
    const store = {
      getPolicy: vi.fn(async () => policy),
      admitCycle: vi.fn(async () => true),
      getCycleState: vi.fn(async () => null),
      updateCycleProgress: vi.fn(
        async ({ progress }: { progress: unknown }) => {
          persistedProgressSnapshots.push(structuredClone(progress));
          return true;
        },
      ),
      settleCycle: vi.fn(async () => {}),
      advanceNextDue: vi.fn(async () => true),
    };
    const authority = {
      resolve: vi.fn(async () => ({
        readiness: "ready" as const,
        authorityRevision: "permies-authority-7",
        reason: null,
      })),
    };
    const executor = {
      executeSource: vi.fn(async () => {
        expect(persistedProgressSnapshots).toMatchObject([
          {
            sources: [
              {
                outcome: "executing",
                costStatus: "unknown",
                costMicros: null,
                authorityRevision: "permies-authority-7",
              },
            ],
          },
        ]);
        return {
          outcome: "succeeded" as const,
          coverage: "full" as const,
          searchCount: 1,
          pageReadCount: 2,
          candidateCount: 3,
          duplicateCount: 1,
          costStatus: "confirmed" as const,
          costMicros: "0",
          sourceRevision: "page-set-4",
          lastAttemptAt: "2026-11-08T06:05:00.000Z",
          lastSuccessAt: "2026-11-08T06:05:00.000Z",
          latestSourceAt: "2026-11-08T05:59:00.000Z",
          evidenceIds: [randomUUID()],
          errorCode: null,
          errorSummary: null,
        };
      }),
    };
    const handler = createMarketScoutingHandler({
      store: store as never,
      loadApplication: async () => app,
      isStopped: async () => false,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      executor,
      sourceAuthority: authority,
      now: () => new Date("2026-11-08T06:05:00.000Z"),
    });

    const result = (await handler(executionContext())) as {
      status: string;
      costMicros: string | null;
      sources: Array<{
        authorityRevision: string | null;
        pageReadCount: number;
      }>;
    };

    expect(authority.resolve).toHaveBeenCalledTimes(2);
    expect(executor.executeSource).toHaveBeenCalledWith(
      expect.objectContaining({
        remaining: {
          searches: 12,
          pageReads: 20,
          candidates: 50,
          maxCostMicros: "500000",
        },
      }),
    );
    expect(result).toMatchObject({
      status: "completed",
      costMicros: "0",
      sources: [{ authorityRevision: "permies-authority-7", pageReadCount: 2 }],
    });
    expect(store.updateCycleProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        progress: expect.objectContaining({
          sources: [
            expect.objectContaining({
              outcome: "executing",
              costStatus: "unknown",
              costMicros: null,
              authorityRevision: "permies-authority-7",
            }),
          ],
        }),
      }),
    );
  });

  it.each(["pause", "revision", "platform stop", "cancellation"] as const)(
    "rechecks dispatch authority after async source resolution when %s changes",
    async (change) => {
      let activePolicy: Omit<typeof policy, "lifecycle"> & {
        lifecycle: "active" | "paused";
      } = policy;
      let stopped = false;
      let cancelled = false;
      let resolveAuthority!: (value: {
        readiness: "ready";
        authorityRevision: string;
        reason: null;
      }) => void;
      const authorityGate = new Promise<{
        readiness: "ready";
        authorityRevision: string;
        reason: null;
      }>((resolve) => {
        resolveAuthority = resolve;
      });
      const store = {
        getPolicy: vi.fn(async () => activePolicy),
        admitCycle: vi.fn(async () => true),
        getCycleState: vi.fn(async () => null),
        updateCycleProgress: vi.fn(async () => true),
        settleCycle: vi.fn(async () => {}),
        advanceNextDue: vi.fn(async () => true),
      };
      const executor = { executeSource: vi.fn() };
      const authority = { resolve: vi.fn(async () => authorityGate) };
      const handler = createMarketScoutingHandler({
        store: store as never,
        loadApplication: async () => app,
        isStopped: async () => stopped,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
        executor,
        sourceAuthority: authority,
        now: () => new Date("2026-11-08T06:05:00.000Z"),
      });

      const run = handler({
        ...executionContext(),
        isCancellationRequested: async () => cancelled,
      });
      await vi.waitFor(() => expect(authority.resolve).toHaveBeenCalledOnce());
      if (change === "pause") activePolicy = { ...policy, lifecycle: "paused" };
      if (change === "revision") activePolicy = { ...policy, revision: 2 };
      if (change === "platform stop") stopped = true;
      if (change === "cancellation") cancelled = true;
      resolveAuthority({
        readiness: "ready",
        authorityRevision: "permies-authority-7",
        reason: null,
      });

      const result = (await run) as { status: string };

      expect(result.status).toBe(
        change === "cancellation" ? "completed" : "partial",
      );
      expect(executor.executeSource).not.toHaveBeenCalled();
      expect(store.updateCycleProgress).not.toHaveBeenCalled();
    },
  );

  it.each(["pause", "revision", "platform stop", "cancellation"] as const)(
    "rechecks dispatch authority after executing progress persistence when %s changes",
    async (change) => {
      let activePolicy: Omit<typeof policy, "lifecycle"> & {
        lifecycle: "active" | "paused";
      } = policy;
      let stopped = false;
      let cancelled = false;
      let finishProgress!: (persisted: boolean) => void;
      const progressGate = new Promise<boolean>((resolve) => {
        finishProgress = resolve;
      });
      const store = {
        getPolicy: vi.fn(async () => activePolicy),
        admitCycle: vi.fn(async () => true),
        getCycleState: vi.fn(async () => null),
        updateCycleProgress: vi
          .fn(async () => true)
          .mockImplementationOnce(async () => progressGate),
        settleCycle: vi.fn(async () => {}),
        advanceNextDue: vi.fn(async () => true),
      };
      const executor = { executeSource: vi.fn() };
      const authority = {
        resolve: vi.fn(async () => ({
          readiness: "ready" as const,
          authorityRevision: "permies-authority-7",
          reason: null,
        })),
      };
      const handler = createMarketScoutingHandler({
        store: store as never,
        loadApplication: async () => app,
        isStopped: async () => stopped,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
        executor,
        sourceAuthority: authority,
        now: () => new Date("2026-11-08T06:05:00.000Z"),
      });

      const run = handler({
        ...executionContext(),
        isCancellationRequested: async () => cancelled,
      });
      await vi.waitFor(() =>
        expect(store.updateCycleProgress).toHaveBeenCalledOnce(),
      );
      if (change === "pause") activePolicy = { ...policy, lifecycle: "paused" };
      if (change === "revision") activePolicy = { ...policy, revision: 2 };
      if (change === "platform stop") stopped = true;
      if (change === "cancellation") cancelled = true;
      finishProgress(true);

      const result = (await run) as { status: string };

      expect(result.status).toBe(
        change === "cancellation" ? "completed" : "partial",
      );
      expect(executor.executeSource).not.toHaveBeenCalled();
      expect(store.updateCycleProgress).toHaveBeenCalledTimes(2);
    },
  );

  it("refuses source dispatch when the executing progress compare-and-set fails", async () => {
    const store = {
      getPolicy: vi.fn(async () => policy),
      admitCycle: vi.fn(async () => true),
      getCycleState: vi.fn(async () => null),
      updateCycleProgress: vi.fn(async () => false),
      settleCycle: vi.fn(async () => {}),
      advanceNextDue: vi.fn(async () => true),
    };
    const executor = { executeSource: vi.fn() };
    const handler = createMarketScoutingHandler({
      store: store as never,
      loadApplication: async () => app,
      isStopped: async () => false,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      executor,
      sourceAuthority: {
        resolve: async () => ({
          readiness: "ready",
          authorityRevision: "permies-authority-7",
          reason: null,
        }),
      },
      now: () => new Date("2026-11-08T06:05:00.000Z"),
    });

    await expect(handler(executionContext())).rejects.toThrow(
      "executing receipt was not conditionally persisted",
    );
    expect(store.updateCycleProgress).toHaveBeenCalledOnce();
    expect(executor.executeSource).not.toHaveBeenCalled();
  });
  it.each(["initial", "refreshed"] as const)(
    "settles a zero-dispatch cycle when source authority %s lookup rejects",
    async (failureStage) => {
      let rejectRefresh!: (error: Error) => void;
      const refreshGate = new Promise<never>((_resolve, reject) => {
        rejectRefresh = reject;
      });
      let authorityCalls = 0;
      const authority = {
        resolve: vi.fn(async () => {
          authorityCalls += 1;
          if (failureStage === "initial" || authorityCalls === 2) {
            if (failureStage === "initial")
              throw new Error("registry unavailable");
            return refreshGate;
          }
          return {
            readiness: "ready" as const,
            authorityRevision: "permies-authority-7",
            reason: null,
          };
        }),
      };
      const persisted: unknown[] = [];
      const store = {
        getPolicy: vi.fn(async () => policy),
        admitCycle: vi.fn(async () => true),
        getCycleState: vi.fn(async () => null),
        updateCycleProgress: vi.fn(
          async ({ progress }: { progress: unknown }) => {
            persisted.push(structuredClone(progress));
            return true;
          },
        ),
        settleCycle: vi.fn(async () => {}),
        advanceNextDue: vi.fn(async () => true),
      };
      const executor = { executeSource: vi.fn() };
      const handler = createMarketScoutingHandler({
        store: store as never,
        loadApplication: async () => app,
        isStopped: async () => false,
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
        executor,
        sourceAuthority: authority,
        now: () => new Date("2026-11-08T06:05:00.000Z"),
      });
      const run = handler(executionContext());
      if (failureStage === "refreshed") {
        await vi.waitFor(() =>
          expect(authority.resolve).toHaveBeenCalledTimes(2),
        );
        rejectRefresh(new Error("registry unavailable"));
      }
      const result = (await run) as {
        status: string;
        costStatus: string;
        costMicros: string | null;
        sources: Array<{
          outcome: string;
          costStatus: string;
          costMicros: string | null;
          errorCode: string | null;
        }>;
      };
      expect(result).toMatchObject({
        status: "partial",
        costStatus: "confirmed",
        costMicros: "0",
        sources: [
          {
            outcome: "blocked",
            costStatus: "confirmed",
            costMicros: "0",
            errorCode:
              failureStage === "initial"
                ? "source_authority_unavailable"
                : "source_authority_unavailable",
          },
        ],
      });
      expect(executor.executeSource).not.toHaveBeenCalled();
      expect(store.settleCycle).toHaveBeenCalledOnce();
      expect(store.advanceNextDue).toHaveBeenCalledOnce();
      if (failureStage === "refreshed") {
        expect(persisted).toHaveLength(2);
        expect(persisted[0]).toMatchObject({
          sources: [
            { outcome: "executing", costStatus: "unknown", costMicros: null },
          ],
        });
        expect(persisted[1]).toMatchObject({
          sources: [
            { outcome: "blocked", costStatus: "confirmed", costMicros: "0" },
          ],
        });
      }
    },
  );
});
