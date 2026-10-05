"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { z } from "zod";
import {
  AutonomyLevels,
  AudienceClassSchema,
  CapabilityAutonomyImpactClassSchema,
  AutonomyEvaluationSchema,
  PayloadOperatorCommandSchema,
  PolicyDraftResultSchema,
  type AutonomyEvaluation,
  type CapabilityAutonomyPolicyRevision,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";

type DraftCommand = Extract<
  PayloadOperatorCommand,
  { type: "capability_autonomy.draft.create" }
>;
const DraftResponse = z.object({
  result: PolicyDraftResultSchema.extend({ replayed: z.boolean() }),
});
const PreviewResponse = z.object({ result: AutonomyEvaluationSchema });
const UNKNOWN = "Outcome unknown. Retry the saved draft request.";

async function send(command: PayloadOperatorCommand) {
  const response = await submitLanternCommand(command);
  const body: unknown = await response.json().catch(() => null);
  return { ok: response.ok, status: response.status, body };
}

export function OperatorAutonomyAuthoring({
  applicationId,
  capability,
  actionType,
  activeRevision,
}: {
  applicationId: string;
  capability: string;
  actionType: string;
  activeRevision: CapabilityAutonomyPolicyRevision | null;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<DraftCommand | null>(null);
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [evaluation, setEvaluation] = useState<AutonomyEvaluation | null>(null);
  const inFlight = useRef(false);
  const locked = busy || draft !== null;
  const previewLocked = busy || (draft !== null && !pending);

  function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked) return;
    const values = new FormData(event.currentTarget);
    const value = (name: string) => String(values.get(name) ?? "");
    const number = (name: string) =>
      value(name).trim() === "" ? Number.NaN : Number(value(name));
    try {
      const command = PayloadOperatorCommandSchema.parse({
        type: "capability_autonomy.draft.create",
        applicationId,
        input: {
          requestId: crypto.randomUUID(),
          reason: value("reason"),
          policy: {
            capability,
            actionType,
            autonomyLevel: value("level"),
            maxRiskClass: number("risk"),
            reversibleOnly: values.has("reversible"),
            permittedAudienceClasses: values.getAll("audiences"),
            maxAudienceSize:
              value("audienceSize") === "" ? null : number("audienceSize"),
            maxSpendPerActionMicros: value("spend"),
            rollingSpendCeiling:
              value("rolling") === ""
                ? null
                : {
                    ceilingMicros: value("rolling"),
                    periodDays: number("period"),
                  },
            timeWindows:
              value("windows").trim() === ""
                ? null
                : JSON.parse(value("windows")),
            evidence: {
              minimumCount: number("evidenceCount"),
              maxAgeSeconds: number("evidenceAge"),
            },
            effectiveFrom: value("effective"),
            expiresAt: value("expires"),
          },
        },
      });
      if (command.type !== "capability_autonomy.draft.create")
        throw new Error("Unexpected command");
      setDraft(command);
      setPending(false);
      setMessage("");
    } catch {
      setMessage(
        "Invalid policy. Check dates, audience, spend, time-window JSON and audit reason. No request was sent.",
      );
    }
  }

  async function save() {
    if (!draft || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const response = await send(draft);
      if (!response.ok) {
        if (response.status >= 500) throw new Error(UNKNOWN);
        setDraft(null);
        setPending(false);
        setMessage(
          `Draft rejected (${response.status}). Review again before retrying.`,
        );
        router.refresh();
        return;
      }
      const parsed = DraftResponse.safeParse(response.body);
      if (!parsed.success) throw new Error(UNKNOWN);
      const revision = parsed.data.result.revision;
      // Historical replay may already be active/retired. Confirm identity, not current status.
      // Both policy bodies are parsed by the same strict Zod shape, which
      // reconstructs their key order (including JSONB responses) before comparison.
      if (
        revision.applicationId !== applicationId ||
        revision.requestId !== draft.input.requestId ||
        revision.policy.capability !== capability ||
        revision.policy.actionType !== actionType ||
        JSON.stringify(revision.policy) !==
          JSON.stringify(draft.input.policy) ||
        revision.creationReason !== draft.input.reason
      )
        throw new Error(UNKNOWN);
      setDraft(null);
      setPending(false);
      setMessage(
        "Draft recorded. Refreshing current history; no authority was activated.",
      );
      router.refresh();
    } catch {
      setPending(true);
      setMessage(UNKNOWN);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || previewLocked) return;
    const values = new FormData(event.currentTarget);
    setEvaluation(null);
    try {
      const command = PayloadOperatorCommandSchema.parse({
        type: "capability_autonomy.preview",
        applicationId,
        input: {
          capability,
          actionType,
          impactClass: String(values.get("previewImpact")),
          riskClass: Number(values.get("previewRisk")),
          reversible: values.has("previewReversible"),
          proposedSpendMicros: String(values.get("previewSpend")),
          audienceClass: String(values.get("previewAudience")),
          audienceSize: Number(values.get("previewSize")),
          evidence: [],
        },
      });
      inFlight.current = true;
      setBusy(true);
      setMessage("");
      const response = await send(command);
      const parsed = PreviewResponse.safeParse(response.body);
      if (!response.ok || !parsed.success) {
        setMessage("Preview failed. No permission or action was created.");
        return;
      }
      setEvaluation(parsed.data.result);
    } catch {
      setMessage(
        "Preview failed. Check inputs; no permission or action was created.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border bg-white p-4 space-y-4 text-sm">
      <h3 className="font-semibold">Author a policy draft</h3>
      <p>
        Exact scope: {capability} / {actionType}. Recording a draft never
        activates authority. Amounts are integer USD micros (1 USD = 1,000,000).
      </p>
      {message ? <p role="status">{message}</p> : null}
      <form onSubmit={prepare}>
        <fieldset disabled={locked} className="space-y-3">
          <label className="block">
            Autonomy level{" "}
            <select name="level" defaultValue="propose">
              {AutonomyLevels.map((level) => (
                <option key={level}>{level}</option>
              ))}
            </select>
          </label>
          <NumberField
            name="risk"
            label="Maximum risk class"
            max={4}
            value={0}
          />
          <label className="block">
            <input name="reversible" type="checkbox" defaultChecked />{" "}
            Reversible actions only
          </label>
          <fieldset>
            <legend>Permitted audiences</legend>
            {AudienceClassSchema.options.map((audience) => (
              <label className="mr-3" key={audience}>
                <input
                  type="checkbox"
                  name="audiences"
                  value={audience}
                  defaultChecked={audience === "internal"}
                />{" "}
                {audience}
              </label>
            ))}
          </fieldset>
          <NumberField
            name="audienceSize"
            label="Maximum audience size (blank = no limit)"
          />
          <NumberField
            name="spend"
            label="Per-action spend ceiling (micros)"
            value={0}
          />
          <NumberField
            name="rolling"
            label="Rolling ceiling (micros; optional, recorded only)"
          />
          <NumberField
            name="period"
            label="Rolling period (days)"
            value={7}
            max={366}
          />
          <label className="block">
            Time windows (optional canonical JSON: timezone and windows){" "}
            <textarea
              name="windows"
              className="block w-full border"
              placeholder='{"timezone":"UTC","windows":[{"daysOfWeek":[1,2,3,4,5],"start":"09:00","end":"17:00"}]}'
            />
          </label>
          <NumberField
            name="evidenceCount"
            label="Minimum evidence count"
            value={1}
            max={100}
          />
          <NumberField
            name="evidenceAge"
            label="Maximum evidence age (seconds)"
            value={86400}
          />
          <label className="block">
            Effective from (UTC ISO timestamp){" "}
            <input
              name="effective"
              required
              placeholder="2026-10-05T00:00:00.000Z"
            />
          </label>
          <label className="block">
            Expires at (UTC ISO timestamp){" "}
            <input
              name="expires"
              required
              placeholder="2026-11-05T00:00:00.000Z"
            />
          </label>
          <label className="block">
            Draft audit reason{" "}
            <textarea name="reason" required maxLength={1000} />
          </label>
          <button type="submit" className="border rounded px-3 py-2">
            Review draft
          </button>
        </fieldset>
      </form>
      {draft ? (
        <section className="space-y-2" aria-label="Draft review">
          <p>
            Review proposed policy against the currently displayed active
            policy. No activation will occur.
          </p>
          <h4>Current active policy</h4>
          <pre className="overflow-auto">
            {JSON.stringify(activeRevision?.policy ?? null, null, 2)}
          </pre>
          <h4>Proposed draft</h4>
          <pre className="overflow-auto">
            {JSON.stringify(draft.input.policy, null, 2)}
          </pre>
          <p>Reason: {draft.input.reason}</p>
          <p>Request ID: {draft.input.requestId}</p>
          <details>
            <summary>Saved command for recovery</summary>
            <pre className="overflow-auto">
              {JSON.stringify(draft, null, 2)}
            </pre>
          </details>
          <button
            disabled={busy}
            onClick={() => void save()}
            className="border rounded px-3 py-2"
          >
            {pending ? "Retry saved draft request" : "Confirm draft"}
          </button>
          {!pending ? (
            <button disabled={busy} onClick={() => setDraft(null)}>
              Edit draft
            </button>
          ) : null}
          {pending ? (
            <p>
              The draft may already exist. Keep this request ID for recovery;
              editing it could record a duplicate. You can still inspect history
              or preview current policy.
            </p>
          ) : null}
        </section>
      ) : null}
      <h3 className="font-semibold">Preview the current active policy</h3>
      <p>
        Read-only simulation, not draft simulation or dispatch permission.
        Server time and current controls apply. No evidence is supplied, so
        evidence requirements may refuse the proposal. Rolling ceilings are not
        enforced yet.
      </p>
      <form onSubmit={preview}>
        <fieldset disabled={previewLocked} className="space-y-3">
          <label className="block">
            Proposed impact class{" "}
            <select name="previewImpact" defaultValue="external_mutation">
              {CapabilityAutonomyImpactClassSchema.options.map((impact) => (
                <option key={impact}>{impact}</option>
              ))}
            </select>
          </label>
          <NumberField
            name="previewRisk"
            label="Proposed risk class"
            value={0}
            max={4}
          />
          <label className="block">
            <input name="previewReversible" type="checkbox" defaultChecked />{" "}
            Proposed action is reversible
          </label>
          <NumberField
            name="previewSpend"
            label="Proposed spend (micros)"
            value={0}
          />
          <label className="block">
            Proposed audience{" "}
            <select name="previewAudience" defaultValue="internal">
              {AudienceClassSchema.options.map((audience) => (
                <option key={audience}>{audience}</option>
              ))}
            </select>
          </label>
          <NumberField
            name="previewSize"
            label="Proposed audience size"
            value={0}
          />
          <button type="submit" className="border rounded px-3 py-2">
            Evaluate current policy
          </button>
        </fieldset>
      </form>
      {evaluation ? (
        <div role="status">
          <p>
            Advisory result: {evaluation.disposition}. Not permission to
            execute.
          </p>
          <p>Reasons: {evaluation.reasons.join(", ")}</p>
          <p>Evaluated revision: {evaluation.policyRevisionId ?? "none"}</p>
        </div>
      ) : null}
    </div>
  );
}

function NumberField({
  name,
  label,
  value,
  max,
}: {
  name: string;
  label: string;
  value?: number;
  max?: number;
}) {
  return (
    <label className="block">
      {label}{" "}
      <input
        name={name}
        type="number"
        min={0}
        max={max}
        step={1}
        defaultValue={value}
        required={value !== undefined}
      />
    </label>
  );
}
