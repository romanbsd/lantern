"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ApplicationIdSchema,
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";

type Status =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "success"; message: string }
  | { kind: "error"; message: string };

export function GooglePlayReleaseLifecycleForm(props: {
  applicationId: string;
  connectionId: string;
  promotionActionId: string;
  promotionRequestSha256: string;
  lifecycleState?: string;
  testerVisible?: boolean;
}) {
  const router = useRouter();
  const [requestId, setRequestId] = useState(() =>
    IdempotencyKeySchema.parse(crypto.randomUUID()),
  );
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const submissionInFlight = useRef(false);

  async function observe() {
    if (submissionInFlight.current) return;
    submissionInFlight.current = true;
    setStatus({ kind: "loading" });
    try {
      const command: PayloadOperatorCommand = {
        type: "google_play_release_lifecycle.observe",
        applicationId: ApplicationIdSchema.parse(props.applicationId),
        input: {
          connectionId: IntegrationConnectionIdSchema.parse(props.connectionId),
          promotionActionId: props.promotionActionId,
          promotionRequestSha256: props.promotionRequestSha256,
          requestId,
        },
      };
      const response = await submitLanternCommand(command);
      if (!response.ok) {
        throw new Error(
          (await response.text()) ||
            `Lantern returned ${String(response.status)}`,
        );
      }
      setStatus({
        kind: "success",
        message: "Lifecycle observation queued.",
      });
      setRequestId(IdempotencyKeySchema.parse(crypto.randomUUID()));
      router.refresh();
    } catch (error) {
      setStatus({
        kind: "error",
        message: error instanceof Error ? error.message : "Observation failed",
      });
    } finally {
      submissionInFlight.current = false;
    }
  }

  return (
    <div className="space-y-2 rounded-lg border border-lantern-line p-3">
      <p className="text-sm font-medium">
        Google Play lifecycle: {props.lifecycleState ?? "not observed"}
      </p>
      <p className="text-xs text-lantern-muted">
        {props.testerVisible
          ? "Official provider state reports this build as published to the testing track."
          : "Submission or review state does not yet prove tester availability."}
      </p>
      <button
        type="button"
        data-action="observe-google-play-release-lifecycle"
        disabled={status.kind === "loading"}
        onClick={() => void observe()}
        className="rounded-md border border-lantern-line-strong bg-white px-3 py-2 text-sm font-semibold hover:border-lantern-moss disabled:cursor-not-allowed disabled:opacity-60"
      >
        {status.kind === "loading" ? "Queuing…" : "Observe lifecycle"}
      </button>
      {status.kind === "success" || status.kind === "error" ? (
        <p
          aria-live="polite"
          className={
            status.kind === "error"
              ? "text-sm text-red-700"
              : "text-sm text-lantern-muted"
          }
        >
          {status.message}
        </p>
      ) : null}
    </div>
  );
}
