"use client";

import { useRef, useState } from "react";
import {
  ApplicationIdSchema,
  GitHubIssueCreateActionRequestSchema,
  GitHubIssueCreateProposalInputSchema,
  IdempotencyKeySchema,
  githubIssueContentBodySeparator,
  githubIssueCreateCapability,
  githubIssueMarkerPrefix,
  githubIssueMarkerSuffix,
  type IdempotencyKey,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";
import { Card } from "../operator-ui/card";

type BindingOption = {
  id: string;
  owner: string;
  name: string;
  repositoryIdentity: string;
  allowedBaseBranches: readonly string[];
};
type WriteConnectionOption = {
  id: string;
  displayName: string;
  accountIdentity: string;
};
type RetainedAttempt = {
  applicationId: string;
  roadmapItemId: string;
  command: Extract<
    PayloadOperatorCommand,
    { type: "github_issue_create.propose" }
  >;
  idempotencyKey: IdempotencyKey;
};

export function OperatorGitHubIssueProposal({
  applicationId,
  roadmapItemId,
  bindings,
  writeConnections,
}: {
  applicationId: string;
  roadmapItemId: string;
  bindings: readonly BindingOption[];
  writeConnections: readonly WriteConnectionOption[];
}) {
  const [bindingId, setBindingId] = useState("");
  const [baseBranch, setBaseBranch] = useState("");
  const [writeConnectionId, setWriteConnectionId] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [unresolved, setUnresolved] = useState(false);
  const busyRef = useRef(false);
  const attemptRef = useRef<RetainedAttempt | null>(null);
  const activeBinding = bindings.find((binding) => binding.id === bindingId);
  const matchingConnections = activeBinding
    ? writeConnections.filter(
        (connection) =>
          connection.accountIdentity === activeBinding.repositoryIdentity,
      )
    : [];
  const branches = activeBinding?.allowedBaseBranches ?? [];
  const ready = Boolean(
    activeBinding && branches.length > 0 && matchingConnections.length > 0,
  );

  function releaseAttempt(text: string) {
    attemptRef.current = null;
    setUnresolved(false);
    setMessage(text);
  }

  function scopeStillMatches(attempt: RetainedAttempt) {
    return (
      attempt.applicationId === applicationId &&
      attempt.roadmapItemId === roadmapItemId
    );
  }

  function buildAttempt(): RetainedAttempt | null {
    if (!activeBinding || !branches.includes(baseBranch)) return null;
    const connection = matchingConnections.find(
      (candidate) => candidate.id === writeConnectionId,
    );
    if (!connection) return null;
    const requestId = IdempotencyKeySchema.parse(crypto.randomUUID());
    const command = {
      type: "github_issue_create.propose" as const,
      applicationId: ApplicationIdSchema.parse(applicationId),
      input: GitHubIssueCreateProposalInputSchema.parse({
        requestId,
        bindingId: activeBinding.id,
        roadmapItemId,
        writeConnectionId: connection.id,
        baseBranch,
        title,
        body,
      }),
    };
    return {
      applicationId,
      roadmapItemId,
      command,
      idempotencyKey: IdempotencyKeySchema.parse(crypto.randomUUID()),
    };
  }

  async function dispatch(retry = false) {
    if (busyRef.current) return;
    let attempt = attemptRef.current;
    if (retry) {
      if (!attempt || !scopeStillMatches(attempt)) {
        setUnresolved(true);
        setMessage(
          "The page scope changed. Return to the original application and roadmap item to retry this proposal.",
        );
        return;
      }
    } else {
      if (attempt) return;
      try {
        attempt = buildAttempt();
      } catch (error) {
        setMessage(
          error instanceof Error ? error.message : "Check the proposal fields.",
        );
        return;
      }
      if (!attempt) {
        setMessage(
          "Choose a configured repository, allowed branch, and matching write account.",
        );
        return;
      }
      attemptRef.current = attempt;
    }
    busyRef.current = true;
    setBusy(true);
    setMessage(retry ? "Retrying the same proposal…" : "Recording proposal…");
    try {
      const response = await submitLanternCommand(
        attempt.command,
        attempt.idempotencyKey,
      );
      if ([400, 401, 403, 404, 409, 412, 422].includes(response.status)) {
        releaseAttempt(
          `The proposal was rejected (${String(response.status)}). Review the current details and submit again.`,
        );
        return;
      }
      if (!response.ok) {
        setUnresolved(true);
        setMessage(
          `The result is uncertain (${String(response.status)}). Retry will use the same proposal and request key.`,
        );
        return;
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        setUnresolved(true);
        setMessage(
          "The response could not be verified. Retry will use the same proposal and request key.",
        );
        return;
      }
      if (!ackMatches(payload, attempt)) {
        setUnresolved(true);
        setMessage(
          "The response did not match this proposal. Retry will use the same proposal and request key.",
        );
        return;
      }
      attemptRef.current = null;
      setUnresolved(false);
      setMessage(
        "Local proposal recorded. This form did not approve or dispatch a GitHub issue. Review it in the approvals inbox.",
      );
    } catch {
      setUnresolved(true);
      setMessage(
        "The result is uncertain. Retry will use the same proposal and request key.",
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <Card>
      <section
        aria-labelledby="github-issue-proposal-title"
        className="space-y-4"
      >
        <h2 id="github-issue-proposal-title" className="text-lg font-semibold">
          Propose a GitHub issue
        </h2>
        <p className="text-sm">
          This records a local proposal for review. The server rechecks current
          roadmap evidence, policy, grants, and repository access. Configuration
          alone does not authorize a write.
        </p>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void dispatch();
          }}
        >
          <label className="block text-sm">
            Repository
            <select
              className="mt-1 block w-full"
              value={bindingId}
              disabled={busy || unresolved}
              onChange={(event) => {
                setBindingId(event.target.value);
                setBaseBranch("");
                setWriteConnectionId("");
              }}
            >
              <option value="">Choose repository</option>
              {bindings.map((binding) => (
                <option key={binding.id} value={binding.id}>
                  {binding.owner}/{binding.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            Base branch
            <select
              className="mt-1 block w-full"
              value={baseBranch}
              disabled={!activeBinding || busy || unresolved}
              onChange={(event) => setBaseBranch(event.target.value)}
            >
              <option value="">Choose allowed branch</option>
              {branches.map((branch) => (
                <option key={branch} value={branch}>
                  {branch}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            GitHub write account
            <select
              className="mt-1 block w-full"
              value={writeConnectionId}
              disabled={!activeBinding || busy || unresolved}
              onChange={(event) => setWriteConnectionId(event.target.value)}
            >
              <option value="">Choose matching account</option>
              {matchingConnections.map((connection) => (
                <option key={connection.id} value={connection.id}>
                  {connection.displayName} — {connection.accountIdentity}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            Exact issue title
            <input
              className="mt-1 block w-full"
              value={title}
              maxLength={200}
              disabled={busy || unresolved}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label className="block text-sm">
            Exact issue body
            <textarea
              className="mt-1 block w-full"
              value={body}
              maxLength={20_000}
              rows={8}
              disabled={busy || unresolved}
              onChange={(event) => setBody(event.target.value)}
            />
          </label>
          <button
            type="submit"
            disabled={!ready || !title || !body || busy || unresolved}
          >
            Record proposal for review
          </button>
        </form>
        {unresolved && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void dispatch(true);
            }}
          >
            Retry same proposal
          </button>
        )}
        {message && (
          <p role="status">
            {message}
            {message.startsWith("Local proposal recorded") && (
              <>
                {" "}
                <a href="/approvals">Open approvals inbox</a>
              </>
            )}
          </p>
        )}
        {(!bindings.length || !writeConnections.length) && (
          <p className="text-sm">
            Configure an enabled repository binding and application-scoped
            GitHub issue-write connection in{" "}
            <a
              href={`/applications/${encodeURIComponent(applicationId)}/setup`}
            >
              application setup
            </a>
            .
          </p>
        )}
        {!ready && bindings.length > 0 && writeConnections.length > 0 && (
          <p className="text-sm">
            A matching configured write account and allowed branch are required.
            The server checks authorization again when submitted.
          </p>
        )}
      </section>
    </Card>
  );
}

function ackMatches(value: unknown, attempt: RetainedAttempt): boolean {
  if (!value || typeof value !== "object" || !("result" in value)) return false;
  const result = (value as { result?: unknown }).result;
  if (!result || typeof result !== "object") return false;
  const action = result as Record<string, unknown>;
  if (
    !ApplicationIdSchema.safeParse(action.id).success ||
    !ApplicationIdSchema.safeParse(action.applicationId).success ||
    action.applicationId !== attempt.applicationId ||
    action.capability !== githubIssueCreateCapability ||
    action.type !== "external_action" ||
    typeof action.requestSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(action.requestSha256)
  )
    return false;
  const parsed = GitHubIssueCreateActionRequestSchema.safeParse(action.request);
  if (!parsed.success) return false;
  const request = parsed.data;
  const input = attempt.command.input;
  const marker = `${githubIssueMarkerPrefix}${attempt.applicationId}:${input.bindingId}:${input.roadmapItemId}${githubIssueMarkerSuffix}`;
  return (
    request.applicationId === attempt.applicationId &&
    request.content.applicationId === attempt.applicationId &&
    request.content.bindingId === input.bindingId &&
    request.content.roadmapItemId === input.roadmapItemId &&
    request.content.title === input.title &&
    request.content.body ===
      `${input.body}${githubIssueContentBodySeparator}${marker}` &&
    request.content.marker === marker &&
    request.repository.bindingId === input.bindingId &&
    request.repository.baseBranch === input.baseBranch &&
    request.writeConnection.id === input.writeConnectionId
  );
}
