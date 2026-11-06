"use client";
import { useState, useRef, useEffect } from "react";
import type { SubmitEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { ApplicationLearning } from "@lantern/db";
import {
  DefaultOpportunityRankingWeights,
  PayloadOperatorCommandSchema,
  type StoreConversionMeasurementPlan,
  type StoreConversionReadout,
  OpportunityRankingEvaluationRequestSchema,
  OpportunityRankingWeightsSchema,
  type ApplicationId,
  type EvidenceId,
  type ExperimentDecisionAction,
  type ExperimentId,
  type ObservationId,
  type OpportunityDispositionStatus,
  type OpportunityId,
  type OpportunityPlanningSnapshot,
  type OpportunityRankingWeights,
  type PayloadOperatorCommand,
  type RiskLevel,
  type ProductFeedback,
  type ProductFeedbackCategory,
  type ProductFeedbackPlatform,
  type ProductFeedbackPriority,
  type ProductFeedbackStatus,
} from "@lantern/contracts";
import {
  executeOperatorCommand,
  isOutcomeUnknown,
  runOperatorCommand,
  type CommandStatus,
} from "../operator-ui/command-response";
import { Card } from "../operator-ui/card";
import { EmptyState } from "../operator-ui/empty-state";
import { Stat } from "../operator-ui/stat";
import { StatusPill } from "../operator-ui/status-pill";
import { LearningPromotionsSection } from "./LearningPromotionsSection";
import { OpportunityDerivationDetails } from "./OpportunityDerivationDetails";
import { StoreConversionReporting } from "./StoreConversionReporting";
import { ListingIntentPlanReview } from "./ListingIntentPlanReview";

type FormStatus = CommandStatus;

const rankingWeightLabels: Record<keyof OpportunityRankingWeights, string> = {
  evidenceQuality: "Evidence quality",
  impact: "Impact",
  confidence: "Confidence",
  effort: "Effort penalty",
  fit: "Product fit",
  risk: "Risk penalty",
  freshness: "Freshness",
};

const rankingWeightKeys = Object.keys(rankingWeightLabels) as Array<
  keyof OpportunityRankingWeights
>;

const fieldClass =
  "w-full rounded-xl border border-lantern-line-strong bg-white px-3 py-2 text-sm focus:border-lantern-moss focus:outline-none disabled:opacity-60";
const primaryButtonClass =
  "rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink disabled:cursor-not-allowed disabled:opacity-60";
const secondaryButtonClass =
  "rounded-md border border-lantern-line-strong bg-white px-3.5 py-2 text-sm font-semibold hover:bg-lantern-moss/5 disabled:cursor-not-allowed disabled:opacity-60";

export function OperatorLearning({
  learning,
}: {
  learning: ApplicationLearning;
}) {
  const activeFeedback = learning.productFeedback.filter(
    (item) => item.lifecycle === "active",
  );

  return (
    <main className="space-y-8">
      <DraftExperimentsSection learning={learning} />
      <OutcomesSection learning={learning} />
      <ExperimentDecisionControls learning={learning} />
      <ExperimentDecisionsSection learning={learning} />
      <MemoryQualitySection learning={learning} />
      <LearningPromotionsSection promotions={learning.learningPromotions} />
      <EvidenceDecisionControls applicationId={learning.id} />
      <OpportunityPlanningControls learning={learning} />
      <ProductFeedbackSection
        applicationId={learning.id}
        allFeedback={learning.productFeedback}
        activeFeedback={activeFeedback}
      />
    </main>
  );
}

function ExperimentDecisionControls({
  learning,
}: {
  learning: ApplicationLearning;
}) {
  const router = useRouter();
  const workspace = learning.decisionWorkspace;
  const unboundExperiments = workspace.experiments.filter(
    (experiment) =>
      experiment.binding === null &&
      !experiment.specification?.storeConversionPlan &&
      experiment.specification?.primaryMetric !==
        "store_listing_install_click_through_rate",
  );
  const boundExperiments = workspace.experiments.filter(
    (experiment) =>
      experiment.binding !== null &&
      (experiment.status === "running" ||
        experiment.status === "insufficient_data"),
  );
  const [bindExperimentId, setBindExperimentId] = useState(
    unboundExperiments[0]?.id ?? "",
  );
  const [measurementPlanId, setMeasurementPlanId] = useState(
    workspace.measurementPlans[0]?.id ?? "",
  );
  const [decideExperimentId, setDecideExperimentId] = useState(
    boundExperiments[0]?.id ?? "",
  );
  const selectedBound = boundExperiments.find(
    (experiment) => experiment.id === decideExperimentId,
  );
  const admittedForBinding = workspace.admittedMeasurements.filter(
    (measurement) =>
      selectedBound?.binding?.measurementPlanId === measurement.planId,
  );
  const [measurementEvidenceId, setMeasurementEvidenceId] = useState(
    admittedForBinding[0]?.evidenceId ?? "",
  );
  const [action, setAction] = useState<ExperimentDecisionAction>("stop");
  const [rationale, setRationale] = useState("");
  const [bindStatus, setBindStatus] = useState<FormStatus>({ kind: "idle" });
  const [decideStatus, setDecideStatus] = useState<FormStatus>({
    kind: "idle",
  });

  async function bind(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!bindExperimentId || !measurementPlanId) {
      setBindStatus({
        kind: "error",
        message: "Select an experiment and measurement plan.",
      });
      return;
    }
    const ok = await runOperatorCommand(
      {
        type: "experiment.measurement.bind",
        applicationId: asApplicationId(learning.id),
        experimentId: asExperimentId(bindExperimentId),
        input: {
          requestId: crypto.randomUUID(),
          measurementPlanId,
        },
      },
      setBindStatus,
      { onConflict: () => router.refresh() },
    );
    if (ok) {
      setBindStatus({ kind: "success", message: "Measurement plan bound." });
      router.refresh();
    }
  }

  async function decide(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!decideExperimentId || !measurementEvidenceId || !rationale.trim()) {
      setDecideStatus({
        kind: "error",
        message: "Select evidence and enter a rationale.",
      });
      return;
    }
    const ok = await runOperatorCommand(
      {
        type: "experiment.decision.record",
        applicationId: asApplicationId(learning.id),
        experimentId: asExperimentId(decideExperimentId),
        input: {
          requestId: crypto.randomUUID(),
          measurementEvidenceId: asEvidenceId(measurementEvidenceId),
          action,
          rationale: rationale.trim(),
        },
      },
      setDecideStatus,
      { onConflict: () => router.refresh() },
    );
    if (ok) {
      setDecideStatus({ kind: "success", message: "Decision recorded." });
      setRationale("");
      router.refresh();
    }
  }

  return (
    <section
      className="space-y-4"
      aria-labelledby="experiment-decision-controls-heading"
    >
      <h2
        id="experiment-decision-controls-heading"
        className="text-xl font-semibold tracking-tight"
      >
        Record experiment decisions
      </h2>
      <p className="text-sm text-lantern-muted">
        Bind a lifecycle measurement plan, decide against admitted evidence,
        then materialize accepted decisions below. Policy stays deterministic;
        this only submits operator intent.
      </p>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h3 className="font-semibold">Bind measurement</h3>
          {unboundExperiments.length === 0 ||
          workspace.measurementPlans.length === 0 ? (
            <p className="mt-3 text-sm text-lantern-muted">
              Need an unbound experiment and at least one measurement plan
              revision.
            </p>
          ) : (
            <form
              onSubmit={(event) => {
                void bind(event);
              }}
              className="mt-3 space-y-3"
            >
              {formLabel("Experiment", `bind-experiment-${learning.id}`)}
              <select
                id={`bind-experiment-${learning.id}`}
                value={bindExperimentId}
                onChange={(event) => setBindExperimentId(event.target.value)}
                disabled={bindStatus.kind === "loading"}
                className={fieldClass}
                required
              >
                {unboundExperiments.map((experiment) => (
                  <option key={experiment.id} value={experiment.id}>
                    {experiment.title} · {experiment.status}
                  </option>
                ))}
              </select>
              {formLabel("Measurement plan", `bind-plan-${learning.id}`)}
              <select
                id={`bind-plan-${learning.id}`}
                value={measurementPlanId}
                onChange={(event) => setMeasurementPlanId(event.target.value)}
                disabled={bindStatus.kind === "loading"}
                className={fieldClass}
                required
              >
                {workspace.measurementPlans.map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    {plan.planKey} · r{plan.revision}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className={primaryButtonClass}
                disabled={bindStatus.kind === "loading"}
              >
                Bind plan
              </button>
              <StatusMessage status={bindStatus} />
            </form>
          )}
        </Card>
        <Card>
          <h3 className="font-semibold">Decide</h3>
          {boundExperiments.length === 0 ? (
            <p className="mt-3 text-sm text-lantern-muted">
              Bind a running or insufficient-data experiment first.
            </p>
          ) : (
            <form
              onSubmit={(event) => {
                void decide(event);
              }}
              className="mt-3 space-y-3"
            >
              {formLabel("Experiment", `decide-experiment-${learning.id}`)}
              <select
                id={`decide-experiment-${learning.id}`}
                value={decideExperimentId}
                onChange={(event) => {
                  const nextId = event.target.value;
                  setDecideExperimentId(nextId);
                  const next = boundExperiments.find(
                    (experiment) => experiment.id === nextId,
                  );
                  const admitted = workspace.admittedMeasurements.filter(
                    (measurement) =>
                      next?.binding?.measurementPlanId === measurement.planId,
                  );
                  setMeasurementEvidenceId(admitted[0]?.evidenceId ?? "");
                }}
                disabled={decideStatus.kind === "loading"}
                className={fieldClass}
                required
              >
                {boundExperiments.map((experiment) => (
                  <option key={experiment.id} value={experiment.id}>
                    {experiment.title} · {experiment.status}
                  </option>
                ))}
              </select>
              {formLabel(
                "Admitted measurement evidence",
                `decide-evidence-${learning.id}`,
              )}
              <select
                id={`decide-evidence-${learning.id}`}
                value={measurementEvidenceId}
                onChange={(event) =>
                  setMeasurementEvidenceId(event.target.value)
                }
                disabled={decideStatus.kind === "loading"}
                className={fieldClass}
                required
              >
                {admittedForBinding.length === 0 ? (
                  <option value="">
                    No admitted evidence for this binding
                  </option>
                ) : (
                  admittedForBinding.map((measurement) => (
                    <option
                      key={measurement.evidenceId}
                      value={measurement.evidenceId}
                    >
                      {measurement.decision}
                      {measurement.admissible ? "" : " · inadmissible"} ·{" "}
                      {new Date(measurement.observedAt).toLocaleString()}
                    </option>
                  ))
                )}
              </select>
              {formLabel("Action", `decide-action-${learning.id}`)}
              <select
                id={`decide-action-${learning.id}`}
                value={action}
                onChange={(event) =>
                  setAction(event.target.value as ExperimentDecisionAction)
                }
                disabled={decideStatus.kind === "loading"}
                className={fieldClass}
              >
                <option value="stop">Stop</option>
                <option value="continue">Continue</option>
                <option value="scale">Scale</option>
              </select>
              {formLabel("Rationale", `decide-rationale-${learning.id}`)}
              <textarea
                id={`decide-rationale-${learning.id}`}
                value={rationale}
                onChange={(event) => setRationale(event.target.value)}
                maxLength={2_000}
                required
                rows={3}
                disabled={decideStatus.kind === "loading"}
                className={fieldClass}
              />
              <button
                type="submit"
                className={primaryButtonClass}
                disabled={
                  decideStatus.kind === "loading" ||
                  admittedForBinding.length === 0
                }
              >
                Record decision
              </button>
              <StatusMessage status={decideStatus} />
            </form>
          )}
        </Card>
      </div>
    </section>
  );
}

function ExperimentDecisionsSection({
  learning,
}: {
  learning: ApplicationLearning;
}) {
  const router = useRouter();
  const materializations = new Map(
    learning.experimentDecisionMaterializations.map((effect) => [
      effect.decisionId,
      effect,
    ]),
  );
  return (
    <section
      className="space-y-4"
      aria-labelledby="experiment-decisions-heading"
    >
      <h2
        id="experiment-decisions-heading"
        className="text-xl font-semibold tracking-tight"
      >
        Experiment decisions
      </h2>
      <p className="text-sm text-lantern-muted">
        Deterministic policy results over admitted measurement evidence. A
        ledger decision does not by itself change experiment lifecycle state.
      </p>
      {learning.experimentDecisions.length === 0 ? (
        <EmptyState>No experiment decisions recorded.</EmptyState>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {learning.experimentDecisions.map((decision) => (
            <Card key={decision.id}>
              <div className="flex items-center justify-between gap-3">
                <h3 className="font-semibold capitalize">{decision.action}</h3>
                <StatusPill
                  label={decision.verdict}
                  tone={decision.verdict === "accepted" ? "success" : "error"}
                />
              </div>
              <p className="mt-3 text-sm text-lantern-muted">
                Measurement: {decision.measurementDecision.replaceAll("_", " ")}
              </p>
              <p className="mt-1 text-xs text-lantern-muted">
                {new Date(decision.createdAt).toLocaleString()}
              </p>
              {materializations.get(decision.id) ? (
                <p className="mt-2 text-sm font-medium text-lantern-ink/75">
                  Effect: {materializations.get(decision.id)?.fromStatus} →{" "}
                  {materializations.get(decision.id)?.toStatus}
                  {materializations.get(decision.id)?.effectKind === "no_change"
                    ? " (no lifecycle change)"
                    : ""}
                </p>
              ) : decision.verdict === "accepted" ? (
                <MaterializeDecisionButton
                  applicationId={learning.id}
                  experimentId={decision.experimentId}
                  decisionId={decision.id}
                  onDone={() => router.refresh()}
                />
              ) : null}
              {decision.reasonCodes.length > 0 ? (
                <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-lantern-muted">
                  {decision.reasonCodes.map((reason) => (
                    <li key={reason}>{reason.replaceAll("_", " ")}</li>
                  ))}
                </ul>
              ) : null}
            </Card>
          ))}
        </div>
      )}
    </section>
  );
}

function MaterializeDecisionButton({
  applicationId,
  experimentId,
  decisionId,
  onDone,
}: {
  applicationId: string;
  experimentId: string;
  decisionId: string;
  onDone: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function materialize() {
    if (!confirmed || status.kind === "loading") return;
    const ok = await runOperatorCommand(
      {
        type: "experiment.decision.materialize",
        applicationId: asApplicationId(applicationId),
        experimentId: asExperimentId(experimentId),
        decisionId,
        input: {},
      },
      setStatus,
      { onConflict: onDone },
    );
    if (ok) {
      setStatus({ kind: "success", message: "Decision materialized." });
      onDone();
    }
  }

  return (
    <div className="mt-3 space-y-2">
      <p className="text-sm font-medium text-amber-700">
        Accepted, not yet materialized
      </p>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
          disabled={status.kind === "loading"}
        />
        Apply the accepted decision to experiment lifecycle state.
      </label>
      <button
        type="button"
        className={secondaryButtonClass}
        disabled={!confirmed || status.kind === "loading"}
        onClick={() => void materialize()}
      >
        Materialize
      </button>
      <StatusMessage status={status} />
    </div>
  );
}

function MemoryQualitySection({ learning }: { learning: ApplicationLearning }) {
  const quality = learning.memoryQuality;
  return (
    <section className="space-y-4" aria-labelledby="memory-quality-heading">
      <h2
        id="memory-quality-heading"
        className="text-xl font-semibold tracking-tight"
      >
        Memory retrieval quality
      </h2>
      <p className="text-sm text-lantern-muted">
        Last {quality.windowDays} days. Rejected candidates are classified from
        authoritative PostgreSQL state; relevance and contradiction rates use
        explicitly assessed returned memories only.
      </p>
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Stat label="Recall events" value={quality.recallCount} />
        <Stat
          label="Assessment coverage"
          value={formatRate(quality.assessmentCoverageRate)}
        />
        <Stat
          label="Stale candidates"
          value={formatRate(quality.staleCandidateRate)}
        />
        <Stat
          label="Superseded candidates"
          value={formatRate(quality.supersededCandidateRate)}
        />
        <Stat
          label="Irrelevant returns"
          value={formatRate(quality.irrelevantReturnedRate)}
        />
        <Stat
          label="Contradictory returns"
          value={formatRate(quality.contradictoryReturnedRate)}
        />
      </dl>
    </section>
  );
}

function formatRate(value: number | null): string {
  return value === null ? "No data" : `${String(Math.round(value * 100))}%`;
}

function DraftExperimentsSection({
  learning,
}: {
  learning: ApplicationLearning;
}) {
  const drafts = learning.decisionWorkspace.experiments.filter(
    (item) =>
      (item.status === "draft" ||
        (item.specification?.primaryMetric ===
          "store_listing_install_click_through_rate" &&
          item.status !== "retired")) &&
      (!item.specification || item.specification.applicationId === learning.id),
  );
  if (drafts.length === 0) return null;
  const observationStatuses = new Map(
    drafts.map(({ id, specification }) => [
      id,
      specification?.storeConversionPlan
        ? observedReadoutStatus(
            learning.id,
            id,
            specification.storeConversionPlan,
            specification.storeConversionReadout,
            learning.listingProposals ?? [],
          )
        : null,
    ]),
  );
  return (
    <section
      className="space-y-4"
      aria-labelledby="draft-experiments-heading"
      id="draft-experiments"
    >
      <h2 id="draft-experiments-heading" className="text-xl font-semibold">
        {drafts.some((item) => item.status !== "draft")
          ? "Review experiment plans"
          : "Review draft experiments"}
      </h2>
      <p className="max-w-prose text-sm text-lantern-muted">
        Review the proposed change, success criteria and limits before deciding
        whether to proceed. Reviewing does not approve publication or launch an
        experiment.
      </p>
      {drafts.map(({ id, title, specification: draft, binding, status }) => (
        <Card key={id}>
          <article className="space-y-3 break-words">
            <h3 className="font-semibold">{title}</h3>
            <StatusPill
              label={
                draft?.primaryMetric ===
                  "store_listing_install_click_through_rate" &&
                draft.listingIntentReadout?.publication
                  ? draft.listingIntentReadout.status === "completed"
                    ? "Intent readout complete"
                    : "Published — observing intent"
                  : (observationStatuses.get(id)?.label ??
                    (status === "draft" ? "Draft — not launched" : status))
              }
            />
            <p className="text-sm">Lifecycle: {draft?.status ?? status}</p>
            {draft?.result === null && draft.decision === "pending" ? (
              <p className="text-sm">Experiment outcome: pending</p>
            ) : null}
            {draft ? (
              <>
                <p className="text-sm">Proposed wording: {draft.message}</p>
                <dl className="grid gap-3 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-lantern-muted">Primary metric</dt>
                    <dd>{draft.primaryMetric.replaceAll("_", " ")}</dd>
                  </div>
                  <div>
                    <dt className="text-lantern-muted">Audience</dt>
                    <dd>{draft.audience}</dd>
                  </div>
                  <div>
                    <dt className="text-lantern-muted">Baseline → target</dt>
                    <dd>
                      {draft.baseline === null
                        ? "Not recorded"
                        : draft.primaryMetric ===
                            "store_listing_conversion_rate"
                          ? `${String(Number((draft.baseline * 100).toFixed(4)))}%`
                          : draft.baseline}
                      {" → "}
                      {draft.primaryMetric === "store_listing_conversion_rate"
                        ? `${String(Number((draft.target * 100).toFixed(4)))}%`
                        : draft.target}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-lantern-muted">
                      Minimum sample / timebox
                    </dt>
                    <dd>
                      {draft.minimumSample} / {draft.timeboxDays} days
                    </dd>
                  </div>
                </dl>
                <p className="max-w-prose text-sm text-lantern-muted">
                  {draft.mechanism}
                </p>
                <h4 className="text-sm font-semibold">
                  Guardrails and stop conditions
                </h4>
                <ul className="list-disc space-y-1 pl-5 text-sm">
                  {draft.guardrails.map((guardrail, index) => (
                    <li key={`${String(index)}:${guardrail}`}>{guardrail}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-sm text-lantern-muted">
                Draft details are unavailable. Do not approve based on a title
                alone; refresh or inspect the saved experiment first.
              </p>
            )}
            {draft?.primaryMetric ===
            "store_listing_install_click_through_rate" ? (
              <ListingIntentPlanReview
                applicationId={learning.id}
                experiment={draft}
              />
            ) : draft?.storeConversionPlan ? (
              <StoreConversionPlanReview
                applicationId={learning.id}
                experimentId={id}
                plan={draft.storeConversionPlan}
                proposals={learning.listingProposals ?? []}
                readout={draft.storeConversionReadout}
                observationVerified={
                  observationStatuses.get(id)?.verified ?? false
                }
              />
            ) : !binding ? (
              <p className="text-sm">
                {learning.decisionWorkspace.measurementPlans.length > 0
                  ? "Before launch, choose a measurement plan in the binding form below. "
                  : "Experiment launch is blocked: no measurement plan is configured. Plan creation currently requires operator setup; this page cannot create one. "}
                <Link
                  className="underline"
                  href={`/applications/${learning.id}/measurement`}
                >
                  Inspect measurement coverage
                </Link>{" "}
                while planning the experiment. Publishing the listing is a
                separate approval.
              </p>
            ) : null}
          </article>
        </Card>
      ))}
    </section>
  );
}

function StoreConversionPlanReview({
  applicationId,
  experimentId,
  plan,
  proposals,
  readout,
  observationVerified,
}: {
  applicationId: string;
  experimentId: string;
  plan: StoreConversionMeasurementPlan;
  proposals: NonNullable<ApplicationLearning["listingProposals"]>;
  readout?: StoreConversionReadout | undefined;
  observationVerified: boolean;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<CommandStatus>({ kind: "idle" });
  const inFlight = useRef(false);
  const key = `lantern:observed-plan:${applicationId}:${experimentId}:${plan.planSha256}`;
  const [proposalId, setProposalId] = useState("");
  const [pendingRetry, setPendingRetry] = useState(false);
  const eligibleProposals = proposals.filter(
    (proposal) =>
      proposal.applicationId === applicationId &&
      proposal.platform === "google_play" &&
      proposal.status === "current",
  );
  const selectedProposal = eligibleProposals.find((p) => p.id === proposalId);
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(key);
      if (saved) setPendingRetry(true);
    } catch {
      setStatus({
        kind: "error",
        message:
          "Browser storage is unavailable. Binding cannot be safely retried until storage is available.",
      });
    }
  }, [key]);
  async function bind() {
    if (inFlight.current || plan.binding || status.kind === "success") return;
    inFlight.current = true;
    try {
      const saved = sessionStorage.getItem(key);
      if (!saved && !selectedProposal)
        throw new Error("Choose the exact listing proposal to measure first");
      const command = PayloadOperatorCommandSchema.parse(
        saved
          ? JSON.parse(saved)
          : {
              type: "experiment.store_conversion_plan.bind",
              applicationId,
              experimentId,
              input: {
                requestId: crypto.randomUUID(),
                planSha256: plan.planSha256,
                listingProposalId: selectedProposal?.id,
                targetContentSha256: selectedProposal?.targetContentSha256,
              },
            },
      );
      if (
        command.type !== "experiment.store_conversion_plan.bind" ||
        command.applicationId !== applicationId ||
        command.experimentId !== experimentId ||
        command.input.planSha256 !== plan.planSha256 ||
        !proposals.some(
          (proposal) =>
            proposal.applicationId === applicationId &&
            proposal.platform === "google_play" &&
            proposal.id === command.input.listingProposalId &&
            proposal.targetContentSha256 === command.input.targetContentSha256,
        )
      )
        throw new Error(
          "Recovered plan command does not match this application and reviewed plan",
        );
      sessionStorage.setItem(key, JSON.stringify(command));
      setPendingRetry(true);
      const outcome = await executeOperatorCommand(command, setStatus);
      if (!isOutcomeUnknown(outcome)) {
        sessionStorage.removeItem(key);
        setPendingRetry(false);
      }
      if (outcome.ok) {
        setStatus({
          kind: "success",
          message:
            "Reviewed observational plan bound. Nothing was published or launched.",
        });
        router.refresh();
      }
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Cannot safely bind the reviewed plan",
      });
    } finally {
      inFlight.current = false;
    }
  }
  if (
    plan.applicationId !== applicationId ||
    plan.experimentId !== experimentId
  )
    return (
      <p role="alert">
        Measurement plan scope mismatch. Refresh before continuing.
      </p>
    );
  return (
    <section
      className="space-y-3 border-t border-lantern-line-strong pt-3"
      aria-label="Observed store conversion measurement plan"
    >
      <h4 className="font-semibold">
        {plan.binding
          ? "Measurement plan bound"
          : "Review and bind the measurement plan"}
      </h4>
      <p className="text-sm">
        Exploratory pre/post comparison, not a randomized experiment.
      </p>
      <p className="text-sm">
        Observed baseline: {plan.baseline.acquisitions} acquisitions /{" "}
        {plan.baseline.visitors} visitors,{" "}
        {plan.baseline.windowStart.slice(0, 10)} to{" "}
        {plan.baseline.windowEnd.slice(0, 10)} (UTC, end exclusive).
      </p>
      <p className="text-sm text-lantern-muted">{plan.coverage}</p>
      <p className="text-sm">
        Minimum {plan.minimumVisitors} measured visitors over{" "}
        {plan.durationDays} days. The measurement window starts only after
        separately approved, verified publication. Binding does not grant that
        approval or start the window.
      </p>
      <details className="text-sm break-words">
        <summary>Plan identity and baseline provenance</summary>
        <p>
          Revision {plan.revision} · {plan.normalizationRevision}
        </p>
        <p>Plan fingerprint: {plan.planSha256}</p>
        <p>Raw artifact: {plan.rawArtifactId}</p>
        <p>Baseline observation: {plan.baseline.ratioObservationId}</p>
        <p>Visitors observation: {plan.baseline.visitorsObservationId}</p>
        <p>
          Acquisitions observation: {plan.baseline.acquisitionsObservationId}
        </p>
      </details>
      {plan.binding ? (
        <p className="text-sm break-words">
          Bound at {plan.binding.boundAt}. Publication and experiment launch
          remain separate.
          {plan.binding.publicationTarget ? (
            <>
              {" "}
              Tracking only listing proposal{" "}
              {plan.binding.publicationTarget.proposalId}, target{" "}
              {plan.binding.publicationTarget.targetContentSha256}.
            </>
          ) : (
            " This legacy binding has no reviewed publication target; automatic observation cannot start."
          )}
        </p>
      ) : (
        <>
          <label
            className="block text-sm"
            htmlFor={`observed-proposal-${experimentId}`}
          >
            Listing proposal to measure
          </label>
          <select
            id={`observed-proposal-${experimentId}`}
            className={fieldClass}
            value={proposalId}
            disabled={pendingRetry || status.kind === "loading"}
            onChange={(event) => setProposalId(event.target.value)}
          >
            <option value="">Choose the reviewed listing proposal</option>
            {eligibleProposals.map((proposal) => (
              <option key={proposal.id} value={proposal.id}>
                {proposal.externalAppId} · {proposal.id}
              </option>
            ))}
          </select>
          {selectedProposal ? (
            <p className="text-sm break-words">
              Target fingerprint: {selectedProposal.targetContentSha256}.{" "}
              <Link
                className="underline"
                href={`/applications/${applicationId}/listing`}
              >
                Review listing diff
              </Link>
            </p>
          ) : null}
          <p className="text-sm">
            Bind the reviewed plan before granting publication approval. Binding
            does not approve publication; a past change cannot become a
            precommitted test afterward.
          </p>
          <p className="text-sm">
            Allow seven days after the fixed measurement window for delayed Play
            exports. Those extra days are for reporting only; their traffic is
            not counted.
          </p>
          {pendingRetry ? (
            <p className="text-sm">
              A binding response is unconfirmed. Retry the saved request; its
              publication target cannot be changed.
            </p>
          ) : eligibleProposals.length === 0 ? (
            <p className="text-sm">
              No current Google Play proposal is available. Review the listing
              page before binding.
            </p>
          ) : null}
          <button
            type="button"
            className={primaryButtonClass}
            disabled={
              status.kind === "loading" ||
              status.kind === "success" ||
              (!selectedProposal && !pendingRetry)
            }
            onClick={() => void bind()}
          >
            {status.kind === "loading"
              ? "Binding reviewed plan…"
              : "Bind reviewed measurement plan"}
          </button>
        </>
      )}
      {plan.binding ? (
        <ObservedConversionProgress
          plan={plan}
          readout={readout}
          observationVerified={observationVerified}
        />
      ) : null}
      {status.kind === "success" || status.kind === "error" ? (
        <p role="status" className="text-sm">
          {status.message}
        </p>
      ) : null}
    </section>
  );
}

function ObservedConversionProgress({
  plan,
  readout,
  observationVerified,
}: {
  plan: StoreConversionMeasurementPlan;
  readout?: StoreConversionReadout | undefined;
  observationVerified: boolean;
}) {
  if (!readout)
    return (
      <p className="text-sm">
        Waiting for the next mission check. Measurement starts only after the
        reviewed proposal has a separately approved, verified publication.
      </p>
    );
  if (readout.status === "waiting_publication" || !readout.publication)
    return (
      <p className="text-sm">
        Waiting for verified publication before observation can be confirmed.
      </p>
    );
  if (!observationVerified)
    return (
      <p role="alert">
        Measurement progress does not match the reviewed binding. Refresh before
        continuing.
      </p>
    );
  const title =
    readout.status === "completed"
      ? readout.outcome === "target_met"
        ? "Observed target met"
        : readout.outcome === "target_not_met"
          ? "Observed target not met"
          : "Observation inconclusive"
      : readout.status === "collecting"
        ? "Measuring observed conversion"
        : "Observation needs attention";
  return (
    <section
      className="space-y-2 border-t border-lantern-line-strong pt-3"
      aria-label="Observed conversion progress"
    >
      <h4 className="font-semibold">{title}</h4>
      {readout.window ? (
        <p className="text-sm">
          UTC window: {readout.window.startDay} to {readout.window.endDay} (end
          exclusive). {readout.coveredDays} of {readout.window.durationDays}{" "}
          daily reports received. Delayed-export deadline:{" "}
          {readout.window.reportingDeadlineDay} at 00:00 UTC. Collection and
          readout run automatically during mission checks; no researcher restart
          is needed.
        </p>
      ) : (
        <p className="text-sm">
          No measurement window has started. Publication approval and verified
          resulting state are still required.
        </p>
      )}
      {readout.aggregate ? (
        <p className="text-sm">
          {readout.aggregate.visitors} observed visitors /{" "}
          {plan.minimumVisitors} required · {readout.aggregate.acquisitions}{" "}
          acquisitions ·{" "}
          {readout.aggregate.ratio === null
            ? "conversion is not measurable without visitors"
            : `${(Number(readout.aggregate.ratio) * 100).toFixed(2)}% conversion`}
          . The outcome is assessed at the fixed window end, not at the first
          apparent improvement.
        </p>
      ) : null}
      <p className="text-sm">
        Collection freshness: {readout.collectionFreshness}.
      </p>
      {readout.reportingCoverage ? (
        <p className="text-sm">
          {closedMissingDayCount(readout)} closed daily reports are missing;
          open and future days are excluded. Missing data is not zero activity.
        </p>
      ) : readout.missingDays.length > 0 ? (
        <p className="text-sm">
          The saved readout lists missing daily reports, but its closed-day
          cutoff is unavailable. Missing data is not zero activity.
        </p>
      ) : null}
      <StoreConversionReporting coverage={readout.reportingCoverage} />
      {readout.blocker ? (
        <p role="status" className="text-sm">
          {readout.blocker}
        </p>
      ) : null}
      {readout.learning ? (
        <p className="text-sm">
          Advisory learning: {readout.learning} This is not a causal win,
          publication approval, or permission to scale.
        </p>
      ) : null}
      <details className="text-sm break-words">
        <summary>Publication and measurement sources</summary>
        <p>
          Publication action {readout.publication.externalActionId}; approval{" "}
          {readout.publication.approvalId}; verified at{" "}
          {readout.publication.publishedAt}; evidence{" "}
          {readout.publication.evidenceId}; snapshot{" "}
          {readout.publication.snapshotId}.
        </p>
        {readout.days.map((day) => (
          <p key={day.day}>
            {day.day}: {day.acquisitions}/{day.visitors}; ratio observation{" "}
            {day.ratioObservationId}; visitors {day.visitorsObservationId};
            acquisitions {day.acquisitionsObservationId}; raw artifact{" "}
            {day.rawArtifactId}.
          </p>
        ))}
        {readout.missingDays.length ? (
          <p>Missing UTC days: {readout.missingDays.join(", ")}</p>
        ) : null}
      </details>
    </section>
  );
}

function observedReadoutStatus(
  applicationId: string,
  experimentId: string,
  plan: StoreConversionMeasurementPlan,
  readout: StoreConversionReadout | undefined,
  proposals: NonNullable<ApplicationLearning["listingProposals"]>,
): { label: string; verified: boolean } {
  if (!plan.binding) return { label: "Draft — not launched", verified: false };
  const target = plan.binding.publicationTarget;
  const boundProposal = target
    ? proposals.find((proposal) => proposal.id === target.proposalId)
    : undefined;
  const targetMatchesProposal =
    !boundProposal ||
    (boundProposal.applicationId === applicationId &&
      boundProposal.platform === "google_play" &&
      boundProposal.targetContentSha256 === target?.targetContentSha256 &&
      boundProposal.baseSnapshotId === target.baseSnapshotId &&
      boundProposal.externalAppId === target.externalAppId);
  const matchesBinding =
    plan.applicationId === applicationId &&
    plan.experimentId === experimentId &&
    targetMatchesProposal &&
    Boolean(plan.binding.requestId) &&
    Boolean(target?.proposalId) &&
    Boolean(target?.targetContentSha256) &&
    Boolean(target?.baseSnapshotId) &&
    Boolean(target?.externalAppId);
  if (
    !readout ||
    readout.status === "waiting_publication" ||
    !readout.publication
  ) {
    return {
      label: "Observation unverified — awaiting verified publication",
      verified: false,
    };
  }
  const verified =
    matchesBinding &&
    readout.publication.proposalId === target?.proposalId &&
    readout.planSha256 === plan.planSha256 &&
    readout.bindRequestId === plan.binding.requestId;
  if (!verified)
    return {
      label: "Observation unverified — refresh before continuing",
      verified: false,
    };
  if (readout.status === "blocked")
    return { label: "Observation blocked", verified: true };
  if (readout.status === "completed") {
    return { label: "Observation complete", verified: true };
  }
  return { label: "Observing — collecting", verified: true };
}
function closedMissingDayCount(readout: StoreConversionReadout): number {
  const asOf = readout.reportingCoverage?.asOf;
  if (!asOf) return 0;
  const cutoff = Date.parse(asOf);
  return readout.missingDays.filter(
    (day) => Date.parse(`${day}T00:00:00.000Z`) + 86_400_000 <= cutoff,
  ).length;
}

function OutcomesSection({ learning }: { learning: ApplicationLearning }) {
  const { experiments, latestLearning } = learning.lifecycle;
  return (
    <section className="space-y-4" aria-labelledby="outcomes-heading">
      <h2
        id="outcomes-heading"
        className="text-xl font-semibold tracking-tight"
      >
        Outcomes
      </h2>
      <dl className="grid gap-3 sm:grid-cols-3">
        <Stat label="Draft experiments" value={experiments.draft} />
        <Stat label="Running experiments" value={experiments.running} />
        <Stat label="Concluded experiments" value={experiments.concluded} />
      </dl>
      <Card>
        <h3 className="font-semibold">Latest attributable outcome</h3>
        {latestLearning ? (
          <div className="mt-3 space-y-2 text-sm leading-6">
            <p className="font-medium">{latestLearning.experimentTitle}</p>
            <p className="text-lantern-muted">{latestLearning.summary}</p>
            <StatusPill label={latestLearning.experimentStatus} />
          </div>
        ) : (
          <p className="mt-3 text-sm text-lantern-muted">
            No learning recorded.
          </p>
        )}
      </Card>
      {learning.blockingReviews && learning.blockingReviews.length > 0 ? (
        <Card>
          <h3 className="font-semibold">Blocking reviews</h3>
          <ul className="mt-3 space-y-2 text-sm">
            {learning.blockingReviews.map((review) => (
              <li
                key={review.id}
                className="flex items-baseline justify-between gap-3"
              >
                <span>{review.assetTitle}</span>
                <StatusPill label={review.verdict} tone="error" />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </section>
  );
}

function OpportunityPlanningControls({
  learning,
}: {
  learning: ApplicationLearning;
}) {
  const router = useRouter();
  const initialWeights =
    learning.opportunityPlanning.policy?.weights ??
    DefaultOpportunityRankingWeights;
  const [weights, setWeights] = useState<
    Record<keyof OpportunityRankingWeights, string>
  >(
    Object.fromEntries(
      Object.entries(initialWeights).map(([key, value]) => [
        key,
        String(value),
      ]),
    ) as Record<keyof OpportunityRankingWeights, string>,
  );
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function configure(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = OpportunityRankingWeightsSchema.safeParse(
      Object.fromEntries(
        Object.entries(weights).map(([key, value]) => [key, Number(value)]),
      ),
    );
    if (!parsed.success) {
      setStatus({
        kind: "error",
        message: parsed.error.issues[0]?.message ?? "Invalid weights.",
      });
      return;
    }
    const ok = await runOperatorCommand(
      {
        type: "opportunity_ranking.policy.configure",
        applicationId: asApplicationId(learning.id),
        input: { requestId: crypto.randomUUID(), weights: parsed.data },
      },
      setStatus,
      { onConflict: () => router.refresh() },
    );
    if (ok) router.refresh();
  }

  return (
    <section
      className="space-y-4"
      aria-label={`Opportunity planning for ${learning.name}`}
    >
      <h2 className="text-xl font-semibold tracking-tight">
        Opportunity planning
      </h2>
      <Card>
        <p className="text-sm text-lantern-muted">
          {learning.opportunityPlanning.policy
            ? `Ranking policy v${String(learning.opportunityPlanning.policy.version)}`
            : "Default ranking policy will be recorded on first evaluation."}
        </p>
        <form
          onSubmit={(event) => {
            void configure(event);
          }}
          className="mt-4 space-y-4"
          aria-label={`Configure ranking policy for ${learning.name}`}
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {rankingWeightKeys.map((key) => {
              const id = `ranking-weight-${key}-${learning.id}`;
              const label = rankingWeightLabels[key];
              return (
                <div key={key}>
                  {formLabel(label, id)}
                  <input
                    id={id}
                    aria-label={`${label} weight`}
                    type="number"
                    min="0"
                    step="0.1"
                    value={weights[key]}
                    onChange={(event) =>
                      setWeights((current) => ({
                        ...current,
                        [key]: event.target.value,
                      }))
                    }
                    disabled={status.kind === "loading"}
                    required
                    className={fieldClass}
                  />
                </div>
              );
            })}
          </div>
          <button
            type="submit"
            className={primaryButtonClass}
            disabled={status.kind === "loading"}
          >
            Save ranking policy
          </button>
          <StatusMessage status={status} />
        </form>
      </Card>
      {learning.opportunityPlanning.rankings.length === 0 ? (
        <EmptyState>
          No opportunities recorded for this application. Record one from
          evidence above; evaluated opportunities will show a score here.
        </EmptyState>
      ) : (
        learning.opportunityPlanning.rankings.map((ranking) => (
          <OpportunityCard
            key={ranking.opportunityId}
            applicationId={learning.id}
            ranking={ranking}
          />
        ))
      )}
    </section>
  );
}

function OpportunityCard({
  applicationId,
  ranking,
}: {
  applicationId: string;
  ranking: OpportunityPlanningSnapshot["rankings"][number];
}) {
  const router = useRouter();
  const [impact, setImpact] = useState("0.5");
  const [effort, setEffort] = useState("0.5");
  const [fit, setFit] = useState("0.5");
  const [reason, setReason] = useState("");
  const [evaluationStatus, setEvaluationStatus] = useState<FormStatus>({
    kind: "idle",
  });
  const [dispositionStatus, setDispositionStatus] = useState<FormStatus>({
    kind: "idle",
  });

  async function evaluate(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = OpportunityRankingEvaluationRequestSchema.safeParse({
      requestId: crypto.randomUUID(),
      impact: Number(impact),
      effort: Number(effort),
      fit: Number(fit),
    });
    if (!input.success) {
      setEvaluationStatus({
        kind: "error",
        message:
          input.error.issues[0]?.message ?? "Assessment values are invalid.",
      });
      return;
    }
    const ok = await runOperatorCommand(
      {
        type: "opportunity.evaluate",
        applicationId: asApplicationId(applicationId),
        opportunityId: asOpportunityId(ranking.opportunityId),
        input: input.data,
      },
      setEvaluationStatus,
      { onConflict: () => router.refresh() },
    );
    if (ok) router.refresh();
  }

  async function dispose(status: OpportunityDispositionStatus) {
    if (!reason.trim()) {
      setDispositionStatus({
        kind: "error",
        message: "A decision reason is required.",
      });
      return;
    }
    const ok = await runOperatorCommand(
      {
        type: "opportunity.disposition.record",
        applicationId: asApplicationId(applicationId),
        opportunityId: asOpportunityId(ranking.opportunityId),
        input: {
          requestId: crypto.randomUUID(),
          status,
          reason: reason.trim(),
        },
      },
      setDispositionStatus,
      { onConflict: () => router.refresh() },
    );
    if (ok) {
      setReason("");
      router.refresh();
    }
  }

  const evaluation = ranking.evaluation;
  const disposition = ranking.disposition;
  return (
    <Card>
      <article className="space-y-4">
        <h3 className="text-lg font-semibold tracking-tight">
          {ranking.opportunity.topic}
        </h3>
        <p className="text-sm leading-6">{ranking.opportunity.whyNow}</p>
        <p className="text-sm text-lantern-muted">
          Audience: {ranking.opportunity.audience} · Risk:{" "}
          {ranking.opportunity.risk}
        </p>
        <p className="text-sm leading-6">
          Suggested hypothesis: {ranking.opportunity.suggestedHypothesis}
        </p>
        <OpportunityDerivationDetails
          applicationId={applicationId}
          opportunity={ranking.opportunity}
        />
        {evaluation ? (
          <p className="text-sm">
            Score: {(evaluation.score * 100).toFixed(1)}% · Policy v
            {evaluation.policyVersion} · Evidence:{" "}
            {evaluation.evidenceIds.join(", ")}
          </p>
        ) : (
          <p className="text-sm text-lantern-muted">Not evaluated yet.</p>
        )}
        {disposition ? (
          <p className="text-sm">
            Current decision: {disposition.status} — {disposition.reason}
          </p>
        ) : (
          <p className="text-sm text-lantern-muted">
            No operator decision yet.
          </p>
        )}

        <form
          onSubmit={(event) => {
            void evaluate(event);
          }}
          className="space-y-4"
          aria-label={`Evaluate ${ranking.opportunity.topic}`}
        >
          <div className="grid gap-3 sm:grid-cols-3">
            {(["impact", "effort", "fit"] as const).map((dimension) => {
              const value = { impact, effort, fit }[dimension];
              const setter = {
                impact: setImpact,
                effort: setEffort,
                fit: setFit,
              }[dimension];
              const id = `${dimension}-${ranking.opportunityId}`;
              const label =
                dimension.charAt(0).toUpperCase() + dimension.slice(1);
              return (
                <div key={dimension}>
                  {formLabel(label, id)}
                  <input
                    id={id}
                    aria-label={`${dimension} for ${ranking.opportunity.topic}`}
                    type="number"
                    min="0"
                    max="1"
                    step="0.01"
                    value={value}
                    onChange={(event) => setter(event.target.value)}
                    disabled={evaluationStatus.kind === "loading"}
                    required
                    className={fieldClass}
                  />
                </div>
              );
            })}
          </div>
          <button
            type="submit"
            className={primaryButtonClass}
            disabled={evaluationStatus.kind === "loading"}
          >
            Evaluate opportunity
          </button>
          <StatusMessage status={evaluationStatus} />
        </form>

        {formLabel(
          "Decision reason",
          `decision-reason-${ranking.opportunityId}`,
        )}
        <textarea
          id={`decision-reason-${ranking.opportunityId}`}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          disabled={dispositionStatus.kind === "loading"}
          maxLength={2_000}
          required
          className={fieldClass}
          rows={3}
        />
        <div className="flex flex-wrap gap-2">
          {(["accepted", "rejected", "deferred"] as const).map((status) => (
            <button
              key={status}
              type="button"
              className={secondaryButtonClass}
              disabled={dispositionStatus.kind === "loading"}
              onClick={() => void dispose(status)}
            >
              {status.charAt(0).toUpperCase() + status.slice(1)}
            </button>
          ))}
        </div>
        <StatusMessage status={dispositionStatus} />
      </article>
    </Card>
  );
}

function ProductFeedbackSection({
  applicationId,
  allFeedback,
  activeFeedback,
}: {
  applicationId: string;
  allFeedback: readonly ProductFeedback[];
  activeFeedback: readonly ProductFeedback[];
}) {
  const firstActive = activeFeedback[0];
  return (
    <section className="space-y-4" aria-labelledby="feedback-heading">
      <h2
        id="feedback-heading"
        className="text-xl font-semibold tracking-tight"
      >
        Product feedback
      </h2>
      {allFeedback.length === 0 ? (
        <EmptyState>No product feedback has been recorded.</EmptyState>
      ) : (
        <ul className="space-y-3">
          {activeFeedback.map((item) => (
            <li key={item.id}>
              <Card>
                <article data-feedback-id={item.id} className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusPill label={item.status} />
                    <StatusPill label={item.priority} />
                    <span className="text-xs text-lantern-muted">
                      v{item.version}
                    </span>
                  </div>
                  {item.text === null ? (
                    <p
                      role="note"
                      className="text-sm italic text-lantern-muted"
                    >
                      Feedback unavailable: source evidence is no longer
                      available.
                    </p>
                  ) : (
                    <p className="text-sm leading-6">{item.text}</p>
                  )}
                </article>
              </Card>
            </li>
          ))}
        </ul>
      )}
      <ProductFeedbackControls
        applicationId={applicationId}
        initialFeedbackId={firstActive?.id ?? ""}
        initialExpectedVersion={String(firstActive?.version ?? 1)}
      />
    </section>
  );
}

function ProductFeedbackControls({
  applicationId,
  initialFeedbackId,
  initialExpectedVersion,
}: {
  applicationId: string;
  initialFeedbackId: string;
  initialExpectedVersion: string;
}) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [category, setCategory] =
    useState<ProductFeedbackCategory>("feature_request");
  const [platform, setPlatform] = useState<ProductFeedbackPlatform | "">("");
  const [appVersion, setAppVersion] = useState("");
  const [submitStatus, setSubmitStatus] = useState<FormStatus>({
    kind: "idle",
  });
  const [feedbackId, setFeedbackId] = useState(initialFeedbackId);
  const [expectedVersion, setExpectedVersion] = useState(
    initialExpectedVersion,
  );
  const [triageStatus, setTriageStatus] =
    useState<ProductFeedbackStatus>("considering");
  const [priority, setPriority] = useState<ProductFeedbackPriority>("normal");
  const [reason, setReason] = useState("");
  const [triageResult, setTriageResult] = useState<FormStatus>({
    kind: "idle",
  });

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await runOperatorCommand(
      {
        type: "product_feedback.submit",
        applicationId: asApplicationId(applicationId),
        input: {
          requestId: crypto.randomUUID(),
          text: text.trim(),
          category,
          platform: platform || null,
          locale: null,
          appVersion: appVersion.trim() || null,
          occurredAt: new Date().toISOString(),
        },
      },
      setSubmitStatus,
      { onConflict: () => router.refresh() },
    );
    if (ok) {
      setText("");
      setAppVersion("");
      router.refresh();
    }
  }

  async function triage(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await runOperatorCommand(
      {
        type: "product_feedback.triage",
        applicationId: asApplicationId(applicationId),
        feedbackId: feedbackId.trim(),
        input: {
          requestId: crypto.randomUUID(),
          expectedVersion: Number(expectedVersion),
          status: triageStatus,
          priority,
          reason: reason.trim(),
        },
      },
      setTriageResult,
      { onConflict: () => router.refresh() },
    );
    if (ok) {
      setReason("");
      router.refresh();
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <form
          onSubmit={(event) => {
            void submit(event);
          }}
          className="space-y-4"
          aria-label="Submit product feedback"
        >
          <strong>Product feedback intake</strong>
          <p className="text-sm leading-6 text-lantern-muted">
            Records identity-free input as redacted, untrusted, immutable
            customer-voice evidence.
          </p>
          {formLabel("Feedback", `product-feedback-text-${applicationId}`)}
          <textarea
            id={`product-feedback-text-${applicationId}`}
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={20_000}
            required
            className={fieldClass}
            rows={4}
          />
          {formLabel("Category", `product-feedback-category-${applicationId}`)}
          <select
            id={`product-feedback-category-${applicationId}`}
            value={category}
            onChange={(event) =>
              setCategory(event.target.value as ProductFeedbackCategory)
            }
            className={fieldClass}
          >
            <option value="feature_request">Feature request</option>
            <option value="bug_report">Bug report</option>
            <option value="usability">Usability</option>
            <option value="content">Content</option>
            <option value="other">Other</option>
          </select>
          {formLabel("Platform", `product-feedback-platform-${applicationId}`)}
          <select
            id={`product-feedback-platform-${applicationId}`}
            value={platform}
            onChange={(event) =>
              setPlatform(event.target.value as ProductFeedbackPlatform | "")
            }
            className={fieldClass}
          >
            <option value="">Not specified</option>
            <option value="ios">iOS</option>
            <option value="android">Android</option>
            <option value="web">Web</option>
            <option value="other">Other</option>
          </select>
          {formLabel(
            "App version (optional)",
            `product-feedback-version-${applicationId}`,
          )}
          <input
            id={`product-feedback-version-${applicationId}`}
            value={appVersion}
            onChange={(event) => setAppVersion(event.target.value)}
            maxLength={100}
            className={fieldClass}
          />
          <button
            type="submit"
            className={primaryButtonClass}
            disabled={submitStatus.kind === "loading"}
          >
            Record feedback
          </button>
          <StatusMessage status={submitStatus} />
        </form>
      </Card>
      <Card>
        <form
          onSubmit={(event) => {
            void triage(event);
          }}
          className="space-y-4"
          aria-label="Triage product feedback"
        >
          <strong>Triage product feedback</strong>
          {formLabel("Feedback ID", `product-feedback-id-${applicationId}`)}
          <input
            id={`product-feedback-id-${applicationId}`}
            value={feedbackId}
            onChange={(event) => setFeedbackId(event.target.value)}
            required
            className={fieldClass}
          />
          {formLabel(
            "Expected version",
            `product-feedback-expected-version-${applicationId}`,
          )}
          <input
            id={`product-feedback-expected-version-${applicationId}`}
            type="number"
            min="1"
            value={expectedVersion}
            onChange={(event) => setExpectedVersion(event.target.value)}
            required
            className={fieldClass}
          />
          {formLabel("Status", `product-feedback-status-${applicationId}`)}
          <select
            id={`product-feedback-status-${applicationId}`}
            value={triageStatus}
            onChange={(event) =>
              setTriageStatus(event.target.value as ProductFeedbackStatus)
            }
            className={fieldClass}
          >
            <option value="new">New</option>
            <option value="considering">Considering</option>
            <option value="planned">Planned</option>
            <option value="resolved">Resolved</option>
            <option value="dismissed">Dismissed</option>
          </select>
          {formLabel("Priority", `product-feedback-priority-${applicationId}`)}
          <select
            id={`product-feedback-priority-${applicationId}`}
            value={priority}
            onChange={(event) =>
              setPriority(event.target.value as ProductFeedbackPriority)
            }
            className={fieldClass}
          >
            <option value="low">Low</option>
            <option value="normal">Normal</option>
            <option value="high">High</option>
            <option value="urgent">Urgent</option>
          </select>
          {formLabel(
            "Reason",
            `product-feedback-triage-reason-${applicationId}`,
          )}
          <textarea
            id={`product-feedback-triage-reason-${applicationId}`}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={2_000}
            required
            className={fieldClass}
            rows={3}
          />
          <button
            type="submit"
            className={primaryButtonClass}
            disabled={triageResult.kind === "loading"}
          >
            Update triage
          </button>
          <StatusMessage status={triageResult} />
        </form>
      </Card>
    </div>
  );
}

function StatusMessage({ status }: { status: FormStatus }) {
  return (
    <p role="status" aria-live="polite" className="text-sm text-lantern-muted">
      {status.kind === "success" || status.kind === "error"
        ? status.message
        : ""}
    </p>
  );
}

function EvidenceDecisionControls({
  applicationId,
}: {
  applicationId: string;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });
  const [observationId, setObservationId] = useState("");
  const [audience, setAudience] = useState("");
  const [topic, setTopic] = useState("");
  const [whyNow, setWhyNow] = useState("");
  const [productConnection, setProductConnection] = useState("");
  const [suggestedHypothesis, setSuggestedHypothesis] = useState("");
  const [halfLifeDays, setHalfLifeDays] = useState("28");
  const [confidence, setConfidence] = useState("0.35");
  const [risk, setRisk] = useState<RiskLevel>("low");
  const [statement, setStatement] = useState("");
  const [falsificationCondition, setFalsificationCondition] = useState("");
  const [recordedOpportunityId, setRecordedOpportunityId] = useState<
    string | null
  >(null);

  async function record(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status.kind === "loading") return;
    const observation = observationId.trim();
    const audienceValue = audience.trim();
    const topicValue = topic.trim();
    const whyNowValue = whyNow.trim();
    const productConnectionValue = productConnection.trim();
    const suggestedHypothesisValue = suggestedHypothesis.trim();
    const statementValue = statement.trim();
    const falsificationValue = falsificationCondition.trim();
    if (
      !observation ||
      !audienceValue ||
      !topicValue ||
      !whyNowValue ||
      !productConnectionValue ||
      !suggestedHypothesisValue ||
      !statementValue ||
      !falsificationValue
    ) {
      setStatus({
        kind: "error",
        message: "Fill every evidence decision field.",
      });
      return;
    }
    const confidenceValue = Number(confidence);
    const halfLife = Number(halfLifeDays);
    if (
      !Number.isFinite(confidenceValue) ||
      confidenceValue < 0 ||
      confidenceValue > 1
    ) {
      setStatus({
        kind: "error",
        message: "Confidence must be a number between 0 and 1.",
      });
      return;
    }
    if (!Number.isInteger(halfLife) || halfLife <= 0) {
      setStatus({
        kind: "error",
        message: "Half-life must be a positive whole number of days.",
      });
      return;
    }
    setStatus({ kind: "loading" });
    let opportunityId = recordedOpportunityId;
    if (!opportunityId) {
      const created = await submitRecord(
        {
          type: "lifecycle.opportunity.record",
          applicationId: asApplicationId(applicationId),
          input: {
            observationIds: [asObservationId(observation)],
            audience: audienceValue,
            topic: topicValue,
            whyNow: whyNowValue,
            productConnection: productConnectionValue,
            suggestedHypothesis: suggestedHypothesisValue,
            estimatedHalfLifeDays: halfLife,
            confidence: confidenceValue,
            risk,
          },
        },
        setStatus,
      );
      if (!created) return;
      opportunityId = created;
      setRecordedOpportunityId(created);
    }
    const hypothesisId = await submitRecord(
      {
        type: "lifecycle.hypothesis.record",
        applicationId: asApplicationId(applicationId),
        input: {
          opportunityIds: [asOpportunityId(opportunityId)],
          statement: statementValue,
          falsificationCondition: falsificationValue,
          audience: audienceValue,
          confidence: confidenceValue,
        },
      },
      setStatus,
    );
    if (!hypothesisId) return;
    setRecordedOpportunityId(null);
    setObservationId("");
    setAudience("");
    setTopic("");
    setWhyNow("");
    setProductConnection("");
    setSuggestedHypothesis("");
    setHalfLifeDays("28");
    setConfidence("0.35");
    setRisk("low");
    setStatement("");
    setFalsificationCondition("");
    setStatus({
      kind: "success",
      message: `Recorded opportunity ${opportunityId} and hypothesis ${hypothesisId}.`,
    });
    router.refresh();
  }

  const opportunityLocked = recordedOpportunityId !== null;

  return (
    <section className="space-y-4" aria-label="Evidence decision">
      <h2 className="text-xl font-semibold tracking-tight">
        Evidence decision
      </h2>
      <Card>
        <form
          onSubmit={(event) => {
            void record(event);
          }}
          className="space-y-4"
        >
          {formLabel("Observation", `decision-observation-${applicationId}`)}
          <input
            id={`decision-observation-${applicationId}`}
            value={observationId}
            maxLength={36}
            onChange={(event) => setObservationId(event.target.value)}
            disabled={opportunityLocked || status.kind === "loading"}
            required
            className={fieldClass}
          />
          {formLabel("Audience", `decision-audience-${applicationId}`)}
          <input
            id={`decision-audience-${applicationId}`}
            value={audience}
            maxLength={500}
            onChange={(event) => setAudience(event.target.value)}
            disabled={opportunityLocked || status.kind === "loading"}
            required
            className={fieldClass}
          />
          {formLabel("Topic", `decision-topic-${applicationId}`)}
          <input
            id={`decision-topic-${applicationId}`}
            value={topic}
            maxLength={500}
            onChange={(event) => setTopic(event.target.value)}
            disabled={opportunityLocked || status.kind === "loading"}
            required
            className={fieldClass}
          />
          {formLabel("Why now", `decision-why-${applicationId}`)}
          <textarea
            id={`decision-why-${applicationId}`}
            value={whyNow}
            maxLength={2000}
            onChange={(event) => setWhyNow(event.target.value)}
            disabled={opportunityLocked || status.kind === "loading"}
            required
            rows={3}
            className={fieldClass}
          />
          {formLabel(
            "Product connection",
            `decision-connection-${applicationId}`,
          )}
          <textarea
            id={`decision-connection-${applicationId}`}
            value={productConnection}
            maxLength={2000}
            onChange={(event) => setProductConnection(event.target.value)}
            disabled={opportunityLocked || status.kind === "loading"}
            required
            rows={3}
            className={fieldClass}
          />
          {formLabel(
            "Suggested hypothesis",
            `decision-suggested-${applicationId}`,
          )}
          <textarea
            id={`decision-suggested-${applicationId}`}
            value={suggestedHypothesis}
            maxLength={2000}
            onChange={(event) => setSuggestedHypothesis(event.target.value)}
            disabled={opportunityLocked || status.kind === "loading"}
            required
            rows={3}
            className={fieldClass}
          />
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              {formLabel(
                "Half-life days",
                `decision-half-life-${applicationId}`,
              )}
              <input
                id={`decision-half-life-${applicationId}`}
                type="number"
                min="1"
                value={halfLifeDays}
                onChange={(event) => setHalfLifeDays(event.target.value)}
                disabled={opportunityLocked || status.kind === "loading"}
                required
                className={fieldClass}
              />
            </div>
            <div>
              {formLabel("Confidence", `decision-confidence-${applicationId}`)}
              <input
                id={`decision-confidence-${applicationId}`}
                type="number"
                min="0"
                max="1"
                step="0.01"
                value={confidence}
                onChange={(event) => setConfidence(event.target.value)}
                disabled={opportunityLocked || status.kind === "loading"}
                required
                className={fieldClass}
              />
            </div>
            <div>
              {formLabel("Risk", `decision-risk-${applicationId}`)}
              <select
                id={`decision-risk-${applicationId}`}
                value={risk}
                onChange={(event) => setRisk(event.target.value as RiskLevel)}
                disabled={opportunityLocked || status.kind === "loading"}
                className={fieldClass}
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="prohibited">Prohibited</option>
              </select>
            </div>
          </div>
          {formLabel("Hypothesis", `decision-statement-${applicationId}`)}
          <textarea
            id={`decision-statement-${applicationId}`}
            value={statement}
            maxLength={2000}
            onChange={(event) => setStatement(event.target.value)}
            disabled={status.kind === "loading"}
            required
            rows={5}
            className={fieldClass}
          />
          {formLabel(
            "Failure condition",
            `decision-falsification-${applicationId}`,
          )}
          <textarea
            id={`decision-falsification-${applicationId}`}
            value={falsificationCondition}
            maxLength={2000}
            onChange={(event) => setFalsificationCondition(event.target.value)}
            disabled={status.kind === "loading"}
            required
            rows={4}
            className={fieldClass}
          />
          {recordedOpportunityId ? (
            <p className="text-sm text-lantern-muted">
              Opportunity {recordedOpportunityId} is recorded. Submitting again
              records the hypothesis only.
            </p>
          ) : null}
          <button
            type="submit"
            className={primaryButtonClass}
            disabled={status.kind === "loading"}
          >
            {opportunityLocked
              ? "Record hypothesis"
              : "Record opportunity and hypothesis"}
          </button>
          <StatusMessage status={status} />
        </form>
      </Card>
    </section>
  );
}

async function submitRecord(
  command: PayloadOperatorCommand,
  setStatus: (status: FormStatus) => void,
): Promise<string | null> {
  const outcome = await executeOperatorCommand(command, setStatus);
  if (!outcome.ok) return null;
  const result =
    typeof outcome.body === "object" && outcome.body !== null
      ? (outcome.body as { result?: { id?: unknown } }).result
      : undefined;
  if (!result || typeof result.id !== "string") {
    setStatus({
      kind: "error",
      message: "Command completed without a record id.",
    });
    return null;
  }
  return result.id;
}

function formLabel(label: string, controlName: string) {
  return (
    <label
      htmlFor={controlName}
      className="mb-1 block text-xs font-semibold uppercase tracking-[0.12em] text-lantern-muted"
    >
      {label}
    </label>
  );
}

function asApplicationId(value: string): ApplicationId {
  return value as ApplicationId;
}

function asExperimentId(value: string): ExperimentId {
  return value as ExperimentId;
}

function asEvidenceId(value: string): EvidenceId {
  return value as EvidenceId;
}

function asOpportunityId(value: string): OpportunityId {
  return value as OpportunityId;
}

function asObservationId(value: string): ObservationId {
  return value as ObservationId;
}
