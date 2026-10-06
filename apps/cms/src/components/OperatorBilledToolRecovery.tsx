"use client";

import Link from "next/link";

import { useRef, useState, type SyntheticEvent } from "react";
import { useRouter } from "next/navigation";
import {
  BilledToolRecoveryPreviewSchema,
  BilledToolRecoveryApplicationIdSchema,
  BilledToolRecoveryReceiptSchema,
  PayloadOperatorCommandSchema,
  type BilledToolRecoveryPreview,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { z } from "zod";
import { sendLanternCommand } from "../operator-ui/command-response";
import { formatMicrosAsUsd } from "../operator-ui/money";

type Release = Extract<
  PayloadOperatorCommand,
  { type: "billed_tool.recovery.release" }
>;
type PreviewCommand = Extract<
  PayloadOperatorCommand,
  { type: "billed_tool.recovery.preview" }
>;
const PreviewResponse = z.object({ result: BilledToolRecoveryPreviewSchema });
const ReceiptResponse = z.object({ result: BilledToolRecoveryReceiptSchema });
const UNKNOWN =
  "Outcome unknown. Retry the saved recovery request; do not create another release.";

export function OperatorBilledToolRecovery({
  applicationId: rawApplicationId,
  initialCallId,
}: {
  applicationId: string;
  initialCallId?: string;
}) {
  const applicationId =
    BilledToolRecoveryApplicationIdSchema.parse(rawApplicationId);
  const router = useRouter();
  const [preview, setPreview] = useState<BilledToolRecoveryPreview | null>(
    null,
  );
  const [saved, setSaved] = useState<Release | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const inFlight = useRef(false);
  const [selectedCallId, setSelectedCallId] = useState(initialCallId ?? "");

  // Navigation may reuse this component. Follow the selection only when idle:
  // an in-flight or ambiguous saved command must retain its original identity.
  if (!busy && !saved && selectedCallId !== (initialCallId ?? "")) {
    setSelectedCallId(initialCallId ?? "");
    setPreview(null);
    setMessage("");
  }

  async function review(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || saved) return;
    const values = new FormData(event.currentTarget);
    let command: PreviewCommand;
    try {
      const parsed = PayloadOperatorCommandSchema.parse({
        type: "billed_tool.recovery.preview",
        applicationId,
        input: { billedToolCallId: values.get("callId") },
      });
      if (parsed.type !== "billed_tool.recovery.preview") return;
      command = parsed;
    } catch {
      setMessage("Enter a canonical billed-tool call UUID.");
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setPreview(null);
    try {
      const response = await sendLanternCommand(command);
      const parsed = PreviewResponse.safeParse(response.body);
      if (
        !response.ok ||
        !parsed.success ||
        parsed.data.result.applicationId !== applicationId ||
        parsed.data.result.billedToolCallId !== command.input.billedToolCallId
      )
        throw new Error("Recovery preview unavailable");
      setPreview(parsed.data.result);
      setMessage("");
    } catch {
      setMessage("Recovery preview unavailable. No release was requested.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function release(command: Release) {
    if (
      inFlight.current ||
      command.applicationId !== applicationId ||
      preview?.applicationId !== applicationId
    )
      return;
    inFlight.current = true;
    setBusy(true);
    const isFirstAttempt = saved === null;
    setSaved(command);
    try {
      const response = await sendLanternCommand(command);
      if (!response.ok) {
        // A first deterministic refusal is safe to re-preview. Once an earlier
        // response was ambiguous, even a later 4xx cannot prove non-commit.
        if (
          response.status < 500 &&
          response.status !== 408 &&
          isFirstAttempt
        ) {
          setSaved(null);
          setPreview(null);
          setMessage(
            `Recovery rejected (${String(response.status)}). Preview current state again.`,
          );
          router.refresh();
          return;
        }
        throw new Error("Recovery result unknown");
      }
      const parsed = ReceiptResponse.safeParse(response.body);
      if (!parsed.success) throw new Error("Invalid recovery receipt");
      const receipt = parsed.data.result;
      if (
        receipt.applicationId !== applicationId ||
        receipt.billedToolCallId !== command.input.billedToolCallId ||
        receipt.requestId !== command.input.requestId ||
        receipt.reason !== command.input.reason ||
        receipt.snapshotSha256 !== command.input.expectedSnapshotSha256 ||
        receipt.reservationId !== preview.reservationId ||
        receipt.releasedEstimateMicros !== preview.estimatedCostMicros
      )
        throw new Error("Uncorrelated recovery receipt");
      setSaved(null);
      setPreview(null);
      setMessage(
        "Verified recovery receipt. Unused estimate released; no provider call or retry was requested.",
      );
      router.refresh();
    } catch {
      setMessage(UNKNOWN);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function confirm(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      inFlight.current ||
      saved ||
      !preview?.eligible ||
      preview.applicationId !== applicationId
    )
      return;
    const values = new FormData(event.currentTarget);
    try {
      const command = PayloadOperatorCommandSchema.parse({
        type: "billed_tool.recovery.release",
        applicationId,
        input: {
          billedToolCallId: preview.billedToolCallId,
          requestId: crypto.randomUUID(),
          expectedSnapshotSha256: preview.snapshotSha256,
          reason: values.get("reason"),
          confirmed: values.get("confirmed") === "on",
        },
      });
      if (command.type === "billed_tool.recovery.release")
        void release(command);
    } catch {
      setMessage(
        "Enter an audit reason and explicitly confirm the reviewed release.",
      );
    }
  }

  const scoped = preview?.applicationId === applicationId;
  return (
    <section
      className="rounded-xl border p-4 space-y-3"
      aria-label="Unused billed-tool reservation recovery"
    >
      <h3 className="font-semibold">
        Recover an unused billed-tool reservation
      </h3>
      <Link
        className="underline"
        href={`/applications/${applicationId}/autonomy/recovery/receipts`}
      >
        Look up a saved recovery request receipt
      </Link>
      <p>
        Copy any saved recovery command before leaving this page; receipt
        history does not preserve or reconstruct the client request.
      </p>
      <p>
        Only authorized, unexecuted UnifAPI calls with canonical held funds
        qualify. Executing or ambiguous calls cannot be released here. This does
        not enable dispatch.
      </p>
      <form onSubmit={(event) => void review(event)}>
        <label>
          Canonical billed-tool call ID
          <input
            key={selectedCallId}
            name="callId"
            defaultValue={selectedCallId}
            required
            disabled={busy || saved !== null}
            onChange={() => {
              setPreview(null);
              setMessage("");
            }}
            className="block border p-2"
          />
        </label>
        <button disabled={busy || saved !== null} type="submit">
          Preview unused reservation
        </button>
      </form>
      {preview && scoped ? (
        <div>
          <p>
            Call {preview.billedToolCallId}: {preview.callState}. Reservation{" "}
            {preview.reservationId ?? "missing"}. Estimate:{" "}
            {formatMicrosAsUsd(preview.estimatedCostMicros)}.
          </p>
          {preview.eligible ? (
            <form onSubmit={confirm}>
              <p>
                Review: release this held estimate, record a human recovery
                receipt, and leave the call terminally released. No provider
                request will be made.
              </p>
              <label>
                Audit reason
                <input
                  name="reason"
                  required
                  maxLength={1000}
                  disabled={busy || saved !== null}
                  className="block border p-2"
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  name="confirmed"
                  required
                  disabled={busy || saved !== null}
                />
                I confirm release of this unused reservation.
              </label>
              <button type="submit" disabled={busy || saved !== null}>
                Confirm unused reservation release
              </button>
            </form>
          ) : (
            <p role="alert">Recovery refused: {preview.reasons.join(", ")}</p>
          )}
        </div>
      ) : null}
      {saved ? (
        <div>
          <button
            type="button"
            disabled={busy || saved.applicationId !== applicationId}
            onClick={() => void release(saved)}
          >
            Retry saved recovery request
          </button>
          <p>
            Copy this saved command before leaving an unresolved request.
            Recovery is retained for this page session only.
          </p>
          <pre
            aria-label="Saved recovery command"
            className="overflow-auto text-xs"
          >
            {JSON.stringify(saved, null, 2)}
          </pre>
        </div>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
    </section>
  );
}
