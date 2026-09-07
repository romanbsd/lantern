"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { DashboardSnapshot } from "@lantern/db";
import {
  ApplicationConfigurationSchema,
  DefaultOpportunityRankingWeights,
  OpportunityRankingEvaluationRequestSchema,
  OpportunityRankingWeightsSchema,
  ga4Provider,
  ga4ReadOnlyScope,
  searchConsoleProvider,
  searchConsoleReadOnlyScope,
  appleAnalyticsReadScope,
  appleAppStoreConnectProvider,
  googlePlayConsoleProvider,
  googlePlayCloudStorageProvider,
  googlePlayCloudStorageReadScope,
  googlePlayPublisherScope,
  googlePlayReportingScope,
  customerVoiceFeedProvider,
  customerVoiceFeedReadScope,
  type ApplicationId,
  type CustomerVoiceCollectionInput,
  type CustomerVoicePrivacyRequest,
  type Ga4CollectionInput,
  type IntegrationConnectionId,
  type MarketClaimInput,
  type MoneyMicros,
  type OpportunityDispositionStatus,
  type OpportunityId,
  type OpportunityRankingWeights,
  type PayloadOperatorCommand,
  type ProductFeedbackCategory,
  type ProductFeedbackPlatform,
  type ProductFeedbackPriority,
  type ProductFeedbackStatus,
  type SearchConsoleCollectionInput,
  type StoreReportCollectionInput,
  type RunScheduleId,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";

type FormStatus =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "success"; message: string }
  | { kind: "error"; message: string };

function formatMicrosAsUsd(micros: string): string {
  const value = BigInt(micros);
  const dollars = value / 1_000_000n;
  const fraction = (value % 1_000_000n)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/, "");
  return fraction ? `${dollars.toString()}.${fraction}` : dollars.toString();
}

function formatIso(iso: string): string {
  const value = new Date(iso);
  return Number.isNaN(value.getTime()) ? iso : value.toISOString();
}

function parseUsdToMicros(usdText: string): string | null {
  const value = usdText.trim();
  if (!/^(?:\d+)(?:\.\d+)?$/.test(value)) return null;
  if (value.startsWith("-")) return null;

  const [dollarsText = "0", fractionalText = ""] = value.split(".");
  const fractionalDigits = fractionalText ?? "";
  if (fractionalDigits.length > 6) return null;

  const dollars = BigInt(dollarsText);
  const fractional = BigInt(fractionalDigits.padEnd(6, "0"));
  return (dollars * 1_000_000n + fractional).toString();
}

function asMoneyMicros(value: string): MoneyMicros {
  return value as MoneyMicros;
}

function asApplicationId(value: string): ApplicationId {
  return value as ApplicationId;
}

function asIntegrationConnectionId(value: string): IntegrationConnectionId {
  return value as IntegrationConnectionId;
}

function asRunScheduleId(value: string): RunScheduleId {
  return value as RunScheduleId;
}

function asOpportunityId(value: string): OpportunityId {
  return value as OpportunityId;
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

function messageFromResponseBody(status: number, body: unknown): string {
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    const readiness = record.readiness;
    if (typeof readiness === "object" && readiness !== null) {
      const issues = (readiness as { issues?: unknown }).issues;
      if (Array.isArray(issues)) {
        const details = issues
          .map((issue) =>
            typeof issue === "object" && issue !== null
              ? String((issue as { message?: unknown }).message ?? "")
              : "",
          )
          .filter(Boolean)
          .join("; ");
        if (details) return details;
      }
    }
    if (typeof record.message === "string") return record.message;
    if (typeof record.error === "string") return record.error;
  }
  return `Command failed with status ${status}`;
}

async function executeCommand(
  command: PayloadOperatorCommand,
  setStatus: (status: FormStatus) => void,
): Promise<boolean> {
  setStatus({ kind: "loading" });
  let response: Response;
  try {
    response = await submitLanternCommand(command);
  } catch (error) {
    setStatus({
      kind: "error",
      message:
        error instanceof Error
          ? error.message
          : "Failed to submit command. Try again.",
    });
    return false;
  }

  if (!response.ok) {
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    setStatus({
      kind: "error",
      message: messageFromResponseBody(response.status, body),
    });
    return false;
  }
  setStatus({ kind: "success", message: "Command submitted successfully." });
  return true;
}

function formLabel(label: string, controlName: string) {
  return (
    <label htmlFor={controlName} className="dashboard-snapshot__label">
      {label}
    </label>
  );
}

export function CreateApplicationControls() {
  const router = useRouter();
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [monthlyLimitUsd, setMonthlyLimitUsd] = useState("");
  const [timezone, setTimezone] = useState("UTC");
  const [publicHost, setPublicHost] = useState("");
  const [locale, setLocale] = useState("en");
  const [productSummary, setProductSummary] = useState("");
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status.kind === "loading") return;

    const monthlyLimitMicros = parseUsdToMicros(monthlyLimitUsd);
    if (monthlyLimitMicros === null) {
      setStatus({
        kind: "error",
        message:
          "Monthly ceiling must be a non-negative USD amount with at most six decimal places.",
      });
      return;
    }
    if (!slug.trim() || !name.trim() || !productSummary.trim()) {
      setStatus({
        kind: "error",
        message: "Slug, name, and summary are required.",
      });
      return;
    }

    const ok = await executeCommand(
      {
        type: "application.create",
        input: {
          slug: slug.trim(),
          name: name.trim(),
          monthlyLimitMicros: asMoneyMicros(monthlyLimitMicros),
          timezone: timezone.trim() || "UTC",
          configuration: ApplicationConfigurationSchema.parse({
            publicHost: publicHost.trim() || null,
            locale: locale.trim() || "en",
            productSummary: productSummary.trim(),
            analytics: {
              ga4PropertyId: null,
              searchConsoleSiteUrl: null,
              firstPartyAnalyticsId: null,
            },
            contentPolicy: {
              allowedTopics: [],
              forbiddenTopics: [],
            },
          }),
        },
      },
      setStatus,
    );
    if (ok) {
      router.refresh();
    }
  }

  return (
    <section
      aria-labelledby="command-create-application"
      className="dashboard-snapshot__command-card"
    >
      <h3 id="command-create-application">Create application</h3>
      <form
        className="dashboard-snapshot__command-form"
        data-section="command-create-application"
        onSubmit={onSubmit}
      >
        <div className="dashboard-snapshot__field-grid">
          {formLabel("Slug", "command-create-slug")}
          <input
            id="command-create-slug"
            name="create-slug"
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            aria-label="Slug"
            disabled={status.kind === "loading"}
            required
          />
          {formLabel("Name", "command-create-name")}
          <input
            id="command-create-name"
            name="create-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-label="Name"
            disabled={status.kind === "loading"}
            required
          />
          {formLabel("Monthly ceiling (USD)", "command-create-monthly-limit")}
          <input
            id="command-create-monthly-limit"
            name="create-monthly-limit"
            value={monthlyLimitUsd}
            onChange={(event) => setMonthlyLimitUsd(event.target.value)}
            inputMode="decimal"
            aria-label="Monthly ceiling (USD)"
            disabled={status.kind === "loading"}
            required
          />
          {formLabel("Timezone", "command-create-timezone")}
          <input
            id="command-create-timezone"
            name="create-timezone"
            value={timezone}
            onChange={(event) => setTimezone(event.target.value)}
            aria-label="Timezone"
            disabled={status.kind === "loading"}
          />
          {formLabel("Public host (optional)", "command-create-public-host")}
          <input
            id="command-create-public-host"
            name="create-public-host"
            value={publicHost}
            onChange={(event) => setPublicHost(event.target.value)}
            aria-label="Public host"
            disabled={status.kind === "loading"}
          />
          {formLabel("Locale", "command-create-locale")}
          <input
            id="command-create-locale"
            name="create-locale"
            value={locale}
            onChange={(event) => setLocale(event.target.value)}
            aria-label="Locale"
            disabled={status.kind === "loading"}
          />
          {formLabel("Product summary", "command-create-product-summary")}
          <textarea
            id="command-create-product-summary"
            name="create-product-summary"
            value={productSummary}
            onChange={(event) => setProductSummary(event.target.value)}
            rows={3}
            aria-label="Product summary"
            disabled={status.kind === "loading"}
            required
          />
        </div>
        <button
          type="submit"
          className="dashboard-snapshot__button"
          data-command="create-application"
          disabled={status.kind === "loading"}
        >
          Create application
        </button>
        <p
          role="status"
          aria-live="polite"
          className="dashboard-snapshot__status"
        >
          {status.kind === "success" || status.kind === "error"
            ? status.message
            : ""}
        </p>
      </form>
    </section>
  );
}

function ApplicationBudgetForm({
  applicationId,
  initialMonthlyLimitMicros,
}: {
  applicationId: string;
  initialMonthlyLimitMicros: string;
}) {
  const router = useRouter();
  const [monthlyLimitUsd, setMonthlyLimitUsd] = useState(
    formatMicrosAsUsd(initialMonthlyLimitMicros),
  );
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status.kind === "loading") return;

    const monthlyLimitMicros = parseUsdToMicros(monthlyLimitUsd);
    if (monthlyLimitMicros === null) {
      setStatus({
        kind: "error",
        message:
          "Monthly ceiling must be a non-negative USD amount with at most six decimal places.",
      });
      return;
    }

    const ok = await executeCommand(
      {
        type: "application.budget_limit.update",
        applicationId: asApplicationId(applicationId),
        input: { monthlyLimitMicros: asMoneyMicros(monthlyLimitMicros) },
      },
      setStatus,
    );
    if (ok) {
      router.refresh();
    }
  }

  return (
    <form
      className="dashboard-snapshot__command-form"
      onSubmit={onSubmit}
      data-section={`command-budget-${applicationId}`}
    >
      {formLabel(
        "Monthly budget ceiling (USD)",
        `command-budget-${applicationId}`,
      )}
      <input
        id={`command-budget-${applicationId}`}
        name={`command-budget-${applicationId}`}
        value={monthlyLimitUsd}
        onChange={(event) => setMonthlyLimitUsd(event.target.value)}
        inputMode="decimal"
        aria-label="Monthly budget ceiling (USD)"
        disabled={status.kind === "loading"}
        required
      />
      <button
        type="submit"
        className="dashboard-snapshot__button"
        data-command={`update-budget-${applicationId}`}
        disabled={status.kind === "loading"}
      >
        Update budget
      </button>
      <p
        role="status"
        aria-live="polite"
        className="dashboard-snapshot__status"
      >
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </form>
  );
}

function ApplicationConfigurationForm({
  applicationId,
  initialConfiguration,
}: {
  applicationId: string;
  initialConfiguration: DashboardSnapshot["applications"][number]["configuration"];
}) {
  const router = useRouter();
  const [source, setSource] = useState(
    JSON.stringify(initialConfiguration, null, 2),
  );
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status.kind === "loading") return;
    let configuration;
    try {
      configuration = ApplicationConfigurationSchema.parse(JSON.parse(source));
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Invalid application profile",
      });
      return;
    }
    const ok = await executeCommand(
      {
        type: "application.configuration.update",
        applicationId: asApplicationId(applicationId),
        input: { configuration },
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  return (
    <form
      className="dashboard-snapshot__command-form"
      onSubmit={onSubmit}
      data-section={`command-configuration-${applicationId}`}
    >
      {formLabel(
        "Application profile (JSON)",
        `command-configuration-${applicationId}`,
      )}
      <textarea
        id={`command-configuration-${applicationId}`}
        name={`command-configuration-${applicationId}`}
        value={source}
        onChange={(event) => setSource(event.target.value)}
        rows={12}
        spellCheck={false}
        disabled={status.kind === "loading"}
      />
      <button
        type="submit"
        className="dashboard-snapshot__button"
        data-command={`update-configuration-${applicationId}`}
        disabled={status.kind === "loading"}
      >
        Validate and save profile
      </button>
      <p
        role="status"
        aria-live="polite"
        className="dashboard-snapshot__status"
      >
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </form>
  );
}

function ApplicationControlsForm({
  applicationId,
  initialControls,
}: {
  applicationId: string;
  initialControls: DashboardSnapshot["applications"][number]["controls"];
}) {
  const router = useRouter();
  const [modelActionsEnabled, setModelActionsEnabled] = useState(
    initialControls.modelActionsEnabled,
  );
  const [externalActionsEnabled, setExternalActionsEnabled] = useState(
    initialControls.externalActionsEnabled,
  );
  const [publishingEnabled, setPublishingEnabled] = useState(
    initialControls.publishingEnabled,
  );
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status.kind === "loading") return;

    const ok = await executeCommand(
      {
        type: "application.controls.update",
        applicationId: asApplicationId(applicationId),
        input: {
          modelActionsEnabled,
          externalActionsEnabled,
          publishingEnabled,
        },
      },
      setStatus,
    );
    if (ok) {
      router.refresh();
    }
  }

  return (
    <form
      className="dashboard-snapshot__command-form"
      onSubmit={onSubmit}
      data-section={`command-controls-${applicationId}`}
    >
      <fieldset>
        <legend>Execution controls</legend>
        <label>
          <input
            type="checkbox"
            name={`command-control-model-${applicationId}`}
            checked={modelActionsEnabled}
            onChange={(event) => setModelActionsEnabled(event.target.checked)}
            disabled={status.kind === "loading"}
          />
          Model actions
        </label>
        <label>
          <input
            type="checkbox"
            name={`command-control-external-${applicationId}`}
            checked={externalActionsEnabled}
            onChange={(event) =>
              setExternalActionsEnabled(event.target.checked)
            }
            disabled={status.kind === "loading"}
          />
          External actions
        </label>
        <label>
          <input
            type="checkbox"
            name={`command-control-publishing-${applicationId}`}
            checked={publishingEnabled}
            onChange={(event) => setPublishingEnabled(event.target.checked)}
            disabled={status.kind === "loading"}
          />
          Publishing
        </label>
      </fieldset>
      <button
        type="submit"
        className="dashboard-snapshot__button"
        data-command={`update-controls-${applicationId}`}
        disabled={status.kind === "loading"}
      >
        Update controls
      </button>
      <p
        role="status"
        aria-live="polite"
        className="dashboard-snapshot__status"
      >
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </form>
  );
}

function PendingApprovalCard({
  approval,
}: {
  approval: DashboardSnapshot["pendingApprovals"][number];
}) {
  const router = useRouter();
  const identifier =
    approval.kind === "external_action"
      ? approval.actionId
      : approval.approvalId;
  const [reason, setReason] = useState("");
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function onResolve(nextStatus: "approved" | "rejected") {
    if (status.kind === "loading" || !identifier) return;

    const ok = await executeCommand(
      approval.kind === "external_action"
        ? {
            type: "external_action.resolve",
            applicationId: asApplicationId(approval.applicationId),
            actionId: identifier,
            input: {
              status: nextStatus,
              reason: reason || null,
            },
          }
        : {
            type: "approval.resolve",
            applicationId: asApplicationId(approval.applicationId),
            approvalId: approval.approvalId,
            input: {
              status: nextStatus,
              reason: reason || null,
            },
          },
      setStatus,
    );
    if (ok) {
      router.refresh();
    }
  }

  return (
    <article className="dashboard-snapshot__pending-card">
      <h4>{approval.applicationName}</h4>
      <p>{approval.kind}</p>
      <p>{approval.subject}</p>
      <p>Risk: {approval.risk}</p>
      {approval.requestSha256 ? <p>Digest: {approval.requestSha256}</p> : null}
      {approval.previewDiff ? (
        <details>
          <summary>Exact proposed change</summary>
          <pre>{JSON.stringify(approval.previewDiff, null, 2)}</pre>
        </details>
      ) : null}
      <form
        className="dashboard-snapshot__command-form"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          void onResolve("approved");
        }}
      >
        <label htmlFor={`approval-reason-${identifier ?? approval.approvalId}`}>
          Reason
        </label>
        <textarea
          id={`approval-reason-${identifier ?? approval.approvalId}`}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          rows={2}
          disabled={status.kind === "loading"}
          aria-label="Approval reason"
        />
        <div className="dashboard-snapshot__button-row">
          <button
            type="button"
            className="dashboard-snapshot__button"
            data-action="approve"
            data-approval={identifier ?? approval.approvalId}
            onClick={() => {
              void onResolve("approved");
            }}
            disabled={status.kind === "loading"}
          >
            Approve
          </button>
          <button
            type="button"
            className="dashboard-snapshot__button dashboard-snapshot__button--danger"
            data-action="reject"
            data-approval={identifier ?? approval.approvalId}
            onClick={() => {
              void onResolve("rejected");
            }}
            disabled={status.kind === "loading"}
          >
            Reject
          </button>
        </div>
      </form>
      <p
        role="status"
        aria-live="polite"
        className="dashboard-snapshot__status"
      >
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </article>
  );
}

function MemoryProjectionControls({
  applicationId,
}: {
  applicationId: string;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  async function run(operation: "status" | "retry" | "rebuild") {
    const ok = await executeCommand(
      {
        type: `memory.projection.${operation}`,
        applicationId: asApplicationId(applicationId),
      },
      setStatus,
    );
    if (ok) router.refresh();
  }
  return (
    <section
      className="dashboard-snapshot__command-form"
      aria-label="Memory projection operations"
    >
      <h5>Memory projection</h5>
      <div className="dashboard-snapshot__button-row">
        {(["status", "retry", "rebuild"] as const).map((operation) => (
          <button
            key={operation}
            type="button"
            className="dashboard-snapshot__button"
            data-command={`memory-${operation}-${applicationId}`}
            disabled={status.kind === "loading"}
            onClick={() => void run(operation)}
          >
            {operation === "status"
              ? "Check consistency"
              : operation === "retry"
                ? "Retry dead letters"
                : "Rebuild index"}
          </button>
        ))}
      </div>
      <p
        role="status"
        aria-live="polite"
        className="dashboard-snapshot__status"
      >
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </section>
  );
}

function ScheduleControls({
  application,
}: {
  application: DashboardSnapshot["applications"][number];
}) {
  const router = useRouter();
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  const opportunityReview = application.schedules.find(
    (schedule) => schedule.capability === "marketing.opportunity_review",
  );

  async function installOpportunityReview() {
    const ok = await executeCommand(
      {
        type: "opportunity_review_cadence.install",
        applicationId: asApplicationId(application.id),
        input: { requestId: crypto.randomUUID() },
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  async function setEnabled(
    schedule: DashboardSnapshot["applications"][number]["schedules"][number],
    enabled: boolean,
  ) {
    const ok = await executeCommand(
      {
        type: "schedule.update",
        applicationId: asApplicationId(application.id),
        scheduleId: asRunScheduleId(schedule.id),
        expectedVersion: schedule.version,
        input: { enabled },
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  async function runNow(scheduleId: string) {
    const ok = await executeCommand(
      {
        type: "schedule.run_now",
        applicationId: asApplicationId(application.id),
        scheduleId: asRunScheduleId(scheduleId),
        input: { requestId: crypto.randomUUID() },
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  return (
    <section
      className="dashboard-snapshot__command-form"
      aria-label="Application schedules"
    >
      <h5>Schedules</h5>
      {!opportunityReview ? (
        <button
          type="button"
          className="dashboard-snapshot__button"
          data-command={`install-opportunity-review-${application.id}`}
          disabled={status.kind === "loading"}
          onClick={() => void installOpportunityReview()}
        >
          Install weekly opportunity review
        </button>
      ) : null}
      {application.schedules.length === 0 ? (
        <p className="dashboard-snapshot__muted">No schedules configured.</p>
      ) : (
        application.schedules.map((schedule) => (
          <div key={schedule.id} className="dashboard-snapshot__button-row">
            <span>
              {schedule.name} · {schedule.cronExpression} {schedule.timezone}
            </span>
            <button
              type="button"
              className="dashboard-snapshot__button"
              disabled={status.kind === "loading"}
              onClick={() => void setEnabled(schedule, !schedule.enabled)}
            >
              {schedule.enabled ? "Pause" : "Resume"}
            </button>
            <button
              type="button"
              className="dashboard-snapshot__button"
              disabled={status.kind === "loading" || !schedule.enabled}
              onClick={() => void runNow(schedule.id)}
            >
              Run now
            </button>
          </div>
        ))
      )}
      <p
        role="status"
        aria-live="polite"
        className="dashboard-snapshot__status"
      >
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </section>
  );
}

function IntegrationConnectionControls({
  application,
}: {
  application: DashboardSnapshot["applications"][number];
}) {
  const router = useRouter();
  const [provider, setProvider] = useState("google-pagespeed-insights");
  const [displayName, setDisplayName] = useState("PageSpeed Insights");
  const [accountIdentity, setAccountIdentity] = useState("default");
  const [secretRef, setSecretRef] = useState("LANTERN_PAGESPEED_API_KEY");
  const [portfolio, setPortfolio] = useState(false);
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const defaults = integrationProviderDefaults(provider.trim(), application);
    const ok = await executeCommand(
      {
        type: "integration_connection.create",
        applicationId: asApplicationId(application.id),
        input: {
          scope: defaults.applicationOnly
            ? "application"
            : portfolio
              ? "portfolio"
              : "application",
          provider: provider.trim(),
          displayName: displayName.trim(),
          capabilities: defaults.capabilities,
          secretRef: secretRef.trim() || null,
          grantedScopes: defaults.grantedScopes,
          accountIdentity: accountIdentity.trim(),
          manifestRevision: "v1",
        },
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  async function command(
    connectionId: string,
    action: "check" | "enable" | "disable",
  ) {
    const ok = await executeCommand(
      action === "check"
        ? {
            type: "integration_connection.check",
            applicationId: asApplicationId(application.id),
            input: { connectionId: asIntegrationConnectionId(connectionId) },
          }
        : {
            type: "integration_connection.enabled",
            applicationId: asApplicationId(application.id),
            connectionId: asIntegrationConnectionId(connectionId),
            input: { enabled: action === "enable" },
          },
      setStatus,
    );
    if (ok) router.refresh();
  }

  return (
    <section
      className="dashboard-snapshot__command-form"
      aria-label={`Integrations for ${application.name}`}
    >
      <h5>Provider connections</h5>
      {application.integrationConnections.length === 0 ? (
        <p>No connections configured.</p>
      ) : null}
      {application.integrationConnections.map((connection) => (
        <article
          key={connection.id}
          className="dashboard-snapshot__pending-card"
        >
          <strong>{connection.displayName}</strong>
          <p>
            {connection.provider} · {connection.scope} ·{" "}
            {connection.accountIdentity}
          </p>
          <p>
            Health: {connection.healthStatus}
            {connection.lastCheckedAt
              ? ` · ${formatIso(connection.lastCheckedAt)}`
              : ""}
          </p>
          <p>Secret source: {connection.secretRef ?? "none"}</p>
          <div className="dashboard-snapshot__button-row">
            {connection.provider !== customerVoiceFeedProvider ? (
              <button
                type="button"
                className="dashboard-snapshot__button"
                disabled={!connection.enabled || status.kind === "loading"}
                onClick={() => void command(connection.id, "check")}
              >
                Check health
              </button>
            ) : null}
            <button
              type="button"
              className="dashboard-snapshot__button"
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
              applicationId={application.id}
              connection={connection}
            />
          ) : null}
          {connection.provider === searchConsoleProvider ? (
            <SearchConsoleCollectionControls
              applicationId={application.id}
              connection={connection}
            />
          ) : null}
          {connection.provider === appleAppStoreConnectProvider ||
          connection.provider === googlePlayConsoleProvider ||
          connection.provider === googlePlayCloudStorageProvider ? (
            <StoreReportCollectionControls
              applicationId={application.id}
              connection={connection}
            />
          ) : null}
          {connection.provider === googlePlayConsoleProvider ||
          connection.provider === customerVoiceFeedProvider ? (
            <CustomerVoiceCollectionControls
              applicationId={application.id}
              connection={connection}
            />
          ) : null}
        </article>
      ))}
      <form onSubmit={create} className="dashboard-snapshot__command-form">
        {formLabel("Provider", `integration-provider-${application.id}`)}
        <input
          id={`integration-provider-${application.id}`}
          value={provider}
          list={`integration-provider-options-${application.id}`}
          onChange={(event) => {
            const next = event.target.value;
            setProvider(next);
            const defaults = integrationProviderDefaults(next, application);
            setDisplayName(defaults.displayName);
            setAccountIdentity(defaults.accountIdentity);
            setSecretRef(defaults.secretRef);
            if (defaults.applicationOnly) setPortfolio(false);
          }}
          required
        />
        <datalist id={`integration-provider-options-${application.id}`}>
          <option value="google-pagespeed-insights" />
          <option value={ga4Provider} />
          <option value={searchConsoleProvider} />
          <option value={appleAppStoreConnectProvider} />
          <option value={googlePlayConsoleProvider} />
          <option value={googlePlayCloudStorageProvider} />
          <option value={customerVoiceFeedProvider} />
        </datalist>
        {formLabel("Display name", `integration-name-${application.id}`)}
        <input
          id={`integration-name-${application.id}`}
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
          required
        />
        {formLabel("Account identity", `integration-account-${application.id}`)}
        <input
          id={`integration-account-${application.id}`}
          value={accountIdentity}
          onChange={(event) => setAccountIdentity(event.target.value)}
          required
        />
        {formLabel(
          "Secret environment reference",
          `integration-secret-${application.id}`,
        )}
        <input
          id={`integration-secret-${application.id}`}
          value={secretRef}
          onChange={(event) => setSecretRef(event.target.value)}
          placeholder="PROVIDER_API_KEY"
        />
        <label>
          <input
            type="checkbox"
            checked={portfolio}
            disabled={
              integrationProviderDefaults(provider.trim(), application)
                .applicationOnly
            }
            onChange={(event) => setPortfolio(event.target.checked)}
          />{" "}
          Explicitly share across this company portfolio
        </label>
        <button
          type="submit"
          className="dashboard-snapshot__button"
          disabled={status.kind === "loading"}
        >
          Add connection
        </button>
      </form>
      <p
        role="status"
        aria-live="polite"
        className="dashboard-snapshot__status"
      >
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </section>
  );
}

function integrationProviderDefaults(
  provider: string,
  application: DashboardSnapshot["applications"][number],
): {
  displayName: string;
  accountIdentity: string;
  secretRef: string;
  capabilities: string[];
  grantedScopes: string[];
  applicationOnly: boolean;
} {
  if (provider === ga4Provider)
    return {
      displayName: "Google Analytics 4",
      accountIdentity: application.configuration.analytics.ga4PropertyId
        ? `properties/${application.configuration.analytics.ga4PropertyId}`
        : "properties/",
      secretRef: "LANTERN_GA4_SERVICE_ACCOUNT_JSON",
      capabilities: ["measurement.collect.ga4"],
      grantedScopes: [ga4ReadOnlyScope],
      applicationOnly: true,
    };
  if (provider === searchConsoleProvider)
    return {
      displayName: "Google Search Console",
      accountIdentity:
        application.configuration.analytics.searchConsoleSiteUrl ??
        (application.configuration.hosts.primary
          ? `https://${application.configuration.hosts.primary}/`
          : "sc-domain:"),
      secretRef: "LANTERN_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON",
      capabilities: ["measurement.collect.search_console"],
      grantedScopes: [searchConsoleReadOnlyScope],
      applicationOnly: true,
    };
  if (provider === appleAppStoreConnectProvider)
    return {
      displayName: "Apple App Store Connect",
      accountIdentity: application.configuration.stores.appleAppId
        ? `apps/${application.configuration.stores.appleAppId}/analyticsReportRequests/`
        : "apps//analyticsReportRequests/",
      secretRef: "LANTERN_APP_STORE_CONNECT_API_KEY_JSON",
      capabilities: ["measurement.collect.store_reports"],
      grantedScopes: [appleAnalyticsReadScope],
      applicationOnly: true,
    };
  if (provider === googlePlayConsoleProvider)
    return {
      displayName: "Google Play Console",
      accountIdentity: application.configuration.stores.googlePlayPackage
        ? `applications/${application.configuration.stores.googlePlayPackage}`
        : "applications/",
      secretRef: "LANTERN_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
      capabilities: [
        "measurement.collect.store_reports",
        "evidence.collect.customer_voice",
      ],
      grantedScopes: [googlePlayReportingScope, googlePlayPublisherScope],
      applicationOnly: true,
    };
  if (provider === googlePlayCloudStorageProvider)
    return {
      displayName: "Google Play monthly exports",
      accountIdentity: application.configuration.stores.googlePlayPackage
        ? `buckets/pubsite_prod_rev_/applications/${application.configuration.stores.googlePlayPackage}`
        : "buckets/pubsite_prod_rev_/applications/",
      secretRef: "LANTERN_GOOGLE_PLAY_EXPORT_SERVICE_ACCOUNT_JSON",
      capabilities: ["measurement.collect.store_reports"],
      grantedScopes: [googlePlayCloudStorageReadScope],
      applicationOnly: true,
    };
  if (provider === customerVoiceFeedProvider)
    return {
      displayName: "Customer voice feed",
      accountIdentity: "https://feedback.example.com/lantern/v1/customer-voice",
      secretRef: "LANTERN_CUSTOMER_VOICE_FEED_TOKEN",
      capabilities: ["evidence.collect.customer_voice"],
      grantedScopes: [customerVoiceFeedReadScope],
      applicationOnly: true,
    };
  return {
    displayName: "PageSpeed Insights",
    accountIdentity: "default",
    secretRef: "LANTERN_PAGESPEED_API_KEY",
    capabilities: ["evidence.collect.pagespeed"],
    grantedScopes: [],
    applicationOnly: false,
  };
}

function Ga4CollectionControls({
  applicationId,
  connection,
}: {
  applicationId: string;
  connection: DashboardSnapshot["applications"][number]["integrationConnections"][number];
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

  async function collect(event: FormEvent<HTMLFormElement>) {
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
    const ok = await executeCommand(
      {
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
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  return (
    <form
      onSubmit={collect}
      className="dashboard-snapshot__command-form"
      aria-label={`Collect GA4 for ${connection.displayName}`}
    >
      <strong>Collect GA4 report</strong>
      {formLabel("Report stream", `ga4-report-${connection.id}`)}
      <select
        id={`ga4-report-${connection.id}`}
        value={reportKind}
        onChange={(event) =>
          setReportKind(event.target.value as "traffic" | "conversions")
        }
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
        value={dataStreamIds}
        onChange={(event) => setDataStreamIds(event.target.value)}
        placeholder="1234567890"
      />
      {reportKind === "conversions" ? (
        <>
          {formLabel(
            "Conversion event names (comma-separated, optional)",
            `ga4-conversions-${connection.id}`,
          )}
          <input
            id={`ga4-conversions-${connection.id}`}
            value={conversionEvents}
            onChange={(event) => setConversionEvents(event.target.value)}
            placeholder="onboarding_completed,purchase"
          />
        </>
      ) : null}
      {formLabel("Identity coverage estimate", `ga4-coverage-${connection.id}`)}
      <input
        id={`ga4-coverage-${connection.id}`}
        type="number"
        min="0"
        max="1"
        step="0.01"
        value={identityCoverage}
        onChange={(event) => setIdentityCoverage(event.target.value)}
        required
      />
      {formLabel("Attribution confidence", `ga4-attribution-${connection.id}`)}
      <input
        id={`ga4-attribution-${connection.id}`}
        type="number"
        min="0"
        max="1"
        step="0.01"
        value={attributionConfidence}
        onChange={(event) => setAttributionConfidence(event.target.value)}
        required
      />
      <button
        type="submit"
        className="dashboard-snapshot__button"
        disabled={!connection.enabled || status.kind === "loading"}
      >
        Queue GA4 collection
      </button>
      <p role="status" aria-live="polite">
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </form>
  );
}

function SearchConsoleCollectionControls({
  applicationId,
  connection,
}: {
  applicationId: string;
  connection: DashboardSnapshot["applications"][number]["integrationConnections"][number];
}) {
  const router = useRouter();
  const [reportKind, setReportKind] = useState<"pages" | "queries">("pages");
  const [searchType, setSearchType] =
    useState<SearchConsoleCollectionInput["searchType"]>("web");
  const [coverageConfidence, setCoverageConfidence] = useState("0.8");
  const [attributionConfidence, setAttributionConfidence] = useState("0.9");
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function collect(event: FormEvent<HTMLFormElement>) {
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
    const ok = await executeCommand(
      {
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
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  return (
    <form
      onSubmit={collect}
      className="dashboard-snapshot__command-form"
      aria-label={`Collect Search Console for ${connection.displayName}`}
    >
      <strong>Collect Search Console report</strong>
      {formLabel("Report stream", `search-console-report-${connection.id}`)}
      <select
        id={`search-console-report-${connection.id}`}
        value={reportKind}
        onChange={(event) =>
          setReportKind(event.target.value as "pages" | "queries")
        }
      >
        <option value="pages">Landing pages</option>
        <option value="queries">Search queries (confidential)</option>
      </select>
      {formLabel("Search type", `search-console-type-${connection.id}`)}
      <select
        id={`search-console-type-${connection.id}`}
        value={searchType}
        onChange={(event) =>
          setSearchType(
            event.target.value as SearchConsoleCollectionInput["searchType"],
          )
        }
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
        type="number"
        min="0"
        max="1"
        step="0.01"
        value={coverageConfidence}
        onChange={(event) => setCoverageConfidence(event.target.value)}
        required
      />
      {formLabel(
        "Attribution confidence",
        `search-console-attribution-${connection.id}`,
      )}
      <input
        id={`search-console-attribution-${connection.id}`}
        type="number"
        min="0"
        max="1"
        step="0.01"
        value={attributionConfidence}
        onChange={(event) => setAttributionConfidence(event.target.value)}
        required
      />
      <button
        type="submit"
        className="dashboard-snapshot__button"
        disabled={!connection.enabled || status.kind === "loading"}
      >
        Queue Search Console collection
      </button>
      <p role="status" aria-live="polite">
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </form>
  );
}

function StoreReportCollectionControls({
  applicationId,
  connection,
}: {
  applicationId: string;
  connection: DashboardSnapshot["applications"][number]["integrationConnections"][number];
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

  async function collect(event: FormEvent<HTMLFormElement>) {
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
    const ok = await executeCommand(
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
      onSubmit={collect}
      className="dashboard-snapshot__command-form"
      aria-label={`Collect store reports for ${connection.displayName}`}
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
      />
      <button
        type="submit"
        className="dashboard-snapshot__button"
        disabled={!connection.enabled || status.kind === "loading"}
      >
        Queue store collection
      </button>
      <p role="status" aria-live="polite">
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </form>
  );
}

function CustomerVoiceCollectionControls({
  applicationId,
  connection,
}: {
  applicationId: string;
  connection: DashboardSnapshot["applications"][number]["integrationConnections"][number];
}) {
  const router = useRouter();
  const [sensitiveTerms, setSensitiveTerms] = useState("");
  const [sourceKind, setSourceKind] = useState<"feedback" | "support_summary">(
    "feedback",
  );
  const [termsReference, setTermsReference] = useState("");
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function collect(event: FormEvent<HTMLFormElement>) {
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
    const input: CustomerVoiceCollectionInput =
      connection.provider === customerVoiceFeedProvider
        ? {
            ...common,
            provider: customerVoiceFeedProvider,
            sourceKind,
            termsReference: termsReference.trim(),
          }
        : { ...common, provider: googlePlayConsoleProvider };
    const ok = await executeCommand(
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
      onSubmit={collect}
      className="dashboard-snapshot__command-form"
      aria-label={`Collect customer voice for ${connection.displayName}`}
    >
      <strong>
        {connection.provider === customerVoiceFeedProvider
          ? "Collect privacy-minimized customer voice feed"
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
          />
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
      />
      <button
        type="submit"
        className="dashboard-snapshot__button"
        disabled={!connection.enabled || status.kind === "loading"}
      >
        {connection.provider === customerVoiceFeedProvider
          ? "Queue feed collection"
          : "Queue app review collection"}
      </button>
      <p role="status" aria-live="polite">
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </form>
  );
}

function MarketClaimControls({ applicationId }: { applicationId: string }) {
  const router = useRouter();
  const [competitorName, setCompetitorName] = useState("");
  const [productName, setProductName] = useState("");
  const [claim, setClaim] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [sourceTitle, setSourceTitle] = useState("");
  const [observedAt, setObservedAt] = useState("");
  const [sourcePublishedAt, setSourcePublishedAt] = useState("");
  const [confidence, setConfidence] = useState("0.7");
  const [freshnessDays, setFreshnessDays] = useState("30");
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input: MarketClaimInput = {
      competitorName,
      productName: productName.trim() || null,
      claim,
      sourceUrl,
      sourceTitle: sourceTitle.trim() || null,
      observedAt: new Date(observedAt).toISOString(),
      sourcePublishedAt: sourcePublishedAt
        ? new Date(sourcePublishedAt).toISOString()
        : null,
      confidence: Number(confidence),
      freshnessDays: Number(freshnessDays),
    };
    const ok = await executeCommand(
      {
        type: "market_claim.queue",
        applicationId: asApplicationId(applicationId),
        input,
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  return (
    <form
      onSubmit={record}
      className="dashboard-snapshot__command-form"
      aria-label="Record competitor source claim"
    >
      <strong>Record competitor source claim</strong>
      <p>
        This stores what a source claims as untrusted evidence, not as a
        verified company fact. Submit a clean public URL without query
        parameters.
      </p>
      {formLabel("Competitor", `market-claim-competitor-${applicationId}`)}
      <input
        id={`market-claim-competitor-${applicationId}`}
        value={competitorName}
        onChange={(event) => setCompetitorName(event.target.value)}
        maxLength={200}
        required
      />
      {formLabel("Product (optional)", `market-claim-product-${applicationId}`)}
      <input
        id={`market-claim-product-${applicationId}`}
        value={productName}
        onChange={(event) => setProductName(event.target.value)}
        maxLength={200}
      />
      {formLabel("Exact source claim", `market-claim-text-${applicationId}`)}
      <textarea
        id={`market-claim-text-${applicationId}`}
        value={claim}
        onChange={(event) => setClaim(event.target.value)}
        maxLength={3_000}
        required
      />
      {formLabel("Public source URL", `market-claim-url-${applicationId}`)}
      <input
        id={`market-claim-url-${applicationId}`}
        type="url"
        value={sourceUrl}
        onChange={(event) => setSourceUrl(event.target.value)}
        required
      />
      {formLabel(
        "Source title (optional)",
        `market-claim-title-${applicationId}`,
      )}
      <input
        id={`market-claim-title-${applicationId}`}
        value={sourceTitle}
        onChange={(event) => setSourceTitle(event.target.value)}
        maxLength={500}
      />
      {formLabel("Observed at", `market-claim-observed-${applicationId}`)}
      <input
        id={`market-claim-observed-${applicationId}`}
        type="datetime-local"
        value={observedAt}
        onChange={(event) => setObservedAt(event.target.value)}
        required
      />
      {formLabel(
        "Source published at (optional)",
        `market-claim-published-${applicationId}`,
      )}
      <input
        id={`market-claim-published-${applicationId}`}
        type="datetime-local"
        value={sourcePublishedAt}
        onChange={(event) => setSourcePublishedAt(event.target.value)}
      />
      {formLabel("Confidence", `market-claim-confidence-${applicationId}`)}
      <input
        id={`market-claim-confidence-${applicationId}`}
        type="number"
        min="0"
        max="1"
        step="0.01"
        value={confidence}
        onChange={(event) => setConfidence(event.target.value)}
        required
      />
      {formLabel("Freshness (days)", `market-claim-freshness-${applicationId}`)}
      <input
        id={`market-claim-freshness-${applicationId}`}
        type="number"
        min="1"
        max="365"
        value={freshnessDays}
        onChange={(event) => setFreshnessDays(event.target.value)}
        required
      />
      <button
        type="submit"
        className="dashboard-snapshot__button"
        disabled={status.kind === "loading"}
      >
        Queue source claim
      </button>
      <p role="status" aria-live="polite">
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </form>
  );
}

function ProductFeedbackControls({ applicationId }: { applicationId: string }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [category, setCategory] =
    useState<ProductFeedbackCategory>("feature_request");
  const [platform, setPlatform] = useState<ProductFeedbackPlatform | "">("");
  const [appVersion, setAppVersion] = useState("");
  const [submitStatus, setSubmitStatus] = useState<FormStatus>({
    kind: "idle",
  });
  const [feedbackId, setFeedbackId] = useState("");
  const [expectedVersion, setExpectedVersion] = useState("1");
  const [triageStatus, setTriageStatus] =
    useState<ProductFeedbackStatus>("considering");
  const [priority, setPriority] = useState<ProductFeedbackPriority>("normal");
  const [reason, setReason] = useState("");
  const [triageResult, setTriageResult] = useState<FormStatus>({
    kind: "idle",
  });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await executeCommand(
      {
        type: "product_feedback.submit",
        applicationId: asApplicationId(applicationId),
        input: {
          requestId: crypto.randomUUID(),
          text: text.trim(),
          category,
          platform: platform || null,
          locale: null,
          appVersion: appVersion.trim() || null,
          occurredAt: new Date().toISOString(),
        },
      },
      setSubmitStatus,
    );
    if (ok) {
      setText("");
      setAppVersion("");
      router.refresh();
    }
  }

  async function triage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await executeCommand(
      {
        type: "product_feedback.triage",
        applicationId: asApplicationId(applicationId),
        feedbackId: feedbackId.trim(),
        input: {
          requestId: crypto.randomUUID(),
          expectedVersion: Number(expectedVersion),
          status: triageStatus,
          priority,
          reason: reason.trim(),
        },
      },
      setTriageResult,
    );
    if (ok) {
      setReason("");
      router.refresh();
    }
  }

  return (
    <div className="dashboard-snapshot__command-group">
      <form
        onSubmit={submit}
        className="dashboard-snapshot__command-form"
        aria-label="Submit product feedback"
      >
        <strong>Product feedback intake</strong>
        <p>
          Records identity-free input as redacted, untrusted, immutable
          customer-voice evidence.
        </p>
        {formLabel("Feedback", `product-feedback-text-${applicationId}`)}
        <textarea
          id={`product-feedback-text-${applicationId}`}
          value={text}
          onChange={(event) => setText(event.target.value)}
          maxLength={20_000}
          required
        />
        {formLabel("Category", `product-feedback-category-${applicationId}`)}
        <select
          id={`product-feedback-category-${applicationId}`}
          value={category}
          onChange={(event) =>
            setCategory(event.target.value as ProductFeedbackCategory)
          }
        >
          <option value="feature_request">Feature request</option>
          <option value="bug_report">Bug report</option>
          <option value="usability">Usability</option>
          <option value="content">Content</option>
          <option value="other">Other</option>
        </select>
        {formLabel("Platform", `product-feedback-platform-${applicationId}`)}
        <select
          id={`product-feedback-platform-${applicationId}`}
          value={platform}
          onChange={(event) =>
            setPlatform(event.target.value as ProductFeedbackPlatform | "")
          }
        >
          <option value="">Not specified</option>
          <option value="ios">iOS</option>
          <option value="android">Android</option>
          <option value="web">Web</option>
          <option value="other">Other</option>
        </select>
        {formLabel(
          "App version (optional)",
          `product-feedback-version-${applicationId}`,
        )}
        <input
          id={`product-feedback-version-${applicationId}`}
          value={appVersion}
          onChange={(event) => setAppVersion(event.target.value)}
          maxLength={100}
        />
        <button
          type="submit"
          className="dashboard-snapshot__button"
          disabled={submitStatus.kind === "loading"}
        >
          Record feedback
        </button>
        <p role="status" aria-live="polite">
          {submitStatus.kind === "success" || submitStatus.kind === "error"
            ? submitStatus.message
            : ""}
        </p>
      </form>
      <form
        onSubmit={triage}
        className="dashboard-snapshot__command-form"
        aria-label="Triage product feedback"
      >
        <strong>Triage product feedback</strong>
        {formLabel("Feedback ID", `product-feedback-id-${applicationId}`)}
        <input
          id={`product-feedback-id-${applicationId}`}
          value={feedbackId}
          onChange={(event) => setFeedbackId(event.target.value)}
          required
        />
        {formLabel(
          "Expected version",
          `product-feedback-expected-version-${applicationId}`,
        )}
        <input
          id={`product-feedback-expected-version-${applicationId}`}
          type="number"
          min="1"
          value={expectedVersion}
          onChange={(event) => setExpectedVersion(event.target.value)}
          required
        />
        {formLabel("Status", `product-feedback-status-${applicationId}`)}
        <select
          id={`product-feedback-status-${applicationId}`}
          value={triageStatus}
          onChange={(event) =>
            setTriageStatus(event.target.value as ProductFeedbackStatus)
          }
        >
          <option value="new">New</option>
          <option value="considering">Considering</option>
          <option value="planned">Planned</option>
          <option value="resolved">Resolved</option>
          <option value="dismissed">Dismissed</option>
        </select>
        {formLabel("Priority", `product-feedback-priority-${applicationId}`)}
        <select
          id={`product-feedback-priority-${applicationId}`}
          value={priority}
          onChange={(event) =>
            setPriority(event.target.value as ProductFeedbackPriority)
          }
        >
          <option value="low">Low</option>
          <option value="normal">Normal</option>
          <option value="high">High</option>
          <option value="urgent">Urgent</option>
        </select>
        {formLabel("Reason", `product-feedback-triage-reason-${applicationId}`)}
        <textarea
          id={`product-feedback-triage-reason-${applicationId}`}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          maxLength={2_000}
          required
        />
        <button
          type="submit"
          className="dashboard-snapshot__button"
          disabled={triageResult.kind === "loading"}
        >
          Update triage
        </button>
        <p role="status" aria-live="polite">
          {triageResult.kind === "success" || triageResult.kind === "error"
            ? triageResult.message
            : ""}
        </p>
      </form>
    </div>
  );
}

function CustomerVoicePrivacyControls({
  applicationId,
}: {
  applicationId: string;
}) {
  const router = useRouter();
  const [evidenceId, setEvidenceId] = useState("");
  const [action, setAction] = useState<"redact" | "delete">("redact");
  const [reason, setReason] = useState("");
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input: CustomerVoicePrivacyRequest = {
      requestId: crypto.randomUUID(),
      evidenceId: evidenceId.trim(),
      action,
      reason: reason.trim(),
    };
    const ok = await executeCommand(
      {
        type: "customer_voice.privacy_request",
        applicationId: asApplicationId(applicationId),
        input,
      },
      setStatus,
    );
    if (ok) {
      setEvidenceId("");
      setReason("");
      router.refresh();
    }
  }

  return (
    <form
      onSubmit={apply}
      className="dashboard-snapshot__command-form"
      aria-label="Apply customer voice privacy request"
    >
      <strong>Customer voice privacy request</strong>
      <p>
        Replaces current evidence with a content-free tombstone and invalidates
        linked memory. Source evidence remains in the immutable audit record.
      </p>
      {formLabel(
        "Current evidence ID",
        `customer-voice-evidence-${applicationId}`,
      )}
      <input
        id={`customer-voice-evidence-${applicationId}`}
        value={evidenceId}
        onChange={(event) => setEvidenceId(event.target.value)}
        placeholder="00000000-0000-4000-8000-000000000000"
        required
      />
      {formLabel("Action", `customer-voice-privacy-action-${applicationId}`)}
      <select
        id={`customer-voice-privacy-action-${applicationId}`}
        value={action}
        onChange={(event) =>
          setAction(event.target.value as "redact" | "delete")
        }
      >
        <option value="redact">Redact from operational use</option>
        <option value="delete">Honor source deletion</option>
      </select>
      {formLabel("Reason", `customer-voice-privacy-reason-${applicationId}`)}
      <textarea
        id={`customer-voice-privacy-reason-${applicationId}`}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        maxLength={2000}
        required
      />
      <button
        type="submit"
        className="dashboard-snapshot__button"
        disabled={status.kind === "loading"}
      >
        Apply privacy request
      </button>
      <p role="status" aria-live="polite">
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </form>
  );
}

const rankingWeightLabels: Record<keyof OpportunityRankingWeights, string> = {
  evidenceQuality: "Evidence quality",
  impact: "Impact",
  confidence: "Confidence",
  effort: "Effort penalty",
  fit: "Product fit",
  risk: "Risk penalty",
  freshness: "Freshness",
};

function OpportunityCard({
  applicationId,
  ranking,
}: {
  applicationId: string;
  ranking: DashboardSnapshot["applications"][number]["opportunityPlanning"]["rankings"][number];
}) {
  const router = useRouter();
  const [impact, setImpact] = useState("0.5");
  const [effort, setEffort] = useState("0.5");
  const [fit, setFit] = useState("0.5");
  const [reason, setReason] = useState("");
  const [evaluationStatus, setEvaluationStatus] = useState<FormStatus>({
    kind: "idle",
  });
  const [dispositionStatus, setDispositionStatus] = useState<FormStatus>({
    kind: "idle",
  });

  async function evaluate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = OpportunityRankingEvaluationRequestSchema.safeParse({
      requestId: crypto.randomUUID(),
      impact: Number(impact),
      effort: Number(effort),
      fit: Number(fit),
    });
    if (!input.success) {
      setEvaluationStatus({
        kind: "error",
        message:
          input.error.issues[0]?.message ?? "Assessment values are invalid.",
      });
      return;
    }
    const ok = await executeCommand(
      {
        type: "opportunity.evaluate",
        applicationId: asApplicationId(applicationId),
        opportunityId: asOpportunityId(ranking.opportunityId),
        input: input.data,
      },
      setEvaluationStatus,
    );
    if (ok) router.refresh();
  }

  async function dispose(status: OpportunityDispositionStatus) {
    if (!reason.trim()) {
      setDispositionStatus({
        kind: "error",
        message: "A decision reason is required.",
      });
      return;
    }
    const ok = await executeCommand(
      {
        type: "opportunity.disposition.record",
        applicationId: asApplicationId(applicationId),
        opportunityId: asOpportunityId(ranking.opportunityId),
        input: {
          requestId: crypto.randomUUID(),
          status,
          reason: reason.trim(),
        },
      },
      setDispositionStatus,
    );
    if (ok) {
      setReason("");
      router.refresh();
    }
  }

  const evaluation = ranking.evaluation;
  const disposition = ranking.disposition;
  return (
    <article className="dashboard-snapshot__command-form">
      <h6>{ranking.opportunity.topic}</h6>
      <p>{ranking.opportunity.whyNow}</p>
      <p className="dashboard-snapshot__muted">
        Audience: {ranking.opportunity.audience} · Risk:{" "}
        {ranking.opportunity.risk}
      </p>
      <p>Suggested hypothesis: {ranking.opportunity.suggestedHypothesis}</p>
      {evaluation ? (
        <p>
          Score: {(evaluation.score * 100).toFixed(1)}% · Policy v
          {evaluation.policyVersion} · Evidence:{" "}
          {evaluation.evidenceIds.join(", ")}
        </p>
      ) : (
        <p className="dashboard-snapshot__muted">Not evaluated yet.</p>
      )}
      {disposition ? (
        <p>
          Current decision: {disposition.status} — {disposition.reason}
        </p>
      ) : (
        <p className="dashboard-snapshot__muted">No operator decision yet.</p>
      )}

      <form
        onSubmit={evaluate}
        aria-label={`Evaluate ${ranking.opportunity.topic}`}
      >
        <div className="dashboard-snapshot__field-grid">
          {(["impact", "effort", "fit"] as const).map((dimension) => {
            const value = { impact, effort, fit }[dimension];
            const setter = {
              impact: setImpact,
              effort: setEffort,
              fit: setFit,
            }[dimension];
            const id = `${dimension}-${ranking.opportunityId}`;
            return (
              <div key={dimension}>
                {formLabel(
                  dimension[0]!.toUpperCase() + dimension.slice(1),
                  id,
                )}
                <input
                  id={id}
                  aria-label={`${dimension} for ${ranking.opportunity.topic}`}
                  type="number"
                  min="0"
                  max="1"
                  step="0.01"
                  value={value}
                  onChange={(event) => setter(event.target.value)}
                  disabled={evaluationStatus.kind === "loading"}
                  required
                />
              </div>
            );
          })}
        </div>
        <button
          type="submit"
          className="dashboard-snapshot__button"
          disabled={evaluationStatus.kind === "loading"}
        >
          Evaluate opportunity
        </button>
        <p role="status" aria-live="polite">
          {evaluationStatus.kind === "success" ||
          evaluationStatus.kind === "error"
            ? evaluationStatus.message
            : ""}
        </p>
      </form>

      {formLabel("Decision reason", `decision-reason-${ranking.opportunityId}`)}
      <textarea
        id={`decision-reason-${ranking.opportunityId}`}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        disabled={dispositionStatus.kind === "loading"}
        maxLength={2_000}
        required
      />
      <div className="dashboard-snapshot__button-row">
        {(["accepted", "rejected", "deferred"] as const).map((status) => (
          <button
            key={status}
            type="button"
            className="dashboard-snapshot__button"
            disabled={dispositionStatus.kind === "loading"}
            onClick={() => void dispose(status)}
          >
            {status[0]!.toUpperCase() + status.slice(1)}
          </button>
        ))}
      </div>
      <p role="status" aria-live="polite">
        {dispositionStatus.kind === "success" ||
        dispositionStatus.kind === "error"
          ? dispositionStatus.message
          : ""}
      </p>
    </article>
  );
}

function OpportunityPlanningControls({
  application,
}: {
  application: DashboardSnapshot["applications"][number];
}) {
  const router = useRouter();
  const initialWeights =
    application.opportunityPlanning.policy?.weights ??
    DefaultOpportunityRankingWeights;
  const [weights, setWeights] = useState<
    Record<keyof OpportunityRankingWeights, string>
  >(
    Object.fromEntries(
      Object.entries(initialWeights).map(([key, value]) => [
        key,
        String(value),
      ]),
    ) as Record<keyof OpportunityRankingWeights, string>,
  );
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function configure(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = OpportunityRankingWeightsSchema.safeParse(
      Object.fromEntries(
        Object.entries(weights).map(([key, value]) => [key, Number(value)]),
      ),
    );
    if (!parsed.success) {
      setStatus({
        kind: "error",
        message: parsed.error.issues[0]?.message ?? "Invalid weights.",
      });
      return;
    }
    const ok = await executeCommand(
      {
        type: "opportunity_ranking.policy.configure",
        applicationId: asApplicationId(application.id),
        input: { requestId: crypto.randomUUID(), weights: parsed.data },
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  return (
    <section
      className="dashboard-snapshot__command-form"
      aria-label={`Opportunity planning for ${application.name}`}
    >
      <h5>Opportunity planning</h5>
      <p>
        {application.opportunityPlanning.policy
          ? `Ranking policy v${application.opportunityPlanning.policy.version}`
          : "Default ranking policy will be recorded on first evaluation."}
      </p>
      <form
        onSubmit={configure}
        aria-label={`Configure ranking policy for ${application.name}`}
      >
        <div className="dashboard-snapshot__field-grid">
          {(
            Object.keys(rankingWeightLabels) as Array<
              keyof OpportunityRankingWeights
            >
          ).map((key) => {
            const id = `ranking-weight-${key}-${application.id}`;
            return (
              <div key={key}>
                {formLabel(rankingWeightLabels[key], id)}
                <input
                  id={id}
                  aria-label={`${rankingWeightLabels[key]} weight`}
                  type="number"
                  min="0"
                  step="0.1"
                  value={weights[key]}
                  onChange={(event) =>
                    setWeights((current) => ({
                      ...current,
                      [key]: event.target.value,
                    }))
                  }
                  disabled={status.kind === "loading"}
                  required
                />
              </div>
            );
          })}
        </div>
        <button
          type="submit"
          className="dashboard-snapshot__button"
          disabled={status.kind === "loading"}
        >
          Save ranking policy
        </button>
        <p role="status" aria-live="polite">
          {status.kind === "success" || status.kind === "error"
            ? status.message
            : ""}
        </p>
      </form>
      {application.opportunityPlanning.rankings.length === 0 ? (
        <p role="status">No opportunities are ready for planning.</p>
      ) : (
        application.opportunityPlanning.rankings.map((ranking) => (
          <OpportunityCard
            key={ranking.opportunityId}
            applicationId={application.id}
            ranking={ranking}
          />
        ))
      )}
    </section>
  );
}

function ApplicationLifecycleControls({
  application,
}: {
  application: DashboardSnapshot["applications"][number];
}) {
  const router = useRouter();
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  const readiness = application.readiness.activation;

  async function transition(action: "activate" | "pause" | "archive") {
    const ok = await executeCommand(
      {
        type: "application.lifecycle.transition",
        applicationId: asApplicationId(application.id),
        input: { action },
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  return (
    <section
      className="dashboard-snapshot__command-form"
      aria-label={`Lifecycle for ${application.name}`}
    >
      <h5>Onboarding: {application.onboardingState}</h5>
      {readiness.ready ? (
        <p role="status">Activation checklist complete.</p>
      ) : (
        <ul aria-label="Activation checklist">
          {readiness.issues.map((issue) => (
            <li key={`${issue.code}:${issue.path}`}>{issue.message}</li>
          ))}
        </ul>
      )}
      <div className="dashboard-snapshot__button-row">
        {application.status === "draft" || application.status === "paused" ? (
          <button
            type="button"
            className="dashboard-snapshot__button"
            data-command={`activate-${application.id}`}
            disabled={status.kind === "loading" || !readiness.ready}
            onClick={() => void transition("activate")}
          >
            Activate
          </button>
        ) : null}
        {application.status === "active" ? (
          <button
            type="button"
            className="dashboard-snapshot__button"
            data-command={`pause-${application.id}`}
            disabled={status.kind === "loading"}
            onClick={() => void transition("pause")}
          >
            Pause
          </button>
        ) : null}
        {application.status !== "retired" ? (
          <button
            type="button"
            className="dashboard-snapshot__button dashboard-snapshot__button--danger"
            data-command={`archive-${application.id}`}
            disabled={status.kind === "loading"}
            onClick={() => void transition("archive")}
          >
            Archive
          </button>
        ) : null}
      </div>
      <p
        role="status"
        aria-live="polite"
        className="dashboard-snapshot__status"
      >
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </section>
  );
}

export function DashboardCommands({
  snapshot,
}: {
  snapshot: DashboardSnapshot;
}) {
  return (
    <section className="dashboard-snapshot__commands">
      <CreateApplicationControls />

      <section className="dashboard-snapshot__card">
        <h3>Applications</h3>
        <div className="dashboard-snapshot__application-grid">
          {snapshot.applications.map((application) => (
            <article
              key={application.id}
              className="dashboard-snapshot__card dashboard-snapshot__application-command-card"
            >
              <h4>{application.name}</h4>
              <p>{application.slug}</p>
              <ApplicationConfigurationForm
                applicationId={application.id}
                initialConfiguration={application.configuration}
              />
              <ApplicationBudgetForm
                applicationId={application.id}
                initialMonthlyLimitMicros={application.monthlyLimitMicros}
              />
              <ApplicationControlsForm
                applicationId={application.id}
                initialControls={application.controls}
              />
              <ApplicationLifecycleControls application={application} />
              <OpportunityPlanningControls application={application} />
              <IntegrationConnectionControls application={application} />
              <ProductFeedbackControls applicationId={application.id} />
              <CustomerVoicePrivacyControls applicationId={application.id} />
              <MarketClaimControls applicationId={application.id} />
              <ScheduleControls application={application} />
              <MemoryProjectionControls applicationId={application.id} />
            </article>
          ))}
        </div>
      </section>

      <section className="dashboard-snapshot__card">
        <h3 id="dashboard-pending-approvals">Pending approvals</h3>
        {snapshot.pendingApprovals.length === 0 ? (
          <p role="status">No pending approvals currently.</p>
        ) : (
          <div className="dashboard-snapshot__pending-list">
            {snapshot.pendingApprovals.map((approval) => (
              <PendingApprovalCard
                key={`${approval.kind}-${approval.approvalId}-${approval.actionId ?? ""}`}
                approval={approval}
              />
            ))}
          </div>
        )}
      </section>
    </section>
  );
}
