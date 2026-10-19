"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { DashboardPendingApproval } from "@lantern/db";
import {
  githubIssueCreateCapability,
  IdempotencyKeySchema,
  type ApplicationId,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";
import { Card } from "../operator-ui/card";
import { EmptyState } from "../operator-ui/empty-state";
import { FieldDiff } from "../operator-ui/field-diff";
import { PageHeader } from "../operator-ui/page-header";
import { StatusPill } from "../operator-ui/status-pill";
import { formatUtcDateTime } from "../operator-ui/date-time";

type DecisionStatus =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "success"; message: string }
  | { kind: "error"; message: string };

export function OperatorApprovals({
  approvals,
}: {
  approvals: readonly DashboardPendingApproval[];
}) {
  return (
    <main className="space-y-8">
      <PageHeader
        eyebrow="Decisions"
        title="Approvals inbox"
        description="Review the exact proposed change, risk, and scope before allowing consequential work to proceed."
      />

      {approvals.length === 0 ? (
        <Card>
          <EmptyState>No pending approvals.</EmptyState>
        </Card>
      ) : (
        <ul className="space-y-4">
          {approvals.map((approval) => (
            <li
              key={`${approval.kind}:${approval.approvalId}:${approval.actionId ?? ""}`}
            >
              <ApprovalDecisionCard approval={approval} />
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

function ApprovalDecisionCard({
  approval,
}: {
  approval: DashboardPendingApproval;
}) {
  const router = useRouter();
  const identifier =
    approval.kind === "external_action"
      ? approval.actionId
      : approval.approvalId;
  const [idempotencyKey] = useState(() =>
    IdempotencyKeySchema.parse(crypto.randomUUID()),
  );
  const [reason, setReason] = useState("");
  const [status, setStatus] = useState<DecisionStatus>({ kind: "idle" });
  const isGitHubIssue =
    approval.kind === "external_action" &&
    approval.subject === githubIssueCreateCapability;
  const hasValidGitHubPreview =
    approval.githubIssuePreviewState === "valid" &&
    Array.isArray(approval.previewDiff) &&
    approval.previewDiff.length > 0;
  const canApprove = !isGitHubIssue || hasValidGitHubPreview;

  async function resolve(nextStatus: "approved" | "rejected") {
    if (
      status.kind === "loading" ||
      !identifier ||
      (nextStatus === "approved" && !canApprove)
    )
      return;
    setStatus({ kind: "loading" });

    const command: PayloadOperatorCommand =
      approval.kind === "external_action"
        ? {
            type: "external_action.resolve",
            applicationId: approval.applicationId as ApplicationId,
            actionId: identifier,
            input: { status: nextStatus, reason: reason.trim() || null },
          }
        : {
            type: "approval.resolve",
            applicationId: approval.applicationId as ApplicationId,
            approvalId: approval.approvalId,
            input: { status: nextStatus, reason: reason.trim() || null },
          };

    let response: Response;
    try {
      response = await submitLanternCommand(command, idempotencyKey);
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Failed to submit decision. Try again.",
      });
      return;
    }

    if (response.status === 409) {
      setStatus({ kind: "error", message: "State changed — refresh" });
      router.refresh();
      return;
    }
    if (!response.ok) {
      setStatus({ kind: "error", message: await responseMessage(response) });
      return;
    }

    setStatus({ kind: "success", message: "Decision recorded." });
    router.refresh();
  }

  return (
    <Card>
      <article className="space-y-5">
        <header className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-lantern-moss">
              {approval.applicationName}
            </p>
            <h2 className="mt-1 text-lg font-semibold tracking-tight">
              {approval.subject}
            </h2>
            <p className="mt-1 text-xs text-lantern-ink/50">
              Requested {formatUtcDateTime(approval.requestedAt)}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <StatusPill label={approval.kind.replaceAll("_", " ")} />
            <StatusPill label={`${approval.risk} risk`} tone="warning" />
          </div>
        </header>

        {approval.requestSha256 ? (
          <p className="break-all font-mono text-xs text-lantern-ink/50">
            Request digest: {approval.requestSha256}
          </p>
        ) : null}

        {isGitHubIssue && !hasValidGitHubPreview ? (
          <p className="rounded-xl bg-lantern-ink/[0.04] px-4 py-3 text-sm text-lantern-ink/60">
            Exact GitHub issue preview is unavailable. Refresh or reject this
            request.
          </p>
        ) : approval.previewDiff && approval.previewDiff.length > 0 ? (
          <details open>
            <summary className="mb-3 cursor-pointer text-sm font-semibold">
              Exact proposed change
            </summary>
            <FieldDiff entries={approval.previewDiff} />
          </details>
        ) : (
          <p className="rounded-xl bg-lantern-ink/[0.04] px-4 py-3 text-sm text-lantern-ink/60">
            No structured field diff was supplied.
          </p>
        )}

        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void resolve("approved");
          }}
        >
          <label
            htmlFor={`approval-reason-${String(identifier)}`}
            className="block text-sm font-semibold"
          >
            Reason
          </label>
          <textarea
            id={`approval-reason-${String(identifier)}`}
            aria-label="Approval reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            rows={2}
            disabled={status.kind === "loading"}
            className="w-full rounded-xl border border-lantern-ink/15 bg-white px-3 py-2 text-sm focus:border-lantern-moss focus:outline-none disabled:opacity-60"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-action="approve"
              data-approval={identifier}
              onClick={() => void resolve("approved")}
              disabled={status.kind === "loading" || !canApprove}
              className="rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink disabled:cursor-not-allowed disabled:opacity-60"
            >
              Approve
            </button>
            <button
              type="button"
              data-action="reject"
              data-approval={identifier}
              onClick={() => void resolve("rejected")}
              disabled={status.kind === "loading"}
              className="rounded-md border border-red-700/20 bg-red-50 px-3.5 py-2 text-sm font-semibold text-red-800 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Reject
            </button>
          </div>
        </form>
        <p
          role="status"
          aria-live="polite"
          className="text-sm text-lantern-ink/65"
        >
          {status.kind === "success" || status.kind === "error"
            ? status.message
            : ""}
        </p>
      </article>
    </Card>
  );
}

async function responseMessage(response: Response): Promise<string> {
  const text = await response.text();
  if (!text) return `Command failed with status ${String(response.status)}`;
  try {
    const body = JSON.parse(text) as { message?: unknown; error?: unknown };
    if (typeof body.message === "string") return body.message;
    if (typeof body.error === "string") return body.error;
  } catch {
    return text;
  }
  return `Command failed with status ${String(response.status)}`;
}
