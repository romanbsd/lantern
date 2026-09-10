"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  ApplicationIdSchema,
  CampaignIdSchema,
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
  ReleaseArtifactIdSchema,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";

type Status =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "success"; message: string }
  | { kind: "error"; message: string };

export function GooglePlayReleaseSubmissionButton(props: {
  applicationId: string;
  campaignId: string;
  artifactId: string;
  connectionId: string;
}) {
  const router = useRouter();
  const [requestId] = useState(() =>
    IdempotencyKeySchema.parse(crypto.randomUUID()),
  );
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  async function propose(): Promise<void> {
    if (status.kind === "loading" || status.kind === "success") return;
    setStatus({ kind: "loading" });
    const command: PayloadOperatorCommand = {
      type: "google_play_release_submission.propose",
      applicationId: ApplicationIdSchema.parse(props.applicationId),
      input: {
        connectionId: IntegrationConnectionIdSchema.parse(props.connectionId),
        campaignId: CampaignIdSchema.parse(props.campaignId),
        artifactId: ReleaseArtifactIdSchema.parse(props.artifactId),
        track: "internal",
        requestId,
      },
    };
    try {
      const response = await submitLanternCommand(command, requestId);
      if (!response.ok) {
        const body = await response.text();
        throw new Error(body || `Lantern returned ${String(response.status)}`);
      }
      setStatus({
        kind: "success",
        message: "Draft internal-track submission is awaiting approval.",
      });
      router.refresh();
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Release staging failed",
      });
    }
  }

  return (
    <div className="mt-3 space-y-2">
      <button
        type="button"
        data-action="stage-google-play-release-submission"
        disabled={status.kind === "loading" || status.kind === "success"}
        onClick={() => void propose()}
        className="rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink disabled:cursor-not-allowed disabled:opacity-60"
      >
        {status.kind === "loading"
          ? "Staging…"
          : "Stage draft internal release"}
      </button>
      {status.kind === "success" || status.kind === "error" ? (
        <p
          aria-live="polite"
          className={
            status.kind === "error"
              ? "text-sm text-red-700"
              : "text-sm text-lantern-ink/65"
          }
        >
          {status.message}
        </p>
      ) : null}
    </div>
  );
}
