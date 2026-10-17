"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  AppTweakCreditReconciliationInputSchema,
  ApplicationIdSchema,
  type AppTweakCreditSummary,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint.js";

export function AppTweakCredits({
  summary,
}: {
  summary: AppTweakCreditSummary | null | undefined;
}) {
  if (!summary)
    return (
      <p>
        AppTweak credit accounting unavailable. Configure an application-scoped
        connection and monthly credit limit before collecting.
      </p>
    );
  return (
    <section aria-label="AppTweak credit allowance" className="space-y-2">
      <p>
        UTC monthly project allowance: {summary.limitCredits} credits. Used:{" "}
        {summary.usedCredits}; held: {summary.heldCredits}; available:{" "}
        {summary.availableCredits ?? "unknown — collection blocked"}.
      </p>
      <p>
        Period: {summary.periodStart} – {summary.periodEnd}. These are quota
        units, not currency or the provider account balance. Configure
        appTweakMonthlyCreditLimit in application configuration (absent/0
        disables collection).
      </p>
      {summary.blocked && (
        <p role="alert">
          Credit accounting unresolved. Further AppTweak calls are blocked until
          reviewed.
        </p>
      )}
      {summary.unresolvedCalls.map((call) => (
        <CreditReconciliation
          key={`${call.runId}:${call.expectedSha256}`}
          call={call}
          applicationId={summary.applicationId}
        />
      ))}
      {summary.unresolvedCallCount > summary.unresolvedCalls.length && (
        <p>
          Showing the newest {summary.unresolvedCalls.length} of{" "}
          {summary.unresolvedCallCount} unresolved calls. Resolve these and
          refresh for more.
        </p>
      )}
    </section>
  );
}

function CreditReconciliation({
  call,
  applicationId,
}: {
  call: AppTweakCreditSummary["unresolvedCalls"][number];
  applicationId: string;
}) {
  const router = useRouter();
  const operation = useRef<PayloadOperatorCommand | null>(null);
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [message, setMessage] = useState("");
  let buttonLabel = "Record verified accounting";
  if (operation.current) buttonLabel = "Retry same attestation";
  if (pending) buttonLabel = "Recording…";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || sent) return;
    const form = new FormData(event.currentTarget);
    try {
      if (!operation.current)
        operation.current = {
          type: "apptweak.credits.reconcile",
          applicationId: ApplicationIdSchema.parse(applicationId),
          input: AppTweakCreditReconciliationInputSchema.parse({
            requestId: crypto.randomUUID(),
            runId: call.runId,
            expectedSha256: call.expectedSha256,
            actualCredits: form.get("actualCredits"),
            sourceReference: form.get("sourceReference"),
            reason: form.get("reason"),
          }),
        };
      inFlight.current = true;
      setPending(true);
      const response = await submitLanternCommand(operation.current);
      if (!response.ok)
        throw new Error(
          `Credit reconciliation refused (${response.status}). Refresh to inspect current accounting before starting a new attestation.`,
        );
      setSent(true);
      setMessage(
        "Accounting attestation recorded. The original paid call will not be retried.",
      );
      router.refresh();
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Credit reconciliation unavailable",
      );
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  return (
    <div className="rounded border p-3">
      <p>
        Run {call.runId}: {call.reason}; reserved {call.reservedCredits},
        reported {call.reportedCredits ?? "unknown"} credits.
      </p>
      {call.reconciliationAllowed ? (
        <form
          onSubmit={submit}
          aria-label={`Reconcile credits for ${call.runId}`}
        >
          <fieldset
            disabled={pending || sent || operation.current !== null}
            className="space-y-2"
          >
            <label>
              Verified actual credits{" "}
              <input
                name="actualCredits"
                required
                pattern="0|[1-9][0-9]*"
                defaultValue={call.reportedCredits ?? ""}
              />
            </label>
            <label>
              Usage statement reference{" "}
              <input name="sourceReference" required maxLength={500} />
            </label>
            <label>
              Accounting reason{" "}
              <input name="reason" required maxLength={2000} />
            </label>
            <label>
              <input type="checkbox" required />I verified the charge
              independently; this is a human attestation, not provider proof.
            </label>
          </fieldset>
          <button type="submit" disabled={pending || sent}>
            {buttonLabel}
          </button>
        </form>
      ) : (
        <p>
          Wait for the original run to stop and its call deadline to pass before
          reconciling unknown usage.
        </p>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
