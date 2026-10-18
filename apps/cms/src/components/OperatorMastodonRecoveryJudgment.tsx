"use client";
import { useRef, useState, type SyntheticEvent } from "react";
import { useRouter } from "next/navigation";
import {
  MastodonRecoveryAttributionReceiptSchema,
  MastodonDispatchGapReceiptSchema,
  PayloadOperatorCommandSchema,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { sendLanternCommand } from "../operator-ui/command-response";
type Command = Extract<
  PayloadOperatorCommand,
  {
    type:
      | "social_publication.recovery.attribute"
      | "social_publication.recovery.quarantine_gap";
  }
>;
type Target = { applicationId: string; actionId: string } & (
  | {
      kind: "attribution";
      observationId: string;
      dispatchGapId?: string;
      expectedObservationSha256: string;
    }
  | { kind: "gap"; dispatchStartedId: string; expectedStartedSha256: string }
);
/** Shared stable-request, receipt-validation and ambiguity handling for judgments. */
export function OperatorMastodonRecoveryJudgment({
  target,
}: {
  target: Target;
}) {
  const router = useRouter();
  const saved = useRef<Command | null>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState("");
  // An object also preserves a saved no-gap input; null means no attribution saved.
  const [attributionSnapshot, setAttributionSnapshot] = useState<{
    dispatchGapId: string | undefined;
  } | null>(null);
  const gap = target.kind === "gap";
  let attributionGapId: string | undefined;
  if (attributionSnapshot !== null)
    attributionGapId = attributionSnapshot.dispatchGapId;
  else if (target.kind === "attribution")
    attributionGapId = target.dispatchGapId;
  const diagnostic = attributionGapId !== undefined;
  let name = "Attribution";
  if (gap) name = "Dispatch gap";
  else if (diagnostic) name = "Diagnostic attribution";
  let description =
    "Record this unique candidate as your attribution judgment. This does not prove causality, accept publication success, clear the account guard or authorize retry.";
  if (gap)
    description =
      "Record an unanswered dispatch intent after lease expiry. The server refuses live leases, changed attempts and any recorded provider result. This cannot prove worker death, provider success or inactivity; it authorizes no retry. A recorded gap can be investigated separately through bounded diagnostic reads; publishing remains blocked.";
  else if (diagnostic)
    description = `Record a diagnostic attribution for gap ${String(attributionGapId)}. This is a local missing-result inference, not a provider response or proof the writer stopped. Publication acceptance remains blocked; account quarantine and held funds are unchanged.`;
  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || confirmed) return;
    let command: Command;
    try {
      const form = new FormData(event.currentTarget);
      const buildCommand = () => {
        const base = {
          requestId: crypto.randomUUID(),
          actionId: target.actionId,
          reason: form.get("reason"),
        };
        return PayloadOperatorCommandSchema.parse(
          target.kind === "gap"
            ? {
                type: "social_publication.recovery.quarantine_gap",
                applicationId: target.applicationId,
                input: {
                  ...base,
                  dispatchStartedId: target.dispatchStartedId,
                  expectedStartedSha256: target.expectedStartedSha256,
                  uncertaintyAcknowledged: form.get("acknowledged") === "on",
                },
              }
            : {
                type: "social_publication.recovery.attribute",
                applicationId: target.applicationId,
                input: {
                  ...base,
                  observationId: target.observationId,
                  ...(target.dispatchGapId === undefined
                    ? {}
                    : { dispatchGapId: target.dispatchGapId }),
                  expectedObservationSha256: target.expectedObservationSha256,
                  attributionAcknowledged: form.get("acknowledged") === "on",
                },
              },
        );
      };
      const parsed = saved.current ?? buildCommand();
      if (
        parsed.type !== "social_publication.recovery.attribute" &&
        parsed.type !== "social_publication.recovery.quarantine_gap"
      )
        return;
      command = parsed;
    } catch {
      setMessage(
        gap
          ? "Enter a reason and acknowledge that the provider outcome is unknown; this is local quarantine only."
          : "Enter a reason and acknowledge that attribution is a judgment, not proof of causality.",
      );
      return;
    }
    saved.current = command;
    if (command.type === "social_publication.recovery.attribute")
      setAttributionSnapshot({ dispatchGapId: command.input.dispatchGapId });
    setLocked(true);
    pending.current = true;
    setBusy(true);
    try {
      const response = await sendLanternCommand(command);
      const body = response.body as {
        result?: unknown;
        attributionSha256?: unknown;
      } | null;
      const receipt =
        command.type === "social_publication.recovery.quarantine_gap"
          ? MastodonDispatchGapReceiptSchema.safeParse(body?.result)
          : MastodonRecoveryAttributionReceiptSchema.safeParse(body?.result);
      if (
        !response.ok ||
        !receipt.success ||
        receipt.data.applicationId !== target.applicationId ||
        [
          ...Object.keys(command.input),
          ...Object.keys(receipt.data.input),
        ].some(
          (key) =>
            (receipt.data.input as Record<string, unknown>)[key] !==
            (command.input as Record<string, unknown>)[key],
        )
      ) {
        setMessage(
          `${name} not confirmed (HTTP ${String(response.status)}). The saved request is retained; inspect Evidence before creating another request or reloading.`,
        );
        return;
      }
      setConfirmed(true);
      const digest = body?.attributionSha256;
      const digestMessage =
        !gap && typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest)
          ? ` Attribution content SHA-256: ${digest}.`
          : "";
      setMessage(
        `${name} recorded as evidence ${receipt.data.evidenceId}.${digestMessage} ${gap ? "The receipt records local quarantine, not the current action state or provider outcome. No publication or retry was authorized." : "No action state or publishing permissions were changed."} Refresh triage for current state.`,
      );
      router.refresh();
    } catch {
      setMessage(
        `${name} outcome unconfirmed. Submit again to reuse the saved request. Inspect Evidence before reloading; no publication is authorized.`,
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  let buttonLabel = gap
    ? "Quarantine unanswered dispatch"
    : "Record attribution judgment";
  if (busy) buttonLabel = "Recording…";
  else if (locked && !confirmed)
    buttonLabel = gap ? "Retry saved gap request" : "Retry saved attribution";
  return (
    <form
      onSubmit={(event) => {
        void submit(event);
      }}
      className="space-y-2 border rounded p-3"
    >
      <p>{description}</p>
      <label>
        {gap ? "Gap quarantine reason" : "Attribution reason"}
        <input
          name="reason"
          required
          maxLength={500}
          disabled={busy || locked}
          className="border rounded block p-2 w-full"
        />
      </label>
      <label className="block">
        <input
          name="acknowledged"
          type="checkbox"
          required
          disabled={busy || locked}
        />{" "}
        {gap
          ? "I understand the provider outcome is unknown and request local quarantine only, not a retry."
          : "I attribute this candidate to the uncertain dispatch and understand this is a judgment, not verified publication success."}
      </label>
      <button
        type="submit"
        disabled={busy || confirmed}
        className="border rounded p-2"
      >
        {buttonLabel}
      </button>
      <p>
        Keep this page open after an ambiguous response: the saved request
        identity is held in memory and is lost on reload.
      </p>
      {message ? <p role="status">{message}</p> : null}
    </form>
  );
}
