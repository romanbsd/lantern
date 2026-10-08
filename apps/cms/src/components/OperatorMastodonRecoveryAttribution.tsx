"use client";
import { useRef, useState, type SyntheticEvent } from "react";
import { useRouter } from "next/navigation";
import {
  MastodonRecoveryAttributionInputSchema,
  MastodonRecoveryAttributionReceiptSchema,
  PayloadOperatorCommandSchema,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { sendLanternCommand } from "../operator-ui/command-response";
type Command = Extract<
  PayloadOperatorCommand,
  { type: "social_publication.recovery.attribute" }
>;

export function OperatorMastodonRecoveryAttribution({
  applicationId,
  actionId,
  observationId,
  expectedObservationSha256,
}: {
  applicationId: string;
  actionId: string;
  observationId: string;
  expectedObservationSha256: string;
}) {
  const router = useRouter();
  const saved = useRef<Command | null>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState("");
  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || confirmed) return;
    let command: Command;
    try {
      const form = new FormData(event.currentTarget);
      const parsed =
        saved.current ??
        PayloadOperatorCommandSchema.parse({
          type: "social_publication.recovery.attribute",
          applicationId,
          input: {
            requestId: crypto.randomUUID(),
            actionId,
            observationId,
            expectedObservationSha256,
            reason: form.get("reason"),
            attributionAcknowledged: form.get("acknowledged") === "on",
          },
        });
      if (parsed.type !== "social_publication.recovery.attribute") return;
      command = parsed;
    } catch {
      setMessage(
        "Enter a reason and acknowledge that this is a judgment, not proof of causality.",
      );
      return;
    }
    saved.current = command;
    setLocked(true);
    pending.current = true;
    setBusy(true);
    try {
      const response = await sendLanternCommand(command);
      const body = response.body as { result?: unknown } | null;
      const receipt = MastodonRecoveryAttributionReceiptSchema.safeParse(
        body?.result,
      );
      if (
        !response.ok ||
        !receipt.success ||
        receipt.data.applicationId !== applicationId ||
        MastodonRecoveryAttributionInputSchema.keyof().options.some(
          (key) => receipt.data.input[key] !== command.input[key],
        )
      ) {
        setMessage(
          `Attribution not confirmed (HTTP ${String(response.status)}). The saved request is retained; inspect Evidence before creating another request or reloading.`,
        );
        return;
      }
      setConfirmed(true);
      const digest = (response.body as { attributionSha256?: unknown })
        .attributionSha256;
      const digestMessage =
        typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest)
          ? ` Attribution content SHA-256: ${digest}.`
          : "";
      setMessage(
        `Attribution recorded as evidence ${receipt.data.evidenceId}.${digestMessage} No action state or publishing permissions were changed. Refresh triage for current state.`,
      );
      router.refresh();
    } catch {
      setMessage(
        "Attribution outcome unconfirmed. Submit again to reuse the saved request. Inspect Evidence before reloading; no publication is authorized.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  let buttonLabel = "Record attribution judgment";
  if (busy) buttonLabel = "Recording…";
  else if (locked && !confirmed) buttonLabel = "Retry saved attribution";
  return (
    <form onSubmit={submit} className="space-y-2 border rounded p-3">
      <p>
        Record this unique candidate as your attribution judgment. This does not
        prove causality, accept publication success, clear the account guard or
        authorize retry.
      </p>
      <label>
        Attribution reason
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
        I attribute this candidate to the uncertain dispatch and understand this
        is a judgment, not verified publication success.
      </label>
      <button
        type="submit"
        disabled={busy || confirmed}
        className="border rounded p-2"
      >
        {buttonLabel}
      </button>
      {message ? <p role="status">{message}</p> : null}
    </form>
  );
}
