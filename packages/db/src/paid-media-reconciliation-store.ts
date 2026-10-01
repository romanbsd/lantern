import type { CollectionCursor } from "@lantern/company-model";
import type {
  PaidMediaFindingKind,
  PaidMediaFindingSeverity,
  PaidMediaUpstreamProvider,
} from "@lantern/contracts";
import type { Sql } from "postgres";
import { canonicalJson } from "./canonical-json.js";
import {
  PostgresMeasurementStore,
  type MeasurementIngestion,
  type MeasurementIngestionResult,
} from "./measurement-store.js";

export type PaidMediaBinding = {
  id: string;
  companyId: string;
  applicationId: string;
  connectionId: string;
  upstreamProvider: PaidMediaUpstreamProvider;
  providerAccountId: string;
  accountIdentity: string;
  currency: string;
  reportingTimezone: string;
  attributionModel: string;
  attributionWindow: string;
  allowedCampaignIds: readonly string[];
  monthlySpendCeilingMicros: number;
  ceilingWarningPercent: number;
  enabled: boolean;
  createdBy: string;
};

export type PaidMediaReportRevision = {
  id: string;
  applicationId: string;
  companyId: string;
  bindingId: string;
  reportDate: string;
  reportState: "closed" | "partial";
  contentSha256: string;
  rawArtifactId: string;
  currency: string;
  reportingTimezone: string;
  rowCount: number;
  noData: boolean;
  spendMicros: string | null;
  unboundCampaignIds: readonly string[];
  attributionModel: string;
  attributionWindow: string;
  attributionCaveat: string;
  adapterRevision: string;
  collectedAt: string;
};

export type PaidMediaFinding = {
  applicationId: string;
  companyId: string;
  bindingId: string;
  kind: PaidMediaFindingKind;
  severity: PaidMediaFindingSeverity;
  dedupeKey: string;
  details: Record<string, unknown>;
  observedAt: string;
  runId: string | null;
};

export type StoredPaidMediaFinding = Omit<
  PaidMediaFinding,
  "observedAt" | "runId"
> & {
  id: string;
  firstSeenAt: string;
  lastSeenAt: string;
  occurrenceCount: number;
  lastRunId: string | null;
};

export class PaidMediaBindingConflictError extends Error {
  override readonly name = "PaidMediaBindingConflictError";
}

const BINDING_COLUMNS = [
  "id",
  "company_id",
  "application_id",
  "connection_id",
  "upstream_provider",
  "provider_account_id",
  "account_identity",
  "currency",
  "reporting_timezone",
  "attribution_model",
  "attribution_window",
  "allowed_campaign_ids",
  "monthly_spend_ceiling_micros",
  "ceiling_warning_percent",
  "enabled",
  "created_by",
] as const;

type BindingRow = {
  id: string;
  company_id: string;
  application_id: string;
  connection_id: string;
  upstream_provider: PaidMediaBinding["upstreamProvider"];
  provider_account_id: string;
  account_identity: string;
  currency: string;
  reporting_timezone: string;
  attribution_model: string;
  attribution_window: string;
  allowed_campaign_ids: string[];
  monthly_spend_ceiling_micros: string;
  ceiling_warning_percent: number;
  enabled: boolean;
  created_by: string;
};

function mapBinding(row: BindingRow): PaidMediaBinding {
  return {
    id: row.id,
    companyId: row.company_id,
    applicationId: row.application_id,
    connectionId: row.connection_id,
    upstreamProvider: row.upstream_provider,
    providerAccountId: row.provider_account_id,
    accountIdentity: row.account_identity,
    currency: row.currency,
    reportingTimezone: row.reporting_timezone,
    attributionModel: row.attribution_model,
    attributionWindow: row.attribution_window,
    allowedCampaignIds: row.allowed_campaign_ids,
    monthlySpendCeilingMicros: Number(row.monthly_spend_ceiling_micros),
    ceilingWarningPercent: row.ceiling_warning_percent,
    enabled: row.enabled,
    createdBy: row.created_by,
  };
}

const REVISION_COLUMNS = [
  "id",
  "application_id",
  "company_id",
  "binding_id",
  "report_date",
  "report_state",
  "content_sha256",
  "raw_artifact_id",
  "currency",
  "reporting_timezone",
  "row_count",
  "no_data",
  "spend_micros",
  "unbound_campaign_ids",
  "attribution_model",
  "attribution_window",
  "attribution_caveat",
  "adapter_revision",
  "collected_at",
] as const;

// report_date is read back as text so it never shifts through a JS Date.
function revisionSelect(sql: Sql) {
  return sql`
    id, application_id, company_id, binding_id,
    report_date::text AS report_date, report_state, content_sha256,
    raw_artifact_id, currency, reporting_timezone, row_count, no_data,
    spend_micros::text AS spend_micros, unbound_campaign_ids,
    attribution_model, attribution_window, attribution_caveat,
    adapter_revision, collected_at
  `;
}

type RevisionRow = {
  id: string;
  application_id: string;
  company_id: string;
  binding_id: string;
  report_date: string;
  report_state: PaidMediaReportRevision["reportState"];
  content_sha256: string;
  raw_artifact_id: string;
  currency: string;
  reporting_timezone: string;
  row_count: number;
  no_data: boolean;
  spend_micros: string | null;
  unbound_campaign_ids: string[];
  attribution_model: string;
  attribution_window: string;
  attribution_caveat: string;
  adapter_revision: string;
  collected_at: Date;
};

function mapRevision(row: RevisionRow): PaidMediaReportRevision {
  return {
    id: row.id,
    applicationId: row.application_id,
    companyId: row.company_id,
    bindingId: row.binding_id,
    reportDate: row.report_date,
    reportState: row.report_state,
    contentSha256: row.content_sha256,
    rawArtifactId: row.raw_artifact_id,
    currency: row.currency,
    reportingTimezone: row.reporting_timezone,
    rowCount: row.row_count,
    noData: row.no_data,
    spendMicros: row.spend_micros,
    unboundCampaignIds: row.unbound_campaign_ids,
    attributionModel: row.attribution_model,
    attributionWindow: row.attribution_window,
    attributionCaveat: row.attribution_caveat,
    adapterRevision: row.adapter_revision,
    collectedAt: row.collected_at.toISOString(),
  };
}

type FindingRow = {
  id: string;
  application_id: string;
  company_id: string;
  binding_id: string;
  kind: PaidMediaFinding["kind"];
  severity: PaidMediaFinding["severity"];
  dedupe_key: string;
  details: Record<string, unknown>;
  first_seen_at: Date;
  last_seen_at: Date;
  occurrence_count: number;
  last_run_id: string | null;
};

function mapFinding(row: FindingRow): StoredPaidMediaFinding {
  return {
    id: row.id,
    applicationId: row.application_id,
    companyId: row.company_id,
    bindingId: row.binding_id,
    kind: row.kind,
    severity: row.severity,
    dedupeKey: row.dedupe_key,
    details: row.details,
    firstSeenAt: row.first_seen_at.toISOString(),
    lastSeenAt: row.last_seen_at.toISOString(),
    occurrenceCount: row.occurrence_count,
    lastRunId: row.last_run_id,
  };
}

// Everything but id/createdBy: the operator-visible definition of trust.
function bindingDefinition(
  binding: Omit<PaidMediaBinding, "id" | "createdBy">,
) {
  return canonicalJson({
    companyId: binding.companyId,
    applicationId: binding.applicationId,
    connectionId: binding.connectionId,
    upstreamProvider: binding.upstreamProvider,
    providerAccountId: binding.providerAccountId,
    accountIdentity: binding.accountIdentity,
    currency: binding.currency,
    reportingTimezone: binding.reportingTimezone,
    attributionModel: binding.attributionModel,
    attributionWindow: binding.attributionWindow,
    allowedCampaignIds: [...binding.allowedCampaignIds].sort(),
    monthlySpendCeilingMicros: binding.monthlySpendCeilingMicros,
    ceilingWarningPercent: binding.ceilingWarningPercent,
    enabled: binding.enabled,
  });
}

export class PostgresPaidMediaReconciliationStore {
  private readonly measurements: PostgresMeasurementStore;

  constructor(
    private readonly sql: Sql,
    measurements?: PostgresMeasurementStore,
  ) {
    this.measurements = measurements ?? new PostgresMeasurementStore(sql);
  }

  /** Idempotent: an identical definition replays, any difference conflicts. */
  async createBinding(
    input: Omit<PaidMediaBinding, "id">,
  ): Promise<{ binding: PaidMediaBinding; replayed: boolean }> {
    const inserted = await this.sql<BindingRow[]>`
      INSERT INTO paid_media_bindings (
        company_id, application_id, connection_id, upstream_provider,
        provider_account_id, account_identity, currency, reporting_timezone,
        attribution_model, attribution_window, allowed_campaign_ids,
        monthly_spend_ceiling_micros, ceiling_warning_percent, enabled,
        created_by
      ) VALUES (
        ${input.companyId}, ${input.applicationId}, ${input.connectionId},
        ${input.upstreamProvider}, ${input.providerAccountId},
        ${input.accountIdentity}, ${input.currency}, ${input.reportingTimezone},
        ${input.attributionModel}, ${input.attributionWindow},
        ${this.sql.json([...input.allowedCampaignIds])},
        ${input.monthlySpendCeilingMicros}, ${input.ceilingWarningPercent},
        ${input.enabled}, ${input.createdBy}
      )
      ON CONFLICT (application_id, upstream_provider, provider_account_id)
      DO NOTHING
      RETURNING ${this.sql(BINDING_COLUMNS)}
    `;
    if (inserted[0])
      return { binding: mapBinding(inserted[0]), replayed: false };
    const rows = await this.sql<BindingRow[]>`
      SELECT ${this.sql(BINDING_COLUMNS)} FROM paid_media_bindings
       WHERE application_id = ${input.applicationId}
         AND upstream_provider = ${input.upstreamProvider}
         AND provider_account_id = ${input.providerAccountId}
    `;
    const existing = rows[0] ? mapBinding(rows[0]) : null;
    if (!existing || bindingDefinition(input) !== bindingDefinition(existing))
      throw new PaidMediaBindingConflictError(
        "A different binding already exists for this provider account",
      );
    return { binding: existing, replayed: true };
  }

  async getBinding(
    applicationId: string,
    bindingId: string,
  ): Promise<PaidMediaBinding | null> {
    const rows = await this.sql<BindingRow[]>`
      SELECT ${this.sql(BINDING_COLUMNS)} FROM paid_media_bindings
       WHERE application_id = ${applicationId} AND id = ${bindingId}
    `;
    return rows[0] ? mapBinding(rows[0]) : null;
  }

  async listBindings(
    applicationId: string,
  ): Promise<readonly PaidMediaBinding[]> {
    const rows = await this.sql<BindingRow[]>`
      SELECT ${this.sql(BINDING_COLUMNS)} FROM paid_media_bindings
       WHERE application_id = ${applicationId}
       ORDER BY created_at, id
    `;
    return rows.map(mapBinding);
  }

  getCursor(applicationId: string, provider: string, stream: string) {
    return this.measurements.getCursor(applicationId, provider, stream);
  }

  recordCollectionSuccess(cursor: CollectionCursor) {
    return this.measurements.recordCollectionSuccess(cursor);
  }

  recordCollectionFailure(cursor: CollectionCursor) {
    return this.measurements.recordCollectionFailure(cursor);
  }

  async findRevision(
    applicationId: string,
    bindingId: string,
    reportDate: string,
    reportState: PaidMediaReportRevision["reportState"],
    contentSha256: string,
  ): Promise<PaidMediaReportRevision | null> {
    const rows = await this.sql<RevisionRow[]>`
      SELECT ${revisionSelect(this.sql)}
        FROM paid_media_report_revisions
       WHERE application_id = ${applicationId} AND binding_id = ${bindingId}
         AND report_date = ${reportDate} AND report_state = ${reportState}
         AND content_sha256 = ${contentSha256}
    `;
    return rows[0] ? mapRevision(rows[0]) : null;
  }

  /** Raw evidence, measurements, cursor, and revision commit atomically. */
  ingestRevision(
    ingestion: MeasurementIngestion,
    revision: PaidMediaReportRevision,
  ): Promise<MeasurementIngestionResult> {
    return this.measurements.ingest(ingestion, async (transaction) => {
      await transaction`
        INSERT INTO paid_media_report_revisions (${transaction(REVISION_COLUMNS)})
        VALUES (
          ${revision.id}, ${revision.applicationId}, ${revision.companyId},
          ${revision.bindingId}, ${revision.reportDate}, ${revision.reportState},
          ${revision.contentSha256}, ${revision.rawArtifactId},
          ${revision.currency}, ${revision.reportingTimezone},
          ${revision.rowCount}, ${revision.noData}, ${revision.spendMicros},
          ${transaction.json([...revision.unboundCampaignIds])},
          ${revision.attributionModel}, ${revision.attributionWindow},
          ${revision.attributionCaveat}, ${revision.adapterRevision},
          ${revision.collectedAt}
        )
      `;
    });
  }

  /**
   * Deterministic "latest valid revision" projection per report day: a
   * closed-day revision always supersedes partial-day snapshots, then the
   * most recently collected revision wins, with id as the final tiebreak.
   */
  async latestRevisions(
    applicationId: string,
    bindingId: string,
    from: string,
    to: string,
  ): Promise<readonly PaidMediaReportRevision[]> {
    const rows = await this.sql<RevisionRow[]>`
      SELECT DISTINCT ON (report_date)
             ${revisionSelect(this.sql)}
        FROM paid_media_report_revisions
       WHERE application_id = ${applicationId} AND binding_id = ${bindingId}
         AND report_date BETWEEN ${from} AND ${to}
       ORDER BY report_date, (report_state = 'closed') DESC,
                collected_at DESC, id DESC
    `;
    return rows.map(mapRevision);
  }

  /** One latest report per binding for the operator workspace, without fan-out. */
  async latestApplicationReports(
    applicationId: string,
  ): Promise<readonly PaidMediaReportRevision[]> {
    const rows = await this.sql<RevisionRow[]>`
      SELECT DISTINCT ON (binding_id) ${revisionSelect(this.sql)}
        FROM paid_media_report_revisions
       WHERE application_id = ${applicationId}
       ORDER BY binding_id, report_date DESC,
                (report_state = 'closed') DESC, collected_at DESC, id DESC
    `;
    return rows.map(mapRevision);
  }

  async revisionHistory(
    applicationId: string,
    bindingId: string,
    reportDate: string,
  ): Promise<readonly PaidMediaReportRevision[]> {
    const rows = await this.sql<RevisionRow[]>`
      SELECT ${revisionSelect(this.sql)}
        FROM paid_media_report_revisions
       WHERE application_id = ${applicationId} AND binding_id = ${bindingId}
         AND report_date = ${reportDate}
       ORDER BY collected_at, id
    `;
    return rows.map(mapRevision);
  }

  async recordFinding(
    finding: PaidMediaFinding,
  ): Promise<StoredPaidMediaFinding> {
    const rows = await this.sql<FindingRow[]>`
      INSERT INTO paid_media_reconciliation_findings (
        application_id, company_id, binding_id, kind, severity, dedupe_key,
        details, first_seen_at, last_seen_at, last_run_id
      ) VALUES (
        ${finding.applicationId}, ${finding.companyId}, ${finding.bindingId},
        ${finding.kind}, ${finding.severity}, ${finding.dedupeKey},
        ${this.sql.json(finding.details as never)}, ${finding.observedAt},
        ${finding.observedAt}, ${finding.runId}
      )
      ON CONFLICT (application_id, binding_id, kind, dedupe_key) DO UPDATE
         SET severity = EXCLUDED.severity, details = EXCLUDED.details,
             last_seen_at = GREATEST(paid_media_reconciliation_findings.last_seen_at, EXCLUDED.last_seen_at),
             occurrence_count = paid_media_reconciliation_findings.occurrence_count + 1,
             last_run_id = EXCLUDED.last_run_id
      RETURNING id, application_id, company_id, binding_id, kind, severity,
                dedupe_key, details, first_seen_at, last_seen_at,
                occurrence_count, last_run_id
    `;
    const row = rows[0];
    if (!row) throw new Error("Paid-media finding upsert returned no row");
    return mapFinding(row);
  }

  async listFindings(
    applicationId: string,
    bindingId: string | undefined,
    limit: number,
  ): Promise<readonly StoredPaidMediaFinding[]> {
    const rows = await this.sql<FindingRow[]>`
      SELECT id, application_id, company_id, binding_id, kind, severity,
             dedupe_key, details, first_seen_at, last_seen_at,
             occurrence_count, last_run_id
        FROM paid_media_reconciliation_findings
       WHERE application_id = ${applicationId}
         AND (${bindingId ?? null}::uuid IS NULL OR binding_id = ${bindingId ?? null})
       ORDER BY last_seen_at DESC, id
       LIMIT ${limit}
    `;
    return rows.map(mapFinding);
  }
}
