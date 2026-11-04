"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  OperationalAlertRecoveryResolveResponseSchema,
  OperationalAlertTriageReadResponseSchema,
  PayloadOperatorCommandSchema,
  type OperationalAlertTriageReadResponse,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";

type Pending = {
  alertId: string;
  occurrenceCount: number;
  recoveryRunId: string;
  requestId: string;
  reason: string;
  outcomeUnknown: boolean;
};

function date(value: string | null): string {
  return value ? new Date(value).toLocaleString() : "—";
}

function display(value: string | number): string {
  return String(value);
}

export function OperatorOperationalAlerts({
  applicationId,
}: {
  applicationId: string;
}) {
  const [data, setData] = useState<OperationalAlertTriageReadResponse | null>(
    null,
  );
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const activeRequestId = useRef<string | null>(null);
  const attemptId = useRef(0);
  const readId = useRef(0);

  async function read() {
    const currentRead = ++readId.current;
    setError("");
    try {
      const command = PayloadOperatorCommandSchema.parse({
        type: "operational_alert.triage.read",
        applicationId,
        input: {},
      });
      const response = await submitLanternCommand(command);
      const body: unknown = await response.json();
      if (!response.ok) {
        const message =
          typeof body === "object" &&
          body !== null &&
          "message" in body &&
          typeof body.message === "string"
            ? body.message
            : `Could not load alerts (${String(response.status)})`;
        throw new Error(message);
      }
      const result =
        typeof body === "object" && body !== null && "result" in body
          ? OperationalAlertTriageReadResponseSchema.parse(body.result)
          : null;
      if (!result) throw new Error("Alert history response was incomplete");
      if (readId.current === currentRead) setData(result);
    } catch (cause) {
      if (readId.current === currentRead) {
        setError(
          cause instanceof Error
            ? cause.message
            : "Alert history is unavailable",
        );
      }
    }
  }

  useEffect(() => {
    activeRequestId.current = null;
    setPending(null);
    setData(null);
    setShowResolved(false);
    void read();
    return () => {
      readId.current += 1;
      attemptId.current += 1;
    };
  }, [applicationId]);

  async function resolve() {
    const intent = pending;
    if (!intent || busy) return;
    const currentAttempt = ++attemptId.current;
    activeRequestId.current = intent.requestId;
    setBusy(true);
    setNotice("");
    try {
      const command = PayloadOperatorCommandSchema.parse({
        type: "operational_alert.recovery.resolve",
        applicationId,
        input: {
          alertId: intent.alertId,
          occurrenceCount: intent.occurrenceCount,
          recoveryRunId: intent.recoveryRunId,
          requestId: intent.requestId,
          reason: intent.reason.trim(),
        },
      });
      const response = await submitLanternCommand(command);
      if (
        currentAttempt !== attemptId.current ||
        activeRequestId.current !== intent.requestId
      )
        return;
      if (!response.ok) {
        const body: unknown = await response.json().catch(() => null);
        if (response.status >= 500 || response.status === 408) {
          setPending({ ...intent, outcomeUnknown: true });
          setNotice(
            "Outcome unknown. Retry the saved request with its original details.",
          );
          return;
        }
        const message =
          typeof body === "object" &&
          body !== null &&
          "message" in body &&
          typeof body.message === "string"
            ? body.message
            : `Resolution rejected (${String(response.status)})`;
        activeRequestId.current = null;
        setPending(null);
        setNotice(message);
        await read();
        return;
      }
      const body: unknown = await response.json();
      const result =
        typeof body === "object" && body !== null && "result" in body
          ? OperationalAlertRecoveryResolveResponseSchema.safeParse(body.result)
          : null;
      if (!result?.success) {
        setPending({ ...intent, outcomeUnknown: true });
        setNotice(
          "The server returned an unrecognized success response. Retry the saved request to confirm its receipt.",
        );
        return;
      }
      activeRequestId.current = null;
      setPending(null);
      setNotice(
        result.data.replayed
          ? "The saved recovery receipt was confirmed."
          : "Recovery recorded and alert resolved.",
      );
      await read();
    } catch {
      if (
        currentAttempt === attemptId.current &&
        activeRequestId.current === intent.requestId
      ) {
        setPending({ ...intent, outcomeUnknown: true });
        setNotice(
          "Outcome unknown. Retry the saved request with its original details.",
        );
      }
    } finally {
      if (currentAttempt === attemptId.current) setBusy(false);
    }
  }

  if (error && !data)
    return <p role="alert">Alert history unavailable: {error}</p>;
  if (!data) return <p aria-live="polite">Loading alert history…</p>;
  const recoveriesByAlert = new Map(
    data.candidates.map((item) => [
      `${item.alertId}:${String(item.occurrenceCount)}`,
      item.recoveries,
    ]),
  );
  const openAlerts = data.alerts.filter((alert) => alert.status === "open");
  const resolvedAlerts = data.alerts.filter((alert) => alert.status !== "open");
  const visibleAlerts = showResolved ? data.alerts : openAlerts;

  return (
    <section className="space-y-5" aria-labelledby="alerts-title">
      <header>
        <h1 id="alerts-title" className="text-2xl font-semibold">
          Operational alerts
        </h1>
        <p>Failed runs and verified recovery evidence for this application.</p>
        <p className="text-sm text-lantern-muted">
          {openAlerts.length} open alerts · {resolvedAlerts.length} resolved
          alerts in the loaded history. Showing up to 200 alerts and 200
          recovery receipts.
        </p>
      </header>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      <button
        type="button"
        aria-expanded={showResolved}
        aria-controls="operational-alert-list"
        className="rounded border border-lantern-line-strong px-3 py-2 text-sm underline underline-offset-4"
        onClick={() => setShowResolved((value) => !value)}
      >
        {showResolved ? "Hide" : "Show"} resolved alerts (
        {resolvedAlerts.length})
      </button>
      {visibleAlerts.length === 0 ? (
        <>
          <p>No open operational alerts for this application.</p>
          <ul id="operational-alert-list" />
        </>
      ) : (
        <ul id="operational-alert-list" className="space-y-4">
          {visibleAlerts.map((alert) => {
            const available =
              recoveriesByAlert.get(
                `${alert.id}:${String(alert.occurrenceCount)}`,
              ) ?? [];
            const currentIntent =
              pending?.alertId === alert.id &&
              pending.occurrenceCount === alert.occurrenceCount
                ? pending
                : null;
            const inputsFrozen = busy || currentIntent?.outcomeUnknown === true;
            return (
              <li
                key={alert.id}
                className="rounded-lg border border-lantern-line p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-semibold">{alert.kind}</h2>
                  <span>
                    {alert.status} · {alert.severity}
                  </span>
                </div>
                <p className="mt-2">{alert.message}</p>
                <dl className="mt-3 grid gap-1 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="inline font-medium">First seen: </dt>
                    <dd className="inline">{date(alert.firstSeenAt)}</dd>
                  </div>
                  <div>
                    <dt className="inline font-medium">Latest occurrence: </dt>
                    <dd className="inline">
                      {date(alert.lastSeenAt)} (occurrence{" "}
                      {alert.occurrenceCount})
                    </dd>
                  </div>
                  <div>
                    <dt className="inline font-medium">Resolved: </dt>
                    <dd className="inline">{date(alert.resolvedAt)}</dd>
                  </div>
                </dl>
                {alert.runId && (
                  <p className="mt-2">
                    <Link
                      className="underline"
                      href={`/applications/${encodeURIComponent(applicationId)}/runs/${encodeURIComponent(alert.runId)}`}
                    >
                      Open failed run evidence
                    </Link>
                  </p>
                )}
                {alert.kind !== "agent_run.permanent_failure" ? (
                  <p className="mt-3 text-sm">
                    This alert type is inspect only. Follow its recorded
                    guidance.
                  </p>
                ) : alert.status !== "open" ? (
                  <p className="mt-3 text-sm">
                    Resolved recovery remains in immutable audit history.
                  </p>
                ) : available.length === 0 ? (
                  <p className="mt-3 text-sm">
                    No completed, matching recovery evidence is available.
                  </p>
                ) : (
                  <form
                    className="mt-4 space-y-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (
                        currentIntent?.occurrenceCount !== alert.occurrenceCount
                      )
                        return;
                      void resolve();
                    }}
                  >
                    <label className="block text-sm">
                      Verified recovery run
                      <select
                        className="mt-1 block w-full rounded border p-2"
                        disabled={inputsFrozen}
                        value={currentIntent?.recoveryRunId ?? ""}
                        onChange={(event) => {
                          if (currentIntent?.outcomeUnknown) return;
                          const recoveryRunId = event.target.value;
                          if (recoveryRunId) {
                            const next = {
                              alertId: alert.id,
                              occurrenceCount: alert.occurrenceCount,
                              recoveryRunId,
                              requestId: crypto.randomUUID(),
                              reason: "",
                              outcomeUnknown: false,
                            };
                            activeRequestId.current = next.requestId;
                            setPending(next);
                          } else {
                            activeRequestId.current = null;
                            setPending(null);
                          }
                        }}
                      >
                        <option value="">Choose completed run</option>
                        {available.map((candidate) => (
                          <option key={candidate.id} value={candidate.id}>
                            {candidate.role} · {candidate.capability} ·{" "}
                            {date(candidate.completedAt)} · {candidate.id}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block text-sm">
                      Resolution reason
                      <textarea
                        required
                        maxLength={500}
                        className="mt-1 block w-full rounded border p-2"
                        disabled={inputsFrozen}
                        value={currentIntent?.reason ?? ""}
                        onChange={(event) =>
                          setPending((value) =>
                            value?.alertId === alert.id && !value.outcomeUnknown
                              ? { ...value, reason: event.target.value }
                              : value,
                          )
                        }
                      />
                    </label>
                    <button
                      disabled={busy || !currentIntent?.reason.trim()}
                      className="rounded bg-lantern-moss px-3 py-2 text-white disabled:opacity-50"
                    >
                      {busy
                        ? "Resolving…"
                        : currentIntent?.outcomeUnknown
                          ? "Retry same resolution"
                          : "Resolve recovery"}
                    </button>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <section aria-labelledby="recovery-history-title" className="space-y-3">
        <h2 id="recovery-history-title" className="text-lg font-semibold">
          Recovery history
        </h2>
        {data.history.length === 0 ? (
          <p>No verified recoveries recorded.</p>
        ) : (
          <ul className="space-y-2">
            {data.history.map((receipt) => (
              <li
                key={receipt.id}
                className="rounded border border-lantern-line p-3 text-sm"
              >
                <p>
                  Verified {date(receipt.occurredAt)} · occurrence{" "}
                  {display(receipt.metadata.occurrenceCount)} · alert{" "}
                  {receipt.metadata.alertId}
                </p>
                <p>Reason: {receipt.metadata.reason}</p>
                <Link
                  className="mr-3 underline"
                  href={`/applications/${encodeURIComponent(applicationId)}/runs/${encodeURIComponent(receipt.metadata.originalRunId)}`}
                >
                  Failed run
                </Link>
                <Link
                  className="underline"
                  href={`/applications/${encodeURIComponent(applicationId)}/runs/${encodeURIComponent(receipt.metadata.recoveryRunId)}`}
                >
                  Recovery run
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
