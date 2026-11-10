"use client";
import { useRef, useState } from "react";
import type { SubmitEvent, ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ApplicationSetup } from "@lantern/db";
import { publicForumSourceProfile } from "@lantern/adapters/public-forum-source-profile";
import {
  appleAnalyticsReadScope,
  appleAppStoreConnectProvider,
  appTweakKeywordMetricsCapability,
  appTweakKeywordMetricsReadScope,
  appTweakProvider,
  appMarketProvider,
  appMarketAccountIdentity,
  appMarketAdapterRevision,
  appMarketCollectionCapability,
  appMarketReadScope,
  adportAdapterRevision,
  adportProvider,
  paidMediaCollectionCapability,
  paidMediaReadScope,
  asoConnectAccountIdentity,
  asoConnectAdapterRevision,
  asoConnectCapability,
  asoConnectMetadataReadScope,
  asoConnectMetadataWriteScope,
  asoConnectProvider,
  asoConnectPublicationCapability,
  asoConnectValidationScope,
  customerVoiceFeedProvider,
  customerVoiceFeedReadScope,
  ga4Provider,
  ga4ReadOnlyScope,
  googlePlayCloudStorageProvider,
  googlePlayCloudStorageReadScope,
  googlePlayConsoleProvider,
  googlePlayMcpProvider,
  googlePlayMcpAdapterRevision,
  googlePlayListingCollectionCapability,
  googlePlayListingPublicationCapability,
  googlePlayListingWriteScope,
  googlePlayEditCommitScope,
  googlePlayBundleUploadScope,
  googlePlayTrackWriteScope,
  googlePlayReleaseSubmissionCapability,
  googlePlayOpenTestingPromotionCapability,
  googlePlayReleaseLifecycleCollectionCapability,
  googlePlayPublisherScope,
  googlePlayReportingScope,
  posthogCollectionCapability,
  posthogEventDefinitionReadScope,
  posthogProjectReadScope,
  posthogProvider,
  posthogQueryReadScope,
  PosthogContractSchedulePreviewSchema,
  RepositoryCiCollectionQueueRequestSchema,
  searchConsoleProvider,
  searchConsoleReadOnlyScope,
  type ApplicationId,
  type CustomerVoicePrivacyRequest,
  type IntegrationConnectionId,
  type IdempotencyKey,
  type MarketClaimInput,
  marketScoutingCapability,
  publicForumProvider,
  publicForumReadScope,
  type MoneyMicros,
  type PayloadOperatorCommand,
  type PosthogContractSchedulePreview,
  type RepositoryBindingId,
  type RunScheduleId,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";
import {
  executeOperatorCommand,
  isOutcomeUnknown,
  messageFromResponseBody,
  runOperatorCommand,
  sendLanternCommand,
  type CommandStatus,
} from "../operator-ui/command-response";
import { Card } from "../operator-ui/card";
import { Confirm } from "../operator-ui/confirm";
import { ConfirmPanel } from "../operator-ui/confirm-panel";
import { formatUtcDateTime } from "../operator-ui/date-time";
import { EmptyState } from "../operator-ui/empty-state";
import { StatusPill } from "../operator-ui/status-pill";
import { AppTweakCredits } from "./AppTweakCredits";
import { ApplicationProfileForm } from "./ApplicationProfileForm";

type FormStatus = CommandStatus;

const fieldClass =
  "w-full rounded-xl border border-lantern-line-strong bg-white px-3 py-2 text-sm focus:border-lantern-moss focus:outline-none disabled:opacity-60";
const primaryButtonClass =
  "rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink disabled:cursor-not-allowed disabled:opacity-60";
const secondaryButtonClass =
  "rounded-md border border-lantern-line-strong bg-white px-3.5 py-2 text-sm font-semibold hover:bg-lantern-moss/5 disabled:cursor-not-allowed disabled:opacity-60";
const dangerButtonClass =
  "rounded-md bg-red-700 px-3.5 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-60";

export function OperatorSetup({
  setup,
  section,
}: {
  setup: ApplicationSetup;
  section?: string;
}) {
  return (
    <main className="space-y-4">
      <SetupSection id="profile" title="Profile" open={section === "profile"}>
        <ApplicationProfileForm key={setup.id} setup={setup} />
        <ApplicationLifecycleControls setup={setup} />
        <MarketClaimControls applicationId={setup.id} />
      </SetupSection>
      <SetupSection
        id="money"
        title="Money & controls"
        open={section === "money"}
      >
        <ApplicationBudgetForm
          applicationId={setup.id}
          initialMonthlyLimitMicros={setup.monthlyLimitMicros}
        />
        <ApplicationControlsForm
          applicationId={setup.id}
          initialControls={setup.controls}
        />
      </SetupSection>
      <SetupSection
        id="connections"
        title="Connections"
        open={section === "connections"}
      >
        <IntegrationConnectionControls setup={setup} />
        <AppTweakKeywordMetricsControls setup={setup} />
        <AppMarketControls setup={setup} />
        <RepositoryBindingControls setup={setup} />
      </SetupSection>
      <SetupSection
        id="schedules"
        title="Schedules"
        open={section === "schedules"}
      >
        <ScheduleControls setup={setup} />
        <PosthogContractScheduleControls setup={setup} />
        <AppMarketScanPlanControls setup={setup} />
        <MemoryProjectionControls applicationId={setup.id} />
      </SetupSection>
      <SetupSection
        id="dangerous"
        title="Dangerous"
        open={section === "dangerous"}
      >
        <ArchiveControls setup={setup} />
        <CustomerVoicePrivacyControls applicationId={setup.id} />
      </SetupSection>
    </main>
  );
}

function SetupSection({
  id,
  title,
  open,
  children,
}: {
  id: string;
  title: string;
  open: boolean;
  children: ReactNode;
}) {
  return (
    <details
      className="rounded-2xl border border-lantern-line bg-lantern-surface p-5 shadow-sm"
      {...(open ? { open: true } : {})}
    >
      <summary
        id={`setup-${id}`}
        className="cursor-pointer text-lg font-semibold tracking-tight"
      >
        {title}
      </summary>
      <div className="mt-4 space-y-6">{children}</div>
    </details>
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

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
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
    const ok = await runOperatorCommand(
      {
        type: "application.budget_limit.update",
        applicationId: asApplicationId(applicationId),
        input: { monthlyLimitMicros: asMoneyMicros(monthlyLimitMicros) },
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        void onSubmit(event);
      }}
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
        className={fieldClass}
      />
      <button
        type="submit"
        className={primaryButtonClass}
        data-command={`update-budget-${applicationId}`}
        disabled={status.kind === "loading"}
      >
        Update budget
      </button>
      <StatusMessage status={status} />
    </form>
  );
}

function ApplicationControlsForm({
  applicationId,
  initialControls,
}: {
  applicationId: string;
  initialControls: ApplicationSetup["controls"];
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
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  const turningOff =
    (initialControls.modelActionsEnabled && !modelActionsEnabled) ||
    (initialControls.externalActionsEnabled && !externalActionsEnabled) ||
    (initialControls.publishingEnabled && !publishingEnabled);

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status.kind === "loading") return;
    const ok = await runOperatorCommand(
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
    if (ok) router.refresh();
  }

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        void onSubmit(event);
      }}
      data-section={`command-controls-${applicationId}`}
    >
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">Execution controls</legend>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name={`command-control-model-${applicationId}`}
            checked={modelActionsEnabled}
            onChange={(event) => setModelActionsEnabled(event.target.checked)}
            disabled={status.kind === "loading"}
          />
          Model actions
        </label>
        <label className="flex items-center gap-2 text-sm">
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
        <label className="flex items-center gap-2 text-sm">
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
      {turningOff ? (
        <Confirm
          name="confirm-controls"
          label="I understand turning a control off stops in-flight work."
          checked={confirmed}
          onChange={setConfirmed}
        />
      ) : null}
      <button
        type="submit"
        className={primaryButtonClass}
        data-command={`update-controls-${applicationId}`}
        disabled={status.kind === "loading" || (turningOff && !confirmed)}
      >
        Update controls
      </button>
      <StatusMessage status={status} />
    </form>
  );
}

function ApplicationLifecycleControls({ setup }: { setup: ApplicationSetup }) {
  const router = useRouter();
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  const readiness = setup.readiness.activation;

  async function transition(action: "activate" | "pause") {
    const ok = await runOperatorCommand(
      {
        type: "application.lifecycle.transition",
        applicationId: asApplicationId(setup.id),
        input: { action },
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  return (
    <section className="space-y-3" aria-label={`Lifecycle for ${setup.name}`}>
      <h3 className="font-semibold">Onboarding: {setup.onboardingState}</h3>
      {readiness.ready ? (
        <p role="status">Activation checklist complete.</p>
      ) : (
        <ul
          aria-label="Activation checklist"
          className="list-disc pl-5 text-sm"
        >
          {readiness.issues.map((issue) => (
            <li key={`${issue.code}:${issue.path}`}>{issue.message}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        {setup.status === "draft" || setup.status === "paused" ? (
          <button
            type="button"
            className={primaryButtonClass}
            data-command={`activate-${setup.id}`}
            disabled={status.kind === "loading" || !readiness.ready}
            onClick={() => void transition("activate")}
          >
            Activate
          </button>
        ) : null}
        {setup.status === "active" ? (
          <button
            type="button"
            className={secondaryButtonClass}
            data-command={`pause-${setup.id}`}
            disabled={status.kind === "loading"}
            onClick={() => void transition("pause")}
          >
            Pause
          </button>
        ) : null}
      </div>
      <StatusMessage status={status} />
    </section>
  );
}

function ArchiveControls({ setup }: { setup: ApplicationSetup }) {
  const router = useRouter();
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  if (setup.status === "retired") return null;

  async function archive() {
    if (!confirmed) return;
    const ok = await runOperatorCommand(
      {
        type: "application.lifecycle.transition",
        applicationId: asApplicationId(setup.id),
        input: { action: "archive" },
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  return (
    <Card>
      <h3 className="font-semibold">Archive application</h3>
      <p className="mt-2 text-sm text-lantern-muted">
        Archiving retires this application. This does not delete evidence.
      </p>
      <div className="mt-4 space-y-3">
        <Confirm
          name="confirm-archive"
          label="I understand archiving retires this application."
          checked={confirmed}
          onChange={setConfirmed}
        />
        <button
          type="button"
          className={dangerButtonClass}
          data-command={`archive-${setup.id}`}
          disabled={status.kind === "loading" || !confirmed}
          onClick={() => void archive()}
        >
          Archive
        </button>
        <StatusMessage status={status} />
      </div>
    </Card>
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
    const ok = await runOperatorCommand(
      {
        type: `memory.projection.${operation}`,
        applicationId: asApplicationId(applicationId),
      },
      setStatus,
    );
    if (ok) router.refresh();
  }
  return (
    <section className="space-y-3" aria-label="Memory projection operations">
      <h3 className="font-semibold">Memory projection</h3>
      <div className="flex flex-wrap gap-2">
        {(["status", "retry", "rebuild"] as const).map((operation) => (
          <button
            key={operation}
            type="button"
            className={secondaryButtonClass}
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
      <StatusMessage status={status} />
    </section>
  );
}

function ScheduleControls({ setup }: { setup: ApplicationSetup }) {
  const router = useRouter();
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  // Resume and Run now can start provider/model work, so they confirm first;
  // Pause is the safe direction and stays immediate.
  const [confirming, setConfirming] = useState<{
    scheduleId: string;
    action: "resume" | "run";
  } | null>(null);
  const opportunityReview = setup.schedules.find(
    (schedule) => schedule.capability === "marketing.opportunity_review",
  );

  async function installOpportunityReview() {
    const ok = await runOperatorCommand(
      {
        type: "opportunity_review_cadence.install",
        applicationId: asApplicationId(setup.id),
        input: { requestId: crypto.randomUUID() },
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  async function setEnabled(
    schedule: ApplicationSetup["schedules"][number],
    enabled: boolean,
  ) {
    const ok = await runOperatorCommand(
      {
        type: "schedule.update",
        applicationId: asApplicationId(setup.id),
        scheduleId: asRunScheduleId(schedule.id),
        expectedVersion: schedule.version,
        input: { enabled },
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  // The server dedupes manual runs by request id, so one logical "Run now"
  // keeps its id while the outcome is unknown (see isOutcomeUnknown). A
  // definite 2xx or 4xx (not 408) ends it; replaying a rejected id would only repeat
  // the rejection. A retry after a lost response cannot start a second run.
  const runRequestIds = useRef(new Map<string, string>());

  async function runNow(scheduleId: string) {
    const requestId =
      runRequestIds.current.get(scheduleId) ?? crypto.randomUUID();
    runRequestIds.current.set(scheduleId, requestId);
    const outcome = await executeOperatorCommand(
      {
        type: "schedule.run_now",
        applicationId: asApplicationId(setup.id),
        scheduleId: asRunScheduleId(scheduleId),
        input: { requestId },
      },
      setStatus,
    );
    if (!isOutcomeUnknown(outcome)) runRequestIds.current.delete(scheduleId);
    if (outcome.ok) router.refresh();
  }

  return (
    <section className="space-y-3" aria-label="Application schedules">
      <h3 className="font-semibold">Schedules</h3>
      {!opportunityReview ? (
        <button
          type="button"
          className={primaryButtonClass}
          data-command={`install-opportunity-review-${setup.id}`}
          disabled={status.kind === "loading"}
          onClick={() => void installOpportunityReview()}
        >
          Install weekly opportunity review
        </button>
      ) : null}
      {setup.schedules.length === 0 ? (
        <EmptyState>No schedules are configured.</EmptyState>
      ) : (
        setup.schedules.map((schedule) => (
          <div
            key={schedule.id}
            className="flex flex-wrap items-center justify-between gap-2 text-sm"
          >
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{schedule.name}</span>
              <StatusPill
                label={schedule.enabled ? "Enabled" : "Paused"}
                tone={schedule.enabled ? "success" : "warning"}
              />
              <span className="text-lantern-muted">
                {schedule.cronExpression} {schedule.timezone}
                {schedule.enabled
                  ? ` · next ${formatUtcDateTime(schedule.nextRunAt)} UTC`
                  : ""}
              </span>
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={status.kind === "loading"}
                onClick={() => {
                  setConfirming(null);
                  if (schedule.enabled) void setEnabled(schedule, false);
                  else
                    setConfirming({
                      scheduleId: schedule.id,
                      action: "resume",
                    });
                }}
              >
                {schedule.enabled ? "Pause" : "Resume…"}
              </button>
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={status.kind === "loading" || !schedule.enabled}
                onClick={() =>
                  setConfirming({ scheduleId: schedule.id, action: "run" })
                }
              >
                Run now…
              </button>
            </div>
            {confirming?.scheduleId === schedule.id ? (
              <ConfirmPanel
                question={
                  confirming.action === "resume"
                    ? `Resume ${schedule.name}?`
                    : `Run ${schedule.name} now?`
                }
                detail="Scheduled work can call models or external providers when this application's kill switches allow it. Budgets and approvals still apply."
                confirmLabel={
                  confirming.action === "resume"
                    ? "Confirm resume"
                    : "Confirm run"
                }
                disabled={status.kind === "loading"}
                onConfirm={() => {
                  setConfirming(null);
                  if (confirming.action === "resume")
                    void setEnabled(schedule, true);
                  else void runNow(schedule.id);
                }}
                onCancel={() => setConfirming(null)}
              />
            ) : null}
          </div>
        ))
      )}
      <StatusMessage status={status} />
    </section>
  );
}

function PosthogContractScheduleControls({
  setup,
}: {
  setup: ApplicationSetup;
}) {
  const router = useRouter();
  const connections = setup.integrationConnections.filter(
    (connection) =>
      connection.provider === posthogProvider &&
      connection.scope === "application" &&
      connection.enabled,
  );
  const [connectionId, setConnectionId] = useState(connections[0]?.id ?? "");
  const selectedConnectionId = resolveSelectedConnectionId(
    connections,
    connectionId,
  );
  const [lookbackDays, setLookbackDays] = useState("28");
  const [freshnessHours, setFreshnessHours] = useState("48");
  const [consentCaveat, setConsentCaveat] = useState("");
  const [coverageCaveat, setCoverageCaveat] = useState("");
  const [preview, setPreview] = useState<PosthogContractSchedulePreview | null>(
    null,
  );
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  const retry = useRef<{ requestId: string; idempotencyKey: string } | null>(
    null,
  );

  function invalidatePreview() {
    setPreview(null);
    setConfirmed(false);
    retry.current = null;
  }

  function options() {
    return {
      connectionId: selectedConnectionId,
      lookbackDays: Number(lookbackDays),
      freshnessHours: Number(freshnessHours),
      consentCaveat: consentCaveat.trim(),
      coverageCaveat: coverageCaveat.trim(),
    };
  }

  async function requestPreview(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedConnectionId) {
      setStatus({ kind: "error", message: "Select a PostHog connection." });
      return;
    }
    setStatus({ kind: "loading" });
    try {
      const response = await submitLanternCommand({
        type: "posthog_contract_schedules.preview",
        applicationId: asApplicationId(setup.id),
        input: options(),
      });
      const body: unknown = await response.json();
      if (!response.ok) {
        setStatus({
          kind: "error",
          message: messageFromResponseBody(response.status, body),
        });
        return;
      }
      const parsed = PosthogContractSchedulePreviewSchema.parse(
        (body as { result?: unknown }).result,
      );
      setPreview(parsed);
      retry.current = null;
      setConfirmed(false);
      setStatus({
        kind: "success",
        message: "Review the collection changes below.",
      });
    } catch (error) {
      setStatus({
        kind: "error",
        message: error instanceof Error ? error.message : "Preview failed.",
      });
    }
  }

  async function apply() {
    if (!preview || !confirmed || status.kind === "loading") return;
    const attempt = retry.current ?? {
      requestId: crypto.randomUUID(),
      idempotencyKey: crypto.randomUUID(),
    };
    retry.current = attempt;
    setStatus({ kind: "loading" });
    try {
      const response = await submitLanternCommand(
        {
          type: "posthog_contract_schedules.apply",
          applicationId: asApplicationId(setup.id),
          input: {
            ...options(),
            requestId: attempt.requestId,
            expectedPlanSha256: preview.planSha256,
          },
        },
        asIdempotencyKey(attempt.idempotencyKey),
      );
      if (!response.ok) {
        const body: unknown = await response.json();
        if (response.status === 409) invalidatePreview();
        setStatus({
          kind: "error",
          message: messageFromResponseBody(response.status, body),
        });
        return;
      }
      retry.current = null;
      setPreview(null);
      setConfirmed(false);
      setStatus({ kind: "success", message: "Daily collection reconciled." });
      router.refresh();
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Collection setup failed.",
      });
    }
  }

  const contract = setup.configuration.analytics.posthogEventSchema;
  return (
    <section
      className="space-y-3 rounded-xl border border-lantern-line bg-lantern-paper/40 p-4"
      aria-label="PostHog contract collection"
    >
      <h3 className="font-display text-lg text-lantern-ink">
        PostHog event-contract collection
      </h3>
      <p className="text-sm text-lantern-muted">
        Preview and activate staggered daily UTC reads for declared events and
        ordered funnels. Removed definitions are paused, not deleted. PostHog
        observations remain descriptive, not experiment results.
      </p>
      {!contract ? (
        <EmptyState>
          Configure an application PostHog event schema first.
        </EmptyState>
      ) : connections.length === 0 ? (
        <EmptyState>
          Create and enable an application-scoped PostHog connection first.
        </EmptyState>
      ) : (
        <form
          onSubmit={(event) => {
            void requestPreview(event);
          }}
          className="grid gap-3 md:grid-cols-2"
        >
          <p className="md:col-span-2 text-sm">
            Contract {contract.version} · {contract.events.length} events ·{" "}
            {contract.funnels?.length ?? 0} funnels
          </p>
          {formLabel("Connection", `posthog-plan-connection-${setup.id}`)}
          <select
            id={`posthog-plan-connection-${setup.id}`}
            value={selectedConnectionId}
            onChange={(event) => {
              setConnectionId(event.target.value);
              invalidatePreview();
            }}
            disabled={status.kind === "loading"}
            className={fieldClass}
          >
            {connections.map((connection) => (
              <option key={connection.id} value={connection.id}>
                {connection.displayName} · project {connection.accountIdentity}
              </option>
            ))}
          </select>
          {formLabel("Lookback days", `posthog-plan-lookback-${setup.id}`)}
          <input
            id={`posthog-plan-lookback-${setup.id}`}
            type="number"
            min={1}
            max={90}
            value={lookbackDays}
            onChange={(event) => {
              setLookbackDays(event.target.value);
              invalidatePreview();
            }}
            required
            disabled={status.kind === "loading"}
            className={fieldClass}
          />
          {formLabel("Freshness hours", `posthog-plan-freshness-${setup.id}`)}
          <input
            id={`posthog-plan-freshness-${setup.id}`}
            type="number"
            min={1}
            max={168}
            value={freshnessHours}
            onChange={(event) => {
              setFreshnessHours(event.target.value);
              invalidatePreview();
            }}
            required
            disabled={status.kind === "loading"}
            className={fieldClass}
          />
          {formLabel("Consent caveat", `posthog-plan-consent-${setup.id}`)}
          <textarea
            id={`posthog-plan-consent-${setup.id}`}
            value={consentCaveat}
            onChange={(event) => {
              setConsentCaveat(event.target.value);
              invalidatePreview();
            }}
            maxLength={1000}
            required
            disabled={status.kind === "loading"}
            className={fieldClass}
          />
          {formLabel("Coverage caveat", `posthog-plan-coverage-${setup.id}`)}
          <textarea
            id={`posthog-plan-coverage-${setup.id}`}
            value={coverageCaveat}
            onChange={(event) => {
              setCoverageCaveat(event.target.value);
              invalidatePreview();
            }}
            maxLength={1000}
            required
            disabled={status.kind === "loading"}
            className={fieldClass}
          />
          <button
            type="submit"
            className={secondaryButtonClass}
            disabled={status.kind === "loading"}
          >
            Preview daily collection
          </button>
        </form>
      )}
      {preview ? (
        <div className="space-y-3 text-sm">
          <p>
            {preview.changes.filter((item) => item.action === "create").length}{" "}
            create ·{" "}
            {preview.changes.filter((item) => item.action === "update").length}{" "}
            update ·{" "}
            {preview.changes.filter((item) => item.action === "disable").length}{" "}
            pause
          </p>
          <details>
            <summary className="cursor-pointer">
              Inspect every event and schedule change
            </summary>
            <ul className="mt-2 max-h-64 space-y-1 overflow-auto">
              {preview.changes.map((change) => (
                <li key={change.name}>
                  {change.action}:{" "}
                  {change.funnelKey
                    ? `funnel ${change.funnelKey}`
                    : (change.event ?? change.name)}{" "}
                  · {change.cronExpression} UTC
                </li>
              ))}
            </ul>
          </details>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              disabled={status.kind === "loading"}
            />
            Activate the previewed daily provider reads for this application.
          </label>
          <button
            type="button"
            className={primaryButtonClass}
            disabled={!confirmed || status.kind === "loading"}
            onClick={() => void apply()}
          >
            Activate or reconcile collection
          </button>
        </div>
      ) : null}
      <StatusMessage status={status} />
    </section>
  );
}

function IntegrationConnectionControls({ setup }: { setup: ApplicationSetup }) {
  const router = useRouter();
  const [provider, setProvider] = useState("google-pagespeed-insights");
  const [displayName, setDisplayName] = useState("PageSpeed Insights");
  const [accountIdentity, setAccountIdentity] = useState("default");
  const [secretRef, setSecretRef] = useState("LANTERN_PAGESPEED_API_KEY");
  const [portfolio, setPortfolio] = useState(false);
  const [repairConnectionId, setRepairConnectionId] = useState<string | null>(
    null,
  );
  const repairAttempt = useRef<{
    connectionId: string;
    idempotencyKey: IdempotencyKey;
  } | null>(null);
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function create(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const defaults = integrationProviderDefaults(provider.trim(), setup);
    const ok = await runOperatorCommand(
      {
        type: "integration_connection.create",
        applicationId: asApplicationId(setup.id),
        input: {
          enabled: false,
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
          manifestRevision: defaults.manifestRevision ?? "v1",
        },
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  async function setEnabled(connectionId: string, enabled: boolean) {
    const ok = await runOperatorCommand(
      {
        type: "integration_connection.enabled",
        applicationId: asApplicationId(setup.id),
        connectionId: asIntegrationConnectionId(connectionId),
        input: { enabled },
      },
      setStatus,
    );
    if (ok) router.refresh();
  }

  async function checkHealth(connectionId: string) {
    const ok = await runOperatorCommand(
      {
        type: "integration_connection.check",
        applicationId: asApplicationId(setup.id),
        input: { connectionId: asIntegrationConnectionId(connectionId) },
      },
      setStatus,
    );
    if (!ok) return;
    setStatus({ kind: "success", message: "Health check queued." });
    router.refresh();
  }

  function reviewPublicForumRepair(
    connection: ApplicationSetup["integrationConnections"][number],
  ) {
    if (
      connection.provider !== publicForumProvider ||
      connection.scope !== "application"
    )
      return;
    if (connection.enabled) {
      setStatus({
        kind: "error",
        message:
          "Disable this application-scoped public forum connection before reviewing its repair.",
      });
      setRepairConnectionId(null);
      return;
    }
    setStatus({ kind: "idle" });
    setRepairConnectionId(connection.id);
  }

  async function applyPublicForumRepair(
    connection: ApplicationSetup["integrationConnections"][number],
  ) {
    if (status.kind === "loading") return;
    if (
      connection.provider !== publicForumProvider ||
      connection.scope !== "application" ||
      connection.enabled ||
      repairConnectionId !== connection.id
    ) {
      setRepairConnectionId(null);
      setStatus({
        kind: "error",
        message:
          "Repair is available only after reloading a disabled application-scoped public forum connection.",
      });
      return;
    }
    const attempt =
      repairAttempt.current?.connectionId === connection.id
        ? repairAttempt.current
        : {
            connectionId: connection.id,
            idempotencyKey: asIdempotencyKey(crypto.randomUUID()),
          };
    repairAttempt.current = attempt;
    setStatus({ kind: "loading" });
    try {
      const response = await submitLanternCommand(
        {
          type: "integration_connection.update",
          applicationId: asApplicationId(setup.id),
          connectionId: asIntegrationConnectionId(connection.id),
          input: {
            accountIdentity: publicForumSourceProfile.origin,
            capabilities: [marketScoutingCapability],
            grantedScopes: [publicForumReadScope],
            secretRef: null,
            manifestRevision: publicForumSourceProfile.revision,
          },
        },
        attempt.idempotencyKey,
      );
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        // The status still classifies a response when its body is invalid.
      }
      if (!response.ok) {
        if (!isOutcomeUnknown({ ok: false, status: response.status }))
          repairAttempt.current = null;
        setStatus({
          kind: "error",
          message: messageFromResponseBody(response.status, body),
        });
        return;
      }
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Repair submission failed.",
      });
      return;
    }
    repairAttempt.current = null;
    setRepairConnectionId(null);
    setStatus({
      kind: "success",
      message:
        "Repair applied. The connection remains disabled with unchecked health.",
    });
    router.refresh();
  }

  return (
    <section
      className="space-y-4"
      aria-label={`Integrations for ${setup.name}`}
    >
      <h3 className="font-semibold">Provider connections</h3>
      <p className="text-sm text-lantern-muted">
        New connections are saved disabled. Saving does not check credentials or
        contact the provider. Enable and check health only after launch
        approval.
      </p>
      {setup.integrationConnections.length === 0 ? (
        <EmptyState>No connections configured.</EmptyState>
      ) : (
        setup.integrationConnections.map((connection) => (
          <article key={connection.id} className="space-y-2">
            <strong>{connection.displayName}</strong>
            <p className="text-sm text-lantern-muted">
              {connection.provider} · {connection.scope} ·{" "}
              {connection.accountIdentity}
            </p>
            <p className="text-xs text-lantern-muted">
              Secret source: {connection.secretRef ?? "none"}
            </p>
            <p className="text-xs text-lantern-muted">
              Health: {connection.healthStatus}
            </p>
            {connection.provider === publicForumProvider &&
            connection.scope === "application" ? (
              <div className="space-y-2">
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={status.kind === "loading"}
                  onClick={() => reviewPublicForumRepair(connection)}
                >
                  Review public forum repair
                </button>
                {repairConnectionId === connection.id && !connection.enabled ? (
                  <div
                    className="space-y-2 rounded-xl border border-lantern-line p-3"
                    aria-label={`Public forum repair preview ${connection.id}`}
                  >
                    <p className="text-sm font-semibold">Repair preview</p>
                    <p className="text-sm">
                      Origin: {publicForumSourceProfile.origin}
                    </p>
                    <p className="text-sm">
                      Capability: {marketScoutingCapability}
                    </p>
                    <p className="text-sm">
                      Granted scope: {publicForumReadScope}
                    </p>
                    <p className="text-sm">Secret: none</p>
                    <p className="text-sm">
                      Manifest revision: {publicForumSourceProfile.revision}
                    </p>
                    <p className="text-xs text-lantern-muted">
                      Applying leaves the connection disabled and health
                      unchecked. Enable and check health separately when ready.
                    </p>
                    <button
                      type="button"
                      className={primaryButtonClass}
                      disabled={status.kind === "loading"}
                      onClick={() => void applyPublicForumRepair(connection)}
                    >
                      Apply repair
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
            <div className="flex gap-2">
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={status.kind === "loading"}
                onClick={() =>
                  void setEnabled(connection.id, !connection.enabled)
                }
              >
                {connection.enabled ? "Disable" : "Enable"}
              </button>
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={status.kind === "loading" || !connection.enabled}
                onClick={() => void checkHealth(connection.id)}
              >
                Check health
              </button>
            </div>
          </article>
        ))
      )}
      <form
        onSubmit={(event) => {
          void create(event);
        }}
        className="space-y-3"
      >
        {formLabel("Provider", `integration-provider-${setup.id}`)}
        <input
          id={`integration-provider-${setup.id}`}
          value={provider}
          list={`integration-provider-options-${setup.id}`}
          onChange={(event) => {
            const next = event.target.value;
            setProvider(next);
            const defaults = integrationProviderDefaults(next, setup);
            setDisplayName(defaults.displayName);
            setAccountIdentity(defaults.accountIdentity);
            setSecretRef(defaults.secretRef);
            if (defaults.applicationOnly) setPortfolio(false);
          }}
          required
          className={fieldClass}
        />
        <datalist id={`integration-provider-options-${setup.id}`}>
          <option value="google-pagespeed-insights" />
          <option value={ga4Provider} />
          <option value={searchConsoleProvider} />
          <option value={posthogProvider} />
          <option value={appleAppStoreConnectProvider} />
          <option value={appTweakProvider} />
          <option value={appMarketProvider} />
          <option value={asoConnectProvider} />
          <option value={googlePlayConsoleProvider} />
          <option value={googlePlayCloudStorageProvider} />
          <option value={customerVoiceFeedProvider} />
          <option value={publicForumProvider} />
          <option value={adportProvider} />
        </datalist>
        {formLabel("Display name", `integration-name-${setup.id}`)}
        <input
          id={`integration-name-${setup.id}`}
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
          required
          className={fieldClass}
        />
        {formLabel("Account identity", `integration-account-${setup.id}`)}
        <input
          id={`integration-account-${setup.id}`}
          value={accountIdentity}
          onChange={(event) => setAccountIdentity(event.target.value)}
          required
          className={fieldClass}
        />
        {provider.trim() === publicForumProvider ? (
          <p className="text-xs text-lantern-muted">
            Enter the exact HTTPS origin of the public forum, for example
            https://permies.com. This connection requests only public_forum.read
            and marketing.scout access; no secret is needed. It is saved
            disabled.
          </p>
        ) : null}
        {formLabel(
          "Secret environment reference",
          `integration-secret-${setup.id}`,
        )}
        <input
          id={`integration-secret-${setup.id}`}
          value={secretRef}
          onChange={(event) => setSecretRef(event.target.value)}
          placeholder="PROVIDER_API_KEY"
          className={fieldClass}
        />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={portfolio}
            disabled={
              integrationProviderDefaults(provider.trim(), setup)
                .applicationOnly
            }
            onChange={(event) => setPortfolio(event.target.checked)}
          />{" "}
          Explicitly share across this company portfolio
        </label>
        <button
          type="submit"
          className={primaryButtonClass}
          disabled={status.kind === "loading"}
        >
          Save disabled connection
        </button>
      </form>
      <StatusMessage status={status} />
    </section>
  );
}

function integrationProviderDefaults(
  provider: string,
  setup: ApplicationSetup,
): {
  displayName: string;
  accountIdentity: string;
  secretRef: string;
  capabilities: string[];
  grantedScopes: string[];
  applicationOnly: boolean;
  manifestRevision?: string;
} {
  if (provider === publicForumProvider)
    return {
      displayName: "Public forum reader",
      accountIdentity: publicForumSourceProfile.origin,
      secretRef: "",
      capabilities: [marketScoutingCapability],
      grantedScopes: [publicForumReadScope],
      applicationOnly: true,
      manifestRevision: publicForumSourceProfile.revision,
    };
  if (provider === adportProvider)
    return {
      displayName: "Paid-media reports (adport)",
      accountIdentity: "adport://google/accounts/",
      secretRef: "LANTERN_ADPORT_CREDENTIALS_JSON",
      capabilities: [paidMediaCollectionCapability],
      grantedScopes: [paidMediaReadScope],
      applicationOnly: true,
      manifestRevision: adportAdapterRevision,
    };
  if (provider === ga4Provider)
    return {
      displayName: "Google Analytics 4",
      accountIdentity: setup.configuration.analytics.ga4PropertyId
        ? `properties/${setup.configuration.analytics.ga4PropertyId}`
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
        setup.configuration.analytics.searchConsoleSiteUrl ??
        (setup.configuration.hosts.primary
          ? `https://${setup.configuration.hosts.primary}/`
          : "sc-domain:"),
      secretRef: "LANTERN_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON",
      capabilities: ["measurement.collect.search_console"],
      grantedScopes: [searchConsoleReadOnlyScope],
      applicationOnly: true,
    };
  if (provider === posthogProvider)
    return {
      displayName: "PostHog product analytics",
      accountIdentity: "",
      secretRef: "LANTERN_POSTHOG_API_KEY_JSON",
      capabilities: [posthogCollectionCapability],
      grantedScopes: [
        posthogQueryReadScope,
        posthogProjectReadScope,
        posthogEventDefinitionReadScope,
      ],
      applicationOnly: true,
    };
  if (provider === appleAppStoreConnectProvider)
    return {
      displayName: "Apple App Store Connect",
      accountIdentity: setup.configuration.stores.appleAppId
        ? `apps/${setup.configuration.stores.appleAppId}/analyticsReportRequests/`
        : "apps//analyticsReportRequests/",
      secretRef: "LANTERN_APP_STORE_CONNECT_API_KEY_JSON",
      capabilities: ["measurement.collect.store_reports"],
      grantedScopes: [appleAnalyticsReadScope],
      applicationOnly: true,
    };
  if (provider === appTweakProvider)
    return {
      displayName: "AppTweak ASO intelligence",
      accountIdentity: "accounts/lantern",
      secretRef: "LANTERN_APPTWEAK_API_KEY",
      capabilities: [appTweakKeywordMetricsCapability],
      grantedScopes: [appTweakKeywordMetricsReadScope],
      applicationOnly: true,
    };
  if (provider === appMarketProvider)
    return {
      displayName: "Public Apple market",
      accountIdentity: appMarketAccountIdentity,
      secretRef: "",
      capabilities: [appMarketCollectionCapability],
      grantedScopes: [appMarketReadScope],
      applicationOnly: true,
      manifestRevision: appMarketAdapterRevision,
    };
  if (provider === asoConnectProvider)
    return {
      displayName: "ASO Connect App Store publishing",
      accountIdentity: setup.configuration.packageIdentifiers.iosBundleId
        ? asoConnectAccountIdentity(
            setup.configuration.packageIdentifiers.iosBundleId,
          )
        : "bundleIds/",
      secretRef: "LANTERN_APP_STORE_CONNECT_API_KEY_JSON",
      capabilities: [asoConnectCapability, asoConnectPublicationCapability],
      grantedScopes: [
        asoConnectValidationScope,
        asoConnectMetadataReadScope,
        asoConnectMetadataWriteScope,
      ],
      applicationOnly: true,
      manifestRevision: asoConnectAdapterRevision,
    };
  if (provider === googlePlayConsoleProvider)
    return {
      displayName: "Google Play Console",
      accountIdentity: setup.configuration.stores.googlePlayPackage
        ? `applications/${setup.configuration.stores.googlePlayPackage}`
        : "applications/",
      secretRef: "LANTERN_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
      capabilities: [
        "measurement.collect.store_reports",
        "evidence.collect.customer_voice",
      ],
      grantedScopes: [googlePlayReportingScope, googlePlayPublisherScope],
      applicationOnly: true,
    };
  if (provider === googlePlayMcpProvider)
    return {
      displayName: "Google Play listing and release operations",
      accountIdentity: setup.configuration.stores.googlePlayPackage
        ? `applications/${setup.configuration.stores.googlePlayPackage}`
        : "applications/",
      secretRef: "LANTERN_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
      capabilities: [
        googlePlayListingCollectionCapability,
        googlePlayListingPublicationCapability,
        googlePlayReleaseSubmissionCapability,
        googlePlayOpenTestingPromotionCapability,
        googlePlayReleaseLifecycleCollectionCapability,
      ],
      grantedScopes: [
        googlePlayPublisherScope,
        googlePlayListingWriteScope,
        googlePlayBundleUploadScope,
        googlePlayTrackWriteScope,
        googlePlayEditCommitScope,
      ],
      applicationOnly: true,
      manifestRevision: googlePlayMcpAdapterRevision,
    };
  if (provider === googlePlayCloudStorageProvider)
    return {
      displayName: "Google Play monthly exports",
      accountIdentity: setup.configuration.stores.googlePlayPackage
        ? `buckets/pubsite_prod_rev_/applications/${setup.configuration.stores.googlePlayPackage}`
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

function AppTweakKeywordMetricsControls({
  setup,
}: {
  setup: ApplicationSetup;
}) {
  const router = useRouter();
  const connections = setup.integrationConnections.filter(
    (connection) => connection.provider === appTweakProvider,
  );
  const [connectionId, setConnectionId] = useState(connections[0]?.id ?? "");
  const selectedConnectionId = resolveSelectedConnectionId(
    connections,
    connectionId,
  );
  const [keywords, setKeywords] = useState("");
  const [country, setCountry] = useState("us");
  const [language, setLanguage] = useState("en");
  const [device, setDevice] = useState<"iphone" | "ipad" | "android">(
    setup.configuration.stores.appleAppId ? "iphone" : "android",
  );
  const [maxCreditCost, setMaxCreditCost] = useState("401");
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  const retryIdempotencyKey = useRef<string | null>(null);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const connection = connections.find(
      (item) => item.id === selectedConnectionId,
    );
    if (!connection) {
      setStatus({ kind: "error", message: "Select an AppTweak connection." });
      return;
    }
    const idempotencyKey = retryIdempotencyKey.current ?? crypto.randomUUID();
    retryIdempotencyKey.current = idempotencyKey;
    setStatus({ kind: "loading" });
    try {
      await submitCheckedCommand({
        type: "apptweak_keyword_metrics_collection.queue",
        applicationId: asApplicationId(setup.id),
        input: {
          connectionId: asIntegrationConnectionId(connection.id),
          idempotencyKey: asIdempotencyKey(idempotencyKey),
          accountIdentity: connection.accountIdentity,
          keywords: keywords
            .split(",")
            .map((keyword) => keyword.trim())
            .filter(Boolean),
          country,
          language,
          device,
          maxCreditCost: Number(maxCreditCost),
          freshnessDays: 14,
        },
      });
      retryIdempotencyKey.current = null;
      setStatus({ kind: "success", message: "ASO keyword collection queued." });
      router.refresh();
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Unable to queue collection.",
      });
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-lantern-line bg-lantern-paper/40 p-4">
      <div>
        <h3 className="font-display text-lg text-lantern-ink">
          ASO keyword intelligence
        </h3>
        <p className="text-sm text-lantern-muted">
          AppTweak estimates are stored as expiring source claims, never as
          facts.
        </p>
        <AppTweakCredits summary={setup.appTweakCredits} />
      </div>
      {connections.length === 0 ? (
        <EmptyState>
          Create an application-scoped AppTweak connection first.
        </EmptyState>
      ) : (
        <form
          data-section={`apptweak-keywords-${setup.id}`}
          onSubmit={(event) => {
            void submit(event);
          }}
          className="grid gap-3 md:grid-cols-2"
        >
          {formLabel("Connection", `apptweak-connection-${setup.id}`)}
          <select
            id={`apptweak-connection-${setup.id}`}
            value={selectedConnectionId}
            onChange={(event) => setConnectionId(event.target.value)}
            disabled={status.kind === "loading"}
            className={fieldClass}
          >
            {connections.map((connection) => (
              <option key={connection.id} value={connection.id}>
                {connection.displayName}
              </option>
            ))}
          </select>
          {formLabel(
            "Keywords (comma separated, max 10)",
            `apptweak-keywords-${setup.id}`,
          )}
          <input
            id={`apptweak-keywords-${setup.id}`}
            value={keywords}
            onChange={(event) => setKeywords(event.target.value)}
            required
            disabled={status.kind === "loading"}
            className={fieldClass}
          />
          {formLabel("Country", `apptweak-country-${setup.id}`)}
          <input
            id={`apptweak-country-${setup.id}`}
            value={country}
            onChange={(event) => setCountry(event.target.value)}
            required
            className={fieldClass}
          />
          {formLabel("Language", `apptweak-language-${setup.id}`)}
          <input
            id={`apptweak-language-${setup.id}`}
            value={language}
            onChange={(event) => setLanguage(event.target.value)}
            required
            className={fieldClass}
          />
          {formLabel("Device", `apptweak-device-${setup.id}`)}
          <select
            id={`apptweak-device-${setup.id}`}
            value={device}
            onChange={(event) => setDevice(event.target.value as typeof device)}
            className={fieldClass}
          >
            <option value="iphone">iPhone</option>
            <option value="ipad">iPad</option>
            <option value="android">Android</option>
          </select>
          {formLabel(
            "Maximum provider credits",
            `apptweak-credits-${setup.id}`,
          )}
          <input
            id={`apptweak-credits-${setup.id}`}
            type="number"
            min="31"
            max="10000"
            value={maxCreditCost}
            onChange={(event) => setMaxCreditCost(event.target.value)}
            required
            className={fieldClass}
          />
          <div className="md:col-span-2 flex items-center gap-3">
            <button
              type="submit"
              disabled={status.kind === "loading"}
              className={primaryButtonClass}
            >
              {status.kind === "loading"
                ? "Queueing…"
                : "Collect keyword metrics"}
            </button>
            {status.kind === "success" || status.kind === "error" ? (
              <p className="text-sm text-lantern-muted">{status.message}</p>
            ) : null}
          </div>
        </form>
      )}
    </section>
  );
}

function AppMarketControls({ setup }: { setup: ApplicationSetup }) {
  const router = useRouter();
  const connections = setup.integrationConnections.filter(
    (connection) => connection.provider === appMarketProvider,
  );
  const [connectionId, setConnectionId] = useState(connections[0]?.id ?? "");
  const selectedConnectionId = resolveSelectedConnectionId(
    connections,
    connectionId,
  );
  const [keyword, setKeyword] = useState("");
  const [country, setCountry] = useState("US");
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  const retryIdempotencyKey = useRef<string | null>(null);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const connection = connections.find(
      (item) => item.id === selectedConnectionId,
    );
    if (!connection) {
      setStatus({ kind: "error", message: "Select an app-market connection." });
      return;
    }
    const idempotencyKey = retryIdempotencyKey.current ?? crypto.randomUUID();
    retryIdempotencyKey.current = idempotencyKey;
    setStatus({ kind: "loading" });
    try {
      await submitCheckedCommand({
        type: "app_market_collection.queue",
        applicationId: asApplicationId(setup.id),
        input: {
          connectionId: asIntegrationConnectionId(connection.id),
          idempotencyKey: asIdempotencyKey(idempotencyKey),
          country,
          freshnessDays: 7,
          operation: { kind: "market_map", keyword },
        },
      });
      retryIdempotencyKey.current = null;
      setStatus({ kind: "success", message: "Market map collection queued." });
      router.refresh();
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Unable to queue collection.",
      });
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-lantern-line bg-lantern-paper/40 p-4">
      <div>
        <h3 className="font-display text-lg text-lantern-ink">
          Public App Store market map
        </h3>
        <p className="text-sm text-lantern-muted">
          Collect bounded public Apple market evidence through app-market-mcp.
          Lantern stores the response as an immutable source claim.
        </p>
      </div>
      {connections.length === 0 ? (
        <EmptyState>
          Create an application-scoped app-market-mcp connection first.
        </EmptyState>
      ) : (
        <form
          data-section={`app-market-${setup.id}`}
          onSubmit={(event) => {
            void submit(event);
          }}
          className="grid gap-3 md:grid-cols-2"
        >
          {formLabel("Connection", `app-market-connection-${setup.id}`)}
          <select
            id={`app-market-connection-${setup.id}`}
            value={selectedConnectionId}
            onChange={(event) => setConnectionId(event.target.value)}
            disabled={status.kind === "loading"}
            className={fieldClass}
          >
            {connections.map((connection) => (
              <option key={connection.id} value={connection.id}>
                {connection.displayName}
              </option>
            ))}
          </select>
          {formLabel("Market keyword", `app-market-keyword-${setup.id}`)}
          <input
            id={`app-market-keyword-${setup.id}`}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            required
            maxLength={120}
            disabled={status.kind === "loading"}
            className={fieldClass}
          />
          {formLabel("Storefront country", `app-market-country-${setup.id}`)}
          <input
            id={`app-market-country-${setup.id}`}
            value={country}
            onChange={(event) => setCountry(event.target.value.toUpperCase())}
            required
            minLength={2}
            maxLength={2}
            disabled={status.kind === "loading"}
            className={fieldClass}
          />
          <div className="md:col-span-2 flex items-center gap-3">
            <button
              type="submit"
              disabled={status.kind === "loading"}
              className={primaryButtonClass}
            >
              {status.kind === "loading" ? "Queueing…" : "Collect market map"}
            </button>
            {status.kind === "success" || status.kind === "error" ? (
              <p className="text-sm text-lantern-muted">{status.message}</p>
            ) : null}
          </div>
        </form>
      )}
    </section>
  );
}

function AppMarketScanPlanControls({ setup }: { setup: ApplicationSetup }) {
  const router = useRouter();
  const connections = setup.integrationConnections.filter(
    (connection) => connection.provider === appMarketProvider,
  );
  const [connectionId, setConnectionId] = useState(connections[0]?.id ?? "");
  const selectedConnectionId = resolveSelectedConnectionId(
    connections,
    connectionId,
  );
  const [marketKeyword, setMarketKeyword] = useState("");
  const [keywords, setKeywords] = useState("");
  const [appIds, setAppIds] = useState(
    setup.configuration.stores.appleAppId ?? "",
  );
  const [studioId, setStudioId] = useState("");
  const [country, setCountry] = useState("US");
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  const requestId = useRef<string | null>(null);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !connections.some((connection) => connection.id === selectedConnectionId)
    ) {
      setStatus({ kind: "error", message: "Select an app-market connection." });
      return;
    }
    const stableRequestId = requestId.current ?? crypto.randomUUID();
    requestId.current = stableRequestId;
    setStatus({ kind: "loading" });
    try {
      await submitCheckedCommand({
        type: "app_market_scan_plan.install",
        applicationId: asApplicationId(setup.id),
        input: {
          requestId: stableRequestId,
          connectionId: asIntegrationConnectionId(selectedConnectionId),
          country,
          marketKeyword,
          keywords: commaSeparated(keywords),
          appIds: commaSeparated(appIds),
          studioId,
          freshnessDays: 14,
        },
      });
      requestId.current = null;
      setStatus({
        kind: "success",
        message: "Seven market scan templates installed.",
      });
      router.refresh();
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Unable to install scan plan.",
      });
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-lantern-line bg-lantern-paper/40 p-4">
      <div>
        <h3 className="font-display text-lg text-lantern-ink">
          App Store market scan plan
        </h3>
        <p className="text-sm text-lantern-muted">
          Install five recurring scans and two disabled release-checkpoint
          templates. Cadence remains editable below.
        </p>
      </div>
      {connections.length === 0 ? (
        <EmptyState>
          Create an application-scoped app-market-mcp connection first.
        </EmptyState>
      ) : (
        <form
          data-section={`app-market-scan-plan-${setup.id}`}
          onSubmit={(event) => {
            void submit(event);
          }}
          className="grid gap-3 md:grid-cols-2"
        >
          {formLabel("Connection", `app-market-plan-connection-${setup.id}`)}
          <select
            id={`app-market-plan-connection-${setup.id}`}
            value={selectedConnectionId}
            onChange={(event) => setConnectionId(event.target.value)}
            disabled={status.kind === "loading"}
            className={fieldClass}
          >
            {connections.map((connection) => (
              <option key={connection.id} value={connection.id}>
                {connection.displayName}
              </option>
            ))}
          </select>
          {formLabel("Market keyword", `app-market-plan-market-${setup.id}`)}
          <input
            id={`app-market-plan-market-${setup.id}`}
            value={marketKeyword}
            onChange={(event) => setMarketKeyword(event.target.value)}
            required
            maxLength={100}
            disabled={status.kind === "loading"}
            className={fieldClass}
          />
          {formLabel(
            "Tracked keywords (comma-separated)",
            `app-market-plan-keywords-${setup.id}`,
          )}
          <input
            id={`app-market-plan-keywords-${setup.id}`}
            value={keywords}
            onChange={(event) => setKeywords(event.target.value)}
            required
            disabled={status.kind === "loading"}
            className={fieldClass}
          />
          {formLabel(
            "Apple app IDs (comma-separated)",
            `app-market-plan-apps-${setup.id}`,
          )}
          <input
            id={`app-market-plan-apps-${setup.id}`}
            value={appIds}
            onChange={(event) => setAppIds(event.target.value)}
            required
            disabled={status.kind === "loading"}
            className={fieldClass}
          />
          {formLabel("Studio Apple ID", `app-market-plan-studio-${setup.id}`)}
          <input
            id={`app-market-plan-studio-${setup.id}`}
            value={studioId}
            onChange={(event) => setStudioId(event.target.value)}
            required
            pattern="[0-9]{1,20}"
            disabled={status.kind === "loading"}
            className={fieldClass}
          />
          {formLabel(
            "Storefront country",
            `app-market-plan-country-${setup.id}`,
          )}
          <input
            id={`app-market-plan-country-${setup.id}`}
            value={country}
            onChange={(event) => setCountry(event.target.value.toUpperCase())}
            required
            minLength={2}
            maxLength={2}
            disabled={status.kind === "loading"}
            className={fieldClass}
          />
          <div className="md:col-span-2 flex items-center gap-3">
            <button
              type="submit"
              disabled={status.kind === "loading"}
              className={primaryButtonClass}
            >
              {status.kind === "loading"
                ? "Installing…"
                : "Install market scan plan"}
            </button>
            {status.kind === "success" || status.kind === "error" ? (
              <p className="text-sm text-lantern-muted">{status.message}</p>
            ) : null}
          </div>
        </form>
      )}
    </section>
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

  async function record(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const observedValue =
      event.currentTarget.querySelector<HTMLInputElement>(
        `#market-claim-observed-${applicationId}`,
      )?.value ?? observedAt;
    const publishedValue =
      event.currentTarget.querySelector<HTMLInputElement>(
        `#market-claim-published-${applicationId}`,
      )?.value ?? sourcePublishedAt;
    const observedDate = new Date(observedValue);
    const publishedDate = publishedValue ? new Date(publishedValue) : null;
    if (
      !observedValue ||
      Number.isNaN(observedDate.getTime()) ||
      (publishedDate !== null && Number.isNaN(publishedDate.getTime()))
    ) {
      setStatus({
        kind: "error",
        message: "Enter a valid observation and publication date.",
      });
      return;
    }
    const input: MarketClaimInput = {
      competitorName,
      productName: productName.trim() || null,
      claim,
      sourceUrl,
      sourceTitle: sourceTitle.trim() || null,
      observedAt: observedDate.toISOString(),
      sourcePublishedAt: publishedDate?.toISOString() ?? null,
      confidence: Number(confidence),
      freshnessDays: Number(freshnessDays),
    };
    const ok = await runOperatorCommand(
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
      onSubmit={(event) => {
        void record(event);
      }}
      className="space-y-3"
      aria-label="Record competitor source claim"
    >
      <strong>Record competitor source claim</strong>
      <p className="text-sm text-lantern-muted">
        This stores what a source claims as untrusted evidence, not as a
        verified company fact. Use a clean public URL; Google Play listing URLs
        may include only their canonical app ID query.
      </p>
      {formLabel("Competitor", `market-claim-competitor-${applicationId}`)}
      <input
        id={`market-claim-competitor-${applicationId}`}
        value={competitorName}
        onChange={(event) => setCompetitorName(event.target.value)}
        maxLength={200}
        required
        className={fieldClass}
      />
      {formLabel("Product (optional)", `market-claim-product-${applicationId}`)}
      <input
        id={`market-claim-product-${applicationId}`}
        value={productName}
        onChange={(event) => setProductName(event.target.value)}
        maxLength={200}
        className={fieldClass}
      />
      {formLabel("Exact source claim", `market-claim-text-${applicationId}`)}
      <textarea
        id={`market-claim-text-${applicationId}`}
        value={claim}
        onChange={(event) => setClaim(event.target.value)}
        maxLength={3_000}
        required
        className={fieldClass}
      />
      {formLabel("Public source URL", `market-claim-url-${applicationId}`)}
      <input
        id={`market-claim-url-${applicationId}`}
        type="url"
        value={sourceUrl}
        onChange={(event) => setSourceUrl(event.target.value)}
        required
        className={fieldClass}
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
        className={fieldClass}
      />
      {formLabel("Observed at", `market-claim-observed-${applicationId}`)}
      <input
        id={`market-claim-observed-${applicationId}`}
        type="datetime-local"
        value={observedAt}
        onChange={(event) => setObservedAt(event.target.value)}
        required
        className={fieldClass}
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
        className={fieldClass}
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
        className={fieldClass}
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
        className={fieldClass}
      />
      <button
        type="submit"
        className={primaryButtonClass}
        disabled={status.kind === "loading"}
      >
        Queue source claim
      </button>
      <StatusMessage status={status} />
    </form>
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
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function apply(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirmed) return;
    const input: CustomerVoicePrivacyRequest = {
      requestId: crypto.randomUUID(),
      evidenceId: evidenceId.trim(),
      action,
      reason: reason.trim(),
    };
    const ok = await runOperatorCommand(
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
      setConfirmed(false);
      router.refresh();
    }
  }

  return (
    <form
      onSubmit={(event) => {
        void apply(event);
      }}
      className="space-y-3"
      aria-label="Apply customer voice privacy request"
    >
      <strong>Customer voice privacy request</strong>
      <p className="text-sm text-lantern-muted">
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
        className={fieldClass}
      />
      {formLabel("Action", `customer-voice-privacy-action-${applicationId}`)}
      <select
        id={`customer-voice-privacy-action-${applicationId}`}
        value={action}
        onChange={(event) =>
          setAction(event.target.value as "redact" | "delete")
        }
        className={fieldClass}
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
        className={fieldClass}
      />
      <Confirm
        name="confirm-privacy"
        label="I understand this privacy request cannot restore operational content."
        checked={confirmed}
        onChange={setConfirmed}
      />
      <button
        type="submit"
        className={dangerButtonClass}
        disabled={status.kind === "loading" || !confirmed}
      >
        Apply privacy request
      </button>
      <StatusMessage status={status} />
    </form>
  );
}

type RepositoryBinding = ApplicationSetup["repositoryBindings"][number];

/**
 * One logical UI operation keeps its request id across failed or ambiguous
 * submissions and only drops it after confirmed success. Changing the
 * payload starts a new logical operation, so the server never sees one
 * request id with two contents from this form.
 */
function useRetainedCommand() {
  const router = useRouter();
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  const retained = useRef<{ fingerprint: string; requestId: string } | null>(
    null,
  );

  async function submit(
    payload: unknown,
    build: (requestId: string) => PayloadOperatorCommand,
    successMessage: string,
  ) {
    if (status.kind === "loading") return;
    const fingerprint = JSON.stringify(payload);
    const attempt =
      retained.current?.fingerprint === fingerprint
        ? retained.current
        : { fingerprint, requestId: crypto.randomUUID() };
    retained.current = attempt;
    let command: PayloadOperatorCommand;
    try {
      command = build(attempt.requestId);
    } catch (error) {
      setStatus({
        kind: "error",
        message: error instanceof Error ? error.message : "Invalid request",
      });
      return;
    }
    const ok = await runOperatorCommand(command, setStatus, {
      onConflict: () => router.refresh(),
    });
    if (!ok) return;
    retained.current = null;
    setStatus({ kind: "success", message: successMessage });
    router.refresh();
  }

  return { status, submit, busy: status.kind === "loading" };
}

function RepositoryBindingControls({ setup }: { setup: ApplicationSetup }) {
  const connections = setup.repositoryConnections;
  const [chosenConnectionId, setConnectionId] = useState("");
  // Eligible connections change on refresh while state persists; never keep
  // a selection that no longer matches an option.
  const connection =
    connections.find((item) => item.id === chosenConnectionId) ??
    connections[0];
  const [owner, setOwner] = useState("");
  const [name, setName] = useState("");
  const [branches, setBranches] = useState("main");
  const [workflows, setWorkflows] = useState("");
  const [issueProject, setIssueProject] = useState("");
  const create = useRetainedCommand();

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!connection) return;
    const input = {
      connectionId: asIntegrationConnectionId(connection.id),
      repositoryIdentity: connection.repositoryIdentity,
      owner: owner.trim(),
      name: name.trim(),
      allowedBaseBranches: commaSeparated(branches),
      allowedWorkflows: commaSeparated(workflows),
      issueProject: issueProject.trim() || null,
    };
    void create.submit(
      input,
      (requestId) => ({
        type: "repository_ci.binding.create",
        applicationId: asApplicationId(setup.id),
        input: { ...input, requestId },
      }),
      "Repository binding created.",
    );
  }

  return (
    <section
      className="space-y-3 rounded-xl border border-lantern-line bg-lantern-paper/40 p-4"
      aria-label="GitHub repositories"
    >
      <div>
        <h3 className="font-display text-lg text-lantern-ink">
          GitHub repositories
        </h3>
        <p className="text-sm text-lantern-muted">
          Bind repositories for read-only CI evidence. Identity comes from the
          connection&apos;s installation and repository id, never owner/name.
        </p>
      </div>
      {setup.repositoryBindings.length === 0 ? (
        <EmptyState>No repositories are bound.</EmptyState>
      ) : (
        <ul className="space-y-3">
          {setup.repositoryBindings.map((binding) => (
            <RepositoryBindingItem
              key={binding.id}
              applicationId={setup.id}
              binding={binding}
            />
          ))}
        </ul>
      )}
      {connections.length === 0 ? (
        <EmptyState>
          Create an enabled application-scoped GitHub connection whose identity
          names one repository and grants repository CI collection first.
        </EmptyState>
      ) : (
        <form onSubmit={submit} className="grid gap-3 md:grid-cols-2">
          <div className="md:col-span-2">
            {formLabel("Connection", `repository-connection-${setup.id}`)}
            <select
              id={`repository-connection-${setup.id}`}
              value={connection?.id ?? ""}
              onChange={(event) => setConnectionId(event.target.value)}
              disabled={create.busy}
              className={fieldClass}
            >
              {connections.map((connection) => (
                <option key={connection.id} value={connection.id}>
                  {connection.displayName} · {connection.repositoryIdentity}
                </option>
              ))}
            </select>
          </div>
          <RepositoryPolicyFields
            idPrefix={`repository-new-${setup.id}`}
            disabled={create.busy}
            values={{ owner, name, branches, workflows, issueProject }}
            setters={{
              owner: setOwner,
              name: setName,
              branches: setBranches,
              workflows: setWorkflows,
              issueProject: setIssueProject,
            }}
          />
          <button
            type="submit"
            className={primaryButtonClass}
            disabled={create.busy}
          >
            Bind repository
          </button>
        </form>
      )}
      <StatusMessage status={create.status} />
    </section>
  );
}

type PolicyField = "owner" | "name" | "branches" | "workflows" | "issueProject";

function RepositoryPolicyFields({
  idPrefix,
  disabled,
  values,
  setters,
}: {
  idPrefix: string;
  disabled: boolean;
  values: Record<PolicyField, string>;
  setters: Record<PolicyField, (value: string) => void>;
}) {
  const fields: { key: PolicyField; label: string; required: boolean }[] = [
    { key: "owner", label: "Owner (display)", required: true },
    { key: "name", label: "Name (display)", required: true },
    { key: "branches", label: "Allowed base branches", required: true },
    { key: "workflows", label: "Allowed workflows", required: false },
    { key: "issueProject", label: "Issue project", required: false },
  ];
  return fields.map((field) => (
    <div key={field.key}>
      {formLabel(field.label, `${idPrefix}-${field.key}`)}
      <input
        id={`${idPrefix}-${field.key}`}
        value={values[field.key]}
        onChange={(event) => setters[field.key](event.target.value)}
        required={field.required}
        disabled={disabled}
        className={fieldClass}
      />
    </div>
  ));
}

function RepositoryBindingItem({
  applicationId,
  binding,
}: {
  applicationId: string;
  binding: RepositoryBinding;
}) {
  const [owner, setOwner] = useState(binding.owner);
  const [name, setName] = useState(binding.name);
  const [branches, setBranches] = useState(
    binding.allowedBaseBranches.join(", "),
  );
  const [workflows, setWorkflows] = useState(
    binding.allowedWorkflows.join(", "),
  );
  const [issueProject, setIssueProject] = useState(binding.issueProject ?? "");
  // Re-seed edit fields from the server-normalized policy whenever the
  // version moves, without remounting (which would drop status messages).
  const [seededVersion, setSeededVersion] = useState(binding.version);
  if (seededVersion !== binding.version) {
    setSeededVersion(binding.version);
    setOwner(binding.owner);
    setName(binding.name);
    setBranches(binding.allowedBaseBranches.join(", "));
    setWorkflows(binding.allowedWorkflows.join(", "));
    setIssueProject(binding.issueProject ?? "");
  }
  const update = useRetainedCommand();
  const toggle = useRetainedCommand();
  const collect = useRetainedCommand();
  const busy = update.busy || toggle.busy || collect.busy;
  const bindingId = binding.id as RepositoryBindingId;
  const target = { applicationId: asApplicationId(applicationId), bindingId };

  function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = {
      expectedVersion: binding.version,
      owner: owner.trim(),
      name: name.trim(),
      allowedBaseBranches: commaSeparated(branches),
      allowedWorkflows: commaSeparated(workflows),
      issueProject: issueProject.trim() || null,
    };
    void update.submit(
      { bindingId, ...input },
      (requestId) => ({
        type: "repository_ci.binding.update",
        ...target,
        input: { ...input, requestId },
      }),
      "Repository policy saved.",
    );
  }

  function setEnabled() {
    const input = {
      expectedVersion: binding.version,
      enabled: !binding.enabled,
    };
    void toggle.submit(
      { bindingId, ...input },
      (requestId) => ({
        type: "repository_ci.binding.enabled",
        ...target,
        input: { ...input, requestId },
      }),
      input.enabled ? "Repository enabled." : "Repository disabled.",
    );
  }

  function queue() {
    void collect.submit(
      { bindingId, collect: true },
      (requestId) => ({
        type: "repository_ci.collection.queue",
        ...target,
        input: RepositoryCiCollectionQueueRequestSchema.parse({ requestId }),
      }),
      "Collection queued.",
    );
  }

  const collection = binding.collection;
  return (
    <li
      className="space-y-2 rounded-lg border border-lantern-line bg-white p-3 text-sm"
      data-repository-binding={binding.id}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <strong>
            {binding.owner}/{binding.name}
          </strong>{" "}
          · {binding.repositoryIdentity} · {binding.connectionDisplayName} ·{" "}
          {binding.enabled ? "enabled" : "disabled"} · v{binding.version}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            className={secondaryButtonClass}
            disabled={busy}
            onClick={setEnabled}
          >
            {binding.enabled ? "Disable" : "Enable"}
          </button>
          <button
            type="button"
            className={secondaryButtonClass}
            disabled={busy || !binding.enabled}
            onClick={queue}
          >
            Collect now
          </button>
        </div>
      </div>
      <p className="text-lantern-muted">
        Branches {binding.allowedBaseBranches.join(", ")} · Workflows{" "}
        {binding.allowedWorkflows.length > 0
          ? binding.allowedWorkflows.join(", ")
          : "all"}
        {binding.issueProject ? ` · Issues ${binding.issueProject}` : ""}
      </p>
      <p className="text-lantern-muted">
        Collection:{" "}
        {collection
          ? [
              collection.status,
              `last attempt ${collection.lastAttemptAt}`,
              collection.errorCode,
            ]
              .filter(Boolean)
              .join(" · ")
          : "never collected"}
        {binding.latestRun
          ? ` · latest run ${binding.latestRun.status} (${binding.latestRun.createdAt})`
          : ""}
      </p>
      <details>
        <summary className="cursor-pointer">Edit policy</summary>
        <form onSubmit={save} className="mt-2 grid gap-3 md:grid-cols-2">
          <RepositoryPolicyFields
            idPrefix={`repository-${binding.id}`}
            disabled={busy}
            values={{ owner, name, branches, workflows, issueProject }}
            setters={{
              owner: setOwner,
              name: setName,
              branches: setBranches,
              workflows: setWorkflows,
              issueProject: setIssueProject,
            }}
          />
          <button type="submit" className={primaryButtonClass} disabled={busy}>
            Save policy
          </button>
        </form>
      </details>
      <StatusMessage status={update.status} />
      <StatusMessage status={toggle.status} />
      <StatusMessage status={collect.status} />
    </li>
  );
}

function StatusMessage({ status }: { status: FormStatus }) {
  return (
    <p role="status" aria-live="polite" className="text-sm text-lantern-muted">
      {status.kind === "success" || status.kind === "error"
        ? status.message
        : ""}
    </p>
  );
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

function formatMicrosAsUsd(micros: string): string {
  const value = BigInt(micros);
  const dollars = value / 1_000_000n;
  const fraction = (value % 1_000_000n)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/, "");
  return fraction ? `${dollars.toString()}.${fraction}` : dollars.toString();
}

function parseUsdToMicros(usdText: string): string | null {
  const value = usdText.trim();
  if (!/^(?:\d+)(?:\.\d+)?$/.test(value)) return null;
  if (value.startsWith("-")) return null;
  const [dollarsText = "0", fractionalText = ""] = value.split(".");
  const fractionalDigits = fractionalText;
  if (fractionalDigits.length > 6) return null;
  const dollars = BigInt(dollarsText);
  const fractional = BigInt(fractionalDigits.padEnd(6, "0"));
  return (dollars * 1_000_000n + fractional).toString();
}

function commaSeparated(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function asMoneyMicros(value: string): MoneyMicros {
  return value as MoneyMicros;
}

function resolveSelectedConnectionId(
  connections: readonly { id: string }[],
  connectionId: string,
): string {
  return connections.some((item) => item.id === connectionId)
    ? connectionId
    : (connections[0]?.id ?? "");
}

function asApplicationId(value: string): ApplicationId {
  return value as ApplicationId;
}

function asIntegrationConnectionId(value: string): IntegrationConnectionId {
  return value as IntegrationConnectionId;
}

function asIdempotencyKey(value: string): IdempotencyKey {
  return value as IdempotencyKey;
}

function asRunScheduleId(value: string): RunScheduleId {
  return value as RunScheduleId;
}

async function submitCheckedCommand(
  command: PayloadOperatorCommand,
): Promise<void> {
  const { ok, status, body } = await sendLanternCommand(command);
  if (ok) return;
  throw new Error(messageFromResponseBody(status, body));
}
