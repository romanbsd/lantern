"use client";

import { useState, type SubmitEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ApplicationRoadmap, ApplicationRoadmapItem } from "@lantern/db";
import {
  IdempotencyKeySchema,
  RoadmapDecisionRequestSchema,
  RoadmapItemCreateInputSchema,
  ProductFeedbackPrioritySchema,
  productFeedbackProvider,
  type ApplicationId,
  type IdempotencyKey,
  type PayloadOperatorCommand,
  type RoadmapDecisionAction,
  type RoadmapDecisionVerdict,
  type RoadmapItemId,
  type ProductFeedback,
  type FeedbackRoadmapProposal,
  type GoalCommitment,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";
import { Card } from "../operator-ui/card";
import { EmptyState } from "../operator-ui/empty-state";
import { StatusPill, type StatusTone } from "../operator-ui/status-pill";
import { SupportRoadmapLineagePanel } from "./SupportRoadmapLineagePanel.js";

type FormStatus =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "success"; message: string }
  | { kind: "error"; message: string };

const fieldClass =
  "w-full rounded-xl border border-lantern-ink/15 bg-white px-3 py-2 text-sm focus:border-lantern-moss focus:outline-none disabled:opacity-60";
const primaryButtonClass =
  "rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink disabled:cursor-not-allowed disabled:opacity-60";

const verdictTone: Record<RoadmapDecisionVerdict, StatusTone> = {
  accepted: "success",
  refused: "critical",
};

export function OperatorRoadmap({ roadmap }: { roadmap: ApplicationRoadmap }) {
  return (
    <main className="space-y-8">
      <CreateRoadmapItemForm
        applicationId={roadmap.id}
        evidenceOptions={roadmap.evidenceOptions}
        feedbackOptions={roadmap.feedbackOptions ?? []}
        goalCommitments={roadmap.goalCommitments ?? []}
      />
      <Card>
        <h2 className="text-lg font-semibold text-lantern-ink">
          Roadmap items
        </h2>
        {roadmap.items.length === 0 ? (
          <div className="mt-3">
            <EmptyState>No roadmap items yet.</EmptyState>
          </div>
        ) : (
          <ul className="mt-4 space-y-3">
            {roadmap.items.map(({ item, activeDecision }) => (
              <li
                key={item.id}
                className="rounded-xl border border-lantern-ink/10 p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link
                      href={`/applications/${roadmap.id}/roadmap/${item.id}`}
                      className="text-sm font-semibold text-lantern-moss hover:underline"
                    >
                      {item.title}
                    </Link>
                    <p className="mt-1 text-sm text-lantern-ink/70">
                      {item.problem}
                    </p>
                    <FeedbackProposalSummary
                      proposal={item.feedbackProposal}
                      goal={roadmap.goalCommitments?.find(
                        (goal) =>
                          goal.id === item.feedbackProposal?.goalCommitmentId,
                      )}
                    />
                    <p className="mt-2 text-xs text-lantern-ink/50">
                      Origin evidence: {item.originEvidenceId}
                      {item.originOpportunityId
                        ? ` · Origin opportunity: ${item.originOpportunityId}`
                        : ""}
                    </p>
                  </div>
                  {activeDecision ? (
                    <StatusPill
                      label={`Accepted decision: ${activeDecision.action}`}
                      tone="success"
                    />
                  ) : (
                    <StatusPill label="No accepted decision" tone="neutral" />
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </main>
  );
}

function CreateRoadmapItemForm({
  applicationId,
  evidenceOptions,
  feedbackOptions,
  goalCommitments,
}: {
  applicationId: string;
  evidenceOptions: ApplicationRoadmap["evidenceOptions"];
  feedbackOptions: readonly ProductFeedback[];
  goalCommitments: readonly GoalCommitment[];
}) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [problem, setProblem] = useState("");
  const [originEvidenceId, setOriginEvidenceId] = useState("");
  const [selectedFeedback, setSelectedFeedback] =
    useState<ProductFeedback | null>(null);
  const [goalCommitmentId, setGoalCommitmentId] = useState("");
  const [priority, setPriority] = useState("normal");
  const [prediction, setPrediction] = useState("");
  const [alternatives, setAlternatives] = useState("");
  const [uncertainty, setUncertainty] = useState("");
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  const [submission, setSubmission] = useState(() => nextSubmission());

  if (evidenceOptions.length === 0 && feedbackOptions.length === 0) {
    return (
      <Card>
        <h2 className="text-lg font-semibold text-lantern-ink">
          Register a roadmap item
        </h2>
        <div className="mt-3">
          <EmptyState>
            Record evidence for this application before registering a roadmap
            item — every item must cite its origin evidence.
          </EmptyState>
        </div>
      </Card>
    );
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status.kind === "loading") return;
    const input = RoadmapItemCreateInputSchema.safeParse({
      requestId: submission.requestId,
      title,
      problem,
      originEvidenceId,
      ...(selectedFeedback
        ? {
            feedbackProposal: {
              schemaVersion: "1.0.0",
              feedbackId: selectedFeedback.id,
              feedbackVersion: selectedFeedback.version,
              goalCommitmentId,
              priority,
              prediction,
              alternatives: alternatives
                .split("\n")
                .map((value) => value.trim())
                .filter(Boolean),
              uncertainty,
            },
          }
        : {}),
      // ponytail: no opportunity picker in this slice — the create form only
      // cites origin evidence. Wire an opportunity selector when the
      // opportunity-ranking workspace needs items traceable to a ranking.
      originOpportunityId: null,
    });
    if (!input.success) {
      setStatus({
        kind: "error",
        message: input.error.issues[0]?.message ?? "Item details are invalid.",
      });
      return;
    }
    const result = await runCommand(
      {
        type: "product_roadmap_item.create",
        applicationId: applicationId as ApplicationId,
        input: input.data,
      },
      submission.idempotencyKey,
      setStatus,
    );
    if (result !== null) {
      const replayed =
        typeof result === "object" && "replayed" in result
          ? (result as { replayed?: unknown }).replayed === true
          : false;
      setStatus({
        kind: "success",
        message: replayed
          ? "Item already registered — showing the existing record."
          : "Roadmap item registered.",
      });
      setTitle("");
      setProblem("");
      setOriginEvidenceId("");
      setSelectedFeedback(null);
      setGoalCommitmentId("");
      setPrediction("");
      setAlternatives("");
      setUncertainty("");
      setSubmission(nextSubmission());
      router.refresh();
    }
  }

  return (
    <Card>
      <h2 className="text-lg font-semibold text-lantern-ink">
        Register a roadmap item
      </h2>
      <form
        className="mt-4 space-y-3"
        aria-label="Register a roadmap item"
        onSubmit={(event) => void submit(event)}
      >
        <label className="block text-sm">
          <span>Canonical feedback (optional)</span>
          <select
            className={fieldClass}
            aria-label="Canonical feedback"
            value={selectedFeedback?.id ?? ""}
            disabled={status.kind === "loading"}
            onChange={(event) => {
              const chosen =
                feedbackOptions.find(
                  (item) => item.id === event.target.value,
                ) ?? null;
              setSelectedFeedback(chosen);
              setOriginEvidenceId(chosen?.currentEvidenceId ?? "");
              setPriority(chosen?.priority ?? "normal");
              setGoalCommitmentId("");
              setPrediction("");
              setAlternatives("");
              setUncertainty("");
            }}
          >
            <option value="">Generic evidence-backed draft</option>
            {feedbackOptions.map((item) => (
              <option key={item.id} value={item.id}>
                {item.category}: {item.text?.slice(0, 100)} · v{item.version}
              </option>
            ))}
          </select>
        </label>
        {selectedFeedback ? (
          <fieldset
            className="space-y-3 rounded-xl border border-lantern-ink/10 p-3"
            disabled={status.kind === "loading"}
          >
            <legend>Feedback-backed proposal — not a commitment</legend>
            <p className="text-xs text-lantern-ink/60">
              This pins feedback v{selectedFeedback.version}. Source and goal
              freshness are rechecked on submit and commitment. Report volume is
              not measured demand.
            </p>
            <label className="block text-sm">
              Acceptance target
              <select
                className={fieldClass}
                aria-label="Acceptance target"
                value={goalCommitmentId}
                onChange={(event) => setGoalCommitmentId(event.target.value)}
                required
              >
                <option value="">Select a stored goal commitment</option>
                {goalCommitments.map((goal) => (
                  <option key={goal.id} value={goal.id}>
                    {formatGoalTarget(goal)}
                  </option>
                ))}
              </select>
            </label>
            <p role="note">
              Choices show a bounded recent history. Older targets may be
              omitted; use the goal-commitment API to inspect their history.
            </p>
            {goalCommitments.length === 0 ? (
              <p role="note">
                Create an acceptance target through the goal-commitment API
                before proposing feedback-backed work.
              </p>
            ) : null}
            <label className="block text-sm">
              Proposed priority
              <select
                className={fieldClass}
                aria-label="Proposed priority"
                value={priority}
                onChange={(event) => setPriority(event.target.value)}
              >
                {ProductFeedbackPrioritySchema.options.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm">
              Falsifiable prediction
              <textarea
                className={fieldClass}
                aria-label="Falsifiable prediction"
                maxLength={2000}
                value={prediction}
                onChange={(event) => setPrediction(event.target.value)}
                required
              />
            </label>
            <label className="block text-sm">
              Alternatives (one per line, up to five)
              <textarea
                className={fieldClass}
                aria-label="Alternatives"
                value={alternatives}
                onChange={(event) => setAlternatives(event.target.value)}
                required
              />
            </label>
            <label className="block text-sm">
              Uncertainty
              <textarea
                className={fieldClass}
                aria-label="Uncertainty"
                maxLength={1000}
                value={uncertainty}
                onChange={(event) => setUncertainty(event.target.value)}
                required
              />
            </label>
          </fieldset>
        ) : null}
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-lantern-ink/80">
            Title
          </span>
          <input
            className={fieldClass}
            value={title}
            disabled={status.kind === "loading"}
            onChange={(event) => setTitle(event.target.value)}
            required
          />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-lantern-ink/80">
            Problem statement
          </span>
          <textarea
            className={fieldClass}
            value={problem}
            disabled={status.kind === "loading"}
            onChange={(event) => setProblem(event.target.value)}
            rows={3}
            required
          />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-lantern-ink/80">
            Origin evidence
          </span>
          <select
            className={fieldClass}
            value={originEvidenceId}
            disabled={status.kind === "loading" || selectedFeedback !== null}
            onChange={(event) => setOriginEvidenceId(event.target.value)}
            required
          >
            <option value="" disabled>
              Select evidence
            </option>
            {selectedFeedback &&
            !evidenceOptions.some(
              (option) => option.id === originEvidenceId,
            ) ? (
              <option value={originEvidenceId}>
                Pinned feedback evidence: {originEvidenceId}
              </option>
            ) : null}
            {evidenceOptions
              .filter(
                (option) =>
                  selectedFeedback !== null ||
                  !option.source.startsWith(
                    `customer_voice:${productFeedbackProvider}:`,
                  ),
              )
              .map((option) => (
                <option key={option.id} value={option.id}>
                  {option.source} — {option.observedAt}
                </option>
              ))}
          </select>
        </label>
        <button
          type="submit"
          disabled={status.kind === "loading"}
          className={primaryButtonClass}
        >
          Register item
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
      </form>
    </Card>
  );
}

export function OperatorRoadmapItem({
  detail,
}: {
  detail: ApplicationRoadmapItem;
}) {
  const activeDecision =
    detail.decisions.find((decision) => decision.verdict === "accepted") ??
    null;

  return (
    <main className="space-y-8">
      <Card>
        <Link
          href={`/applications/${detail.applicationId}/roadmap`}
          className="text-sm text-lantern-moss hover:underline"
        >
          ← Back to roadmap
        </Link>
        <h2 className="mt-2 text-lg font-semibold text-lantern-ink">
          {detail.item.title}
        </h2>
        <p className="mt-1 text-sm text-lantern-ink/70">
          {detail.item.problem}
        </p>
        <FeedbackProposalSummary
          proposal={detail.item.feedbackProposal}
          goal={detail.acceptanceTarget}
        />
        <p className="mt-2 text-xs text-lantern-ink/50">
          Origin evidence: {detail.item.originEvidenceId}
          {detail.item.originOpportunityId
            ? ` · Origin opportunity: ${detail.item.originOpportunityId}`
            : ""}
        </p>
      </Card>

      <SupportRoadmapLineagePanel lineage={detail.supportLineage} />

      <DecideRoadmapItemForm
        applicationId={detail.applicationId}
        roadmapItemId={detail.item.id}
        evidenceOptions={detail.evidenceOptions}
        activeDecisionId={activeDecision?.id ?? null}
        defaultCitedEvidenceId={
          detail.item.feedbackProposal
            ? detail.item.originEvidenceId
            : undefined
        }
      />

      <Card>
        <h2 className="text-lg font-semibold text-lantern-ink">
          Decision history
        </h2>
        {detail.decisions.length === 0 ? (
          <div className="mt-3">
            <EmptyState>No decisions recorded yet.</EmptyState>
          </div>
        ) : (
          <ul className="mt-4 space-y-3">
            {detail.decisions.map((decision) => (
              <li
                key={decision.id}
                className="rounded-xl border border-lantern-ink/10 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-lantern-ink">
                    {decision.action}
                  </p>
                  <StatusPill
                    label={decision.verdict}
                    tone={verdictTone[decision.verdict]}
                  />
                </div>
                <p className="mt-1 text-sm text-lantern-ink/70">
                  {decision.rationale}
                </p>
                <p className="mt-2 text-xs text-lantern-ink/50">
                  Cited evidence: {decision.citedEvidenceId}
                  {decision.supersedesDecisionId
                    ? ` · Supersedes: ${decision.supersedesDecisionId}`
                    : ""}
                </p>
                {decision.verdict === "refused" &&
                decision.reasonCodes.length > 0 ? (
                  <p className="mt-2 text-xs font-medium text-red-700">
                    Refused: {decision.reasonCodes.join(", ")}
                  </p>
                ) : null}
                <p className="mt-2 text-xs text-lantern-ink/40">
                  {decision.createdBy} · {decision.createdAt}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </main>
  );
}

function DecideRoadmapItemForm({
  applicationId,
  roadmapItemId,
  evidenceOptions,
  activeDecisionId,
  defaultCitedEvidenceId,
}: {
  applicationId: string;
  roadmapItemId: string;
  evidenceOptions: ApplicationRoadmapItem["evidenceOptions"];
  activeDecisionId: string | null;
  defaultCitedEvidenceId: string | undefined;
}) {
  const router = useRouter();
  const [action, setAction] = useState<RoadmapDecisionAction>("propose");
  const [citedEvidenceId, setCitedEvidenceId] = useState(
    defaultCitedEvidenceId ?? "",
  );
  const [rationale, setRationale] = useState("");
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  const [submission, setSubmission] = useState(() => nextSubmission());

  if (evidenceOptions.length === 0) {
    return (
      <Card>
        <h2 className="text-lg font-semibold text-lantern-ink">
          Request a decision
        </h2>
        <div className="mt-3">
          <EmptyState>
            Record evidence for this application before requesting a decision —
            every decision must cite the evidence it relies on.
          </EmptyState>
        </div>
      </Card>
    );
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status.kind === "loading") return;
    const input = RoadmapDecisionRequestSchema.safeParse({
      requestId: submission.requestId,
      action,
      citedEvidenceId,
      supersedesDecisionId: activeDecisionId,
      rationale,
    });
    if (!input.success) {
      setStatus({
        kind: "error",
        message:
          input.error.issues[0]?.message ?? "Decision details are invalid.",
      });
      return;
    }
    const result = await runCommand(
      {
        type: "product_roadmap_decision.decide",
        applicationId: applicationId as ApplicationId,
        roadmapItemId: roadmapItemId as RoadmapItemId,
        input: input.data,
      },
      submission.idempotencyKey,
      setStatus,
    );
    if (result !== null) {
      const verdict =
        typeof result === "object" && "decision" in result
          ? (result as { decision?: { verdict?: unknown } }).decision?.verdict
          : undefined;
      setStatus({
        kind: verdict === "accepted" ? "success" : "error",
        message:
          verdict === "accepted"
            ? "Decision accepted."
            : "Decision refused — see decision history for reason codes.",
      });
      setRationale("");
      setSubmission(nextSubmission());
      router.refresh();
    }
  }

  return (
    <Card>
      <h2 className="text-lg font-semibold text-lantern-ink">
        Request a decision
      </h2>
      {activeDecisionId ? (
        <p className="mt-2 text-xs text-lantern-ink/60">
          This item already has an active accepted decision ({activeDecisionId}
          ). Submitting a new decision will explicitly supersede it.
        </p>
      ) : null}
      <form
        className="mt-4 space-y-3"
        aria-label="Request a decision"
        onSubmit={(event) => void submit(event)}
      >
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-lantern-ink/80">
            Action
          </span>
          <select
            className={fieldClass}
            value={action}
            disabled={status.kind === "loading"}
            onChange={(event) =>
              setAction(event.target.value as RoadmapDecisionAction)
            }
          >
            <option value="propose">Propose</option>
            <option value="commit">Commit</option>
            <option value="reject">Reject</option>
          </select>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-lantern-ink/80">
            Cited evidence
          </span>
          <select
            className={fieldClass}
            value={citedEvidenceId}
            disabled={status.kind === "loading"}
            onChange={(event) => setCitedEvidenceId(event.target.value)}
            required
          >
            <option value="" disabled>
              Select evidence
            </option>
            {evidenceOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.source} — {option.observedAt}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-lantern-ink/80">
            Rationale
          </span>
          <textarea
            className={fieldClass}
            value={rationale}
            disabled={status.kind === "loading"}
            onChange={(event) => setRationale(event.target.value)}
            rows={3}
            required
          />
        </label>
        <button
          type="submit"
          disabled={status.kind === "loading"}
          className={primaryButtonClass}
        >
          Submit decision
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
      </form>
    </Card>
  );
}

function FeedbackProposalSummary({
  proposal,
  goal,
}: {
  proposal: FeedbackRoadmapProposal | undefined;
  goal: GoalCommitment | null | undefined;
}) {
  if (!proposal) return null;
  return (
    <section
      aria-label="Feedback proposal"
      className="mt-3 space-y-1 text-sm text-lantern-ink/70"
    >
      <p>
        Feedback: {proposal.feedbackId} · v{proposal.feedbackVersion} · Proposed
        priority: {proposal.priority}
      </p>
      <p>Prediction: {proposal.prediction}</p>
      <p>Uncertainty: {proposal.uncertainty}</p>
      <ul>
        {proposal.alternatives.map((alternative, index) => (
          <li key={`${String(index)}:${alternative}`}>
            Alternative: {alternative}
          </li>
        ))}
      </ul>
      <p>
        Acceptance target:{" "}
        {goal
          ? formatGoalTarget(goal)
          : `Unavailable (${proposal.goalCommitmentId})`}
      </p>
      <p className="text-xs">
        The target is a precommitted test, not evidence that this change caused
        an improvement. New commitments recheck source and goal validity.
      </p>
    </section>
  );
}

function formatGoalTarget(goal: GoalCommitment): string {
  return `${goal.goalTitle} — ${goal.targetDirection} ${goal.series.metric} to ${goal.targetValue} ${goal.series.unit} in ${String(goal.evaluationWindowDays)} days`;
}

function nextSubmission(): {
  requestId: string;
  idempotencyKey: IdempotencyKey;
} {
  return {
    requestId: crypto.randomUUID(),
    idempotencyKey: IdempotencyKeySchema.parse(crypto.randomUUID()),
  };
}

async function runCommand(
  command: PayloadOperatorCommand,
  idempotencyKey: IdempotencyKey,
  setStatus: (status: FormStatus) => void,
): Promise<unknown> {
  setStatus({ kind: "loading" });
  try {
    const response = await submitLanternCommand(command, idempotencyKey);
    if (!response.ok) {
      const text = await response.text();
      setStatus({
        kind: "error",
        message: messageFromBody(response.status, text),
      });
      return null;
    }
    const body: unknown = await response.json().catch(() => null);
    // The Payload relay forwards the Lantern command response unchanged,
    // which wraps the command result as `{ result: ... }`.
    if (typeof body !== "object" || body === null || !("result" in body)) {
      setStatus({
        kind: "error",
        message: "Command response was missing its result. Try again.",
      });
      return null;
    }
    return body.result;
  } catch (error) {
    setStatus({
      kind: "error",
      message:
        error instanceof Error
          ? error.message
          : "Failed to submit command. Try again.",
    });
    return null;
  }
}

function messageFromBody(status: number, text: string): string {
  if (!text) return `Command failed with status ${String(status)}`;
  try {
    const body = JSON.parse(text) as { message?: unknown; error?: unknown };
    if (typeof body.message === "string") return body.message;
    if (typeof body.error === "string") return body.error;
  } catch {
    return text;
  }
  return `Command failed with status ${String(status)}`;
}
