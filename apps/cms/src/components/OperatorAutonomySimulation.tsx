"use client";

import { useRef, useState, type SyntheticEvent, type ReactNode } from "react";
import { z } from "zod";
import {
  AudienceClassSchema,
  CapabilityAutonomyImpactClassSchema,
  DraftPolicySimulationResultSchema,
  autonomyPreviewFromSimulation,
  PayloadOperatorCommandSchema,
  type CapabilityAutonomyPolicyRevision,
  type AutonomyEvaluation,
  type CapabilityKillControl,
  type DraftPolicySimulationResult,
} from "@lantern/contracts";
import { sendLanternCommand } from "../operator-ui/command-response";
import {
  OperatorLedgerCompleteness,
  type LedgerDiagnosticExpectation,
} from "./OperatorLedgerCompleteness";

function ledgerExpectation(
  result: DraftPolicySimulationResult,
  evaluation: AutonomyEvaluation,
  periodDays: number | null,
): LedgerDiagnosticExpectation {
  return {
    applicationId: result.applicationId,
    capability: result.proposal.capability,
    actionType: result.proposal.actionType,
    policyRevisionId: evaluation.policyRevisionId,
    policySha256: evaluation.policySha256,
    asOf: result.proposal.requestedAt,
    periodDays,
    windowStart:
      periodDays === null
        ? null
        : new Date(
            Date.parse(result.proposal.requestedAt) - periodDays * 86_400_000,
          ).toISOString(),
  };
}

const ResponseSchema = z
  .object({ result: DraftPolicySimulationResultSchema })
  .strict();

export function OperatorAutonomySimulation({
  applicationId,
  capability,
  actionType,
  activeRevision,
  drafts,
  externalActionsEnabled,
  killControl,
}: {
  applicationId: string;
  capability: string;
  actionType: string;
  activeRevision: CapabilityAutonomyPolicyRevision | null;
  drafts: readonly CapabilityAutonomyPolicyRevision[];
  externalActionsEnabled: boolean;
  killControl: CapabilityKillControl | null;
}) {
  const [result, setResult] = useState<DraftPolicySimulationResult | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const inFlight = useRef(false);
  const available = drafts.filter(
    (draft) =>
      draft.status === "draft" &&
      draft.applicationId === applicationId &&
      draft.policy.capability === capability &&
      draft.policy.actionType === actionType,
  );
  const resultScoped =
    result !== null &&
    result.applicationId === applicationId &&
    result.proposal.capability === capability &&
    result.proposal.actionType === actionType;
  const fresh =
    result === null ||
    (result.applicationId === applicationId &&
      result.proposal.capability === capability &&
      result.proposal.actionType === actionType &&
      available.some(
        (draft) =>
          draft.id === result.draftRevision.id &&
          draft.policySha256 === result.draftRevision.policySha256,
      ) &&
      result.currentEvaluation.policyRevisionId ===
        (activeRevision?.id ?? null) &&
      result.currentEvaluation.policySha256 ===
        (activeRevision?.policySha256 ?? null) &&
      result.controls.externalActionsEnabled === externalActionsEnabled &&
      result.controls.capabilityKilled === (killControl?.killed ?? false) &&
      result.controls.capabilityKillRequestId ===
        (killControl?.requestId ?? null));

  let ledgerDetails: ReactNode = null;
  if (
    result &&
    resultScoped &&
    (result.currentEvaluation.constraints.ledgerCompleteness !== undefined ||
      result.draftEvaluation.constraints.ledgerCompleteness !== undefined)
  ) {
    if (!fresh)
      ledgerDetails = (
        <p>
          Ledger diagnostic snapshot is stale relative to current workspace
          policy or controls. Run simulation again before verifying its
          period/window.
        </p>
      );
    else
      ledgerDetails = (
        <>
          <OperatorLedgerCompleteness
            raw={result.currentEvaluation.constraints.ledgerCompleteness}
            label="Current policy"
            expected={ledgerExpectation(
              result,
              result.currentEvaluation,
              activeRevision?.policy.rollingSpendCeiling?.periodDays ?? null,
            )}
          />
          <OperatorLedgerCompleteness
            raw={result.draftEvaluation.constraints.ledgerCompleteness}
            label="Draft policy"
            expected={ledgerExpectation(
              result,
              result.draftEvaluation,
              result.draftRevision.policy.rollingSpendCeiling?.periodDays ??
                null,
            )}
          />
        </>
      );
  }

  async function simulate(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    setResult(null);
    setMessage("");
    const values = new FormData(event.currentTarget);
    let failureMessage =
      "Check the draft selection and proposal inputs, including evidence JSON.";
    const draft = available.find(
      (revision) => revision.id === values.get("simulationDraft"),
    );
    if (!draft) {
      setMessage("Select a scoped saved draft.");
      return;
    }
    try {
      const text = (name: string) => {
        const value = values.get(name);
        if (value === null) return "";
        if (typeof value !== "string") throw new Error("Expected text input");
        return value;
      };
      const evidence: unknown = JSON.parse(text("simulationEvidence"));
      const command = PayloadOperatorCommandSchema.parse({
        type: "capability_autonomy.draft.simulate",
        applicationId,
        revisionId: draft.id,
        input: {
          requestId: crypto.randomUUID(),
          expectedPolicySha256: draft.policySha256,
          proposal: {
            capability,
            actionType,
            impactClass: text("simulationImpact"),
            riskClass:
              text("simulationRisk").trim() === ""
                ? NaN
                : Number(text("simulationRisk")),
            reversible: values.has("simulationReversible"),
            ...(text("simulationSpend").trim() !== ""
              ? { proposedSpendMicros: text("simulationSpend") }
              : {}),
            audienceClass: text("simulationAudience"),
            ...(text("simulationSize").trim() !== ""
              ? { audienceSize: Number(text("simulationSize")) }
              : {}),
            evidence,
          },
        },
      });
      if (command.type !== "capability_autonomy.draft.simulate")
        throw new Error("Invalid simulation command");
      inFlight.current = true;
      setBusy(true);
      failureMessage =
        "The command endpoint could not complete this read. Refresh and try again.";
      const response = await sendLanternCommand(command);
      failureMessage = response.ok
        ? "The response could not be verified against the selected draft and proposal. Refresh the workspace."
        : `The command endpoint rejected this read (HTTP ${String(response.status)}). Refresh the saved draft.`;
      const parsed = ResponseSchema.safeParse(response.body);
      if (
        !response.ok ||
        !parsed.success ||
        parsed.data.result.requestId !== command.input.requestId ||
        parsed.data.result.applicationId !== applicationId ||
        parsed.data.result.draftRevision.id !== draft.id ||
        parsed.data.result.draftRevision.policySha256 !== draft.policySha256 ||
        JSON.stringify(parsed.data.result.draftRevision.policy) !==
          JSON.stringify(draft.policy)
      ) {
        throw new Error("Unverified simulation result");
      }
      const proposal = autonomyPreviewFromSimulation(parsed.data.result);
      if (JSON.stringify(proposal) !== JSON.stringify(command.input.proposal))
        throw new Error("Mismatched simulated proposal");
      setResult(parsed.data.result);
    } catch {
      setMessage(
        `Simulation failed. ${failureMessage} No authority or action was created.`,
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <section
      className="rounded-xl border bg-white p-4 space-y-3 text-sm"
      aria-label="Draft policy simulation"
    >
      <h3 className="font-semibold">Simulate a saved draft</h3>
      <p>
        Read-only, hypothetical comparison. This does not activate a draft,
        create approvals, reserve money or dispatch anything. Callers supply
        canonical evidence IDs; the server resolves public records and
        timestamps. Billed-tool rolling spend is checked only when canonical
        accounting is complete; unsupported or unclassified exposure refuses.
      </p>
      <form
        onSubmit={(event) => void simulate(event)}
        onChange={() => setResult(null)}
      >
        <fieldset disabled={busy} className="space-y-2">
          <label className="block">
            Saved draft{" "}
            <select name="simulationDraft" required defaultValue="">
              <option value="" disabled>
                Select a draft
              </option>
              {available.map((draft) => (
                <option key={draft.id} value={draft.id}>
                  v{draft.version} — {draft.id}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            Hypothetical impact{" "}
            <select name="simulationImpact" defaultValue="external_mutation">
              {CapabilityAutonomyImpactClassSchema.options.map((impact) => (
                <option key={impact}>{impact}</option>
              ))}
            </select>
          </label>
          <label className="block">
            Hypothetical risk{" "}
            <input
              name="simulationRisk"
              type="number"
              min={0}
              max={4}
              step={1}
              defaultValue={0}
              required
            />
          </label>
          <label className="block">
            <input name="simulationReversible" type="checkbox" defaultChecked />
            Reversible action
          </label>
          <label className="block">
            Proposed spend (integer USD micros; blank = undeclared)
            <input name="simulationSpend" defaultValue="0" />
          </label>
          <label className="block">
            Audience class{" "}
            <select name="simulationAudience" defaultValue="internal">
              {AudienceClassSchema.options.map((audience) => (
                <option key={audience}>{audience}</option>
              ))}
            </select>
          </label>
          <label className="block">
            Audience size (blank = undeclared)
            <input
              name="simulationSize"
              type="number"
              min={0}
              step={1}
              defaultValue={0}
            />
          </label>
          <label className="block">
            Canonical public evidence IDs (JSON)
            <textarea name="simulationEvidence" defaultValue="[]" required />
          </label>
          <p>
            Each reference contains only id (an evidence UUID). The server
            resolves public records and timestamps for this application.
            Missing, private, expired or foreign references refuse the
            comparison; source claims are not proof of truth or relevance.
          </p>
          <button type="submit" className="border rounded px-3 py-2">
            Compare draft with current policy
          </button>
        </fieldset>
      </form>
      {message ? <p role="alert">{message}</p> : null}
      {result && resultScoped ? (
        <div role="status" className="space-y-2">
          {!fresh ? (
            <p role="alert">
              Policy state changed. Run simulation again before relying on this
              comparison.
            </p>
          ) : null}
          <p>
            Snapshot at {result.proposal.requestedAt}. Request ID:{" "}
            {result.requestId}
          </p>
          <p>
            Current policy {result.currentEvaluation.policyRevisionId ?? "none"}
            : {result.currentEvaluation.disposition}; reasons:{" "}
            {result.currentEvaluation.reasons.join(", ")}
          </p>
          <p>
            As if draft v{result.draftRevision.version} were active:{" "}
            {result.draftEvaluation.disposition}; reasons:{" "}
            {result.draftEvaluation.reasons.join(", ")}
          </p>
          <p>
            Authority increases:{" "}
            {result.authorityIncreases.length
              ? result.authorityIncreases.join(", ")
              : "none"}
          </p>
          <p>
            Advisory only — not permission to execute. Activation still requires
            a separate reviewed command.
          </p>
          <p>
            Rolling spend:{" "}
            {result.limitations.rollingSpendChecked
              ? "checked against the canonical ledger"
              : "not checked or unavailable"}
            .
          </p>
          {ledgerDetails}
          <p>
            Canonical public evidence at this snapshot:{" "}
            {result.evidenceSnapshot.references.length} resolved;{" "}
            {result.evidenceSnapshot.unavailableIds.length} unavailable.
            {!result.evidenceSnapshot.available
              ? " Evidence hydration unavailable."
              : ""}{" "}
            This is historical eligibility, not proof of truth, relevance or
            current permission.
          </p>
          <details>
            <summary>Canonical evidence identities and freshness</summary>
            <pre>{JSON.stringify(result.evidenceSnapshot, null, 2)}</pre>
          </details>
          <details>
            <summary>Compared policy constraints and identities</summary>
            <pre>
              {JSON.stringify(
                {
                  draftId: result.draftRevision.id,
                  draftDigest: result.draftRevision.policySha256,
                  currentDigest: result.currentEvaluation.policySha256,
                  current: result.currentEvaluation.constraints,
                  hypothetical: result.draftEvaluation.constraints,
                  controls: result.controls,
                },
                null,
                2,
              )}
            </pre>
          </details>
        </div>
      ) : null}
    </section>
  );
}
