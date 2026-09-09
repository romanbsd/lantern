"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  ApplicationIdSchema,
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
  StoreListingProposalIdSchema,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";

type Status =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "success"; message: string }
  | { kind: "error"; message: string };

export function StoreListingPublicationButton({
  applicationId,
  proposalId,
  connectionId,
  platform,
}: {
  applicationId: string;
  proposalId: string;
  connectionId: string;
  platform: "apple_app_store" | "google_play";
}) {
  const router = useRouter();
  const [requestId] = useState(() =>
    IdempotencyKeySchema.parse(crypto.randomUUID()),
  );
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  async function stage(): Promise<void> {
    if (status.kind === "loading" || status.kind === "success") return;
    setStatus({ kind: "loading" });
    const command: PayloadOperatorCommand = {
      type:
        platform === "apple_app_store"
          ? "aso_connect_publication.propose"
          : "google_play_publication.propose",
      applicationId: ApplicationIdSchema.parse(applicationId),
      input: {
        connectionId: IntegrationConnectionIdSchema.parse(connectionId),
        proposalId: StoreListingProposalIdSchema.parse(proposalId),
        requestId,
      },
    };
    try {
      const response = await submitLanternCommand(command, requestId);
      if (response.status === 409) {
        setStatus({ kind: "error", message: "Listing changed — refresh" });
        router.refresh();
        return;
      }
      if (!response.ok) {
        setStatus({
          kind: "error",
          message: `Could not stage publication (${String(response.status)})`,
        });
        return;
      }
      setStatus({ kind: "success", message: "Sent to approvals inbox." });
      router.refresh();
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Could not stage publication",
      });
    }
  }

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={() => void stage()}
        disabled={status.kind === "loading" || status.kind === "success"}
        data-action={`stage-${platform}-publication`}
        className="rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink disabled:cursor-not-allowed disabled:opacity-60"
      >
        {status.kind === "loading" ? "Staging…" : "Stage for approval"}
      </button>
      <p
        role="status"
        aria-live="polite"
        className="text-sm text-lantern-ink/65"
      >
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </div>
  );
}
