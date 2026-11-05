/// <reference lib="esnext.temporal" />
import { parseCompanyDefinition, type Evidence } from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  PlayListingObservationPlanReadSchema,
  PlayListingObservationPlanSchema,
  playListingCsvProvider,
  playListingCsvRevision,
  playListingCsvStream,
  playListingMetrics,
  playListingObservationPlanRevision,
  playListingReportingTimezone,
  type PlayListingMetric,
  type PlayListingObservationPlan,
  type PlayListingObservationPlanRead,
} from "@lantern/contracts";
import type { Sql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";
import { PostgresPlayListingProspectiveStore } from "./play-listing-prospective-store.js";
import {
  deriveIdempotentEvidenceId,
  recordEvidenceInTransaction,
} from "./evidence-store.js";

export const playListingObservationPlanEvidenceSource =
  "growth-mission.play-listing-observation-plan.v1";
const maxSourceAgeMs = 7 * 86_400_000;
const metricNames = Object.keys(playListingMetrics) as PlayListingMetric[];
const limitations = [
  "The CSV has no provider-certified application, package, or filter identity; scope is operator-declared.",
  "Install clicks are intent and are not completed acquisitions.",
  "The rate must match clicks divided by visitors within 0.005 percentage points; source precision is not retained.",
  "Daily unique-user values are not summed into period-unique users; missing values remain unknown.",
  "This is descriptive observation only and does not establish causal lift.",
] as const;
const dayMs = 86_400_000;

type SourceRow = {
  company_id: string;
  application_id: string;
  metric: string;
  unit: string;
  dimensions: Record<string, unknown>;
  observation_id: string;
  artifact_id: string;
  value: string;
  window_start: Date;
  window_end: Date;
  normalized_at: Date;
  artifact_collected_at: Date;
  normalization_revision: string;
  import_audit_id: string | null;
  import_request_id: string | null;
  attested_package_name: string | null;
  scope_attestation: string | null;
};

type BaselineSource = {
  app: {
    id: string;
    company_id: string;
    status: string;
    configuration: unknown;
  };
  packageName: string;
  rows: SourceRow[];
};

function pacificDay(value: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: playListingReportingTimezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(value);
}

function sameOverallDimensions(value: Record<string, unknown>): boolean {
  return (
    value.store === "google_play" &&
    value.timezone === playListingReportingTimezone &&
    value.population === "listing_install_intent" &&
    value.geography === "all_countries" &&
    value.origin === "operator_attested_csv" &&
    Object.keys(value).length === 5
  );
}

function notReady(
  ...reasons: PlayListingObservationPlanRead["notReadyReasons"]
): PlayListingObservationPlanRead {
  return PlayListingObservationPlanReadSchema.parse({
    plan: null,
    evidenceId: null,
    sourceAgeDays: null,
    notReadyReasons: [...new Set(reasons)],
  });
}

export class PostgresPlayListingObservationPlanStore {
  constructor(
    private readonly sql: Sql,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async prepare(
    applicationId: string,
  ): Promise<PlayListingObservationPlanRead> {
    const source = await this.loadSource(applicationId);
    if (!("rows" in source)) return source;
    const baseline = this.baselineForRows(source);
    if (!baseline.plan || baseline.notReadyReasons.length > 0) return baseline;
    const plan = baseline.plan;
    const evidenceId = deriveIdempotentEvidenceId(
      applicationId,
      playListingObservationPlanEvidenceSource,
      `${plan.revision}:${plan.metrics.map((item) => item.observationId).join(":")}`,
    );
    const observedAt = plan.windowEnd;
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId: plan.companyId,
      applicationId,
      createdAt: plan.sourceImportedAt,
      createdBy: { kind: "service", id: "growth-mission" },
      traceId: deriveIdempotentEvidenceId(
        applicationId,
        "play-listing-observation-plan-trace",
        evidenceId,
      ),
      causationId: null,
      correlationId: null,
      provenance: plan.metrics.map((item) => ({
        kind: "evidence",
        source: playListingCsvProvider,
        observedAt,
        contentSha256: canonicalSha256(item),
        revision: playListingCsvRevision,
      })),
      source: playListingObservationPlanEvidenceSource,
      observedAt,
      content: plan,
      contentSha256: canonicalSha256(plan),
      confidence: 0,
      sensitivity: "internal",
    });
    const saved = await this.sql.begin(async (transaction) => {
      return recordEvidenceInTransaction(transaction, evidence);
    });
    const configuration = ApplicationConfigurationSchema.parse(
      source.app.configuration,
    );
    await new PostgresPlayListingProspectiveStore(this.sql, this.now).prepare(
      saved.id,
      plan,
      this.historyForRows(source, plan),
      configuration.verifiedProductClaims ?? [],
    );
    return this.read(applicationId, saved.id);
  }

  async read(
    applicationId: string,
    expectedEvidenceId?: string,
  ): Promise<PlayListingObservationPlanRead> {
    const source = await this.loadSource(applicationId);
    if (!("rows" in source)) return source;
    const baseline = this.baselineForRows(source);
    if (!baseline.plan) return baseline;
    const expectedId = deriveIdempotentEvidenceId(
      applicationId,
      playListingObservationPlanEvidenceSource,
      `${baseline.plan.revision}:${baseline.plan.metrics.map((item) => item.observationId).join(":")}`,
    );
    if (expectedEvidenceId && expectedEvidenceId !== expectedId)
      return notReady("draft_not_yet_prepared");
    const rows = await this.sql<
      Array<{
        id: string;
        company_id: string;
        content: unknown;
        content_sha256: string;
      }>
    >`
      SELECT id, company_id, content, content_sha256
        FROM evidence_records
       WHERE application_id = ${applicationId}
         AND id = ${expectedId}
         AND source = ${playListingObservationPlanEvidenceSource}
       LIMIT 1
    `;
    const row = rows[0];
    const dynamicAge = Math.max(
      0,
      Math.floor(
        (this.now().getTime() - Date.parse(baseline.plan.windowEnd)) / dayMs,
      ),
    );
    if (!row) {
      if (baseline.notReadyReasons.length > 0)
        return notReady(...baseline.notReadyReasons);
      return PlayListingObservationPlanReadSchema.parse({
        ...baseline,
        evidenceId: null,
        sourceAgeDays: dynamicAge,
        notReadyReasons: ["draft_not_yet_prepared"],
      });
    }
    const parsed = PlayListingObservationPlanSchema.safeParse(row.content);
    if (
      !parsed.success ||
      parsed.data.applicationId !== applicationId ||
      parsed.data.companyId !== row.company_id ||
      canonicalSha256(parsed.data) !== row.content_sha256 ||
      canonicalSha256(parsed.data) !== canonicalSha256(baseline.plan)
    )
      return notReady("invalid_value");
    const notReadyReasons = [...baseline.notReadyReasons];
    if (
      this.now().getTime() - Date.parse(parsed.data.windowEnd) >
        maxSourceAgeMs &&
      !notReadyReasons.includes("source_stale")
    )
      notReadyReasons.push("source_stale");
    return PlayListingObservationPlanReadSchema.parse({
      plan: parsed.data,
      evidenceId: row.id,
      sourceAgeDays: dynamicAge,
      notReadyReasons,
      ...(notReadyReasons.length === 0
        ? await new PostgresPlayListingProspectiveStore(
            this.sql,
            this.now,
          ).read(
            row.id,
            parsed.data,
            this.historyForRows(source, parsed.data),
            ApplicationConfigurationSchema.parse(source.app.configuration)
              .verifiedProductClaims ?? [],
          )
        : {}),
    });
  }

  /** Revalidates canonical source rows for closed historical days without applying current-source freshness. */
  async readHistoricalDaily(
    applicationId: string,
    observationIds?: readonly string[],
  ) {
    const source = await this.loadSource(applicationId);
    if (!("rows" in source))
      return { days: [], notReadyReasons: source.notReadyReasons };
    const selectedIds = observationIds ? new Set(observationIds) : null;
    const byDay = new Map<string, SourceRow[]>();
    for (const row of source.rows.filter(
      (item) => !selectedIds || selectedIds.has(item.observation_id),
    )) {
      const day = pacificDay(row.window_start);
      byDay.set(day, [...(byDay.get(day) ?? []), row]);
    }
    const days = [...byDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([reportingDay, rows]) => {
        const result = this.baselineForRows({ ...source, rows }, false);
        return {
          reportingDay,
          plan: result.plan,
          notReadyReasons: result.notReadyReasons,
        };
      });
    return {
      days,
      notReadyReasons: [] as PlayListingObservationPlanRead["notReadyReasons"],
    };
  }

  private historyForRows(
    source: BaselineSource,
    latest: PlayListingObservationPlan,
  ) {
    const artifacts = new Map(
      latest.metrics.map((metric) => [metric.metric, metric.artifactId]),
    );
    const cutoff = Temporal.PlainDate.from(latest.reportingDay)
      .subtract({ days: 27 })
      .toString();
    const days = new Map<string, SourceRow[]>();
    for (const row of source.rows) {
      const day = pacificDay(row.window_start);
      if (
        day < cutoff ||
        day > latest.reportingDay ||
        artifacts.get(row.metric as PlayListingMetric) !== row.artifact_id
      )
        continue;
      const rows = days.get(day) ?? [];
      rows.push(row);
      days.set(day, rows);
    }
    return [...days.values()]
      .map((rows) => this.baselineForRows({ ...source, rows }, false))
      .flatMap((read) =>
        read.plan && read.notReadyReasons.length === 0 ? [read.plan] : [],
      );
  }

  private async loadSource(
    applicationId: string,
  ): Promise<BaselineSource | PlayListingObservationPlanRead> {
    const appRows = await this.sql<
      Array<{
        id: string;
        company_id: string;
        status: string;
        configuration: unknown;
      }>
    >`
      SELECT app.id::text, app.company_id::text, app.status, config.configuration
        FROM applications app
        JOIN application_configurations config ON config.application_id = app.id
       WHERE app.id = ${applicationId}
       LIMIT 1
    `;
    const app = appRows[0];
    if (!app) return notReady("no_csv_observations");
    if (app.status !== "active") return notReady("application_not_active");
    const configuration = ApplicationConfigurationSchema.parse(
      app.configuration,
    );
    const packageName = configuration.stores.googlePlayPackage;
    if (!packageName) return notReady("package_not_configured");

    const rows = await this.sql<SourceRow[]>`
      SELECT app.company_id::text AS company_id,
             observation.application_id::text AS application_id,
             series.metric, series.unit, series.dimensions,
             observation.id::text AS observation_id,
             observation.raw_artifact_id::text AS artifact_id,
             observation.value::text AS value,
             observation.window_start, observation.window_end,
             observation.normalized_at, artifact.collected_at AS artifact_collected_at,
             observation.normalization_revision,
             import_audit.id::text AS import_audit_id,
             import_audit.request_id AS import_request_id,
             import_audit.metadata->>'packageName' AS attested_package_name,
             import_audit.metadata->>'scopeAttestation' AS scope_attestation
        FROM metric_observations observation
        JOIN metric_series series
          ON series.application_id = observation.application_id
         AND series.id = observation.series_id
        JOIN raw_artifacts artifact
          ON artifact.application_id = observation.application_id
         AND artifact.id = observation.raw_artifact_id
        JOIN applications app ON app.id = observation.application_id
        LEFT JOIN audit_events import_audit
          ON import_audit.event_type = 'measurement.play_listing_csv.imported'
         AND import_audit.application_id = app.id
         AND import_audit.company_id = app.company_id
         AND import_audit.metadata->>'artifactId' = artifact.id::text
         AND import_audit.metadata->>'csvSha256' = artifact.content_sha256
       WHERE observation.application_id = ${applicationId}
         AND app.company_id = ${app.company_id}
         AND series.company_id = app.company_id
         AND artifact.company_id = app.company_id
         AND series.provider = ${playListingCsvProvider}
         AND series.stream = ${playListingCsvStream}
         AND artifact.provider = ${playListingCsvProvider}
         AND artifact.stream = ${playListingCsvStream}
         AND observation.normalization_revision = ${playListingCsvRevision}
         AND series.metric = ANY(${metricNames}::text[])
       ORDER BY observation.window_end DESC, observation.normalized_at DESC, observation.id DESC
    `;
    return { app, packageName, rows };
  }

  private baselineForRows(
    source: BaselineSource,
    checkFreshness = true,
  ): PlayListingObservationPlanRead {
    const { app, packageName, rows } = source;
    if (rows.length === 0) return notReady("no_csv_observations");

    const newestWindowEnd = rows[0]?.window_end;
    if (!newestWindowEnd) return notReady("no_csv_observations");
    const firstRow = rows[0];
    if (!firstRow) return notReady("no_csv_observations");
    const day = pacificDay(firstRow.window_start);
    const dayRows = rows.filter((row) => pacificDay(row.window_start) === day);
    const reasons: PlayListingObservationPlanRead["notReadyReasons"] = [];
    if (Date.parse(newestWindowEnd.toISOString()) > this.now().getTime())
      reasons.push("source_day_not_closed");
    if (firstRow.artifact_collected_at.getTime() < newestWindowEnd.getTime())
      reasons.push("source_day_not_closed");
    if (
      checkFreshness &&
      this.now().getTime() - newestWindowEnd.getTime() > maxSourceAgeMs
    )
      reasons.push("source_stale");

    const selected: SourceRow[] = [];
    for (const metric of metricNames) {
      const candidates = dayRows.filter((row) => row.metric === metric);
      if (candidates.length === 0) {
        reasons.push("missing_metric");
        continue;
      }
      const attested = candidates.filter(
        (row) =>
          row.import_audit_id !== null &&
          row.import_request_id !== null &&
          row.scope_attestation === "operator_declared_unfiltered_application",
      );
      if (attested.length === 0) {
        reasons.push("source_attestation_required");
        continue;
      }
      const packageMatched = attested.filter(
        (row) => row.attested_package_name === packageName,
      );
      if (packageMatched.length === 0) {
        reasons.push("source_package_reconfirmation_required");
        continue;
      }
      const distinctSeries = new Set(
        packageMatched.map((row) =>
          JSON.stringify([
            row.unit,
            row.dimensions,
            row.window_start.toISOString(),
            row.window_end.toISOString(),
          ]),
        ),
      );
      if (distinctSeries.size > 1) reasons.push("ambiguous_series");
      const candidate = packageMatched[0];
      if (candidate) selected.push(candidate);
    }
    if (selected.length !== 3) return notReady(...reasons);
    const first = selected[0];
    if (!first) return notReady("missing_metric");
    if (
      selected.some(
        (row) => row.artifact_collected_at.getTime() < row.window_end.getTime(),
      )
    )
      reasons.push("source_day_not_closed");
    const expectedStart = Temporal.PlainDate.from(day)
      .toZonedDateTime(playListingReportingTimezone)
      .toInstant().epochMilliseconds;
    const expectedEnd = Temporal.PlainDate.from(day)
      .add({ days: 1 })
      .toZonedDateTime(playListingReportingTimezone)
      .toInstant().epochMilliseconds;
    if (
      first.window_start.getTime() !== expectedStart ||
      first.window_end.getTime() !== expectedEnd ||
      selected.some(
        (row) =>
          row.application_id !== app.id ||
          row.company_id !== app.company_id ||
          row.window_start.toISOString() !== first.window_start.toISOString() ||
          row.window_end.toISOString() !== first.window_end.toISOString() ||
          !sameOverallDimensions(row.dimensions) ||
          !sameOverallDimensions(first.dimensions) ||
          row.normalization_revision !== playListingCsvRevision,
      )
    )
      reasons.push("mismatched_window_or_population");

    const candidate = PlayListingObservationPlanSchema.safeParse(
      this.buildPlan(app, packageName, selected, day, first),
    );
    if (!candidate.success) reasons.push("invalid_value");
    if (reasons.length > 0) {
      if (
        reasons.some(
          (reason) =>
            reason !== "source_stale" && reason !== "source_day_not_closed",
        )
      )
        return notReady(...reasons);
      if (!candidate.success) return notReady(...reasons);
      return PlayListingObservationPlanReadSchema.parse({
        plan: candidate.data,
        evidenceId: null,
        sourceAgeDays: Math.max(
          0,
          Math.floor(
            (this.now().getTime() - newestWindowEnd.getTime()) / dayMs,
          ),
        ),
        notReadyReasons: [...new Set(reasons)],
      });
    }
    if (!candidate.success) return notReady("invalid_value");
    return PlayListingObservationPlanReadSchema.parse({
      plan: candidate.data,
      evidenceId: null,
      sourceAgeDays: Math.max(
        0,
        Math.floor((this.now().getTime() - newestWindowEnd.getTime()) / dayMs),
      ),
      notReadyReasons: [],
    });
  }

  private buildPlan(
    app: { id: string; company_id: string },
    packageName: string,
    selected: SourceRow[],
    day: string,
    first: SourceRow,
  ) {
    const sourceImportedAt = new Date(
      Math.max(...selected.map((row) => row.artifact_collected_at.getTime())),
    ).toISOString();
    return {
      revision: playListingObservationPlanRevision,
      status: "draft",
      applicationId: app.id,
      companyId: app.company_id,
      packageName,
      primaryMetric: "store_listing_install_click_through_rate",
      reportingDay: day,
      windowStart: first.window_start.toISOString(),
      windowEnd: first.window_end.toISOString(),
      sourceImportedAt,
      timezone: playListingReportingTimezone,
      sourceProfile: playListingCsvRevision,
      scopeAttestation: "operator_declared_unfiltered_application",
      metrics: selected.map((row) => ({
        metric: row.metric,
        observationId: row.observation_id,
        artifactId: row.artifact_id,
        value: row.value,
        unit: row.unit,
      })),
      limitations,
      futureExperiment: {
        approvalRequired: true,
        target: null,
        minimumSample: null,
        durationDays: null,
      },
    };
  }
}
