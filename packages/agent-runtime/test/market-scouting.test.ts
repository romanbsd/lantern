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

    expect(authority.resolve).toHaveBeenCalledOnce();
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
});
