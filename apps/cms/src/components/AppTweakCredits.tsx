"use client";

import { useRef, useState, type SubmitEvent } from "react";
import { useRouter } from "next/navigation";
import { z } from "zod";
import {
  AppTweakCreditReconciliationInputSchema,
  AppTweakCreditReconciliationReceiptSchema,
  ApplicationIdSchema,
  type AppTweakCreditSummary,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";

type Command = Extract<
  PayloadOperatorCommand,
  { type: "apptweak.credits.reconcile" }
>;
const Receipt = z.object({ result: AppTweakCreditReconciliationReceiptSchema });
const Refusal = z.object({ error: z.string().min(1).max(200) });
const refusalMessages = new Map([
  [
    "apptweak.credit_reconciliation_stale",
    "Current accounting changed. Refresh before starting a new attestation.",
  ],
  [
    "apptweak.credit_reconciliation_conflict",
    "This request identity already has a different attestation. Refresh and review its accounting.",
  ],
  [
    "apptweak.credit_known_charge_cannot_decrease",
    "Known credits cannot be reduced. Check the verified actual charge.",
  ],
  [
    "apptweak.credit_call_still_running",
    "The original call is still running. Wait for it to stop and its deadline to pass.",
  ],
  [
    "apptweak.credit_application_not_found",
    "The application was not found. Reopen application setup.",
  ],
  [
    "apptweak.credit_call_not_found",
    "The credit call was not found. Refresh current accounting.",
  ],
  ["invalid_request", "Check the accounting input before submitting again."],
  ["unauthorized", "Sign in again before recording accounting."],
]);
const reasonLabels = {
  in_flight: "Call in progress or awaiting settlement",
  unknown_usage: "Usage unknown",
  credit_overrun: "Provider credit overrun",
  reconciliation_conflict: "Accounting evidence changed",
} satisfies Record<
  AppTweakCreditSummary["unresolvedCalls"][number]["reason"],
  string
>;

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
          key={call.runId}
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
  const operation = useRef<Command | null>(null);
  const inFlight = useRef(false);
  const [retained, setRetained] = useState<Command | null>(null);
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [message, setMessage] = useState("");
  const newAccounting =
    sent &&
    retained !== null &&
    retained.input.expectedSha256 !== call.expectedSha256;
  let buttonLabel = "Record verified accounting";
  if (retained) buttonLabel = "Retry same attestation";
  if (pending) buttonLabel = "Recording…";
  if (sent) buttonLabel = "Accounting recorded";
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || sent) return;
    const form = new FormData(event.currentTarget);
    let acknowledged = false;
    try {
      if (!operation.current) {
        const input = AppTweakCreditReconciliationInputSchema.safeParse({
          requestId: crypto.randomUUID(),
          runId: call.runId,
          expectedSha256: call.expectedSha256,
          actualCredits: form.get("actualCredits"),
          sourceReference: form.get("sourceReference"),
          reason: form.get("reason"),
        });
        if (!input.success)
          throw new Error(
            "Enter a whole credit count, a usage statement reference, and a non-empty accounting reason within the documented limits.",
          );
        operation.current = {
          type: "apptweak.credits.reconcile",
          applicationId: ApplicationIdSchema.parse(applicationId),
          input: input.data,
        };
        setRetained(operation.current);
      }
      const command = operation.current;
      inFlight.current = true;
      setPending(true);
      const response = await submitLanternCommand(command);
      if (!response.ok) {
        const refusal = Refusal.safeParse(await response.json());
        if (
          refusal.success &&
          response.status >= 400 &&
          response.status < 500
        ) {
          operation.current = null;
          setRetained(null);
        }
        throw new Error(
          refusal.success
            ? (refusalMessages.get(refusal.data.error) ??
                "The accounting request was rejected. Review current accounting before submitting.")
            : `Credit reconciliation refused (${String(response.status)}).`,
        );
      }
      const receipt = Receipt.safeParse(await response.json());
      if (
        !receipt.success ||
        receipt.data.result.runId !== command.input.runId ||
        receipt.data.result.requestId !== command.input.requestId ||
        receipt.data.result.actualCredits !== command.input.actualCredits
      )
        throw new Error(
          "Accounting acknowledgement could not be verified. Retry the same attestation.",
        );
      acknowledged = true;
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
      inFlight.current = acknowledged;
      setPending(false);
    }
  }
  return (
    <div className="rounded border p-3">
      <p>
        Run {call.runId}: {reasonLabels[call.reason]}; reserved{" "}
        {call.reservedCredits}, reported {call.reportedCredits ?? "unknown"}{" "}
        credits.
      </p>
      {call.reconciliationAllowed && !newAccounting && (
        <form
          onSubmit={(event) => {
            void submit(event);
          }}
          aria-label={`Reconcile credits for ${call.runId}`}
        >
          <fieldset
            disabled={pending || sent || retained !== null}
            className="space-y-2"
          >
            <label>
              Verified actual credits{" "}
              <input
                name="actualCredits"
                required
                defaultValue={call.reportedCredits ?? ""}
              />
            </label>
            <label>
              Usage statement reference{" "}
              <input name="sourceReference" required />
            </label>
            <label>
              Accounting reason <input name="reason" required />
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
      )}
      {!call.reconciliationAllowed && (
        <p>
          Wait for the original run to stop and its call deadline to pass before
          reconciling unknown usage.
        </p>
      )}
      {newAccounting && (
        <button
          type="button"
          disabled={!call.reconciliationAllowed}
          onClick={() => {
            operation.current = null;
            inFlight.current = false;
            setRetained(null);
            setSent(false);
            setMessage("");
          }}
        >
          Review new accounting
        </button>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
