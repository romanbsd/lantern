import { describe, expect, it, vi } from "vitest";
import type { Evidence, Run } from "@lantern/company-model";
import { canonicalSha256 } from "@lantern/db";
import {
  createPageSpeedEvidenceHandler,
  type EvidenceCollectionStore,
} from "../src/evidence-collection.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const run: Run = {
  id: "22222222-2222-4222-8222-222222222222",
  type: "run",
  schemaVersion: "1.0.0",
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  applicationId: "11111111-1111-4111-8111-111111111111",
  createdAt: "2026-09-03T08:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  role: "analyst",
  capability: "evidence.collect.pagespeed",
  status: "queued",
  input: { strategy: "mobile" },
  parentRunId: null,
  startedAt: null,
  completedAt: null,
  output: null,
  error: null,
};

describe("PageSpeed evidence capability", () => {
  it("collects and persists provider output with deterministic provenance", async () => {
    const records: Evidence[] = [];
    const store = inMemoryStore(records);
    const collector = {
      collect: vi.fn(async () => ({
        provider: "google-pagespeed-insights" as const,
        url: "https://spore.example/",
        strategy: "mobile" as const,
        analyzedAt: "2026-09-03T08:01:00Z",
        performanceScore: 0.9,
        metrics: {
          largestContentfulPaintMs: 1_200,
          cumulativeLayoutShift: 0.02,
          interactionToNextPaintMs: 180,
          firstContentfulPaintMs: 700,
          timeToFirstByteMs: 110,
        },
      })),
    };
    const handler = createPageSpeedEvidenceHandler({
      collector,
      evidenceStore: store,
      loadTarget: async () => ({
        companyId: run.companyId,
        status: "active",
        publicHost: "spore.example",
      }),
      now: () => new Date("2026-09-03T08:02:00Z"),
    });
    const progress: unknown[] = [];

    const output = await handler({
      run,
      progress: async (event) => void progress.push(event),
      isCancellationRequested: async () => false,
    });

    expect(collector.collect).toHaveBeenCalledWith(
      "https://spore.example/",
      "mobile",
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      companyId: run.companyId,
      applicationId: run.applicationId,
      source: "google-pagespeed-insights",
      causationId: run.id,
      confidence: 1,
      createdBy: { kind: "service", id: "pagespeed-collector" },
    });
    expect(records[0]?.contentSha256).toBe(
      canonicalSha256(records[0]?.content),
    );
    expect(output).toMatchObject({
      evidenceId: records[0]?.id,
      reused: false,
    });
    expect(progress).toHaveLength(2);
  });

  it("reuses already materialized evidence without another provider call", async () => {
    const records: Evidence[] = [];
    const collector = { collect: vi.fn() };
    const first = createPageSpeedEvidenceHandler({
      collector: {
        collect: async () => ({
          provider: "google-pagespeed-insights",
          url: "https://spore.example/",
          strategy: "mobile",
          analyzedAt: "2026-09-03T08:01:00Z",
          performanceScore: null,
          metrics: {
            largestContentfulPaintMs: null,
            cumulativeLayoutShift: null,
            interactionToNextPaintMs: null,
            firstContentfulPaintMs: null,
            timeToFirstByteMs: null,
          },
        }),
      },
      evidenceStore: inMemoryStore(records),
      loadTarget: async () => ({
        companyId: run.companyId,
        status: "active",
        publicHost: "spore.example",
      }),
    });
    await first({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    });
    const retry = createPageSpeedEvidenceHandler({
      collector,
      evidenceStore: inMemoryStore(records),
      loadTarget: async () => {
        throw new Error("target lookup should not run");
      },
    });

    await expect(
      retry({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).resolves.toMatchObject({ reused: true, evidenceId: records[0]?.id });
    expect(collector.collect).not.toHaveBeenCalled();
  });

  it("fails permanently when the application has no collection target", async () => {
    const handler = createPageSpeedEvidenceHandler({
      collector: { collect: vi.fn() },
      evidenceStore: inMemoryStore([]),
      loadTarget: async () => ({
        companyId: run.companyId,
        status: "active",
        publicHost: null,
      }),
    });
    const error = await handler({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    }).catch((caught: unknown) => caught);
    expect(isNonRetryableAgentError(error)).toBe(true);
  });
});

function inMemoryStore(records: Evidence[]): EvidenceCollectionStore {
  return {
    get: async (applicationId, id) =>
      records.find(
        (evidence) =>
          evidence.applicationId === applicationId && evidence.id === id,
      ) ?? null,
    record: async (evidence) => {
      records.push(evidence);
      return evidence;
    },
  };
}
