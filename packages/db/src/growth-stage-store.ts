import type { Sql } from "postgres";
import { deterministicUuid } from "@lantern/core";
import {
  ApplicationConfigurationSchema,
  ApplicationIdSchema,
  GrowthStageReviewSchema,
  GooglePlayPublicationActionRequestSchema,
  googlePlayListingPublicationCapability,
  googlePlayMcpProvider,
  googlePlayMcpAdapterRevision,
  googlePlayPublisherScope,
  googlePlayListingWriteScope,
  googlePlayEditCommitScope,
  parseGooglePlayAccountIdentity,
  type GrowthStageReview,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";
import { PostgresLifecycleStore } from "./lifecycle-store.js";
import {
  PostgresStoreListingStore,
  StoreListingConflictError,
} from "./store-listing-store.js";
import { PostgresIntegrationConnectionStore } from "./integration-connection-store.js";
import { PostgresExternalActionStore } from "./external-action-store.js";
import { PostgresRunStore } from "./run-store.js";
import { PostgresEvidenceStore } from "./evidence-store.js";
import { PostgresPlatformEmergencyStopStore } from "./platform-emergency-stop-store.js";

export class GrowthStageConflictError extends StoreListingConflictError {}

/** A bounded single-application projection; no provider I/O and no authority from memory. */
export class PostgresGrowthStageStore {
  constructor(private readonly sql: Sql) {}

  async review(rawApplicationId: string): Promise<GrowthStageReview | null> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const [application] = await this.sql<
      Array<{
        company_id: string;
        company_status: string;
        status: string;
        configuration: unknown;
        publishing_enabled: boolean;
        external_actions_enabled: boolean;
      }>
    >`SELECT a.company_id::text, company.status AS company_status, a.status, c.configuration,
      controls.publishing_enabled, controls.external_actions_enabled
      FROM applications a JOIN companies company ON company.id=a.company_id
      JOIN application_configurations c ON c.application_id=a.id
      JOIN application_controls controls ON controls.application_id=a.id
      WHERE a.id=${applicationId}`;
    if (!application) return null;
    const config = ApplicationConfigurationSchema.parse(
      application.configuration,
    );
    const requireStageApproval =
      config.growthMission?.requireStageApproval ?? true;
    const [context, proposals, connections, actions, research, stopped] =
      await Promise.all([
        new PostgresLifecycleStore(this.sql).snapshot(applicationId),
        new PostgresStoreListingStore(this.sql).listProposals(applicationId),
        new PostgresIntegrationConnectionStore(this.sql).list(applicationId),
        new PostgresExternalActionStore(this.sql).list(applicationId),
        new PostgresRunStore(this.sql).listRecentCompleted(
          applicationId,
          "marketing.research",
        ),
        new PostgresPlatformEmergencyStopStore(this.sql).isStopped(),
      ]);
    const candidates = context.experiments
      .filter(
        (experiment) =>
          experiment.applicationId === applicationId &&
          experiment.storeConversionPlan &&
          !["retired", "won", "lost", "scaled"].includes(experiment.status),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const activeBound = candidates.filter(
      (item) =>
        item.storeConversionPlan?.binding &&
        item.storeConversionReadout?.status !== "completed",
    );
    const selectable = activeBound.length ? activeBound : candidates;
    const experiment = selectable[0] ?? null;
    const targetId =
      experiment?.storeConversionPlan?.binding?.publicationTarget?.proposalId;
    const matches = experiment
      ? proposals.filter(
          (proposal) =>
            proposal.applicationId === applicationId &&
            proposal.platform === "google_play" &&
            proposal.externalAppId === config.stores.googlePlayPackage &&
            (targetId
              ? proposal.id === targetId
              : proposal.status === "current" &&
                experiment.mechanism.includes(proposal.id) &&
                proposal.targetContent.localizations.some(
                  (item) => item.shortDescription === experiment.message,
                )),
        )
      : [];
    const proposal = matches.length === 1 ? (matches[0] ?? null) : null;
    const plan = experiment?.storeConversionPlan;
    const stageSha256 =
      proposal && plan
        ? canonicalSha256({
            applicationId,
            experimentId: experiment.id,
            planSha256: plan.planSha256,
            proposalId: proposal.id,
            targetContentSha256: proposal.targetContentSha256,
            requireStageApproval,
            configurationSha256: canonicalSha256(config),
          })
        : null;
    const blockers: string[] = [];
    if (application.company_status !== "active")
      blockers.push("This workspace is paused or retired.");
    if (stopped) blockers.push("The platform emergency stop is active.");
    if (application.status !== "active")
      blockers.push("This application is not active.");
    if (!application.external_actions_enabled)
      blockers.push("External actions are disabled.");
    if (!application.publishing_enabled)
      blockers.push(
        "Publishing is off. Enable it in Setup only when ready to allow the reviewed listing publication.",
      );
    if (activeBound.length > 1)
      blockers.push(
        "Several listing experiments are already bound. Reconcile the active tests before authorizing another stage.",
      );
    if (experiment && selectable[1]?.createdAt === experiment.createdAt)
      blockers.push(
        "Several experiments have the same creation time; choose an unambiguous reviewed experiment first.",
      );
    if (experiment && !proposal)
      blockers.push(
        "The experiment has no single matching current listing proposal. Refresh the listing or prepare a revised stage.",
      );
    const connectionCandidates = connections.filter((connection) => {
      let packageName: string | null = null;
      try {
        packageName = parseGooglePlayAccountIdentity(
          connection.accountIdentity,
        ).packageName;
      } catch {
        /* Invalid account cannot match this stage. */
      }
      return (
        connection.applicationId === applicationId &&
        connection.companyId === application.company_id &&
        connection.scope === "application" &&
        connection.provider === googlePlayMcpProvider &&
        connection.enabled &&
        connection.health.status === "healthy" &&
        Boolean(connection.secretRef) &&
        connection.manifestRevision === googlePlayMcpAdapterRevision &&
        connection.capabilities.includes(
          googlePlayListingPublicationCapability,
        ) &&
        [
          googlePlayPublisherScope,
          googlePlayListingWriteScope,
          googlePlayEditCommitScope,
        ].every((scope) => connection.grantedScopes.includes(scope)) &&
        packageName === config.stores.googlePlayPackage
      );
    });
    const connection =
      connectionCandidates.length === 1
        ? (connectionCandidates[0] ?? null)
        : null;
    if (proposal && !connection)
      blockers.push(
        "Configure one healthy, least-privilege Google Play listing publication connection for this application.",
      );
    const stageActions = proposal
      ? actions.filter((action) => {
          const parsed = GooglePlayPublicationActionRequestSchema.safeParse(
            action.request,
          );
          return (
            action.applicationId === applicationId &&
            action.companyId === application.company_id &&
            action.capability === googlePlayListingPublicationCapability &&
            parsed.success &&
            parsed.data.proposal.id === proposal.id &&
            parsed.data.proposal.targetContentSha256 ===
              proposal.targetContentSha256
          );
        })
      : [];
    const action = stageActions.length === 1 ? (stageActions[0] ?? null) : null;
    if (stageActions.length > 1)
      blockers.push(
        "Multiple publication actions target this proposal. Reconcile them before continuing.",
      );
    const alreadyExecuting =
      action &&
      ["approved", "executing", "reconciling", "succeeded"].includes(
        action.status,
      );
    if (proposal && !alreadyExecuting && proposal.status !== "current")
      blockers.push(
        "The reviewed listing base changed; prepare a new stage instead of retrying publication.",
      );
    if (
      plan &&
      !alreadyExecuting &&
      Date.parse(plan.baseline.freshUntil) <= Date.now()
    )
      blockers.push(
        "The measurement baseline expired. Prepare a fresh reviewed experiment rather than redefining its criteria.",
      );
    if (
      action &&
      ![
        "pending_approval",
        "approved",
        "executing",
        "reconciling",
        "succeeded",
      ].includes(action.status)
    )
      blockers.push(
        "Publication was rejected or failed. Inspect the recorded outcome; it will not be replayed automatically.",
      );
    const hypothesis = context.hypotheses.find(
      (item) =>
        item.id === experiment?.hypothesisId &&
        item.applicationId === applicationId,
    );
    const opportunities = hypothesis
      ? context.opportunities.filter(
          (item) =>
            item.applicationId === applicationId &&
            hypothesis.opportunityIds.includes(item.id),
        )
      : [];
    const observationIds = new Set(
      opportunities.flatMap((item) => item.observationIds),
    );
    const evidenceIds = [
      ...new Set([
        ...(proposal?.evidenceIds ?? []),
        ...context.observations
          .filter(
            (item) =>
              observationIds.has(item.id) &&
              item.applicationId === applicationId,
          )
          .flatMap((item) => item.evidenceIds),
      ]),
    ];
    const evidence = await new PostgresEvidenceStore(this.sql).getManyForModel(
      applicationId,
      evidenceIds,
    );
    if (
      proposal &&
      !alreadyExecuting &&
      (evidenceIds.length > 200 ||
        evidence.length !== evidenceIds.length ||
        evidence.some(
          (item) =>
            item.companyId !== application.company_id ||
            Date.parse(item.observedAt) > Date.now(),
        ))
    )
      blockers.push(
        "Some supporting evidence is unavailable, expired, restricted or superseded. Refresh the research before approval.",
      );
    const researchItems = research
      .filter(
        (run) =>
          run.applicationId === applicationId &&
          run.companyId === application.company_id &&
          supportsHypothesis(run.id, run.output, hypothesis?.id),
      )
      .slice(0, 3)
      .map((run) => ({
        runId: run.id,
        summary: summary(run.output, 3000),
      }));
    const readout = experiment?.storeConversionReadout;
    if (readout?.status === "blocked" && readout.blocker)
      blockers.push(readout.blocker);
    const state: GrowthStageReview["state"] =
      action?.status === "succeeded"
        ? readout?.status === "blocked"
          ? "blocked"
          : !readout?.publication?.publicEvidenceId ||
              readout.status === "waiting_publication"
            ? "awaiting_publication"
            : readout.status === "completed"
              ? "completed"
              : "observing"
        : action &&
            ["approved", "executing", "reconciling"].includes(action.status)
          ? "executing"
          : blockers.length
            ? "blocked"
            : proposal && experiment && stageSha256
              ? "awaiting_approval"
              : "preparing";
    return GrowthStageReviewSchema.parse({
      applicationId,
      companyId: application.company_id,
      stageSha256,
      requireStageApproval,
      state,
      proposal,
      experiment,
      rationale: hypothesis
        ? [
            hypothesis.statement,
            `What would disprove this: ${hypothesis.falsificationCondition}`,
          ]
        : [],
      research: researchItems,
      evidence: evidence.map((item) => ({
        id: item.id,
        source: item.source,
        observedAt: item.observedAt,
        summary: summary(item.content, 600),
      })),
      connectionId: connection?.id ?? null,
      actionId: action?.id ?? null,
      actionStatus: action?.status ?? null,
      blockers,
    });
  }
}

function summary(value: unknown, maximum: number): string {
  if (!value || typeof value !== "object")
    return "Open the source record for its full details.";
  const record = value as Record<string, unknown>;
  for (const key of ["summary", "text", "description", "title"])
    if (typeof record[key] === "string") return record[key].slice(0, maximum);
  return "Structured source evidence. Open its record for the collected facts and provenance.";
}

function supportsHypothesis(
  runId: string,
  output: unknown,
  hypothesisId: string | undefined,
): boolean {
  if (!hypothesisId || !output || typeof output !== "object") return false;
  const candidates = (
    output as { lifecycleCandidates?: { hypotheses?: unknown } }
  ).lifecycleCandidates?.hypotheses;
  return (
    Array.isArray(candidates) &&
    (candidates as unknown[]).some(
      (candidate) =>
        candidate &&
        typeof candidate === "object" &&
        "key" in candidate &&
        typeof candidate.key === "string" &&
        deterministicUuid(`${runId}:hypothesis:${candidate.key}`) ===
          hypothesisId,
    )
  );
}
