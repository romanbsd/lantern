import { createHash } from "node:crypto";
import type {
  PosthogEventCoverage,
  PosthogFunnelReport,
} from "@lantern/adapters";
import {
  posthogFunnelRevision,
  posthogProvider,
  type PosthogCollectionInput,
} from "@lantern/contracts";
import {
  parseCompanyDefinition,
  type CollectionCursor,
  type IntegrationConnection,
  type MetricObservation,
  type MetricSeries,
  type RawArtifact,
} from "@lantern/company-model";
import {
  canonicalSha256,
  metricSeriesDefinitionSha256,
  type MeasurementIngestion,
} from "@lantern/db";
import type { AgentCapabilityHandler } from "./worker-runtime.js";
import { deterministicUuid } from "./deterministic-id.js";

export function toPosthogFunnelMeasurementIngestion(args: {
  run: Parameters<AgentCapabilityHandler>[0]["run"];
  input: PosthogCollectionInput;
  events: readonly string[];
  connection: IntegrationConnection;
  stream: string;
  previous: CollectionCursor | null;
  attemptedAt: Date;
  startDate: string;
  endDate: string;
  report: PosthogFunnelReport;
  eventSchemaVersion: string;
  eventSchemaSha256: string;
  eventCoverage:
    | PosthogEventCoverage
    | { status: "not_authorized" | "unavailable"; reason?: string };
}): MeasurementIngestion {
  const {
    run,
    input,
    events,
    connection,
    stream,
    previous,
    attemptedAt,
    startDate,
    endDate,
    report,
    eventSchemaVersion,
    eventSchemaSha256,
    eventCoverage,
  } = args;
  const createdAt = attemptedAt.toISOString();
  const hasCohort =
    report.steps.length === events.length &&
    BigInt(report.steps[0]?.count ?? "0") > 0n;
  const content = JSON.stringify({
    ...JSON.parse(report.aggregateBody),
    eventSchemaVersion,
    eventSchemaSha256,
    eventCoverage,
    status: hasCohort ? "measured" : "no_cohort",
  });
  const contentSha256 = createHash("sha256").update(content).digest("hex");
  const artifactId = deterministicUuid(
    `${run.id}:${stream}:artifact:${contentSha256}`,
  );
  const provenance = [
    {
      kind: "tool" as const,
      source: posthogProvider,
      observedAt: createdAt,
      contentSha256,
      revision: posthogFunnelRevision,
    },
  ];
  const artifact = parseCompanyDefinition<RawArtifact>("RawArtifact", {
    id: artifactId,
    type: "raw_artifact",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt,
    createdBy: { kind: "service", id: "posthog-funnel-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId ?? run.id,
    provenance,
    provider: posthogProvider,
    stream,
    sourceId: `${connection.accountIdentity}:${canonicalSha256(events)}:${startDate}:${endDate}:${run.id}`,
    mediaType: "application/json",
    encoding: "utf8",
    content,
    contentSha256,
    byteSize: Buffer.byteLength(content),
    collectedAt: createdAt,
    sourceUpdatedAt: null,
    sensitivity: "internal",
  });
  const series = events.map((event, index) => {
    const definition = {
      provider: posthogProvider,
      stream,
      metric: `${input.metric}_step_${String(index + 1)}`,
      unit: "count" as const,
      dimensions: {
        event,
        step_index: String(index + 1),
        role: "ordered_funnel_step",
        funnel_events_sha256: canonicalSha256(events),
        event_schema_version: eventSchemaVersion,
        event_schema_sha256: eventSchemaSha256,
      },
    };
    const definitionSha256 = metricSeriesDefinitionSha256(definition);
    return parseCompanyDefinition<MetricSeries>("MetricSeries", {
      id: deterministicUuid(
        `${run.applicationId}:${posthogProvider}:series:${definitionSha256}`,
      ),
      type: "metric_series",
      schemaVersion: "1.0.0",
      companyId: run.companyId,
      applicationId: run.applicationId,
      createdAt,
      createdBy: { kind: "service", id: "posthog-funnel-normalizer" },
      traceId: run.traceId,
      causationId: run.id,
      correlationId: run.correlationId ?? run.id,
      provenance,
      ...definition,
      definitionSha256,
    });
  });
  const windowStart = `${startDate}T00:00:00.000Z`;
  const windowEnd = new Date(
    Date.parse(`${endDate}T00:00:00.000Z`) + 86_400_000,
  ).toISOString();
  const freshUntil = new Date(
    attemptedAt.getTime() + input.freshnessHours * 3_600_000,
  ).toISOString();
  const observations = hasCohort
    ? report.steps.map((step, index) => {
        const metricSeries = series[index];
        if (!metricSeries)
          throw new Error("PostHog funnel series and step counts differ");
        return parseCompanyDefinition<MetricObservation>("MetricObservation", {
          id: deterministicUuid(
            `${artifactId}:${metricSeries.id}:${windowStart}:${posthogFunnelRevision}`,
          ),
          type: "metric_observation",
          schemaVersion: "1.0.0",
          companyId: run.companyId,
          applicationId: run.applicationId,
          createdAt,
          createdBy: { kind: "service", id: "posthog-funnel-normalizer" },
          traceId: run.traceId,
          causationId: run.id,
          correlationId: run.correlationId ?? run.id,
          provenance,
          seriesId: metricSeries.id,
          windowStart,
          windowEnd,
          value: step.count,
          identityCoverage: 0,
          attributionConfidence: 0,
          rawArtifactId: artifactId,
          normalizationRevision: posthogFunnelRevision,
          normalizedAt: createdAt,
          freshUntil,
        });
      })
    : [];
  const cursorValue = {
    eventSchemaVersion,
    eventSchemaSha256,
    connectionId: connection.id,
    projectId: connection.accountIdentity,
    events,
    stream: input.stream,
    startDate,
    endDate,
    noData: !hasCohort,
    consentCaveat: input.consentCaveat,
    coverageCaveat: input.coverageCaveat,
  };
  const cursor = parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    id:
      previous?.id ??
      deterministicUuid(
        `${run.applicationId}:${posthogProvider}:${stream}:cursor`,
      ),
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: previous?.createdAt ?? createdAt,
    createdBy: { kind: "service", id: "posthog-funnel-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId ?? run.id,
    provenance,
    provider: posthogProvider,
    stream,
    cursor: cursorValue,
    cursorSha256: canonicalSha256(cursorValue),
    watermarkAt: hasCohort
      ? `${endDate}T23:59:59.999Z`
      : (previous?.watermarkAt ?? null),
    lastAttemptAt: createdAt,
    lastSuccessAt: hasCohort ? createdAt : (previous?.lastSuccessAt ?? null),
    freshUntil: hasCohort ? freshUntil : (previous?.freshUntil ?? null),
    status: hasCohort ? "healthy" : "stale",
    errorCode: hasCohort ? null : "posthog.no_cohort",
    errorMessage: hasCohort
      ? null
      : "PostHog returned no complete funnel cohort",
    updatedAt: createdAt,
    version: (previous?.version ?? 0) + 1,
  });
  return { artifact, series, observations, cursor };
}
