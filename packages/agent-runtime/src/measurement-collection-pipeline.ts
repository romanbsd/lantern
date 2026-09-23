import {
  parseCompanyDefinition,
  type Actor,
  type CollectionCursor,
  type JsonValue,
  type Provenance,
  type Run,
} from "@lantern/company-model";
import {
  canonicalSha256,
  type MeasurementIngestion,
  type MeasurementIngestionResult,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";

export type MeasurementCollectionStore = {
  getCursor(
    applicationId: string,
    provider: string,
    stream: string,
  ): Promise<CollectionCursor | null>;
  ingest(input: MeasurementIngestion): Promise<MeasurementIngestionResult>;
  recordCollectionFailure(cursor: CollectionCursor): Promise<CollectionCursor>;
};

export type MeasurementCollectionWindow = {
  startDate: string;
  endDate: string;
  watermarkAt: string;
};

export type BuildFailedCollectionCursorInput = {
  previous: CollectionCursor | null;
  run: Pick<
    Run,
    "id" | "companyId" | "applicationId" | "traceId" | "correlationId"
  >;
  provider: string;
  stream: string;
  createdBy: Actor;
  cursor: JsonValue;
  attemptedAt: Date;
  errorCode: string;
  errorMessage: string;
  provenance?: readonly Provenance[];
};

/**
 * Shared CollectionCursor failure shape: preserve prior success checkpoints,
 * bump version, and mark the attempt failed.
 */
export function buildFailedCollectionCursor(
  input: BuildFailedCollectionCursorInput,
): CollectionCursor {
  const timestamp = input.attemptedAt.toISOString();
  const previous = input.previous;
  return parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    id:
      previous?.id ??
      deterministicUuid(
        `${input.run.applicationId}:${input.provider}:${input.stream}:cursor`,
      ),
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId: input.run.companyId,
    applicationId: input.run.applicationId,
    createdAt: previous?.createdAt ?? timestamp,
    createdBy: input.createdBy,
    traceId: input.run.traceId,
    causationId: input.run.id,
    correlationId: input.run.correlationId ?? input.run.id,
    provenance: input.provenance ?? previous?.provenance ?? [],
    provider: input.provider,
    stream: input.stream,
    cursor: input.cursor,
    cursorSha256: canonicalSha256(input.cursor),
    watermarkAt: previous?.watermarkAt ?? null,
    lastAttemptAt: timestamp,
    lastSuccessAt: previous?.lastSuccessAt ?? null,
    freshUntil: previous?.freshUntil ?? null,
    status: "failed",
    errorCode: input.errorCode,
    errorMessage: input.errorMessage,
    updatedAt: timestamp,
    version: (previous?.version ?? 0) + 1,
  });
}

export type RunMetricCollectionPipelineOptions<TReport> = {
  run: Run;
  progress: (payload: unknown) => Promise<void>;
  measurements: MeasurementCollectionStore;
  logger?: LanternLogger;
  provider: string;
  storageStream: string;
  connectionId: string;
  now?: () => Date;
  windowFor: (
    previous: CollectionCursor | null,
    attemptedAt: Date,
  ) => MeasurementCollectionWindow;
  collect: (window: MeasurementCollectionWindow) => Promise<TReport>;
  buildFailedCursor: (arguments_: {
    previous: CollectionCursor | null;
    attemptedAt: Date;
    error: unknown;
  }) => CollectionCursor;
  isNonRetryable: (error: unknown) => boolean;
  failureEventType: string;
  failureLogMessage: string;
  failureLogFields?: Record<string, unknown>;
  buildIngestion: (arguments_: {
    previous: CollectionCursor | null;
    attemptedAt: Date;
    window: MeasurementCollectionWindow;
    report: TReport;
  }) => MeasurementIngestion;
  successProgress?: (
    stored: MeasurementIngestionResult,
    report: TReport,
    window: MeasurementCollectionWindow,
  ) => Record<string, unknown>;
  successResult: (
    stored: MeasurementIngestionResult,
    report: TReport,
    window: MeasurementCollectionWindow,
  ) => unknown;
};

/**
 * Shared metric-collection control flow: cursor → collect → ingest or fail.
 * Callers own connection gates, windows, report mapping, and result shape.
 */
export async function runMetricCollectionPipeline<TReport>(
  options: RunMetricCollectionPipelineOptions<TReport>,
): Promise<unknown> {
  const now = options.now ?? (() => new Date());
  const previous = await options.measurements.getCursor(
    options.run.applicationId,
    options.provider,
    options.storageStream,
  );
  const attemptedAt = now();
  const window = options.windowFor(previous, attemptedAt);
  await options.progress({
    stage: "provider_collection_started",
    provider: options.provider,
    connectionId: options.connectionId,
    stream: options.storageStream,
    startDate: window.startDate,
    endDate: window.endDate,
  });

  let report: TReport;
  try {
    report = await options.collect(window);
  } catch (error) {
    const failure = options.buildFailedCursor({
      previous,
      attemptedAt,
      error,
    });
    await options.measurements.recordCollectionFailure(failure);
    options.logger?.warn(
      {
        ...options.failureLogFields,
        eventType: options.failureEventType,
        applicationId: options.run.applicationId,
        connectionId: options.connectionId,
        stream: options.storageStream,
        errorCode: failure.errorCode,
      },
      options.failureLogMessage,
    );
    if (options.isNonRetryable(error)) {
      const message =
        error instanceof Error ? error.message : options.failureLogMessage;
      throw new NonRetryableAgentError(message, { cause: error });
    }
    throw error;
  }

  const stored = await options.measurements.ingest(
    options.buildIngestion({
      previous,
      attemptedAt,
      window,
      report,
    }),
  );
  await options.progress({
    ...options.successProgress?.(stored, report, window),
    stage: "measurement_recorded",
    provider: options.provider,
    connectionId: options.connectionId,
    stream: options.storageStream,
    artifactId: stored.artifact.id,
    observationCount: stored.observations.length,
    cursorVersion: stored.cursor.version,
    noData: stored.observations.length === 0,
  });
  return options.successResult(stored, report, window);
}
