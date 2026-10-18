"use client";
import { useRef, useState, type SyntheticEvent } from "react";
import { useRouter } from "next/navigation";
import {
  MastodonRecoveryReadInputSchema,
  PayloadOperatorCommandSchema,
  mastodonRecoveryReadCapability,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { sendLanternCommand } from "../operator-ui/command-response";
import { z } from "zod";
type Command = Extract<
  PayloadOperatorCommand,
  { type: "social_publication.recovery.read" }
>;
const Queued = z.object({
  result: z.object({
    id: z.uuid(),
    applicationId: z.uuid(),
    capability: z.literal(mastodonRecoveryReadCapability),
    input: MastodonRecoveryReadInputSchema,
  }),
});
export function OperatorMastodonRecoveryRead({
  applicationId,
  actionId,
  dispatchStartedId,
  dispatchGapId = null,
}: {
  applicationId: string;
  actionId: string;
  dispatchStartedId: string;
  dispatchGapId?: string | null;
}) {
  const router = useRouter();
  const pending = useRef(false);
  const saved = useRef<Command | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [locked, setLocked] = useState(false);
  const [message, setMessage] = useState("");
  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || confirmed) return;
    let command: Command;
    try {
      const parsed =
        saved.current ??
        PayloadOperatorCommandSchema.parse({
          type: "social_publication.recovery.read",
          applicationId,
          input: {
            requestId: crypto.randomUUID(),
            actionId,
            dispatchStartedId,
            dispatchGapId,
            reason: new FormData(event.currentTarget).get("reason"),
          },
        });
      if (parsed.type !== "social_publication.recovery.read") return;
      command = parsed;
    } catch {
      setMessage("Enter a valid audit reason. No read requested.");
      return;
    }
    saved.current = command;
    setLocked(true);
    pending.current = true;
    setBusy(true);
    try {
      const response = await sendLanternCommand(command);
      // Enqueue can commit before a timeout or 5xx (including audit/response faults).
      // Other 4xx surface a current-call refusal, but retaining the ID protects
      // earlier ambiguous attempts; a refusal does not prove logical non-commit.
      if (!response.ok && response.status < 500 && response.status !== 408) {
        setMessage(
          `Queue request refused (HTTP ${String(response.status)}). Inspect the current target and Runs. The saved request is retained; this refusal does not resolve any earlier unconfirmed attempt.`,
        );
        return;
      }
      const parsed = Queued.safeParse(response.body);
      if (
        !response.ok ||
        !parsed.success ||
        parsed.data.result.applicationId !== command.applicationId ||
        MastodonRecoveryReadInputSchema.keyof().options.some(
          (key) => parsed.data.result.input[key] !== command.input[key],
        )
      )
        throw new Error("Recovery queue confirmation unavailable");
      setConfirmed(true);
      setMessage(
        `Read-only recovery queued as run ${parsed.data.result.id}. Refresh after the worker completes. Publishing remains blocked.`,
      );
      router.refresh();
    } catch {
      setMessage(
        "Queue outcome unconfirmed. Submit again to reuse the saved request; no new publish is authorized.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={(event) => {
        void submit(event);
      }}
      className="space-y-2 border rounded p-3"
    >
      <p>
        {dispatchGapId === null
          ? "Request a worker read of recent statuses for this uncertain dispatch."
          : "Request a diagnostic worker read bound to this local dispatch-gap receipt."}{" "}
        This cannot publish, accept a candidate or clear the account guard.
      </p>
      <p className="text-sm break-all">
        Dispatch intent: {dispatchStartedId}
        {dispatchGapId === null ? null : <> · Gap receipt: {dispatchGapId}</>}
      </p>
      <label>
        Audit reason
        <input
          name="reason"
          required
          maxLength={500}
          disabled={busy || confirmed || locked}
          className="border rounded block p-2 w-full"
        />
      </label>
      <button
        type="submit"
        disabled={busy || confirmed}
        className="border rounded px-3 py-2"
      >
        {busy ? "Queueing read…" : "Queue read-only recovery"}
      </button>
      {confirmed ? (
        <button
          type="button"
          onClick={() => {
            saved.current = null;
            setLocked(false);
            setConfirmed(false);
            setMessage("");
          }}
        >
          Start a separate recovery read
        </button>
      ) : null}
      <p role="status">{message}</p>
    </form>
  );
}
