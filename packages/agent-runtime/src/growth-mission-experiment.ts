import { z } from "zod";
import type { Run } from "@lantern/company-model";
import {
  ExperimentSchema,
  IdempotencyKeySchema,
  type GrowthMissionRequest,
} from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresStoreListingStore,
  PostgresLifecycleStore,
  PostgresStoreConversionPlanStore,
  StoreConversionPlanError,
  loadStoreConversionBaseline,
  type DatabaseClient,
} from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import type { ApplicationExecutionState } from "./application-execution-state.js";
import { deterministicUuid } from "./deterministic-id.js";

export type MissionPreparation = {
  requests: GrowthMissionRequest[];
  listingProposalId: string | null;
  experimentId: string | null;
};
const approvalRequest: GrowthMissionRequest = {
  key: "experiment_approval",
  action: "listing",
  question:
    "Review the saved listing diff and draft experiment before granting exact publication approval.",
  reason:
    "The experiment is a draft with explicit exploratory assumptions. No publication, launch, message, release or ad spend was authorized.",
};

/** Readiness and preparation must accept exactly the same measurement population. */
export async function loadGrowthMissionConversionBaseline(
  db: DatabaseClient,
  applicationId: string,
) {
  return loadStoreConversionBaseline(db.sql, applicationId);
}

/** Draft-only application service. Provider publication and experiment launch are separate approvals. */
export async function prepareGrowthMissionExperiment(
  db: DatabaseClient,
  logger: LanternLogger,
  app: ApplicationExecutionState,
  missionId: string,
  research: Run,
): Promise<MissionPreparation> {
  const result: MissionPreparation = {
    requests: [],
    listingProposalId: null,
    experimentId: null,
  };
  if (
    research.applicationId !== app.id ||
    research.companyId !== app.companyId ||
    research.status !== "completed"
  )
    throw new Error("Mission preparation research scope/state mismatch");
  const listings = new PostgresStoreListingStore(db.sql);
  const lifecycle = new PostgresLifecycleStore(db.sql);
  async function preparePlan(experimentId: string): Promise<boolean> {
    try {
      await new PostgresStoreConversionPlanStore(db.sql).prepare(
        app.id,
        experimentId,
        {
          type: "system",
          id: "growth-mission",
          requestId: deterministicUuid(`${experimentId}:observed-plan:v1`),
        },
      );
      logger.info(
        {
          eventType: "growth_mission.measurement_plan_prepared",
          applicationId: app.id,
          companyId: app.companyId,
          missionId,
          experimentId,
          actor: { kind: "service", id: "growth-mission" },
        },
        "Observed measurement plan available for review; no binding or launch",
      );
      return true;
    } catch (error) {
      if (!(error instanceof StoreConversionPlanError)) throw error;
      logger.warn(
        {
          eventType: "growth_mission.measurement_plan_unavailable",
          applicationId: app.id,
          companyId: app.companyId,
          missionId,
          experimentId,
          err: normalizeError(error),
          actor: { kind: "service", id: "growth-mission" },
        },
        "Observed measurement plan cannot yet be prepared",
      );
      result.requests.push({
        key: "measurement_baseline",
        action: "measurement",
        kind: "system_failure",
        runId: research.id,
        question:
          "Lantern could not prepare the measurement plan from the saved records.",
        reason:
          "A deterministic validation gate refused preparation. System maintenance must inspect the experiment before retrying; no setup answer is requested.",
      });
      return false;
    }
  }
  const snapshot = await listings.latestSnapshot(
    app.id,
    "google_play",
    app.configuration.stores.googlePlayPackage ?? "",
  );
  if (
    snapshot?.applicationId !== app.id ||
    Date.parse(snapshot.collectedAt) < Date.now() - 86400000
  )
    return result;
  const claims = app.configuration.verifiedProductClaims ?? [];
  if (claims.length === 0) return result;
  // The conservative MVP copies confirmed wording, not an LLM's unverified elaboration.
  const shortDescription = claims.join(". ");
  if (shortDescription.length > 80) {
    result.requests.push({
      key: "verified_claims",
      action: "setup",
      question:
        "Shorten the verified listing claims to at most 80 characters combined.",
      reason:
        "The first automatic proposal uses confirmed wording verbatim. Google Play short descriptions are limited to 80 characters.",
    });
    return result;
  }
  const locale = snapshot.content.defaultLocale;
  const localization = snapshot.content.localizations.find(
    (item) => item.locale === locale,
  );
  if (typeof localization?.shortDescription !== "string") {
    result.requests.push({
      key: "listing_access",
      action: "listing",
      kind: "system_failure",
      question:
        "The saved default-locale listing is missing its exact short description.",
      reason:
        "The current snapshot cannot safely anchor an exact listing diff.",
    });
    return result;
  }
  if (localization.shortDescription === shortDescription) {
    result.requests.push({
      key: "verified_claims",
      action: "setup",
      question:
        "The verified wording already matches the live listing. Supply a different verified positioning claim only if you want another listing test.",
      reason:
        "The mission will not create a no-op listing proposal or repeatedly rewrite unchanged metadata.",
    });
    return result;
  }
  const candidates = z
    .object({
      lifecycleCandidates: z.object({
        hypotheses: z.array(z.object({ key: z.string() })).min(1),
      }),
    })
    .safeParse(research.output);
  const context = await lifecycle.snapshot(app.id);
  const hypothesisIds = candidates.success
    ? candidates.data.lifecycleCandidates.hypotheses.map((candidate) =>
        deterministicUuid(`${research.id}:hypothesis:${candidate.key}`),
      )
    : [];
  const hypothesis = context.hypotheses.find((item) =>
    hypothesisIds.includes(item.id),
  );
  if (!hypothesis) {
    result.requests.push({
      key: "stage_failure",
      action: "run",
      question:
        "Inspect the research result: no canonical hypothesis was materialized for its listing test.",
      reason:
        "A proposed experiment must link to an actual application-scoped hypothesis; free-text recommendations alone are insufficient.",
    });
    return result;
  }
  const key = `mission:${missionId}:listing:${canonicalSha256({ base: snapshot.revisionSha256, snapshotId: snapshot.id, evidenceIds: snapshot.evidenceIds, claims, research: research.id })}`;
  const targetContent = {
    ...snapshot.content,
    localizations: snapshot.content.localizations.map((item) =>
      item.locale === locale ? { ...item, shortDescription } : item,
    ),
  };
  const savedExperiment = context.experiments.find(
    (item) => item.hypothesisId === hypothesis.id,
  );
  // A refreshed observation can have the same listing revision but new evidence IDs.
  // Keep the existing canonical intent/experiment; do not reuse its receipt with
  // a different snapshot/evidence payload or silently retarget its prediction.
  const reusable = savedExperiment
    ? (await listings.listProposals(app.id)).find(
        (item) =>
          item.applicationId === app.id &&
          item.status === "current" &&
          item.baseRevisionSha256 === snapshot.revisionSha256 &&
          item.targetContentSha256 === canonicalSha256(targetContent) &&
          savedExperiment.mechanism.includes(`proposal ${item.id}`),
      )
    : null;
  const proposal =
    reusable ??
    (await listings.createProposal(
      app.id,
      {
        requestId: IdempotencyKeySchema.parse(key),
        platform: "google_play",
        externalAppId: snapshot.externalAppId,
        expectedBaseRevisionSha256: snapshot.revisionSha256,
        evidenceIds: snapshot.evidenceIds,
        opportunityIds: hypothesis.opportunityIds,
        targetContent,
      },
      "growth-mission",
    ));
  result.listingProposalId = proposal.id;
  logger.info(
    {
      eventType: "growth_mission.listing_proposal_ready",
      applicationId: app.id,
      companyId: app.companyId,
      missionId,
      listingProposalId: proposal.id,
      actor: { kind: "service", id: "growth-mission" },
    },
    "Verified-wording listing proposal available for review; no external mutation",
  );
  const existing = context.experiments.find(
    (item) => item.hypothesisId === hypothesis.id,
  );
  if (existing) {
    if (
      existing.message !== shortDescription ||
      !existing.mechanism.includes(`proposal ${proposal.id}`) ||
      existing.status !== "draft"
    ) {
      result.requests.push({
        key: "stage_failure",
        action: "measurement",
        question:
          "Review the existing experiment for this hypothesis before preparing a different test.",
        reason:
          "A hypothesis has one canonical experiment. The mission will not redefine its success criteria, retarget its listing or restart an active test.",
      });
      return result;
    }
    result.experimentId = existing.id;
    if (!(await preparePlan(existing.id))) return result;
    result.requests.push(approvalRequest);
    return result;
  }
  const baseline = await loadGrowthMissionConversionBaseline(db, app.id);
  if (!baseline) {
    result.requests.push({
      key: "measurement_baseline",
      action: "measurement",
      question:
        "Connect Google Play acquisition exports and collect a fresh, unsegmented store-listing conversion baseline.",
      reason:
        "A listing proposal is saved, but GA4 users, public ratings and missing data are not listing conversion. Ambiguous populations cannot be combined automatically.",
    });
    return result;
  }
  const experimentId = deterministicUuid(
    `${research.id}:listing-experiment:${hypothesis.id}`,
  );
  const ratio = Number(baseline.value);
  await lifecycle.createExperiment(
    ExperimentSchema.parse({
      id: experimentId,
      applicationId: app.id,
      hypothesisId: hypothesis.id,
      title: "Verified wording Google Play listing pilot",
      status: "draft",
      audience: `Default listing locale ${locale}`,
      channel: "google_play",
      message: shortDescription,
      mechanism: `Review listing proposal ${proposal.id}; baseline observation ${baseline.id}, series ${baseline.series_id}. Play country-count totals describe observed exported visitors only; omitted/privacy-suppressed populations remain unknown. Exploratory pre/post comparison, not randomized causal attribution. Do not launch before separate exact approval and measurement-plan binding.`,
      assetIds: [],
      primaryMetric: "store_listing_conversion_rate",
      guardrails: [
        "Keep title and all other listing fields unchanged.",
        "Do not conclude a win with fewer than 100 measured visitors in the test window.",
        "Treat insufficient traffic or concurrent releases/marketing as inconclusive.",
        "Stop or revert after separate approval if conversion is 10% below baseline; do not silently retry publication.",
      ],
      baseline: ratio,
      target:
        Math.round(Math.min(1, ratio === 0 ? 0.01 : ratio * 1.1) * 1000000) /
        1000000,
      minimumSample: 100,
      timeboxDays: 28,
      budgetLimitMicros: "0",
      autonomyLevel: "L1",
      result: null,
      confidence: null,
      decision: "pending",
      learning: null,
      createdAt: proposal.createdAt,
      updatedAt: proposal.createdAt,
    }),
    {
      type: "system",
      id: "growth-mission",
      requestId: deterministicUuid(`${experimentId}:create`),
    },
    { idempotent: true },
  );
  result.experimentId = experimentId;
  if (!(await preparePlan(experimentId))) return result;
  result.requests.push(approvalRequest);
  logger.info(
    {
      eventType: "growth_mission.experiment_prepared",
      applicationId: app.id,
      companyId: app.companyId,
      missionId,
      experimentId,
      listingProposalId: proposal.id,
      actor: { kind: "service", id: "growth-mission" },
    },
    "Reviewable listing experiment prepared; no external mutation",
  );
  return result;
}
