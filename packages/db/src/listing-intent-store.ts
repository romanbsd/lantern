/// <reference lib="esnext.temporal" />
import type { Sql } from "postgres";
import {
  ApplicationConfigurationSchema,
  ApplicationIdSchema,
  ExperimentIdSchema,
  ExperimentSchema,
  ListingIntentPlanSchema,
  ListingIntentReadoutSchema,
  PlayListingObservationPlanSchema,
  PlayListingObservationPlanReadSchema,
  type Experiment,
  type ListingIntentPlan,
  type ListingIntentReadout,
  type PlayListingObservationPlan,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";
import { storeListingContentSha256 } from "@lantern/core";
import { PostgresPlayListingObservationPlanStore } from "./play-listing-observation-plan-store.js";
import { PostgresPlayListingProspectiveStore } from "./play-listing-prospective-store.js";
import { PostgresStoreListingStore } from "./store-listing-store.js";
import {
  appendLifecycleEvent,
  type LifecycleActor,
} from "./lifecycle-store.js";
import { deriveIdempotentEvidenceId } from "./evidence-store.js";
import { listingBindingAllowed } from "./listing-publication-guard.js";
import {
  conflictingMutationState,
  findPublicationProof,
  hasSnapshotConflict,
} from "./store-conversion-readout-store.js";

const decisionSource = "growth-mission.prospective-listing-intent.v1";
export class ListingIntentStoreError extends Error {
  override readonly name = "ListingIntentStoreError";
}
function pacificDay(value: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(value);
}
function plusDays(day: string, count: number): string {
  const date = new Date(`${day}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle];
  if (upper === undefined) {
    throw new ListingIntentStoreError("Cannot calculate median from no values");
  }
  if (sorted.length % 2) return upper;
  const lower = sorted[middle - 1];
  if (lower === undefined) {
    throw new ListingIntentStoreError("Median lower value is missing");
  }
  return (lower + upper) / 2;
}
function dayPlan(plan: PlayListingObservationPlan) {
  const visitors = plan.metrics.find(
    (item) => item.metric === "store_listing_install_intent_visitors",
  );
  const clicks = plan.metrics.find(
    (item) => item.metric === "store_listing_unique_user_install_clicks",
  );
  const ratio = plan.metrics.find(
    (item) => item.metric === "store_listing_install_click_through_rate",
  );
  if (!visitors || !clicks || !ratio) {
    throw new ListingIntentStoreError(
      "Canonical observation metrics are incomplete",
    );
  }
  return {
    day: plan.reportingDay,
    visitors: visitors.value,
    clicks: clicks.value,
    ratio: Number(ratio.value),
    observationIds: plan.metrics.map((item) => item.observationId),
    artifactIds: plan.metrics.map((item) => item.artifactId),
  };
}
async function priorReceipt(
  tx: Sql,
  applicationId: string,
  experimentId: string,
  actor: LifecycleActor,
  operation: string,
  requestSha256: string,
): Promise<Experiment | null> {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${applicationId}:experiment-request:${actor.requestId}`}, 0))`;
  const [row] = await tx<
    Array<{ experiment_id: string; detail: unknown }>
  >`SELECT experiment_id::text, detail FROM experiment_events WHERE application_id=${applicationId} AND request_id=${actor.requestId}`;
  if (!row) return null;
  const detail = row.detail as {
    operation?: unknown;
    requestSha256?: unknown;
    result?: unknown;
  };
  if (
    row.experiment_id !== experimentId ||
    detail.operation !== operation ||
    detail.requestSha256 !== requestSha256
  )
    throw new ListingIntentStoreError(
      "Intent request ID was reused with a different operation or payload",
    );
  return ExperimentSchema.parse(detail.result);
}
async function recordIntentReceipt(
  tx: Sql,
  applicationId: string,
  experiment: Experiment,
  actor: LifecycleActor,
  operation: string,
  requestSha256: string,
): Promise<void> {
  await tx`INSERT INTO experiment_events (application_id, experiment_id, from_status, to_status, actor_type, actor_id, request_id, occurred_at, detail) VALUES (${applicationId}, ${experiment.id}, ${experiment.status}, ${experiment.status}, ${actor.type}, ${actor.id}, ${actor.requestId}, ${experiment.updatedAt}, ${tx.json({ operation, requestSha256, result: experiment })})`;
}
async function verifyPlanEvidence(
  tx: Sql,
  applicationId: string,
  companyId: string,
  plan: ListingIntentPlan,
): Promise<void> {
  const ids = [
    plan.decisionEvidenceId,
    plan.preparationEvidenceId,
    plan.sourceProtocolId,
  ];
  const rows = await tx<
    Array<{
      id: string;
      company_id: string;
      source: string;
      content_sha256: string;
      content: unknown;
    }>
  >`SELECT id::text, company_id::text, source, content_sha256, content FROM evidence_records WHERE application_id=${applicationId} AND id=ANY(${ids}::uuid[])`;
  const expected = new Map<string, { hash: string; source: string }>([
    [
      plan.decisionEvidenceId,
      {
        hash: plan.evidenceHashes.decisionSha256,
        source: "growth-mission.prospective-listing-intent.v1",
      },
    ],
    [
      plan.preparationEvidenceId,
      {
        hash: plan.evidenceHashes.preparationSha256,
        source: "growth-mission.prospective-listing-intent.v1",
      },
    ],
    [
      plan.sourceProtocolId,
      {
        hash: plan.evidenceHashes.sourceProtocolSha256,
        source: "growth-mission.play-listing-observation-plan.v1",
      },
    ],
  ]);
  if (
    rows.length !== 3 ||
    rows.some((row) => {
      const claim = expected.get(row.id) ?? { source: "", hash: "" };
      return (
        row.company_id !== companyId ||
        row.source !== claim.source ||
        row.content_sha256 !== claim.hash ||
        canonicalSha256(row.content) !== claim.hash
      );
    })
  )
    throw new ListingIntentStoreError(
      "Prepared evidence scope, provenance, or content hash changed",
    );
}

/** Service-owned prospective intent plan, binding and descriptive readout. */
export class PostgresListingIntentStore {
  constructor(
    private readonly sql: Sql,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async prepare(
    rawApplicationId: string,
    rawExperimentId: string,
    actor: LifecycleActor,
  ): Promise<Experiment> {
    const applicationId =
      ApplicationIdSchema.parse(rawApplicationId).toLowerCase();
    const experimentId =
      ExperimentIdSchema.parse(rawExperimentId).toLowerCase();
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${applicationId}:listing-measurement`}, 0))`;
      const [row] = await tx<
        Array<{ specification: unknown; company_id: string }>
      >`
        SELECT experiment.specification, app.company_id::text
        FROM experiments experiment JOIN applications app ON app.id=experiment.application_id
        WHERE experiment.application_id=${applicationId} AND experiment.id=${experimentId} FOR UPDATE OF experiment`;
      if (!row)
        throw new ListingIntentStoreError(
          "Prospective experiment not found in application",
        );
      const experiment = ExperimentSchema.parse(row.specification);
      if (
        experiment.applicationId !== applicationId ||
        experiment.id !== experimentId
      )
        throw new ListingIntentStoreError(
          "Experiment scope does not match row",
        );
      const requestSha256 = canonicalSha256({
        applicationId,
        experimentId: experimentId,
        actor: { type: actor.type, id: actor.id },
      });
      const receipt = await priorReceipt(
        tx,
        applicationId,
        experimentId,
        actor,
        "listing_intent.prepare",
        requestSha256,
      );
      const priorPlan = experiment.listingIntentPlan;
      if (
        experiment.primaryMetric !==
          "store_listing_install_click_through_rate" ||
        experiment.status !== "draft" ||
        experiment.baseline == null
      )
        throw new ListingIntentStoreError(
          "Experiment is not an eligible prospective intent draft",
        );

      const decisions = await tx<
        Array<{
          id: string;
          content: unknown;
          content_sha256: string;
          company_id: string;
        }>
      >`
        SELECT id::text, content, content_sha256, company_id::text FROM evidence_records
        WHERE application_id=${applicationId} AND company_id=${row.company_id} AND source=${decisionSource}
        AND content->>'experimentId'=${experimentId} AND content->>'status'='draft_prepared'`;
      if (decisions.length !== 1)
        throw new ListingIntentStoreError(
          "Exact prospective decision evidence is missing or ambiguous",
        );
      const decisionRow = decisions[0];
      if (!decisionRow) {
        throw new ListingIntentStoreError(
          "Exact prospective decision evidence missing or ambiguous",
        );
      }
      if (canonicalSha256(decisionRow.content) !== decisionRow.content_sha256)
        throw new ListingIntentStoreError(
          "Prospective decision evidence hash is invalid",
        );
      const read = PlayListingObservationPlanReadSchema.parse({
        plan: null,
        evidenceId: null,
        sourceAgeDays: null,
        notReadyReasons: [],
        prospective: {
          evidenceId: decisionRow.id,
          decision: decisionRow.content as Record<string, unknown>,
        },
      });
      const decision = read.prospective?.decision;
      if (!decision) {
        throw new ListingIntentStoreError(
          "Exact prospective decision evidence missing or ambiguous",
        );
      }
      if (
        decision.applicationId !== applicationId ||
        decision.companyId !== row.company_id ||
        decision.experimentId !== experiment.id ||
        !decision.listingProposalId ||
        decision.target == null ||
        decision.baseline == null
      )
        throw new ListingIntentStoreError(
          "Prospective decision scope or outcome is incomplete",
        );
      const protocolRows = await tx<
        Array<{ content: unknown; content_sha256: string; company_id: string }>
      >`
        SELECT content, content_sha256, company_id::text FROM evidence_records WHERE application_id=${applicationId} AND id=${decision.sourceProtocolId}`;
      const protocolRow = protocolRows[0];
      if (!protocolRow) {
        throw new ListingIntentStoreError(
          "Source protocol evidence failed scope or hash validation",
        );
      }
      if (
        protocolRow.company_id !== row.company_id ||
        canonicalSha256(protocolRow.content) !== protocolRow.content_sha256
      )
        throw new ListingIntentStoreError(
          "Source protocol evidence failed scope or hash validation",
        );
      const protocol = PlayListingObservationPlanSchema.parse(
        protocolRow.content,
      );
      if (
        protocol.applicationId !== applicationId ||
        protocol.companyId !== row.company_id
      )
        throw new ListingIntentStoreError("Source protocol scope mismatch");
      const listing = await new PostgresStoreListingStore(tx).requireProposal(
        applicationId,
        decision.listingProposalId,
      );
      if (
        listing.applicationId !== applicationId ||
        listing.status !== "current" ||
        listing.externalAppId !== protocol.packageName ||
        listing.targetContentSha256 !==
          storeListingContentSha256(listing.targetContent) ||
        listing.targetContent.localizations.find(
          (item) => item.locale === listing.targetContent.defaultLocale,
        )?.shortDescription !== decision.targetShortDescription
      )
        throw new ListingIntentStoreError(
          "Frozen proposal is stale or mismatched",
        );
      const preparationRows = await tx<
        Array<{
          id: string;
          content: unknown;
          content_sha256: string;
          company_id: string;
        }>
      >`SELECT id::text, content, content_sha256, company_id::text FROM evidence_records WHERE application_id=${applicationId} AND id=ANY(${listing.evidenceIds}::uuid[]) AND source='growth-mission.prospective-listing-intent.v1' AND id<>${decisionRow.id}`;
      if (preparationRows.length !== 1)
        throw new ListingIntentStoreError(
          "Exact prospective preparation evidence is missing or ambiguous",
        );
      const preparation = preparationRows[0];
      if (!preparation) {
        throw new ListingIntentStoreError(
          "Exact prospective preparation evidence missing or ambiguous",
        );
      }
      if (
        preparation.company_id !== row.company_id ||
        canonicalSha256(preparation.content) !== preparation.content_sha256
      )
        throw new ListingIntentStoreError(
          "Prospective preparation evidence failed scope or hash validation",
        );
      const base = await new PostgresStoreListingStore(tx).requireSnapshot(
        applicationId,
        listing.baseSnapshotId,
      );
      const seedContent = preparation.content as {
        facts?: Record<string, unknown>;
        baseContentSha256?: unknown;
      };
      const facts = seedContent.facts;
      if (!facts) {
        throw new ListingIntentStoreError(
          "Prospective preparation evidence has no facts",
        );
      }
      if (
        seedContent.baseContentSha256 !== canonicalSha256(base.content) ||
        facts.sourceProtocolId !== decision.sourceProtocolId ||
        facts.targetShortDescription !== decision.targetShortDescription ||
        facts.baseline !== decision.baseline ||
        facts.target !== decision.target ||
        canonicalSha256(facts.sourceObservationIds) !==
          canonicalSha256(decision.sourceObservationIds)
      )
        throw new ListingIntentStoreError(
          "Prospective preparation evidence does not match its decision or listing base",
        );
      const historical = await new PostgresPlayListingObservationPlanStore(
        tx,
        this.now,
      ).readHistoricalDaily(applicationId, decision.sourceObservationIds);
      const eligible = historical.days
        .flatMap((item) =>
          item.plan && item.notReadyReasons.length === 0 ? [item.plan] : [],
        )
        .sort((a, b) => b.reportingDay.localeCompare(a.reportingDay));
      const sourceIds = [
        ...new Set(
          eligible.flatMap((item) =>
            item.metrics.map((metric) => metric.observationId),
          ),
        ),
      ].sort();
      if (
        sourceIds.length !== decision.sourceObservationIds.length ||
        sourceIds.some(
          (id, index) =>
            id !== [...decision.sourceObservationIds].sort()[index],
        )
      )
        throw new ListingIntentStoreError(
          "Prospective baseline observation set changed",
        );
      if (
        eligible.length < 7 ||
        eligible.reduce(
          (sum, item) => sum + BigInt(dayPlan(item).visitors),
          0n,
        ) < 100n
      )
        throw new ListingIntentStoreError(
          "Canonical baseline requires seven complete days and 100 visitor-days",
        );
      if (
        eligible.length !== decision.baselineDays ||
        eligible
          .reduce((sum, item) => sum + BigInt(dayPlan(item).visitors), 0n)
          .toString() !== decision.visitorDays
      )
        throw new ListingIntentStoreError(
          "Prospective decision baseline coverage changed",
        );
      const baselineRatio = median(eligible.map((item) => dayPlan(item).ratio));
      const baselineReportingDay = [...eligible]
        .map((item) => item.reportingDay)
        .sort()
        .at(-1);
      if (!baselineReportingDay) {
        throw new ListingIntentStoreError(
          "Canonical baseline has no reporting days",
        );
      }
      if (Math.abs(baselineRatio - decision.baseline) > 1e-10)
        throw new ListingIntentStoreError(
          "Prospective decision baseline no longer matches canonical daily history",
        );
      const [applicationConfig] = await tx<
        Array<{ configuration: unknown }>
      >`SELECT configuration FROM application_configurations WHERE application_id=${applicationId}`;
      const verifiedClaims =
        ApplicationConfigurationSchema.parse(applicationConfig?.configuration)
          .verifiedProductClaims ?? [];
      const task327 = await new PostgresPlayListingProspectiveStore(
        tx,
        this.now,
      ).read(decision.sourceProtocolId, protocol, eligible, verifiedClaims);
      if (
        task327.prospective?.evidenceId !== decisionRow.id ||
        task327.prospective.decision.listingProposalId !== listing.id ||
        task327.prospective.decision.experimentId !== experiment.id
      )
        throw new ListingIntentStoreError(
          "Task327 prospective evidence, proposal, and experiment no longer match",
        );
      const planFacts = {
        revision: 1 as const,
        method: "median_daily_ratio" as const,
        applicationId,
        companyId: row.company_id,
        experimentId: experiment.id,
        experimentSha256: canonicalSha256(
          Object.fromEntries(
            Object.entries(experiment).filter(
              ([key]) =>
                ![
                  "status",
                  "result",
                  "confidence",
                  "decision",
                  "learning",
                  "updatedAt",
                  "listingIntentPlan",
                  "listingIntentReadout",
                ].includes(key),
            ),
          ),
        ),
        decisionEvidenceId: decisionRow.id,
        preparationEvidenceId: preparation.id,
        sourceProtocolId: decision.sourceProtocolId,
        evidenceHashes: {
          decisionSha256: decisionRow.content_sha256,
          preparationSha256: preparation.content_sha256,
          sourceProtocolSha256: protocolRow.content_sha256,
        },
        packageName: protocol.packageName,
        sourceRevision: "play-listing-intent-csv-v1" as const,
        sourceAttestationPolicy:
          "operator_declared_unfiltered_application" as const,
        timezone: "America/Los_Angeles" as const,
        baseline: {
          reportingDay: baselineReportingDay,
          visitorDays: eligible
            .reduce((sum, item) => sum + BigInt(dayPlan(item).visitors), 0n)
            .toString(),
          medianDailyRatio: baselineRatio,
          observationIds: eligible.flatMap((item) =>
            item.metrics.map((metric) => metric.observationId),
          ),
          artifactIds: eligible.flatMap((item) =>
            item.metrics.map((metric) => metric.artifactId),
          ),
        },
        target: decision.target,
        minimumVisitorDays: 100 as const,
        durationDays: 28 as const,
        reportingGraceDays: 7 as const,
        windowStartsAfter: "separately_approved_verified_publication" as const,
        publicationTarget: {
          proposalId: listing.id,
          targetContentSha256: listing.targetContentSha256,
          baseSnapshotId: listing.baseSnapshotId,
          externalAppId: listing.externalAppId,
        },
        preparedAt: priorPlan?.preparedAt ?? this.now().toISOString(),
      };
      const plan = ListingIntentPlanSchema.parse({
        ...planFacts,
        planSha256: canonicalSha256(planFacts),
      });
      if (priorPlan) {
        if (
          canonicalSha256({ ...priorPlan, binding: undefined }) !==
          canonicalSha256({ ...plan, binding: undefined })
        )
          throw new ListingIntentStoreError(
            "Prepared plan replay changed its evidence, criteria, or listing target",
          );
        if (receipt) return receipt;
        await recordIntentReceipt(
          tx,
          applicationId,
          experiment,
          actor,
          "listing_intent.prepare",
          requestSha256,
        );
        return experiment;
      }
      if (receipt)
        throw new ListingIntentStoreError(
          "Prepared intent receipt has no matching persisted plan",
        );
      const updated = ExperimentSchema.parse({
        ...experiment,
        listingIntentPlan: plan,
        updatedAt: this.now().toISOString(),
      });
      await tx`UPDATE experiments SET specification=${tx.json(updated)}, version=version+1, updated_at=${this.now()} WHERE application_id=${applicationId} AND id=${experiment.id}`;
      await recordIntentReceipt(
        tx,
        applicationId,
        updated,
        actor,
        "listing_intent.prepare",
        requestSha256,
      );
      await appendLifecycleEvent(
        tx,
        applicationId,
        "experiment",
        experiment.id,
      );
      return updated;
    });
  }

  async bind(
    rawApplicationId: string,
    rawExperimentId: string,
    expectedPlanSha256: string,
    actor: LifecycleActor,
    target: { listingProposalId: string; targetContentSha256: string },
  ): Promise<Experiment> {
    const applicationId =
      ApplicationIdSchema.parse(rawApplicationId).toLowerCase();
    const experimentId =
      ExperimentIdSchema.parse(rawExperimentId).toLowerCase();
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${applicationId}:listing-measurement`}, 0))`;
      if (actor.type !== "operator")
        throw new ListingIntentStoreError(
          "Intent measurement binding requires an explicit operator",
        );
      const [row] = await tx<
        Array<{
          specification: unknown;
          company_id: string;
          package_name: string | null;
        }>
      >`SELECT experiment.specification, app.company_id::text, config.configuration #>> '{stores,googlePlayPackage}' AS package_name FROM experiments experiment JOIN applications app ON app.id=experiment.application_id JOIN application_configurations config ON config.application_id=app.id WHERE experiment.application_id=${applicationId} AND experiment.id=${experimentId} FOR UPDATE OF experiment`;
      if (!row)
        throw new ListingIntentStoreError(
          "Experiment not found in application",
        );
      const experiment = ExperimentSchema.parse(row.specification);
      const requestSha256 = canonicalSha256({
        applicationId,
        experimentId: experimentId,
        expectedPlanSha256,
        target,
        actor: { type: actor.type, id: actor.id },
      });
      const receipt = await priorReceipt(
        tx,
        applicationId,
        experimentId,
        actor,
        "listing_intent.bind",
        requestSha256,
      );
      const plan = experiment.listingIntentPlan;
      if (plan?.planSha256 !== expectedPlanSha256)
        throw new ListingIntentStoreError("Prepared plan fingerprint changed");
      const fingerprint = canonicalSha256(
        Object.fromEntries(
          Object.entries(experiment).filter(
            ([key]) =>
              ![
                "status",
                "result",
                "confidence",
                "decision",
                "learning",
                "updatedAt",
                "listingIntentPlan",
                "listingIntentReadout",
              ].includes(key),
          ),
        ),
      );
      const facts = Object.fromEntries(
        Object.entries(plan).filter(
          ([key]) => !["planSha256", "binding"].includes(key),
        ),
      );
      if (
        plan.planSha256 !== canonicalSha256(facts) ||
        plan.experimentSha256 !== fingerprint ||
        plan.companyId !== row.company_id ||
        plan.packageName !== row.package_name
      )
        throw new ListingIntentStoreError(
          "Prepared plan, experiment criteria, or application scope changed",
        );
      await verifyPlanEvidence(tx, applicationId, row.company_id, plan);
      if (
        target.listingProposalId !== plan.publicationTarget.proposalId ||
        target.targetContentSha256 !==
          plan.publicationTarget.targetContentSha256
      )
        throw new ListingIntentStoreError(
          "Binding target differs from the frozen plan",
        );
      const proposal = await new PostgresStoreListingStore(tx).requireProposal(
        applicationId,
        plan.publicationTarget.proposalId,
      );
      if (
        proposal.status !== "current" ||
        proposal.externalAppId !== plan.packageName ||
        proposal.baseSnapshotId !== plan.publicationTarget.baseSnapshotId ||
        proposal.targetContentSha256 !==
          plan.publicationTarget.targetContentSha256 ||
        storeListingContentSha256(proposal.targetContent) !==
          plan.publicationTarget.targetContentSha256
      )
        throw new ListingIntentStoreError(
          "Frozen proposal is stale or changed since preparation",
        );
      if (receipt) return receipt;
      if (plan.binding) {
        if (
          plan.binding.requestId !== actor.requestId ||
          plan.binding.boundBy !== actor.id
        )
          throw new ListingIntentStoreError(
            "Plan is already bound by a different request",
          );
        return experiment;
      }
      if (
        !(await listingBindingAllowed(
          tx,
          applicationId,
          plan.packageName,
          plan.publicationTarget.proposalId,
          plan.publicationTarget.targetContentSha256,
        ))
      )
        throw new ListingIntentStoreError(
          "Another listing measurement or publication is active for this package",
        );
      const binding = {
        requestId: actor.requestId,
        boundAt: this.now().toISOString(),
        boundBy: actor.id,
      };
      const updated = ExperimentSchema.parse({
        ...experiment,
        listingIntentPlan: { ...plan, binding },
        updatedAt: this.now().toISOString(),
      });
      await tx`UPDATE experiments SET specification=${tx.json(updated)}, version=version+1, updated_at=${this.now()} WHERE application_id=${applicationId} AND id=${experiment.id}`;
      await recordIntentReceipt(
        tx,
        applicationId,
        updated,
        actor,
        "listing_intent.bind",
        requestSha256,
      );
      await appendLifecycleEvent(
        tx,
        applicationId,
        "experiment",
        experiment.id,
      );
      return updated;
    });
  }

  async advance(
    rawApplicationId: string,
    rawExperimentId: string,
    actor: LifecycleActor,
  ): Promise<Experiment> {
    const applicationId =
      ApplicationIdSchema.parse(rawApplicationId).toLowerCase();
    const experimentId =
      ExperimentIdSchema.parse(rawExperimentId).toLowerCase();
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${applicationId}:listing-measurement`}, 0))`;
      const [row] = await tx<
        Array<{ specification: unknown }>
      >`SELECT specification FROM experiments WHERE application_id=${applicationId} AND id=${experimentId} FOR UPDATE`;
      if (!row)
        throw new ListingIntentStoreError(
          "Experiment not found in application",
        );
      const experiment = ExperimentSchema.parse(row.specification);
      const requestSha256 = canonicalSha256({
        applicationId,
        experimentId: experimentId,
        actor: { type: actor.type, id: actor.id },
      });
      const receipt = await priorReceipt(
        tx,
        applicationId,
        experimentId,
        actor,
        "listing_intent.advance",
        requestSha256,
      );
      const plan = experiment.listingIntentPlan;
      if (!plan?.binding)
        throw new ListingIntentStoreError("Intent plan is not bound");
      const prior = experiment.listingIntentReadout
        ? ListingIntentReadoutSchema.parse(experiment.listingIntentReadout)
        : null;
      const fingerprint = canonicalSha256(
        Object.fromEntries(
          Object.entries(experiment).filter(
            ([key]) =>
              ![
                "status",
                "result",
                "confidence",
                "decision",
                "learning",
                "updatedAt",
                "listingIntentPlan",
                "listingIntentReadout",
              ].includes(key),
          ),
        ),
      );
      const planFacts = Object.fromEntries(
        Object.entries(plan).filter(
          ([key]) => !["planSha256", "binding"].includes(key),
        ),
      );
      if (
        plan.planSha256 !== canonicalSha256(planFacts) ||
        plan.experimentSha256 !== fingerprint
      )
        throw new ListingIntentStoreError(
          "Prepared plan or experiment fingerprint is stale",
        );
      const appRows = await tx<
        Array<{ company_id: string; package_name: string | null }>
      >`SELECT app.company_id::text, config.configuration #>> '{stores,googlePlayPackage}' AS package_name FROM applications app JOIN application_configurations config ON config.application_id=app.id WHERE app.id=${applicationId}`;
      const appRow = appRows[0];
      if (
        appRow?.company_id !== plan.companyId ||
        appRow.package_name !== plan.packageName
      )
        throw new ListingIntentStoreError(
          "Application company or package scope changed",
        );
      await verifyPlanEvidence(tx, applicationId, plan.companyId, plan);
      if (receipt) return receipt;
      if (prior?.status === "completed") return experiment;
      const publicationAnchor = prior
        ? { status: prior.status, publication: prior.publication }
        : null;
      const proofResult = await findPublicationProof(
        tx,
        applicationId,
        { ...plan.publicationTarget, reportingGraceDays: 7 },
        plan.binding.boundAt,
        this.now(),
        publicationAnchor,
      );
      if (proofResult.kind === "none") {
        const attempted = await tx<
          Array<{ status: string }>
        >`SELECT status FROM external_actions WHERE application_id=${applicationId} AND action_type='store_listing.publish.google_play' AND request #>> '{proposal,id}'=${plan.publicationTarget.proposalId}`;
        const blocked =
          proofResult.ambiguous ||
          attempted.some(
            (attempt) =>
              !["pending_approval", "approved"].includes(attempt.status),
          );
        const readout = ListingIntentReadoutSchema.parse({
          revision: 1,
          status: blocked ? "blocked" : "waiting_publication",
          planSha256: plan.planSha256,
          bindRequestId: plan.binding.requestId,
          publication: null,
          window: null,
          days: [],
          coveredDays: 0,
          missingDays: [],
          visitorDays: "0",
          medianDailyRatio: null,
          blocker: blocked
            ? "Publication receipt needs review or reconciliation; no observation window may start."
            : null,
          outcome: null,
          completedAt: null,
          learning: null,
          evidenceIds: [plan.decisionEvidenceId, plan.preparationEvidenceId],
        });
        const updated = ExperimentSchema.parse({
          ...experiment,
          listingIntentReadout: readout,
          updatedAt: this.now().toISOString(),
        });
        await tx`UPDATE experiments SET specification=${tx.json(updated)}, version=version+1, updated_at=${this.now()} WHERE application_id=${applicationId} AND id=${experiment.id}`;
        await recordIntentReceipt(
          tx,
          applicationId,
          updated,
          actor,
          "listing_intent.advance",
          requestSha256,
        );
        return updated;
      }
      const proof = proofResult.proof;
      if (!proof.bindingPrecededApproval)
        throw new ListingIntentStoreError(
          "Publication approval preceded binding",
        );
      const startDay = plusDays(pacificDay(new Date(proof.publishedAt)), 1);
      const endDay = plusDays(startDay, 27);
      const endExclusiveDay = plusDays(endDay, 1);
      const deadline = plusDays(endExclusiveDay, 7);
      const windowEnd = Temporal.PlainDate.from(endExclusiveDay)
        .toZonedDateTime({
          timeZone: "America/Los_Angeles",
          plainTime: "00:00",
        })
        .toInstant()
        .toString();
      const conflict = await conflictingMutationState(
        tx,
        applicationId,
        plan.packageName,
        proof.externalActionId,
        proof.publishedAt,
        windowEnd,
      );
      const snapshotConflict = await hasSnapshotConflict(
        tx,
        applicationId,
        plan.packageName,
        plan.publicationTarget.targetContentSha256,
        plan.publicationTarget.baseSnapshotId,
        proof.publishedAt,
        windowEnd,
      );
      const historical = await new PostgresPlayListingObservationPlanStore(
        tx,
        this.now,
      ).readHistoricalDaily(applicationId);
      const plans = new Map(
        historical.days.flatMap((item) =>
          item.plan && item.notReadyReasons.length === 0
            ? [[item.reportingDay, item.plan] as const]
            : [],
        ),
      );
      const days: ListingIntentReadout["days"] = [];
      const missingDays: string[] = [];
      for (let day = startDay, i = 0; i < 28; i++, day = plusDays(day, 1)) {
        const candidate = plans.get(day);
        if (!candidate) {
          missingDays.push(day);
          continue;
        }
        days.push(dayPlan(candidate));
      }
      const visitors = days.reduce(
        (sum, item) => sum + BigInt(item.visitors),
        0n,
      );
      const ratio = days
        .filter((item) => item.ratio !== null)
        .map((item) => item.ratio)
        .filter((value): value is number => value !== null);
      const closed = pacificDay(this.now()) > endDay;
      const graceExpired = pacificDay(this.now()) > deadline;
      const complete = missingDays.length === 0;
      const unresolved = conflict === "unresolved";
      const confounded = conflict === "confounded" || snapshotConflict;
      const terminal =
        !unresolved && closed && (complete || graceExpired || confounded);
      const inconclusive =
        terminal && (!complete || visitors < 100n || confounded);
      const status = unresolved
        ? "blocked"
        : terminal
          ? "completed"
          : "collecting";
      const outcome = !terminal
        ? null
        : inconclusive
          ? "inconclusive"
          : ratio.length > 0 && median(ratio) >= plan.target
            ? "target_met"
            : "target_not_met";
      const blocker = unresolved
        ? "A concurrent publication remains unresolved and needs reconciliation."
        : conflict === "confounded" || snapshotConflict
          ? "A conflicting listing change was observed during the measurement window."
          : inconclusive
            ? "The closed measurement window lacks required canonical days or visitor-days."
            : null;
      const readout = ListingIntentReadoutSchema.parse({
        revision: 1,
        status,
        planSha256: plan.planSha256,
        bindRequestId: plan.binding.requestId,
        publication: {
          proposalId: proof.proposalId,
          externalActionId: proof.externalActionId,
          approvalId: proof.approvalId,
          evidenceId: proof.evidenceId,
          ...(proof.publicEvidenceId
            ? { publicEvidenceId: proof.publicEvidenceId }
            : {}),
          snapshotId: proof.snapshotId,
          publishedAt: proof.publishedAt,
        },
        window: {
          startDay,
          endDay,
          reportingDeadlineDay: deadline,
          durationDays: 28,
        },
        days,
        coveredDays: days.length,
        missingDays,
        visitorDays: visitors.toString(),
        medianDailyRatio: ratio.length ? median(ratio) : null,
        blocker,
        outcome,
        completedAt: status === "completed" ? this.now().toISOString() : null,
        learning:
          status === "completed"
            ? `Median daily listing intent ratio ${ratio.length ? String(median(ratio)) : "unavailable"}; ${visitors.toString()} visitor-days across ${String(days.length)} complete days. Descriptive only; no causal or acquisition claim.`
            : null,
        evidenceIds: [
          ...new Set([
            plan.decisionEvidenceId,
            plan.preparationEvidenceId,
            plan.sourceProtocolId,
            proof.evidenceId,
            ...(proof.publicEvidenceId ? [proof.publicEvidenceId] : []),
          ]),
        ],
      });
      const updated = ExperimentSchema.parse({
        ...experiment,
        listingIntentReadout: readout,
        updatedAt: this.now().toISOString(),
      });
      await tx`UPDATE experiments SET specification=${tx.json(updated)}, version=version+1, updated_at=${this.now()} WHERE application_id=${applicationId} AND id=${experiment.id}`;
      await recordIntentReceipt(
        tx,
        applicationId,
        updated,
        actor,
        "listing_intent.advance",
        requestSha256,
      );
      await appendLifecycleEvent(
        tx,
        applicationId,
        "experiment",
        experiment.id,
      );
      return updated;
    });
  }

  async advanceForApplication(
    rawApplicationId: string,
    actor: LifecycleActor,
  ): Promise<Experiment[]> {
    const applicationId =
      ApplicationIdSchema.parse(rawApplicationId).toLowerCase();
    const rows = await this.sql<
      Array<{ id: string }>
    >`SELECT id::text FROM experiments WHERE application_id=${applicationId} AND specification #>> '{listingIntentPlan,binding}' IS NOT NULL AND status NOT IN ('won','lost','inconclusive','scaled','retired') ORDER BY id`;
    const result: Experiment[] = [];
    for (const row of rows) {
      const perExperimentActor = {
        ...actor,
        requestId: deriveIdempotentEvidenceId(
          applicationId,
          "listing-intent.advance",
          `${actor.requestId}:${row.id}`,
        ),
      };
      result.push(
        await this.advance(applicationId, row.id, perExperimentActor),
      );
    }
    return result;
  }
}
