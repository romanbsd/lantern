import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { parseCompanyDefinition, type Run } from "@lantern/company-model";
import {
  MarketScoutingPolicyConfigSchema,
  marketScoutingCapability,
} from "@lantern/contracts";
import type { ApplicationExecutionState } from "../src/application-execution-state.js";
import { createMarketScoutingHandler } from "../src/market-scouting.js";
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
      now: () => new Date("2026-11-08T06:05:00.000Z"),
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
      let activePolicy = policy;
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
      let activePolicy = policy;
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
