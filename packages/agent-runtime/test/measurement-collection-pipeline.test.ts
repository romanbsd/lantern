import { describe, expect, it, vi } from "vitest";
import type { CollectionCursor, Run } from "@lantern/company-model";
import type {
  MeasurementIngestion,
  MeasurementIngestionResult,
} from "@lantern/db";
import {
  buildFailedCollectionCursor,
  runMetricCollectionPipeline,
  type MeasurementCollectionStore,
} from "../src/measurement-collection-pipeline.js";
import { NonRetryableAgentError } from "../src/execution-error.js";

const run = {
  id: "11111111-1111-4111-8111-111111111111",
  companyId: "22222222-2222-4222-8222-222222222222",
  applicationId: "33333333-3333-4333-8333-333333333333",
  traceId: "44444444-4444-4444-8444-444444444444",
  correlationId: null,
} as Run;

function fakeStore(
  overrides: {
    getCursor?: MeasurementCollectionStore["getCursor"];
    ingest?: MeasurementCollectionStore["ingest"];
    recordCollectionFailure?: MeasurementCollectionStore["recordCollectionFailure"];
  } = {},
) {
  const getCursor = vi.fn(async () => null);
  const ingest = vi.fn(async (input: MeasurementIngestion) => ({
    artifact: input.artifact,
    series: input.series,
    observations: input.observations,
    cursor: input.cursor,
  }));
  const recordCollectionFailure = vi.fn(
    async (cursor: CollectionCursor) => cursor,
  );
  const store: MeasurementCollectionStore = {
    getCursor: overrides.getCursor ?? getCursor,
    ingest: overrides.ingest ?? ingest,
    recordCollectionFailure:
      overrides.recordCollectionFailure ?? recordCollectionFailure,
  };
  return {
    store,
    getCursor,
    ingest,
    recordCollectionFailure,
  };
}

describe("buildFailedCollectionCursor", () => {
  it("preserves prior success checkpoints and bumps version", () => {
    const previous = {
      id: "55555555-5555-4555-8555-555555555555",
      createdAt: "2026-09-01T00:00:00.000Z",
      watermarkAt: "2026-09-10T00:00:00.000Z",
      lastSuccessAt: "2026-09-10T12:00:00.000Z",
      freshUntil: "2026-09-11T12:00:00.000Z",
      provenance: [
        {
          kind: "tool" as const,
          source: "ga4",
          observedAt: "2026-09-10T12:00:00.000Z",
          contentSha256: "a".repeat(64),
        },
      ],
      version: 3,
      cursor: { prior: true },
    } as unknown as CollectionCursor;

    const failed = buildFailedCollectionCursor({
      previous,
      run,
      provider: "ga4",
      stream: "sessions.conn-1",
      createdBy: { kind: "service", id: "ga4-collector" },
      cursor: { connectionId: "conn-1" },
      attemptedAt: new Date("2026-09-23T12:00:00.000Z"),
      errorCode: "ga4.unavailable",
      errorMessage: "upstream failed",
    });

    expect(failed.id).toBe(previous.id);
    expect(failed.createdAt).toBe(previous.createdAt);
    expect(failed.watermarkAt).toBe(previous.watermarkAt);
    expect(failed.lastSuccessAt).toBe(previous.lastSuccessAt);
    expect(failed.freshUntil).toBe(previous.freshUntil);
    expect(failed.provenance).toEqual(previous.provenance);
    expect(failed.status).toBe("failed");
    expect(failed.errorCode).toBe("ga4.unavailable");
    expect(failed.version).toBe(4);
    expect(failed.lastAttemptAt).toBe("2026-09-23T12:00:00.000Z");
  });
});

describe("runMetricCollectionPipeline", () => {
  it("records failure, warns with errorCode, and rethrows retryable errors", async () => {
    const { store, ingest, recordCollectionFailure } = fakeStore();
    const logger = { warn: vi.fn() };
    const progress = vi.fn(async () => undefined);
    const error = new Error("transient");

    await expect(
      runMetricCollectionPipeline({
        run,
        progress,
        measurements: store,
        logger: logger as never,
        provider: "ga4",
        storageStream: "sessions.conn-1",
        connectionId: "conn-1",
        now: () => new Date("2026-09-23T12:00:00.000Z"),
        windowFor: () => ({
          startDate: "2026-09-21",
          endDate: "2026-09-22",
          watermarkAt: "2026-09-23T00:00:00.000Z",
        }),
        collect: async () => {
          throw error;
        },
        buildFailedCursor: ({ previous, attemptedAt }) =>
          buildFailedCollectionCursor({
            previous,
            run,
            provider: "ga4",
            stream: "sessions.conn-1",
            createdBy: { kind: "service", id: "ga4-collector" },
            cursor: { connectionId: "conn-1" },
            attemptedAt,
            errorCode: "ga4.unavailable",
            errorMessage: "transient",
          }),
        isNonRetryable: () => false,
        failureEventType: "ga4.collection_failed",
        failureLogMessage: "GA4 collection failed",
        failureLogFields: {
          eventType: "caller.override",
          errorCode: "caller.override",
          provider: "ga4",
        },
        buildIngestion: () => {
          throw new Error("should not ingest");
        },
        successResult: () => null,
      }),
    ).rejects.toBe(error);

    expect(recordCollectionFailure).toHaveBeenCalledOnce();
    expect(ingest).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "ga4.collection_failed",
        applicationId: run.applicationId,
        connectionId: "conn-1",
        stream: "sessions.conn-1",
        errorCode: "ga4.unavailable",
        provider: "ga4",
      }),
      "GA4 collection failed",
    );
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({ stage: "provider_collection_started" }),
    );
  });

  it("wraps non-retryable collect errors", async () => {
    const { store } = fakeStore();

    await expect(
      runMetricCollectionPipeline({
        run,
        progress: vi.fn(async () => undefined),
        measurements: store,
        provider: "ga4",
        storageStream: "sessions.conn-1",
        connectionId: "conn-1",
        windowFor: () => ({
          startDate: "2026-09-21",
          endDate: "2026-09-22",
          watermarkAt: "2026-09-23T00:00:00.000Z",
        }),
        collect: async () => {
          throw new Error("bad config");
        },
        buildFailedCursor: ({ previous, attemptedAt }) =>
          buildFailedCollectionCursor({
            previous,
            run,
            provider: "ga4",
            stream: "sessions.conn-1",
            createdBy: { kind: "service", id: "ga4-collector" },
            cursor: { connectionId: "conn-1" },
            attemptedAt,
            errorCode: "ga4.configuration",
            errorMessage: "bad config",
          }),
        isNonRetryable: () => true,
        failureEventType: "ga4.collection_failed",
        failureLogMessage: "GA4 collection failed",
        buildIngestion: () => {
          throw new Error("should not ingest");
        },
        successResult: () => null,
      }),
    ).rejects.toBeInstanceOf(NonRetryableAgentError);
  });

  it("ingests once and emits both progress stages on success", async () => {
    const cursor = buildFailedCollectionCursor({
      previous: null,
      run,
      provider: "ga4",
      stream: "sessions.conn-1",
      createdBy: { kind: "service", id: "ga4-collector" },
      cursor: { ok: true },
      attemptedAt: new Date("2026-09-23T12:00:00.000Z"),
      errorCode: "unused",
      errorMessage: "unused",
    });
    const healthy = {
      ...cursor,
      status: "healthy" as const,
      errorCode: null,
      errorMessage: null,
      lastSuccessAt: "2026-09-23T12:00:00.000Z",
    };
    const ingestion = {
      artifact: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
      series: [],
      observations: [],
      cursor: healthy,
    } as unknown as MeasurementIngestion;
    const stored = {
      ...ingestion,
      observations: [{ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }],
    } as unknown as MeasurementIngestionResult;
    const ingest = vi.fn(async () => stored);
    const { store, recordCollectionFailure } = fakeStore({ ingest });
    const progress = vi.fn(async () => undefined);
    const report = { rowCount: 0 };

    const result = await runMetricCollectionPipeline({
      run,
      progress,
      measurements: store,
      provider: "ga4",
      storageStream: "sessions.conn-1",
      connectionId: "conn-1",
      now: () => new Date("2026-09-23T12:00:00.000Z"),
      windowFor: () => ({
        startDate: "2026-09-21",
        endDate: "2026-09-22",
        watermarkAt: "2026-09-23T00:00:00.000Z",
      }),
      collect: async () => report,
      buildFailedCursor: () => {
        throw new Error("should not fail");
      },
      isNonRetryable: () => false,
      failureEventType: "ga4.collection_failed",
      failureLogMessage: "GA4 collection failed",
      buildIngestion: () => ingestion,
      successProgress: () => ({
        rowLimitReached: false,
        stage: "caller.override",
        artifactId: "caller-override",
        noData: true,
      }),
      successResult: (value) => ({
        artifactId: value.artifact.id,
        observationCount: value.observations.length,
      }),
    });

    expect(ingest).toHaveBeenCalledOnce();
    expect(recordCollectionFailure).not.toHaveBeenCalled();
    expect(progress).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ stage: "provider_collection_started" }),
    );
    expect(progress).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        stage: "measurement_recorded",
        artifactId: stored.artifact.id,
        noData: false,
        rowLimitReached: false,
      }),
    );
    expect(result).toEqual({
      artifactId: stored.artifact.id,
      observationCount: 1,
    });
  });
});
