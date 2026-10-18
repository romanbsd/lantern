"use client";
import { useRef, useState, type SyntheticEvent } from "react";
import { useRouter } from "next/navigation";
import {
  PayloadOperatorCommandSchema,
  MastodonRecoveryAcceptanceInputSchema,
  MastodonRecoveryAcceptanceReceiptSchema,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { sendLanternCommand } from "../operator-ui/command-response";
type Command = Extract<
  PayloadOperatorCommand,
  { type: "social_publication.recovery.accept" }
>;
export function OperatorMastodonRecoveryAcceptance({
  applicationId,
  actionId,
}: {
  applicationId: string;
  actionId: string;
}) {
  const router = useRouter(),
    saved = useRef<Command | null>(null),
    pending = useRef(false);
  const [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false),
    [confirmed, setConfirmed] = useState(false),
    [message, setMessage] = useState("");
  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || confirmed) return;
    let command: Command;
    try {
      const form = new FormData(event.currentTarget);
      const parsed =
        saved.current ??
        PayloadOperatorCommandSchema.parse({
          type: "social_publication.recovery.accept",
          applicationId,
          input: {
            requestId: crypto.randomUUID(),
            actionId,
            attributionEvidenceId: form.get("attributionEvidenceId"),
            expectedAttributionSha256: form.get("expectedAttributionSha256"),
            reason: form.get("reason"),
            publicationAcceptanceAcknowledged:
              form.get("acknowledged") === "on",
          },
        });
      if (parsed.type !== "social_publication.recovery.accept") return;
      command = parsed;
    } catch {
      setMessage(
        "Enter the attribution evidence ID and content digest, a reason, and explicit acceptance acknowledgment.",
      );
      return;
    }
    saved.current = command;
    pending.current = true;
    setLocked(true);
    setBusy(true);
    try {
      const response = await sendLanternCommand(command);
      const result = MastodonRecoveryAcceptanceReceiptSchema.safeParse(
        (response.body as { result?: unknown } | null)?.result,
      );
      if (
        !response.ok ||
        !result.success ||
        result.data.applicationId !== applicationId ||
        MastodonRecoveryAcceptanceInputSchema.keyof().options.some(
          (key) => result.data.input[key] !== command.input[key],
        )
      ) {
        setMessage(
          `Acceptance not confirmed (HTTP ${String(response.status)}). Saved request retained; inspect Evidence and triage before reloading or creating another request.`,
        );
        return;
      }
      setConfirmed(true);
      setMessage(
        `Historical publication acceptance confirmed as ${result.data.evidenceId}; publication evidence ${result.data.publicationEvidenceId}. No new publication sent. Refresh triage and current controls.`,
      );
      router.refresh();
    } catch {
      setMessage(
        "Acceptance outcome unconfirmed. Retry the saved request; inspect Evidence before reloading. Never retry publication.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  let label = "Verify and accept historical publication";
  if (busy) label = "Verifying…";
  else if (locked && !confirmed) label = "Retry saved acceptance";
  return (
    <form
      onSubmit={(event) => {
        void submit(event);
      }}
      className="space-y-2 border rounded p-3"
    >
      <p>
        After recording attribution, copy that Evidence record's ID and content
        SHA-256. This explicitly accepts the historical publication only if a
        fresh provider read matches the exact recorded candidate. It cannot POST
        or release stop/kill controls.
      </p>
      <label>
        Attribution evidence ID
        <input
          name="attributionEvidenceId"
          required
          disabled={busy || locked}
          className="border rounded block p-2 w-full"
        />
      </label>
      <label>
        Attribution content SHA-256
        <input
          name="expectedAttributionSha256"
          required
          maxLength={64}
          disabled={busy || locked}
          className="border rounded block p-2 w-full"
        />
      </label>
      <label>
        Acceptance reason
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
        I explicitly accept this attributed candidate as the historical
        publication, not independent proof of business impact.
      </label>
      <button
        type="submit"
        disabled={busy || confirmed}
        className="border rounded p-2"
      >
        {label}
      </button>
      {message ? <p role="status">{message}</p> : null}
    </form>
  );
}
