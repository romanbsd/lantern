"use client";
import { PlayListingMetricsImport } from "./PlayListingMetricsImport";
import { PlayListingObservationPlan } from "./PlayListingObservationPlan";
import { useState } from "react";
import type { SubmitEvent } from "react";
import { useRouter } from "next/navigation";
import type {
  ApplicationChartWindow,
  ApplicationMeasurement,
} from "@lantern/db";
import {
  ApplicationIdSchema,
  appleAppStoreConnectProvider,
  chatwootProvider,
  customerVoiceFeedProvider,
  ga4Provider,
  googlePlayCloudStorageProvider,
  googlePlayConsoleProvider,
  searchConsoleProvider,
  type ApplicationId,
  type CustomerVoiceCollectionInput,
  type Ga4CollectionInput,
  type IntegrationConnectionId,
  type SearchConsoleCollectionInput,
  type StoreReportCollectionInput,
} from "@lantern/contracts";
import {
  runOperatorCommand,
  type CommandStatus,
} from "../operator-ui/command-response";
import { useCollectionSubmission } from "../operator-ui/use-collection-submission";
import { Card } from "../operator-ui/card";
import { Chart } from "../operator-ui/chart";
import { EmptyState } from "../operator-ui/empty-state";
import { collectionStatusDisplay } from "../operator-ui/collection-status";
import { StatusPill } from "../operator-ui/status-pill";

type FormStatus = CommandStatus;

type CollectorConnection =
  ApplicationMeasurement["integrationConnections"][number];

const fieldClass =
  "w-full rounded-xl border border-lantern-line-strong bg-white px-3 py-2 text-sm focus:border-lantern-moss focus:outline-none disabled:opacity-60";
const primaryButtonClass =
  "rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink disabled:cursor-not-allowed disabled:opacity-60";
const secondaryButtonClass =
  "rounded-md border border-lantern-line-strong bg-white px-3.5 py-2 text-sm font-semibold hover:bg-lantern-moss/5 disabled:cursor-not-allowed disabled:opacity-60";

export function OperatorMeasurement({
  measurement,
  chartWindow,
}: {
  measurement: ApplicationMeasurement;
  chartWindow: ApplicationChartWindow;
}) {
  return (
    <main className="space-y-8">
      <PlayListingMetricsImport
        applicationId={ApplicationIdSchema.parse(measurement.id)}
        applicationName={measurement.name}
        latestReceipt={measurement.playListingCsvImport ?? null}
      />
      <PlayListingObservationPlan
        observation={measurement.playListingObservationPlan}
      />
      <CollectionsSection collections={measurement.collections} />
      <WindowSection chartWindow={chartWindow} />
      <ConnectionsSection measurement={measurement} />
    </main>
  );
}

function CollectionsSection({
  collections,
}: {
  collections: ApplicationMeasurement["collections"];
}) {
  return (
    <section className="space-y-4" aria-labelledby="cursors-heading">
      <h2 id="cursors-heading" className="text-xl font-semibold tracking-tight">
        Collection freshness
      </h2>
      {collections.length === 0 ? (
        <EmptyState>No collection cursors are available.</EmptyState>
      ) : (
        <ul className="space-y-3">
          {collections.map((collection) => (
            <li key={`${collection.provider}:${collection.stream}`}>
              <Card>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-medium">
                      {collection.provider} · {collection.stream}
                    </p>
                    <p className="mt-1 text-xs text-lantern-muted">
                      last attempt {formatIso(collection.lastAttemptAt)}
                      {collection.lastSuccessAt
                        ? ` · last success ${formatIso(collection.lastSuccessAt)}`
                        : " · last success never"}
                      {collection.freshUntil
                        ? ` · fresh until ${formatIso(collection.freshUntil)}`
                        : ""}
                    </p>
                  </div>
                  <StatusPill {...collectionStatusDisplay(collection.status)} />
                </div>
                {collection.errorMessage ? (
                  <p className="mt-3 text-sm text-lantern-ink/80">
                    {collection.errorMessage}
                  </p>
                ) : null}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function WindowSection({
  chartWindow,
}: {
  chartWindow: ApplicationChartWindow;
}) {
  const metricSeries = chartWindow.metrics.filter(
    (series) => series.points.length > 0,
  );
  const spendSeries =
    chartWindow.spend && chartWindow.spend.points.length > 0
      ? [chartWindow.spend]
      : [];

  return (
    <section className="space-y-4" aria-labelledby="window-heading">
      <h2 id="window-heading" className="text-xl font-semibold tracking-tight">
        Last 28 days
      </h2>
      {spendSeries.length > 0 ? (
        <Chart
          title="Did spend stay inside the ceiling?"
          caption="Settled spend · application timezone · gaps are missing observations"
          series={spendSeries}
        />
      ) : null}
      {metricSeries.length > 0 ? (
        <Chart
          title="What moved in the last 28 days?"
          caption="Canonical observations · 28 days"
          series={metricSeries}
        />
      ) : null}
      {spendSeries.length === 0 && metricSeries.length === 0 ? (
        <EmptyState>
          No measurement series are available for this window.
        </EmptyState>
      ) : null}
    </section>
  );
}

function ConnectionsSection({
  measurement,
}: {
  measurement: ApplicationMeasurement;
}) {
  return (
    <section
      className="space-y-4"
      aria-label={`Collectors for ${measurement.name}`}
    >
      <h2 className="text-xl font-semibold tracking-tight">Collectors</h2>
      {measurement.integrationConnections.length === 0 ? (
        <EmptyState>No collector connections are configured.</EmptyState>
      ) : (
        <ul className="space-y-4">
          {measurement.integrationConnections.map((connection) => (
            <li key={connection.id}>
              <CollectorConnectionCard
                applicationId={measurement.id}
                connection={connection}
                collections={measurement.collections.filter(
                  (collection) => collection.provider === connection.provider,
                )}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CollectorConnectionCard({
  applicationId,
  connection,
  collections,
}: {
  applicationId: string;
  connection: CollectorConnection;
  collections: ApplicationMeasurement["collections"];
}) {
  const router = useRouter();
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function command(
    connectionId: string,
    action: "check" | "enable" | "disable",
  ) {
    const ok = await runOperatorCommand(
      action === "check"
        ? {
            type: "integration_connection.check",
            applicationId: asApplicationId(applicationId),
            input: { connectionId: asIntegrationConnectionId(connectionId) },
          }
        : {
            type: "integration_connection.enabled",
            applicationId: asApplicationId(applicationId),
            connectionId: asIntegrationConnectionId(connectionId),
            input: { enabled: action === "enable" },
          },
      setStatus,
    );
    if (ok) router.refresh();
  }

  return (
    <Card>
      <article className="space-y-4">
        <header className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
          <div>
            <h3 className="font-semibold">{connection.provider} connection</h3>
            <p className="mt-1 text-xs text-lantern-muted">
              Configured name (metadata): {connection.displayName}
            </p>
            <p className="mt-1 text-sm text-lantern-muted">
              {connection.provider} · {connection.scope} ·{" "}
              {connection.accountIdentity}
            </p>
            <p className="mt-1 text-xs text-lantern-muted">
              Latest connection health receipt: {connection.healthStatus}
              {connection.lastCheckedAt
                ? ` · ${formatIso(connection.lastCheckedAt)}`
                : " · check time unknown"}
            </p>
          </div>
          <StatusPill
            label={connection.enabled ? "enabled" : "disabled"}
            tone={connection.enabled ? "success" : "neutral"}
          />
        </header>
        <section aria-label={`${connection.provider} collection receipts`}>
          <h4 className="text-sm font-medium">Collection evidence</h4>
          {collections.length === 0 ? (
            <p className="mt-1 text-xs text-lantern-muted">
              No collection receipt is available for this provider.
            </p>
          ) : (
            <ul className="mt-2 space-y-2">
              {collections.map((collection) => (
                <li
                  key={`${collection.provider}:${collection.stream}`}
                  className="flex flex-wrap items-center gap-2 text-xs"
                >
                  <span>{collection.stream}</span>
                  <StatusPill {...collectionStatusDisplay(collection.status)} />
                  <span className="text-lantern-muted">
                    last success {formatIso(collection.lastSuccessAt)}
                    {collection.freshUntil
                      ? ` · fresh until ${formatIso(collection.freshUntil)}`
                      : " · freshness unknown"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <div className="flex flex-wrap gap-2">
          {connection.provider !== customerVoiceFeedProvider &&
          connection.provider !== chatwootProvider ? (
            <button
              type="button"
              className={secondaryButtonClass}
              disabled={!connection.enabled || status.kind === "loading"}
              onClick={() => void command(connection.id, "check")}
            >
              Check health
            </button>
          ) : null}
          <button
            type="button"
            className={secondaryButtonClass}
            disabled={status.kind === "loading"}
            onClick={() =>
              void command(
                connection.id,
                connection.enabled ? "disable" : "enable",
              )
            }
          >
            {connection.enabled ? "Disable" : "Enable"}
          </button>
        </div>
        {connection.provider === ga4Provider ? (
          <Ga4CollectionControls
            applicationId={applicationId}
            connection={connection}
          />
        ) : null}
        {connection.provider === searchConsoleProvider ? (
          <SearchConsoleCollectionControls
            applicationId={applicationId}
            connection={connection}
          />
        ) : null}
        {connection.provider === appleAppStoreConnectProvider ||
        connection.provider === googlePlayConsoleProvider ||
        connection.provider === googlePlayCloudStorageProvider ? (
          <StoreReportCollectionControls
            applicationId={applicationId}
            connection={connection}
          />
        ) : null}
        {connection.provider === googlePlayConsoleProvider ||
        connection.provider === customerVoiceFeedProvider ||
        connection.provider === chatwootProvider ? (
          <CustomerVoiceCollectionControls
            applicationId={applicationId}
            connection={connection}
          />
        ) : null}
        <StatusMessage status={status} />
      </article>
    </Card>
  );
}

function Ga4CollectionControls({
  applicationId,
  connection,
}: {
  applicationId: string;
  connection: CollectorConnection;
}) {
  const router = useRouter();
  const [reportKind, setReportKind] = useState<"traffic" | "conversions">(
    "traffic",
  );
  const [dataStreamIds, setDataStreamIds] = useState("");
  const [conversionEvents, setConversionEvents] = useState("");
  const [identityCoverage, setIdentityCoverage] = useState("0.7");
  const [attributionConfidence, setAttributionConfidence] = useState("0.6");
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  const submitCollection = useCollectionSubmission(setStatus);

  async function collect(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const conversions = commaSeparatedValues(conversionEvents);
    const metrics: Ga4CollectionInput["metrics"] =
      reportKind === "conversions"
        ? ["keyEvents", "totalUsers"]
        : [
            "activeUsers",
            "newUsers",
            "sessions",
            "engagedSessions",
            "engagementRate",
          ];
    const dimensions: Ga4CollectionInput["dimensions"] =
      reportKind === "conversions"
        ? ["eventName", "streamId"]
        : ["platform", "streamId"];
    const coverage = Number(identityCoverage);
    const attribution = Number(attributionConfidence);
    if (
      !Number.isFinite(coverage) ||
      coverage < 0 ||
      coverage > 1 ||
      !Number.isFinite(attribution) ||
      attribution < 0 ||
      attribution > 1
    ) {
      setStatus({
        kind: "error",
        message: "Coverage and attribution confidence must be between 0 and 1.",
      });
      return;
    }
    const ok = await submitCollection({
      type: "ga4_collection.queue",
      applicationId: asApplicationId(applicationId),
      input: {
        connectionId: asIntegrationConnectionId(connection.id),
        stream: reportKind,
        metrics,
        dimensions,
        dataStreamIds: commaSeparatedValues(dataStreamIds),
        conversionEvents: reportKind === "conversions" ? conversions : [],
        lookbackDays: 28,
        overlapDays: 3,
        freshnessHours: 48,
        rowLimit: 1_000,
        identityCoverage: coverage,
        attributionConfidence: attribution,
        consentCaveat:
          "GA4 contains only events the application sent under its telemetry consent policy; unobserved users are not represented.",
        coverageCaveat: `Configured identity coverage estimate: ${identityCoverage}. Cross-device behavior may remain fragmented.`,
      },
    });
    if (ok) router.refresh();
  }

  return (
    <form
      onSubmit={(event) => {
        void collect(event);
      }}
      className="space-y-3"
      aria-label={`Collect GA4 for ${connection.provider}`}
    >
      <strong>Collect GA4 report</strong>
      {formLabel("Report stream", `ga4-report-${connection.id}`)}
      <select
        id={`ga4-report-${connection.id}`}
        disabled={status.kind === "loading"}
        value={reportKind}
        onChange={(event) =>
          setReportKind(event.target.value as "traffic" | "conversions")
        }
        className={fieldClass}
      >
        <option value="traffic">Traffic and engagement</option>
        <option value="conversions">Configured conversions</option>
      </select>
      {formLabel(
        "GA4 data stream IDs (comma-separated, optional)",
        `ga4-streams-${connection.id}`,
      )}
      <input
        id={`ga4-streams-${connection.id}`}
        disabled={status.kind === "loading"}
        value={dataStreamIds}
        onChange={(event) => setDataStreamIds(event.target.value)}
        placeholder="1234567890"
        className={fieldClass}
      />
      {reportKind === "conversions" ? (
        <>
          {formLabel(
            "Conversion event names (comma-separated, optional)",
            `ga4-conversions-${connection.id}`,
          )}
          <input
            id={`ga4-conversions-${connection.id}`}
            disabled={status.kind === "loading"}
            value={conversionEvents}
            onChange={(event) => setConversionEvents(event.target.value)}
            placeholder="onboarding_completed,purchase"
            className={fieldClass}
          />
        </>
      ) : null}
      {formLabel("Identity coverage estimate", `ga4-coverage-${connection.id}`)}
      <input
        id={`ga4-coverage-${connection.id}`}
        disabled={status.kind === "loading"}
        type="number"
        min="0"
        max="1"
        step="0.01"
        value={identityCoverage}
        onChange={(event) => setIdentityCoverage(event.target.value)}
        required
        className={fieldClass}
      />
      {formLabel("Attribution confidence", `ga4-attribution-${connection.id}`)}
      <input
        id={`ga4-attribution-${connection.id}`}
        disabled={status.kind === "loading"}
        type="number"
        min="0"
        max="1"
        step="0.01"
        value={attributionConfidence}
        onChange={(event) => setAttributionConfidence(event.target.value)}
        required
        className={fieldClass}
      />
      <button
        type="submit"
        className={primaryButtonClass}
        disabled={!connection.enabled || status.kind === "loading"}
      >
        Queue GA4 collection
      </button>
      <StatusMessage status={status} />
    </form>
  );
}

function SearchConsoleCollectionControls({
  applicationId,
  connection,
}: {
  applicationId: string;
  connection: CollectorConnection;
}) {
  const router = useRouter();
  const [reportKind, setReportKind] = useState<"pages" | "queries">("pages");
  const [searchType, setSearchType] =
    useState<SearchConsoleCollectionInput["searchType"]>("web");
  const [coverageConfidence, setCoverageConfidence] = useState("0.8");
  const [attributionConfidence, setAttributionConfidence] = useState("0.9");
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  const submitCollection = useCollectionSubmission(setStatus);

  async function collect(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const coverage = Number(coverageConfidence);
    const attribution = Number(attributionConfidence);
    if (
      !Number.isFinite(coverage) ||
      coverage < 0 ||
      coverage > 1 ||
      !Number.isFinite(attribution) ||
      attribution < 0 ||
      attribution > 1
    ) {
      setStatus({
        kind: "error",
        message: "Coverage and attribution confidence must be between 0 and 1.",
      });
      return;
    }
    const dimensions: SearchConsoleCollectionInput["dimensions"] =
      reportKind === "queries"
        ? ["query", "page", "country", "device"]
        : ["page", "country", "device"];
    const ok = await submitCollection({
      type: "search_console_collection.queue",
      applicationId: asApplicationId(applicationId),
      input: {
        connectionId: asIntegrationConnectionId(connection.id),
        stream: reportKind,
        metrics: ["clicks", "impressions", "ctr", "position"],
        dimensions,
        searchType,
        aggregationType: "auto",
        rowLimit: reportKind === "queries" ? 1_000 : 5_000,
        expectedSiteUrl: connection.accountIdentity,
        lookbackDays: 28,
        overlapDays: 5,
        reportingLagDays: 3,
        freshnessHours: 72,
        coverageConfidence: coverage,
        attributionConfidence: attribution,
        privacyCaveat:
          reportKind === "queries"
            ? "Search queries may contain sensitive user intent; raw responses are confidential and must remain application-scoped."
            : "Search Console data is aggregated and must remain application-scoped.",
        coverageCaveat: `Search Console returns top rows only; this bounded ${reportKind} report requests at most ${reportKind === "queries" ? "1000" : "5000"} rows. Missing rows are unknown, not zero.`,
      },
    });
    if (ok) router.refresh();
  }

  return (
    <form
      onSubmit={(event) => {
        void collect(event);
      }}
      className="space-y-3"
      aria-label={`Collect Search Console for ${connection.provider}`}
    >
      <strong>Collect Search Console report</strong>
      {formLabel("Report stream", `search-console-report-${connection.id}`)}
      <select
        id={`search-console-report-${connection.id}`}
        disabled={status.kind === "loading"}
        value={reportKind}
        onChange={(event) =>
          setReportKind(event.target.value as "pages" | "queries")
        }
        className={fieldClass}
      >
        <option value="pages">Landing pages</option>
        <option value="queries">Search queries (confidential)</option>
      </select>
      {formLabel("Search type", `search-console-type-${connection.id}`)}
      <select
        id={`search-console-type-${connection.id}`}
        disabled={status.kind === "loading"}
        value={searchType}
        onChange={(event) =>
          setSearchType(
            event.target.value as SearchConsoleCollectionInput["searchType"],
          )
        }
        className={fieldClass}
      >
        <option value="web">Web</option>
        <option value="image">Image</option>
        <option value="video">Video</option>
        <option value="news">News</option>
        <option value="discover">Discover</option>
        <option value="googleNews">Google News</option>
      </select>
      {formLabel(
        "Coverage confidence",
        `search-console-coverage-${connection.id}`,
      )}
      <input
        id={`search-console-coverage-${connection.id}`}
        disabled={status.kind === "loading"}
        type="number"
        min="0"
        max="1"
        step="0.01"
        value={coverageConfidence}
        onChange={(event) => setCoverageConfidence(event.target.value)}
        required
        className={fieldClass}
      />
      {formLabel(
        "Attribution confidence",
        `search-console-attribution-${connection.id}`,
      )}
      <input
        id={`search-console-attribution-${connection.id}`}
        disabled={status.kind === "loading"}
        type="number"
        min="0"
        max="1"
        step="0.01"
        value={attributionConfidence}
        onChange={(event) => setAttributionConfidence(event.target.value)}
        required
        className={fieldClass}
      />
      <button
        type="submit"
        className={primaryButtonClass}
        disabled={!connection.enabled || status.kind === "loading"}
      >
        Queue Search Console collection
      </button>
      <StatusMessage status={status} />
    </form>
  );
}

function StoreReportCollectionControls({
  applicationId,
  connection,
}: {
  applicationId: string;
  connection: CollectorConnection;
}) {
  const router = useRouter();
  const isGooglePlay = connection.provider === googlePlayConsoleProvider;
  const isGooglePlayExport =
    connection.provider === googlePlayCloudStorageProvider;
  const [reportKind, setReportKind] = useState<
    StoreReportCollectionInput["reportKind"]
  >(isGooglePlay ? "quality" : "downloads");
  const [coverageConfidence, setCoverageConfidence] = useState("0.85");
  const [attributionConfidence, setAttributionConfidence] = useState("0.9");
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function collect(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const coverage = Number(coverageConfidence);
    const attribution = Number(attributionConfidence);
    if (
      !Number.isFinite(coverage) ||
      coverage < 0 ||
      coverage > 1 ||
      !Number.isFinite(attribution) ||
      attribution < 0 ||
      attribution > 1
    ) {
      setStatus({
        kind: "error",
        message: "Coverage and attribution confidence must be between 0 and 1.",
      });
      return;
    }
    const ok = await runOperatorCommand(
      {
        type: "store_report_collection.queue",
        applicationId: asApplicationId(applicationId),
        input: {
          connectionId: asIntegrationConnectionId(connection.id),
          provider: isGooglePlay
            ? googlePlayConsoleProvider
            : isGooglePlayExport
              ? googlePlayCloudStorageProvider
              : appleAppStoreConnectProvider,
          expectedAccountIdentity: connection.accountIdentity,
          reportKind,
          lookbackDays: 28,
          overlapDays: 5,
          reportingLagDays: 3,
          freshnessHours: 72,
          rowLimit: 1_250,
          segmentLimit: 20,
          compressedByteLimit: 320 * 1_024,
          decompressedByteLimit: 2 * 1_024 * 1_024,
          coverageConfidence: coverage,
          attributionConfidence: attribution,
          privacyCaveat: isGooglePlay
            ? "Google may threshold, round, or omit low-volume Play data; raw reviews can contain personal data and remain confidential."
            : isGooglePlayExport
              ? "Google Play monthly exports can contain country-level and financial data; raw earnings remain confidential."
              : "Apple may suppress or noise low-volume analytics to preserve user privacy.",
          coverageCaveat: isGooglePlay
            ? "Play vitals and reviews have provider-specific availability; missing rows are unknown, not zero."
            : isGooglePlayExport
              ? "Play exports arrive 3-7 days late and can be corrected; missing files and rows are unknown, not zero."
              : "Apple reports can arrive late or be corrected; missing rows are unknown, not zero.",
        },
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  return (
    <form
      onSubmit={(event) => {
        void collect(event);
      }}
      className="space-y-3"
      aria-label={`Collect store reports for ${connection.provider}`}
    >
      <strong>
        Collect{" "}
        {isGooglePlay || isGooglePlayExport ? "Google Play" : "App Store"}{" "}
        report
      </strong>
      {formLabel("Report", `store-report-${connection.id}`)}
      <select
        id={`store-report-${connection.id}`}
        value={reportKind}
        onChange={(event) =>
          setReportKind(
            event.target.value as StoreReportCollectionInput["reportKind"],
          )
        }
        className={fieldClass}
      >
        {isGooglePlay ? (
          <>
            <option value="quality">Android vitals quality</option>
            <option value="ratings">Ratings from reviews (confidential)</option>
          </>
        ) : isGooglePlayExport ? (
          <>
            <option value="downloads">Installs</option>
            <option value="discovery">Store acquisition</option>
            <option value="ratings">Ratings history</option>
            <option value="purchases">Earnings (confidential)</option>
          </>
        ) : (
          <>
            <option value="downloads">Downloads</option>
            <option value="discovery">Discovery and engagement</option>
            <option value="purchases">
              Purchases and proceeds (confidential)
            </option>
          </>
        )}
      </select>
      {formLabel("Coverage confidence", `store-coverage-${connection.id}`)}
      <input
        id={`store-coverage-${connection.id}`}
        type="number"
        min="0"
        max="1"
        step="0.01"
        value={coverageConfidence}
        onChange={(event) => setCoverageConfidence(event.target.value)}
        required
        className={fieldClass}
      />
      {formLabel(
        "Attribution confidence",
        `store-attribution-${connection.id}`,
      )}
      <input
        id={`store-attribution-${connection.id}`}
        type="number"
        min="0"
        max="1"
        step="0.01"
        value={attributionConfidence}
        onChange={(event) => setAttributionConfidence(event.target.value)}
        required
        className={fieldClass}
      />
      <button
        type="submit"
        className={primaryButtonClass}
        disabled={!connection.enabled || status.kind === "loading"}
      >
        Queue store collection
      </button>
      <StatusMessage status={status} />
    </form>
  );
}

function CustomerVoiceCollectionControls({
  applicationId,
  connection,
}: {
  applicationId: string;
  connection: CollectorConnection;
}) {
  const router = useRouter();
  const [sensitiveTerms, setSensitiveTerms] = useState("");
  const [sourceKind, setSourceKind] = useState<"feedback" | "support_summary">(
    "feedback",
  );
  const [termsReference, setTermsReference] = useState("");
  const [conversationStatus, setConversationStatus] = useState<
    "all" | "open" | "resolved" | "pending" | "snoozed"
  >("all");
  const [themeLabels, setThemeLabels] = useState("");
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function collect(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const terms = [
      ...new Set(
        sensitiveTerms
          .split(",")
          .map((term) => term.trim())
          .filter(Boolean),
      ),
    ];
    const common = {
      connectionId: asIntegrationConnectionId(connection.id),
      expectedAccountIdentity: connection.accountIdentity,
      pageSize: 100,
      pageLimit: 5,
      itemLimit: 500,
      freshnessHours: 24,
      sensitiveTerms: terms,
    };
    let input: CustomerVoiceCollectionInput;
    if (connection.provider === customerVoiceFeedProvider) {
      input = {
        ...common,
        provider: customerVoiceFeedProvider,
        sourceKind,
        termsReference: termsReference.trim(),
      };
    } else if (connection.provider === chatwootProvider) {
      input = {
        ...common,
        provider: chatwootProvider,
        conversationStatus,
        themeLabels: commaSeparatedValues(themeLabels),
        termsReference: termsReference.trim(),
      };
    } else {
      input = { ...common, provider: googlePlayConsoleProvider };
    }
    const ok = await runOperatorCommand(
      {
        type: "customer_voice_collection.queue",
        applicationId: asApplicationId(applicationId),
        input,
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  return (
    <form
      onSubmit={(event) => {
        void collect(event);
      }}
      className="space-y-3"
      aria-label={`Collect customer voice for ${connection.provider}`}
    >
      <strong>
        {connection.provider === customerVoiceFeedProvider
          ? "Collect privacy-minimized customer voice feed"
          : connection.provider === chatwootProvider
            ? "Collect privacy-minimized Chatwoot support themes"
            : "Collect privacy-minimized app reviews"}
      </strong>
      {connection.provider === customerVoiceFeedProvider ? (
        <>
          {formLabel(
            "Feed content kind",
            `customer-voice-kind-${connection.id}`,
          )}
          <select
            id={`customer-voice-kind-${connection.id}`}
            value={sourceKind}
            onChange={(event) =>
              setSourceKind(
                event.target.value as "feedback" | "support_summary",
              )
            }
            className={fieldClass}
          >
            <option value="feedback">Feedback</option>
            <option value="support_summary">Support summary</option>
          </select>
          {formLabel(
            "Provider terms or data-processing reference",
            `customer-voice-terms-${connection.id}`,
          )}
          <input
            id={`customer-voice-terms-${connection.id}`}
            type="url"
            value={termsReference}
            onChange={(event) => setTermsReference(event.target.value)}
            placeholder="https://provider.example/terms"
            required
            className={fieldClass}
          />
        </>
      ) : null}
      {connection.provider === chatwootProvider ? (
        <>
          {formLabel("Conversation status", `chatwoot-status-${connection.id}`)}
          <select
            id={`chatwoot-status-${connection.id}`}
            value={conversationStatus}
            onChange={(event) =>
              setConversationStatus(
                event.target.value as typeof conversationStatus,
              )
            }
            className={fieldClass}
          >
            <option value="all">All</option>
            <option value="open">Open</option>
            <option value="resolved">Resolved</option>
            <option value="pending">Pending</option>
            <option value="snoozed">Snoozed</option>
          </select>
          {formLabel(
            "Approved support labels (comma-separated)",
            `chatwoot-labels-${connection.id}`,
          )}
          <input
            id={`chatwoot-labels-${connection.id}`}
            value={themeLabels}
            onChange={(event) => setThemeLabels(event.target.value)}
            placeholder="billing, app_crash, onboarding"
            required
            className={fieldClass}
          />
          {formLabel(
            "Provider terms or data-processing reference",
            `chatwoot-terms-${connection.id}`,
          )}
          <input
            id={`chatwoot-terms-${connection.id}`}
            type="url"
            value={termsReference}
            onChange={(event) => setTermsReference(event.target.value)}
            placeholder="https://support.example.com/privacy"
            required
            className={fieldClass}
          />
          <p className="text-xs text-lantern-muted">
            Lantern reads only labels, status, priority, and timestamps. Message
            bodies, contacts, senders, and attachments are ignored.
          </p>
        </>
      ) : null}
      {formLabel(
        "Additional sensitive terms (comma-separated)",
        `customer-voice-sensitive-${connection.id}`,
      )}
      <input
        id={`customer-voice-sensitive-${connection.id}`}
        value={sensitiveTerms}
        onChange={(event) => setSensitiveTerms(event.target.value)}
        placeholder="product-specific terms"
        className={fieldClass}
      />
      <button
        type="submit"
        className={primaryButtonClass}
        disabled={!connection.enabled || status.kind === "loading"}
      >
        {connection.provider === customerVoiceFeedProvider
          ? "Queue feed collection"
          : connection.provider === chatwootProvider
            ? "Queue support-theme collection"
            : "Queue app review collection"}
      </button>
      <StatusMessage status={status} />
    </form>
  );
}

function StatusMessage({ status }: { status: FormStatus }) {
  return (
    <p role="status" aria-live="polite" className="text-sm text-lantern-muted">
      {formStatusText(status)}
    </p>
  );
}

function formStatusText(status: FormStatus): string {
  switch (status.kind) {
    case "idle":
      return "";
    case "loading":
      return "Submitting request…";
    case "success":
    case "error":
      return status.message;
  }
}

function formLabel(label: string, controlName: string) {
  return (
    <label
      htmlFor={controlName}
      className="mb-1 block text-xs font-semibold uppercase tracking-[0.12em] text-lantern-muted"
    >
      {label}
    </label>
  );
}

function formatIso(iso: string | null): string {
  if (!iso) return "unknown";
  const value = new Date(iso);
  return Number.isNaN(value.getTime()) ? iso : value.toISOString();
}

function asApplicationId(value: string): ApplicationId {
  return value as ApplicationId;
}

function asIntegrationConnectionId(value: string): IntegrationConnectionId {
  return value as IntegrationConnectionId;
}

function commaSeparatedValues(value: string): string[] {
  return [
    ...new Set(
      value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}
