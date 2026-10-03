import { createHash } from "node:crypto";
import {
  AdportClient,
  AdportError,
  inertText,
  type AdportAccount,
  type AdportCampaignDay,
  type AdportDayReport,
} from "@lantern/adapters";
import {
  adportAdapterRevision,
  adportProvider,
  paidMediaCollectionCapability,
  paidMediaReadScope,
  PaidMediaCollectionInputSchema,
  PROVIDER_ATTRIBUTION_CAVEAT,
  type PaidMediaCollectionInput,
  type PaidMediaUpstreamProvider,
} from "@lantern/contracts";
import {
  parseCompanyDefinition,
  type CollectionCursor,
  type IntegrationConnection,
  type JsonValue,
  type MetricObservation,
  type MetricSeries,
  type RawArtifact,
  type Run,
} from "@lantern/company-model";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  canonicalJson,
  canonicalSha256,
  metricSeriesDefinitionSha256,
  PostgresIntegrationConnectionStore,
  PostgresPaidMediaReconciliationStore,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type PaidMediaBinding,
  type PaidMediaFinding,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

// ponytail: fixed install locations; LANTERN_ADPORT_EXECUTABLE selects one.
export const ADPORT_ALLOWED_EXECUTABLES = [
  "/opt/lantern/adport/node_modules/.bin/adport",
  "/usr/local/bin/adport",
  "/usr/bin/adport",
] as const;

/** Shared server/worker credential and pinned-CLI boundary for paid media. */
export function createPaidMediaAdportClient(input: {
  connection: Pick<IntegrationConnection, "secretRef">;
  provider: PaidMediaUpstreamProvider;
  environment: NodeJS.ProcessEnv;
  timeoutMs?: number;
  logger: LanternLogger;
}): AdportClient {
  if (!input.connection.secretRef)
    throw new AdportError(
      "Paid-media connection has no credential secret reference",
      "configuration",
    );
  let credentialsJson: string;
  try {
    credentialsJson = resolveSecret(input.environment, {
      name: input.connection.secretRef,
    }).reveal();
  } catch (error) {
    if (error instanceof SecretResolutionError)
      throw new AdportError(
        "Paid-media credential secret cannot be resolved",
        "configuration",
        { cause: error },
      );
    throw error;
  }
  const timeoutMs =
    input.timeoutMs ??
    Number(input.environment.LANTERN_ADPORT_TIMEOUT_MS ?? 30_000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 120_000)
    throw new AdportError(
      "Paid-media adport timeout is invalid",
      "configuration",
    );
  return new AdportClient({
    executable: input.environment.LANTERN_ADPORT_EXECUTABLE ?? "",
    allowedExecutables: ADPORT_ALLOWED_EXECUTABLES,
    provider: input.provider,
    credentialsJson,
    timeoutMs,
    logger: input.logger,
  });
}
const MAX_BACKFILL_DAYS = 14;
const normalizationRevision = `${adportAdapterRevision}:paid-media-normalizer.1`;

export type PaidMediaReportClient = {
  listAccounts(): Promise<readonly AdportAccount[]>;
  reportDay(request: {
    accountId: string;
    date: string;
    rowLimit: number;
  }): Promise<AdportDayReport>;
};

export type PaidMediaReconciliationStore = Pick<
  PostgresPaidMediaReconciliationStore,
  | "getBinding"
  | "getCursor"
  | "recordCollectionSuccess"
  | "recordCollectionFailure"
  | "findRevision"
  | "ingestRevision"
  | "latestRevisions"
  | "recordFinding"
>;

/** A reconciliation check failed closed; the cursor must not advance. */
class ReconciliationStop extends Error {
  override readonly name = "ReconciliationStop";
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type Context = {
  run: Run;
  input: PaidMediaCollectionInput;
  binding: PaidMediaBinding;
  stream: string;
  attemptedAt: Date;
};

export function createPaidMediaReconciliationHandler(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  store: PaidMediaReconciliationStore;
  clientFor: (
    connection: IntegrationConnection,
    binding: PaidMediaBinding,
  ) => PaidMediaReportClient;
  logger?: LanternLogger;
  now?: () => Date;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  const { store } = dependencies;
  return async ({ run, progress }) => {
    const input = PaidMediaCollectionInputSchema.parse(run.input);
    const binding = await store.getBinding(run.applicationId, input.bindingId);
    if (!binding)
      throw new NonRetryableAgentError("Paid-media binding was not found");
    assertBindingMatches(binding, input);
    const connection = await dependencies.connections.get(
      run.applicationId,
      binding.connectionId,
    );
    assertUsableConnection(connection, run.applicationId, binding);
    const context: Context = {
      run,
      input,
      binding,
      stream: `paid_media.${binding.id}`,
      attemptedAt: now(),
    };
    let cursor = await store.getCursor(
      run.applicationId,
      adportProvider,
      context.stream,
    );
    const today = zonedDate(context.attemptedAt, binding.reportingTimezone);
    const closedDays = closedDaysToCollect(today, cursor, input.lookbackDays);
    const findings: PaidMediaFinding[] = [];
    const finding = (
      kind: PaidMediaFinding["kind"],
      severity: PaidMediaFinding["severity"],
      dedupeKey: string,
      details: Record<string, unknown>,
    ) => {
      findings.push({
        applicationId: run.applicationId,
        companyId: run.companyId,
        bindingId: binding.id,
        kind,
        severity,
        dedupeKey,
        details,
        observedAt: context.attemptedAt.toISOString(),
        runId: run.id,
      });
    };
    const flushFindings = async () => {
      for (const item of findings.splice(0)) await store.recordFinding(item);
    };
    await progress({
      stage: "provider_collection_started",
      provider: adportProvider,
      bindingId: binding.id,
      stream: context.stream,
      closedDays,
      partialDay: input.includePartialDay ? today : null,
    });
    const ingested: string[] = [];
    const replayed: string[] = [];
    const noDataDays: string[] = [];
    try {
      const client = dependencies.clientFor(connection, binding);
      const account = (await client.listAccounts()).find(
        (item) => item.id === binding.providerAccountId,
      );
      if (!account) {
        finding("account_identity_mismatch", "critical", "account", {
          expectedAccountId: binding.providerAccountId,
        });
        throw new ReconciliationStop(
          "paid_media.account_identity_mismatch",
          "Bound provider account is not visible to the connection",
        );
      }
      if (account.currency !== null && account.currency !== binding.currency) {
        finding(
          "unexpected_currency",
          "critical",
          `account:${account.currency}`,
          {
            expected: binding.currency,
            observed: inertText(account.currency, 16),
          },
        );
        throw new ReconciliationStop(
          "paid_media.unexpected_currency",
          "Provider account currency differs from the binding",
        );
      }
      const days = closedDays.map((date) => ({ date, partial: false }));
      if (input.includePartialDay) days.push({ date: today, partial: true });
      for (const day of days) {
        const report = await client.reportDay({
          accountId: binding.providerAccountId,
          date: day.date,
          rowLimit: input.rowLimit,
        });
        const unbound = checkReport(
          report,
          binding,
          account,
          day.date,
          finding,
        );
        const outcome = await recordDay(
          store,
          context,
          cursor,
          day,
          report,
          unbound,
        );
        if (outcome.cursor) cursor = outcome.cursor;
        (outcome.replayed ? replayed : ingested).push(day.date);
        if (report.rows.length === 0) noDataDays.push(day.date);
      }
    } catch (error) {
      await flushFindings();
      await store.recordCollectionFailure(failedCursor(context, cursor, error));
      dependencies.logger?.warn(
        {
          eventType: "paid_media.collection_failed",
          applicationId: run.applicationId,
          bindingId: binding.id,
          errorCode:
            error instanceof ReconciliationStop
              ? error.code
              : error instanceof AdportError
                ? error.kind
                : "paid_media.collection_failed",
        },
        "Paid-media reconciliation collection failed",
      );
      if (error instanceof ReconciliationStop)
        throw new NonRetryableAgentError(error.message, { cause: error });
      if (error instanceof AdportError && !error.retryable)
        throw new NonRetryableAgentError(error.message, { cause: error });
      throw error;
    }
    const latestClosed = closedDays.at(-1);
    const collectedThrough = latestClosed ?? addDays(today, -1);
    const backfillPending = collectedThrough < addDays(today, -1);
    if (backfillPending)
      // Month-to-date spend is understated until catch-up completes.
      finding("incomplete_reporting", "warning", "backfill_pending", {
        collectedThrough,
        pendingThrough: addDays(today, -1),
        reason: "Backfill gap exceeds one run; remaining days follow.",
      });
    if (!backfillPending && latestClosed && noDataDays.includes(latestClosed))
      finding("stale_reporting", "warning", latestClosed, {
        reportDate: latestClosed,
        reason:
          "The latest closed day returned no data; provider lag suspected.",
      });
    const monthToDate = await monthToDateSpend(store, context, today);
    const ceiling = binding.monthlySpendCeilingMicros;
    const warningAt =
      (BigInt(ceiling) * BigInt(binding.ceilingWarningPercent)) / 100n;
    const month = today.slice(0, 7);
    const ceilingDetails = {
      month,
      currency: binding.currency,
      spendMicros: monthToDate.spendMicros.toString(),
      ceilingMicros: String(ceiling),
      warningPercent: binding.ceilingWarningPercent,
      daysWithoutData: monthToDate.noDataDays,
      includesPartialDay: monthToDate.includesPartialDay,
      readOnly: true,
    };
    if (monthToDate.spendMicros >= BigInt(ceiling))
      finding("spend_ceiling_exceeded", "critical", month, ceilingDetails);
    else if (monthToDate.spendMicros >= warningAt)
      finding("spend_ceiling_approaching", "warning", month, ceilingDetails);
    await flushFindings();
    cursor = await store.recordCollectionSuccess(
      successCursor(context, cursor, collectedThrough),
    );
    const result = {
      provider: adportProvider,
      bindingId: binding.id,
      accountIdentity: binding.accountIdentity,
      stream: context.stream,
      ingestedDays: ingested,
      replayedDays: replayed,
      noDataDays,
      cursorVersion: cursor.version,
      monthToDateSpendMicros: monthToDate.spendMicros.toString(),
      currency: binding.currency,
      attributionCaveat: PROVIDER_ATTRIBUTION_CAVEAT,
    };
    await progress({ stage: "reconciliation_recorded", ...result });
    return result;
  };
}

export function registerPaidMediaReconciliationCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
  logger: LanternLogger,
): void {
  runtime.register(
    paidMediaCollectionCapability,
    createPaidMediaReconciliationHandler({
      connections: new PostgresIntegrationConnectionStore(database.sql),
      store: new PostgresPaidMediaReconciliationStore(database.sql),
      logger,
      clientFor: (connection, binding) =>
        createPaidMediaAdportClient({
          connection,
          provider: binding.upstreamProvider,
          environment,
          timeoutMs,
          logger: logger.child({ component: "adport" }),
        }),
    }),
  );
}

function assertBindingMatches(
  binding: PaidMediaBinding,
  input: PaidMediaCollectionInput,
): void {
  if (!binding.enabled)
    throw new NonRetryableAgentError("Paid-media binding is disabled");
  if (binding.accountIdentity !== input.expectedAccountIdentity)
    throw new NonRetryableAgentError(
      "Paid-media binding account identity differs from the expected identity",
    );
  if (binding.currency !== input.expectedCurrency)
    throw new NonRetryableAgentError(
      "Paid-media binding currency differs from the expected currency",
    );
  if (binding.reportingTimezone !== input.expectedReportingTimezone)
    throw new NonRetryableAgentError(
      "Paid-media binding timezone differs from the expected timezone",
    );
}

function assertUsableConnection(
  connection: IntegrationConnection | null,
  applicationId: string,
  binding: PaidMediaBinding,
): asserts connection is IntegrationConnection {
  if (!connection)
    throw new NonRetryableAgentError("Paid-media connection was not found");
  if (
    connection.scope !== "application" ||
    connection.applicationId !== applicationId
  )
    throw new NonRetryableAgentError(
      "Paid-media connections must belong to the selected application",
    );
  if (connection.provider !== adportProvider)
    throw new NonRetryableAgentError("Connection is not an adport provider");
  if (!connection.enabled)
    throw new NonRetryableAgentError("Paid-media connection is disabled");
  if (!connection.capabilities.includes(paidMediaCollectionCapability))
    throw new NonRetryableAgentError(
      "Paid-media connection does not grant reconciliation collection",
    );
  if (!connection.grantedScopes.includes(paidMediaReadScope))
    throw new NonRetryableAgentError(
      "Paid-media connection does not grant the paid-media read scope",
    );
  if (connection.accountIdentity !== binding.accountIdentity)
    throw new NonRetryableAgentError(
      "Paid-media connection account identity differs from the binding",
    );
}

/**
 * Fail-closed checks on one day's report. Returns unbound campaign IDs, which
 * stay raw evidence and findings but never become trusted measurements.
 */
function checkReport(
  report: AdportDayReport,
  binding: PaidMediaBinding,
  account: AdportAccount,
  date: string,
  finding: (
    kind: PaidMediaFinding["kind"],
    severity: PaidMediaFinding["severity"],
    dedupeKey: string,
    details: Record<string, unknown>,
  ) => void,
): string[] {
  if (report.truncated || report.errors.length > 0) {
    finding("incomplete_reporting", "warning", date, {
      reportDate: date,
      truncated: report.truncated,
      errors: report.errors.slice(0, 5),
    });
    throw new ReconciliationStop(
      "paid_media.incomplete_reporting",
      `Paid-media report for ${date} is truncated or incomplete`,
    );
  }
  const unbound = new Set<string>();
  for (const row of report.rows) {
    if (row.accountId !== binding.providerAccountId) {
      finding("account_identity_mismatch", "critical", "report-row", {
        reportDate: date,
        expectedAccountId: binding.providerAccountId,
        observedAccountId: inertText(row.accountId, 64),
      });
      throw new ReconciliationStop(
        "paid_media.account_identity_mismatch",
        "Paid-media report contains rows for another account",
      );
    }
    const currency = row.currency ?? account.currency;
    if (currency !== binding.currency) {
      finding(
        "unexpected_currency",
        "critical",
        `row:${currency ?? "unknown"}`,
        {
          reportDate: date,
          expected: binding.currency,
          observed: currency === null ? null : inertText(currency, 16),
        },
      );
      throw new ReconciliationStop(
        "paid_media.unexpected_currency",
        "Paid-media report currency differs from the binding",
      );
    }
    if (!binding.allowedCampaignIds.includes(row.campaignId)) {
      unbound.add(row.campaignId);
      finding("unbound_campaign", "warning", inertText(row.campaignId, 128), {
        reportDate: date,
        campaignId: inertText(row.campaignId, 128),
        // Descriptive, untrusted provider text; never used for authority.
        campaignName: row.campaignName,
        spendMicros: row.spendMicros,
      });
    }
  }
  return [...unbound].sort();
}

async function recordDay(
  store: PaidMediaReconciliationStore,
  context: Context,
  previous: CollectionCursor | null,
  day: { date: string; partial: boolean },
  report: AdportDayReport,
  unboundCampaignIds: readonly string[],
): Promise<{ replayed: boolean; cursor: CollectionCursor | null }> {
  const { run, binding, attemptedAt } = context;
  const reportState = day.partial ? "partial" : "closed";
  const rows = [...report.rows].sort((left, right) =>
    left.campaignId.localeCompare(right.campaignId),
  );
  const content = canonicalJson({
    schemaVersion: "1.0.0",
    adapterRevision: adportAdapterRevision,
    upstreamProvider: binding.upstreamProvider,
    accountId: binding.providerAccountId,
    reportDate: day.date,
    reportState,
    reportingTimezone: binding.reportingTimezone,
    response: {
      ...report.raw,
      rows: [...report.raw.rows].sort((left, right) =>
        left.entity.id.localeCompare(right.entity.id),
      ),
    },
  });
  const contentSha256 = createHash("sha256")
    .update(content, "utf8")
    .digest("hex");
  if (
    await store.findRevision(
      run.applicationId,
      binding.id,
      day.date,
      reportState,
      contentSha256,
    )
  )
    return { replayed: true, cursor: null };
  const createdAt = attemptedAt.toISOString();
  const artifactId = deterministicUuid(
    `${run.applicationId}:${binding.id}:${day.date}:${reportState}:${contentSha256}`,
  );
  const provenance = [
    {
      kind: "tool" as const,
      source: adportProvider,
      observedAt: createdAt,
      contentSha256,
      revision: adportAdapterRevision,
    },
  ];
  const common = {
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt,
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId ?? run.id,
    provenance,
  };
  const artifact = parseCompanyDefinition<RawArtifact>("RawArtifact", {
    ...common,
    id: artifactId,
    type: "raw_artifact",
    createdBy: { kind: "service", id: "paid-media-collector" },
    provider: adportProvider,
    stream: context.stream,
    sourceId: `${binding.accountIdentity}:${day.date}:${reportState}`,
    mediaType: "application/json",
    encoding: "utf8",
    content,
    contentSha256,
    byteSize: Buffer.byteLength(content, "utf8"),
    collectedAt: createdAt,
    sourceUpdatedAt: null,
    sensitivity: "internal",
  });
  const windowStart = zonedDayStart(day.date, binding.reportingTimezone);
  const windowEnd = day.partial
    ? attemptedAt
    : zonedDayStart(addDays(day.date, 1), binding.reportingTimezone);
  const freshUntil = new Date(
    attemptedAt.getTime() + context.input.freshnessHours * 3_600_000,
  ).toISOString();
  const series: MetricSeries[] = [];
  const observations: MetricObservation[] = [];
  let spendMicros: bigint | null = null;
  for (const row of rows) {
    if (row.spendMicros !== null)
      spendMicros = (spendMicros ?? 0n) + BigInt(row.spendMicros);
    if (unboundCampaignIds.includes(row.campaignId)) continue;
    for (const metric of metricsFor(row, binding)) {
      const definition = {
        provider: adportProvider,
        stream: context.stream,
        metric: metric.name,
        unit: metric.unit,
        dimensions: metric.dimensions,
      };
      const definitionSha256 = metricSeriesDefinitionSha256(definition);
      const item = parseCompanyDefinition<MetricSeries>("MetricSeries", {
        ...common,
        id: deterministicUuid(
          `${run.applicationId}:${adportProvider}:series:${definitionSha256}`,
        ),
        type: "metric_series",
        createdBy: { kind: "service", id: "paid-media-normalizer" },
        ...definition,
        definitionSha256,
      });
      series.push(item);
      observations.push(
        parseCompanyDefinition<MetricObservation>("MetricObservation", {
          ...common,
          id: deterministicUuid(`${artifactId}:${item.id}`),
          type: "metric_observation",
          createdBy: { kind: "service", id: "paid-media-normalizer" },
          seriesId: item.id,
          windowStart: windowStart.toISOString(),
          windowEnd: windowEnd.toISOString(),
          value: metric.value,
          // Provider attribution is a platform claim: no identity coverage
          // is invented and it carries no Lantern attribution confidence.
          identityCoverage: 0,
          attributionConfidence: 0,
          rawArtifactId: artifactId,
          normalizationRevision,
          normalizedAt: createdAt,
          freshUntil,
        }),
      );
    }
  }
  // Per-day progress never moves lastClosedDate, the watermark or
  // freshness; only a fully successful run advances the checkpoint.
  const cursorValue: JsonValue = {
    bindingId: binding.id,
    accountIdentity: binding.accountIdentity,
    reportingTimezone: binding.reportingTimezone,
    lastClosedDate: lastClosedDate(previous),
    lastReportDate: day.date,
    lastReportState: reportState,
  };
  const cursor = parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    ...common,
    id: previous?.id ?? cursorId(context),
    type: "collection_cursor",
    createdAt: previous?.createdAt ?? createdAt,
    createdBy: { kind: "service", id: "paid-media-collector" },
    provider: adportProvider,
    stream: context.stream,
    cursor: cursorValue,
    cursorSha256: canonicalSha256(cursorValue),
    watermarkAt: previous?.watermarkAt ?? null,
    lastAttemptAt: createdAt,
    lastSuccessAt: previous?.lastSuccessAt ?? createdAt,
    freshUntil: previous?.freshUntil ?? freshUntil,
    status: "healthy",
    errorCode: null,
    errorMessage: null,
    updatedAt: createdAt,
    version: (previous?.version ?? 0) + 1,
  });
  const stored = await store.ingestRevision(
    { artifact, series, observations, cursor },
    {
      id: deterministicUuid(`${artifactId}:revision`),
      applicationId: run.applicationId,
      companyId: run.companyId,
      bindingId: binding.id,
      reportDate: day.date,
      reportState,
      contentSha256,
      rawArtifactId: artifactId,
      currency: binding.currency,
      reportingTimezone: binding.reportingTimezone,
      rowCount: rows.length,
      noData: rows.length === 0,
      spendMicros: spendMicros === null ? null : spendMicros.toString(),
      unboundCampaignIds,
      attributionModel: binding.attributionModel,
      attributionWindow: binding.attributionWindow,
      attributionCaveat: PROVIDER_ATTRIBUTION_CAVEAT,
      adapterRevision: adportAdapterRevision,
      collectedAt: createdAt,
    },
  );
  return { replayed: false, cursor: stored.cursor };
}

function metricsFor(row: AdportCampaignDay, binding: PaidMediaBinding) {
  const base = {
    upstream_provider: binding.upstreamProvider,
    account_id: binding.providerAccountId,
    campaign_id: row.campaignId,
  };
  const attributed = {
    ...base,
    attribution_model: binding.attributionModel,
    attribution_window: binding.attributionWindow,
    attribution_source: "provider_reported",
  };
  const money = `micros:${binding.currency}`;
  return [
    { name: "spend", unit: money, value: row.spendMicros, dimensions: base },
    {
      name: "impressions",
      unit: "count",
      value: row.impressions,
      dimensions: base,
    },
    { name: "clicks", unit: "count", value: row.clicks, dimensions: base },
    {
      name: "provider_conversions",
      unit: "conversions",
      value: row.conversions,
      dimensions: attributed,
    },
    {
      name: "provider_conversion_value",
      unit: money,
      value: row.conversionValueMicros,
      dimensions: attributed,
    },
  ].filter(
    (metric): metric is typeof metric & { value: string } =>
      metric.value !== null,
  );
}

async function monthToDateSpend(
  store: PaidMediaReconciliationStore,
  context: Context,
  today: string,
) {
  const revisions = await store.latestRevisions(
    context.run.applicationId,
    context.binding.id,
    `${today.slice(0, 7)}-01`,
    today,
  );
  let spendMicros = 0n;
  for (const revision of revisions)
    if (revision.spendMicros !== null)
      spendMicros += BigInt(revision.spendMicros);
  return {
    spendMicros,
    noDataDays: revisions
      .filter((revision) => revision.noData)
      .map((r) => r.reportDate),
    includesPartialDay: revisions.some(
      (revision) => revision.reportState === "partial",
    ),
  };
}

function closedDaysToCollect(
  today: string,
  cursor: CollectionCursor | null,
  lookbackDays: number,
): string[] {
  // Re-read the lookback window for provider restatements, extended back to
  // the last reconciled day after failures. Long gaps catch up forward in
  // MAX_BACKFILL_DAYS chunks so no closed day is ever skipped.
  // ponytail: one chunk per run; a year-long gap needs ~26 runs.
  let first = addDays(today, -lookbackDays);
  const lastReconciled = lastClosedDate(cursor);
  if (lastReconciled !== null && lastReconciled < first)
    first = addDays(lastReconciled, 1);
  const end = addDays(first, MAX_BACKFILL_DAYS);
  const days: string[] = [];
  for (let day = first; day < today && day < end; day = addDays(day, 1))
    days.push(day);
  return days;
}

function lastClosedDate(cursor: CollectionCursor | null): string | null {
  const value = cursor?.cursor;
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return null;
  const date = (value as Readonly<Record<string, JsonValue>>).lastClosedDate;
  return typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? date
    : null;
}

function successCursor(
  context: Context,
  previous: CollectionCursor | null,
  collectedThrough: string,
): CollectionCursor {
  const { run, binding, attemptedAt } = context;
  const timestamp = attemptedAt.toISOString();
  const cursorValue: JsonValue = {
    bindingId: binding.id,
    accountIdentity: binding.accountIdentity,
    reportingTimezone: binding.reportingTimezone,
    lastClosedDate: collectedThrough,
  };
  return parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    id: previous?.id ?? cursorId(context),
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: previous?.createdAt ?? timestamp,
    createdBy: { kind: "service", id: "paid-media-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId ?? run.id,
    provenance: previous?.provenance ?? [],
    provider: adportProvider,
    stream: context.stream,
    cursor: cursorValue,
    cursorSha256: canonicalSha256(cursorValue),
    watermarkAt: zonedDayStart(
      addDays(collectedThrough, 1),
      binding.reportingTimezone,
    ).toISOString(),
    lastAttemptAt: timestamp,
    lastSuccessAt: timestamp,
    freshUntil: new Date(
      attemptedAt.getTime() + context.input.freshnessHours * 3_600_000,
    ).toISOString(),
    status: "healthy",
    errorCode: null,
    errorMessage: null,
    updatedAt: timestamp,
    version: (previous?.version ?? 0) + 1,
  });
}

function failedCursor(
  context: Context,
  previous: CollectionCursor | null,
  error: unknown,
): CollectionCursor {
  const { run, binding, attemptedAt } = context;
  const timestamp = attemptedAt.toISOString();
  const cursorValue: JsonValue = previous?.cursor ?? {
    bindingId: binding.id,
    accountIdentity: binding.accountIdentity,
    reportingTimezone: binding.reportingTimezone,
  };
  const code =
    error instanceof ReconciliationStop
      ? error.code
      : error instanceof AdportError
        ? `adport.${error.kind}`
        : "adport.unavailable";
  return parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    id: previous?.id ?? cursorId(context),
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: previous?.createdAt ?? timestamp,
    createdBy: { kind: "service", id: "paid-media-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId ?? run.id,
    provenance: previous?.provenance ?? [],
    provider: adportProvider,
    stream: context.stream,
    cursor: cursorValue,
    cursorSha256: canonicalSha256(cursorValue),
    watermarkAt: previous?.watermarkAt ?? null,
    lastAttemptAt: timestamp,
    lastSuccessAt: previous?.lastSuccessAt ?? null,
    freshUntil: previous?.freshUntil ?? null,
    status: "failed",
    errorCode: code,
    errorMessage:
      error instanceof Error
        ? error.message.slice(0, 2_000)
        : "Paid-media collection failed",
    updatedAt: timestamp,
    version: (previous?.version ?? 0) + 1,
  });
}

function cursorId(context: Context): string {
  return deterministicUuid(
    `${context.run.applicationId}:${adportProvider}:${context.stream}:cursor`,
  );
}

export function zonedDate(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

/**
 * UTC instant of local midnight. ponytail: two offset passes; zones whose
 * DST jump skips midnight itself resolve to the first valid instant after.
 */
export function zonedDayStart(date: string, timeZone: string): Date {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  const naive = Date.UTC(year, month - 1, day);
  let instant = naive;
  for (let pass = 0; pass < 2; pass += 1)
    instant = naive - offsetMs(new Date(instant), timeZone);
  return new Date(instant);
}

function offsetMs(instant: Date, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
      .formatToParts(instant)
      .map((part) => [part.type, Number(part.value)]),
  ) as Record<string, number>;
  const local = Date.UTC(
    parts.year ?? 0,
    (parts.month ?? 1) - 1,
    parts.day ?? 1,
    parts.hour ?? 0,
    parts.minute ?? 0,
    parts.second ?? 0,
  );
  return local - (instant.getTime() - instant.getUTCMilliseconds());
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}
