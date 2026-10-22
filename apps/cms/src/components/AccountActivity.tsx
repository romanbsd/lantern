"use client";

import { useEffect, useRef, useState } from "react";
import {
  AccountResearchActivitySchema,
  AccountResearchQueueResponseSchema,
} from "@lantern/contracts";
import { AccountUsageResponseSchema } from "@lantern/contracts";
import {
  accountActivityPath,
  accountRequest,
  accountResearchPath,
  accountRunCancelPath,
  accountUsagePath,
  type AccountApplication,
} from "../account-client";
import { formatMicrosAsUsd } from "../operator-ui/money";

const readinessText = {
  ready: "Research is ready to request.",
  application_inactive: "This application is a draft or is not active yet.",
  company_paused: "The workspace is paused.",
  models_disabled: "Research models are disabled for this application.",
  controls_missing: "Workspace spending controls are not configured.",
  unfunded: "No workspace budget remains for new work.",
  platform_stopped: "Research is temporarily stopped by the platform.",
  capability_killed: "Research is temporarily disabled by the platform.",
  authority_revoked: "Workspace access is no longer available.",
  run_inactive: "This application is not currently accepting research.",
  research_in_progress: "A research job is already active in this workspace.",
  queue_unavailable: "The research queue is temporarily unavailable.",
} as const;

type Props = {
  application: AccountApplication;
  workspaceCompanyId: string;
  onSessionExpired: () => void;
};

export function AccountActivity({
  application,
  workspaceCompanyId,
  onSessionExpired,
}: Props) {
  const [activity, setActivity] = useState<ReturnType<
    typeof AccountResearchActivitySchema.parse
  > | null>(null);
  const [usage, setUsage] = useState<ReturnType<
    typeof AccountUsageResponseSchema.parse
  > | null>(null);
  const [objective, setObjective] = useState("");
  const [pending, setPending] = useState<{
    requestId: string;
    objective: string;
  } | null>(null);
  const [inFlight, setInFlight] = useState(false);
  const inFlightRef = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState("");
  const generation = useRef(0);

  async function refresh() {
    const current = ++generation.current;
    setRefreshing(true);
    setNotice("");
    try {
      const [activityResult, usageResult] = await Promise.all([
        accountRequest(accountActivityPath(application.id)),
        accountRequest(accountUsagePath(application.id)),
      ]);
      if (generation.current !== current) return;
      if (activityResult.status === 401 || usageResult.status === 401) {
        setActivity(null);
        setUsage(null);
        onSessionExpired();
        return;
      }
      if (!activityResult.ok || !usageResult.ok) {
        setActivity(null);
        setUsage(null);
        setNotice("Activity could not be refreshed. Please try again.");
        return;
      }
      const nextActivity = AccountResearchActivitySchema.parse(
        activityResult.value,
      );
      const nextUsage = AccountUsageResponseSchema.parse(usageResult.value);
      setActivity(nextActivity);
      setUsage(nextUsage);
    } catch {
      if (generation.current === current) {
        setActivity(null);
        setUsage(null);
        setNotice("Activity could not be refreshed. Please try again.");
      }
    } finally {
      if (generation.current === current) setRefreshing(false);
    }
  }

  useEffect(() => {
    generation.current++;
    setActivity(null);
    setUsage(null);
    setNotice("");
    void refresh();
    return () => {
      generation.current++;
    };
    // The parent keys this component by workspace and application.
  }, [workspaceCompanyId, application.id]);

  async function submitResearch() {
    if (inFlightRef.current) return;
    const request = pending ?? {
      requestId: crypto.randomUUID(),
      objective: objective.trim(),
    };
    if (!request.objective) return;
    inFlightRef.current = true;
    setInFlight(true);
    setPending(request);
    setNotice("");
    try {
      const result = await accountRequest(
        accountResearchPath(application.id),
        "POST",
        request,
      );
      if (result.status === 401) {
        setActivity(null);
        setUsage(null);
        onSessionExpired();
        return;
      }
      if (result.status === 400 || result.status === 409) {
        setPending(null);
        setNotice(
          result.status === 409
            ? "Research was not accepted because workspace or application state changed. Review readiness and submit a new request."
            : "The research request was not valid. Edit the objective and try again.",
        );
        return;
      }
      if (!result.ok) {
        setNotice(
          "The result is not confirmed. Retry the same request to safely check its status.",
        );
        return;
      }
      AccountResearchQueueResponseSchema.parse(result.value);
      setPending(null);
      setObjective("");
      setNotice("Research request recorded.");
      await refresh();
    } catch {
      setNotice(
        "The result is not confirmed. Retry the same request to safely check its status.",
      );
    } finally {
      inFlightRef.current = false;
      setInFlight(false);
    }
  }

  async function cancel(runId: string) {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setInFlight(true);
    setNotice("");
    try {
      const result = await accountRequest(
        accountRunCancelPath(application.id, runId),
        "POST",
        {},
      );
      if (result.status === 401) {
        setActivity(null);
        setUsage(null);
        onSessionExpired();
      } else if (
        result.status === 503 &&
        (result.value as { cancellationRecorded?: unknown } | undefined)
          ?.cancellationRecorded === true
      ) {
        await refresh();
        setNotice(
          "Cancellation was recorded, but queue cleanup is unavailable. Refresh to confirm the job state.",
        );
      } else if (!result.ok) {
        setNotice(
          "Cancellation could not be confirmed. Refresh and try again.",
        );
      } else {
        setNotice("Cancellation recorded.");
        await refresh();
      }
    } catch {
      setNotice("Cancellation could not be confirmed. Refresh and try again.");
    } finally {
      inFlightRef.current = false;
      setInFlight(false);
    }
  }

  const selectedUsage = usage?.applications.find(
    (entry) => entry.applicationId === application.id,
  );
  const spending = activity?.spending;

  return (
    <section
      className="space-y-5 rounded-xl border p-5"
      aria-label="Research activity"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold">Research activity</h3>
          <p className="text-sm text-lantern-ink/60">
            {activity?.readiness.reason
              ? readinessText[activity.readiness.reason]
              : "Loading current readiness…"}
          </p>
        </div>
        <button
          type="button"
          className="rounded border px-3 py-2"
          disabled={refreshing || inFlight}
          onClick={() => void refresh()}
        >
          {refreshing ? "Refreshing…" : "Refresh activity"}
        </button>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-lg bg-lantern-moss/5 p-4">
          <h4 className="font-medium">
            Workspace spending · current UTC month
          </h4>
          {spending ? (
            <dl className="mt-2 space-y-1 text-sm">
              <div className="flex justify-between gap-4">
                <dt>Committed (held + settled)</dt>
                <dd>{formatMicrosAsUsd(spending.committedMicros)}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt>Monthly limit</dt>
                <dd>
                  {spending.monthlyLimitMicros === null
                    ? "Unknown"
                    : formatMicrosAsUsd(spending.monthlyLimitMicros)}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt>Remaining (advisory)</dt>
                <dd>
                  {spending.remainingMicros === null
                    ? "Unknown"
                    : formatMicrosAsUsd(spending.remainingMicros)}
                </dd>
              </div>
              <p className="pt-1 text-xs text-lantern-ink/60">
                Period {spending.period}. A worker checks the application and
                workspace budget again before dispatch.
              </p>
            </dl>
          ) : (
            <p className="mt-2 text-sm">Current spending is unavailable.</p>
          )}
        </div>
        <div className="rounded-lg bg-lantern-moss/5 p-4">
          <h4 className="font-medium">Usage · lifetime</h4>
          {usage ? (
            <div className="mt-2 space-y-4 text-sm">
              <div>
                <h5 className="font-medium">Workspace lifetime</h5>
                <p>
                  Input {usage.workspace.tokens.inputTokens ?? "Unknown"} ·
                  output {usage.workspace.tokens.outputTokens ?? "Unknown"} ·
                  settled{" "}
                  {formatMicrosAsUsd(usage.workspace.costs.settledMicros)}· held
                  estimates{" "}
                  {formatMicrosAsUsd(usage.workspace.costs.heldEstimateMicros)}
                </p>
                <p className="text-xs text-lantern-ink/60">
                  Token coverage: {usage.workspace.tokenCoverage}.
                </p>
              </div>
              {selectedUsage ? (
                <dl className="mt-2 space-y-1 text-sm">
                  <h5 className="font-medium">{application.name} lifetime</h5>
                  <div className="flex justify-between gap-4">
                    <dt>Input tokens</dt>
                    <dd>{selectedUsage.tokens.inputTokens ?? "Unknown"}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt>Output tokens</dt>
                    <dd>{selectedUsage.tokens.outputTokens ?? "Unknown"}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt>Settled costs</dt>
                    <dd>
                      {formatMicrosAsUsd(selectedUsage.costs.settledMicros)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt>Held estimates</dt>
                    <dd>
                      {formatMicrosAsUsd(
                        selectedUsage.costs.heldEstimateMicros,
                      )}
                    </dd>
                  </div>
                  <p className="pt-1 text-xs text-lantern-ink/60">
                    Token coverage: {selectedUsage.tokenCoverage}. Settled costs
                    can include estimates. Settled provenance: Eve-reported{" "}
                    {formatMicrosAsUsd(
                      selectedUsage.costs.settledByProvenance.eveReportedMicros,
                    )}
                    , configured-rate estimate{" "}
                    {formatMicrosAsUsd(
                      selectedUsage.costs.settledByProvenance
                        .configuredRateEstimateMicros,
                    )}
                    , pre-call estimate{" "}
                    {formatMicrosAsUsd(
                      selectedUsage.costs.settledByProvenance
                        .precallEstimateMicros,
                    )}
                    , unknown{" "}
                    {formatMicrosAsUsd(
                      selectedUsage.costs.settledByProvenance.unknownMicros,
                    )}
                    .
                  </p>
                </dl>
              ) : (
                <p>Application usage is not yet recorded.</p>
              )}
            </div>
          ) : (
            <p className="mt-2 text-sm">Usage is unavailable.</p>
          )}
        </div>
      </div>

      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submitResearch();
        }}
      >
        <label className="block font-medium">
          Research objective
          <textarea
            className="mt-1 block w-full rounded border p-2"
            rows={3}
            maxLength={8000}
            value={pending?.objective ?? objective}
            disabled={Boolean(pending) || inFlight}
            onChange={(event) => setObjective(event.target.value)}
            required
          />
        </label>
        <button
          className="rounded bg-lantern-moss px-4 py-2 text-white disabled:opacity-50"
          disabled={
            inFlight ||
            (!pending && (!activity?.readiness.allowed || !objective.trim()))
          }
        >
          {pending
            ? inFlight
              ? "Checking request…"
              : "Retry same request"
            : "Request research"}
        </button>
        {pending ? (
          <p className="text-sm">
            The objective is frozen while this request’s result is uncertain.
          </p>
        ) : null}
      </form>

      {notice ? <p role="status">{notice}</p> : null}
      <div className="space-y-3">
        <h4 className="font-semibold">Latest research jobs</h4>
        {!activity ? (
          <p className="text-sm">No current activity snapshot.</p>
        ) : activity.runs.length ? (
          <ul className="space-y-3">
            {activity.runs.map((run) => (
              <li key={run.id} className="rounded-lg border p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="font-medium">{run.status}</p>
                    <p className="text-sm">{run.objective}</p>
                    <p className="text-xs text-lantern-ink/60">
                      Started {run.startedAt ?? "not started"} · created{" "}
                      {run.createdAt}
                      {run.completedAt ? ` · completed ${run.completedAt}` : ""}
                    </p>
                  </div>
                  {run.status === "queued" ||
                  run.status === "running" ||
                  run.status === "waiting" ? (
                    <button
                      type="button"
                      className="rounded border px-3 py-2"
                      disabled={inFlight}
                      onClick={() => void cancel(run.id)}
                    >
                      Cancel
                    </button>
                  ) : null}
                </div>
                {run.summary ? (
                  <p className="mt-3 whitespace-pre-wrap text-sm">
                    {run.summary}
                    {run.summaryTruncated ? " … (summary shortened)" : ""}
                  </p>
                ) : run.status === "completed" ? (
                  <p className="mt-3 text-sm text-lantern-ink/60">
                    No safe summary is available.
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm">No research jobs yet.</p>
        )}
        {activity?.hasMore ? (
          <p className="text-sm text-lantern-ink/60">
            Showing the latest 25 jobs. Older history is not shown here.
          </p>
        ) : null}
      </div>
    </section>
  );
}
