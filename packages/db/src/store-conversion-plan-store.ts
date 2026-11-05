import type { Sql } from "postgres";
import {
  ApplicationIdSchema,
  ExperimentIdSchema,
  ExperimentSchema,
  StoreConversionMeasurementPlanSchema,
  type Experiment,
  type StoreConversionMeasurementPlan,
} from "@lantern/contracts";
import {
  validateStoreListingProposalBase,
  storeListingContentSha256,
} from "@lantern/core";
import { PostgresStoreListingStore } from "./store-listing-store.js";
import { canonicalSha256 } from "./canonical-json.js";
import { listingBindingAllowed } from "./listing-publication-guard.js";
import {
  appendLifecycleEvent,
  type LifecycleActor,
} from "./lifecycle-store.js";

export class StoreConversionPlanError extends Error {
  override readonly name = "StoreConversionPlanError";
}

/** One authoritative selection, including competing series hidden by newer daily rows. */
export async function loadStoreConversionBaseline(
  sql: Sql,
  applicationId: string,
) {
  const rows = await sql<
    Array<{ id: string; value: string; series_id: string }>
  >`
    SELECT DISTINCT ON (series.id) observation.id::text, observation.value::text, observation.series_id::text
    FROM metric_observations observation JOIN metric_series series
      ON series.application_id=observation.application_id AND series.id=observation.series_id
    WHERE observation.application_id=${ApplicationIdSchema.parse(applicationId)}
      AND series.provider='google-play-cloud-storage' AND series.metric='store_listing_conversion_rate'
      AND series.unit='ratio' AND series.dimensions IN ('{}'::jsonb, '{"store":"google_play"}'::jsonb)
      AND observation.fresh_until>now() AND observation.window_end<=now()
    ORDER BY series.id, observation.window_end DESC, observation.normalized_at DESC, observation.id DESC LIMIT 2`;
  const row = rows[0];
  return rows.length !== 1 ||
    !row ||
    !Number.isFinite(Number(row.value)) ||
    Number(row.value) < 0 ||
    Number(row.value) >= 1
    ? null
    : row;
}

function predictionSha256(value: Experiment) {
  return canonicalSha256(
    Object.fromEntries(
      Object.entries(value).filter(
        ([key]) =>
          ![
            "storeConversionPlan",
            "storeConversionReadout",
            "updatedAt",
          ].includes(key),
      ),
    ),
  );
}
function planSha256(plan: StoreConversionMeasurementPlan) {
  return canonicalSha256(
    Object.fromEntries(
      Object.entries(plan).filter(
        ([key]) => !["planSha256", "binding"].includes(key),
      ),
    ),
  );
}

export class PostgresStoreConversionPlanStore {
  constructor(private readonly sql: Sql) {}

  prepare(
    applicationId: string,
    experimentId: string,
    actor: LifecycleActor,
  ): Promise<Experiment> {
    return this.mutate(applicationId, experimentId, actor, null);
  }
  bind(
    applicationId: string,
    experimentId: string,
    expectedSha256: string,
    actor: LifecycleActor,
    target: { listingProposalId: string; targetContentSha256: string },
  ): Promise<Experiment> {
    if (!/^[a-f0-9]{64}$/.test(expectedSha256))
      throw new StoreConversionPlanError("Invalid reviewed plan fingerprint");
    if (!/^[a-f0-9]{64}$/.test(target.targetContentSha256))
      throw new StoreConversionPlanError("Invalid listing target fingerprint");
    return this.mutate(
      applicationId,
      experimentId,
      actor,
      expectedSha256,
      target,
    );
  }

  private async mutate(
    rawApplicationId: string,
    rawExperimentId: string,
    actor: LifecycleActor,
    expectedSha256: string | null,
    target: {
      listingProposalId: string;
      targetContentSha256: string;
    } | null = null,
  ): Promise<Experiment> {
    const applicationId =
        ApplicationIdSchema.parse(rawApplicationId).toLowerCase(),
      experimentId = ExperimentIdSchema.parse(rawExperimentId).toLowerCase();
    const operation = expectedSha256
      ? "store_conversion_plan.bind"
      : "store_conversion_plan.prepare";
    const requestSha256 = canonicalSha256({
      operation,
      experimentId,
      expectedSha256,
      ...(target ? { target } : {}),
    });
    return this.sql.begin(async (rawTx) => {
      const tx = rawTx as unknown as Sql;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${applicationId}:listing-measurement`}, 0))`;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${applicationId}:experiment-request:${actor.requestId}`},0))`;
      const [receipt] = await tx<
        Array<{ detail: { requestSha256?: string; experiment?: unknown } }>
      >`SELECT detail FROM experiment_events WHERE application_id=${applicationId} AND request_id=${actor.requestId}`;
      if (receipt) {
        if (receipt.detail.requestSha256 !== requestSha256)
          throw new StoreConversionPlanError(
            "Plan request identity reused with different content",
          );
        // Binding receipts describe a completed mutation. Preparation is also a
        // readiness check: revalidate current sources on every mission tick.
        if (operation === "store_conversion_plan.bind")
          return ExperimentSchema.parse(receipt.detail.experiment);
      }
      const [row] = await tx<
        Array<{ specification: unknown }>
      >`SELECT specification FROM experiments WHERE application_id=${applicationId} AND id=${experimentId} FOR UPDATE`;
      if (!row)
        throw new StoreConversionPlanError(
          "Experiment not found in this application",
        );
      const experiment = ExperimentSchema.parse(row.specification);
      const causalBindings = await tx<
        Array<{ id: string }>
      >`SELECT id::text FROM experiment_measurement_bindings WHERE application_id=${applicationId} AND experiment_id=${experimentId}`;
      if (causalBindings.length)
        throw new StoreConversionPlanError(
          "Experiment already has an assignment-based measurement binding",
        );
      if (
        experiment.applicationId !== applicationId ||
        experiment.id !== experimentId ||
        experiment.status !== "draft" ||
        experiment.channel !== "google_play" ||
        experiment.primaryMetric !== "store_listing_conversion_rate"
      )
        throw new StoreConversionPlanError(
          "Only a scoped draft Google Play conversion experiment can prepare or bind this plan",
        );
      let plan = experiment.storeConversionPlan;
      const now = new Date().toISOString();
      if (plan) {
        if (
          plan.applicationId !== applicationId ||
          plan.experimentId !== experimentId ||
          plan.experimentSha256 !== predictionSha256(experiment) ||
          plan.planSha256 !== planSha256(plan)
        )
          throw new StoreConversionPlanError(
            "Saved plan or experiment criteria changed; refuse retargeting",
          );
        if (expectedSha256 && plan.planSha256 !== expectedSha256)
          throw new StoreConversionPlanError(
            "The reviewed measurement plan changed; refresh before binding",
          );
        if (expectedSha256) {
          if (!target)
            throw new StoreConversionPlanError(
              "A listing proposal target is required",
            );
          if (plan.binding) {
            const frozen = plan.binding.publicationTarget;
            if (
              frozen?.proposalId !== target.listingProposalId ||
              frozen.targetContentSha256 !== target.targetContentSha256
            )
              throw new StoreConversionPlanError(
                "The reviewed plan is already bound and cannot be retargeted",
              );
          } else {
            const [application] = await tx<Array<{ id: string }>>`
            SELECT id::text FROM applications WHERE id = ${applicationId} FOR UPDATE
          `;
            if (!application)
              throw new StoreConversionPlanError(
                "Application was not found in this scope",
              );
            const listingStore = new PostgresStoreListingStore(tx);
            const proposal = (
              await listingStore.listProposals(applicationId)
            ).find((candidate) => candidate.id === target.listingProposalId);
            if (proposal?.applicationId !== applicationId)
              throw new StoreConversionPlanError(
                "The selected listing proposal is not in this application",
              );
            const base = await listingStore.requireSnapshot(
              applicationId,
              proposal.baseSnapshotId,
            );
            const validated = validateStoreListingProposalBase(
              proposal,
              base,
            ).proposal;
            if (
              validated.platform !== "google_play" ||
              validated.status !== "current" ||
              validated.targetContentSha256 !== target.targetContentSha256 ||
              !validated.targetContent.localizations.some(
                (localization) =>
                  localization.shortDescription === experiment.message,
              ) ||
              storeListingContentSha256(validated.targetContent) !==
                target.targetContentSha256
            )
              throw new StoreConversionPlanError(
                "The selected Google Play proposal or target digest is stale or invalid",
              );
            if (
              !(await listingBindingAllowed(
                tx,
                applicationId,
                validated.externalAppId,
                validated.id,
                validated.targetContentSha256,
              ))
            )
              throw new StoreConversionPlanError(
                "Another listing publication or measurement window is active or uncertain in this package",
              );
            plan = {
              ...plan,
              binding: {
                requestId: actor.requestId,
                boundAt: now,
                boundBy: actor.id,
                publicationTarget: {
                  proposalId: validated.id,
                  targetContentSha256: validated.targetContentSha256,
                  baseSnapshotId: validated.baseSnapshotId,
                  externalAppId: validated.externalAppId,
                  reportingGraceDays: 7,
                },
              },
            };
          }
        }
      } else if (expectedSha256)
        throw new StoreConversionPlanError(
          "Prepare a measurement plan before binding it",
        );
      else {
        const baseline = await loadStoreConversionBaseline(tx, applicationId);
        if (!baseline || Number(baseline.value) !== experiment.baseline)
          throw new StoreConversionPlanError(
            "A fresh unambiguous baseline matching the saved experiment is required",
          );
        const points = await tx<
          Array<{
            id: string;
            series_id: string;
            metric: string;
            unit: string;
            value: string;
            raw_artifact_id: string;
            normalization_revision: string;
            window_start: Date;
            window_end: Date;
            fresh_until: Date;
          }>
        >`
          SELECT observation.id::text, observation.series_id::text, series.metric, series.unit, observation.value::text,
            observation.raw_artifact_id::text, observation.normalization_revision, observation.window_start, observation.window_end, observation.fresh_until
          FROM metric_observations observation JOIN metric_series series ON series.application_id=observation.application_id AND series.id=observation.series_id
          JOIN metric_observations reference ON reference.application_id=observation.application_id AND reference.id=${baseline.id}
          JOIN raw_artifacts artifact ON artifact.application_id=observation.application_id AND artifact.id=observation.raw_artifact_id
          WHERE observation.application_id=${applicationId} AND series.provider='google-play-cloud-storage'
            AND artifact.provider='google-play-cloud-storage' AND series.dimensions='{"store":"google_play"}'::jsonb
            AND series.metric IN ('store_listing_visitors','store_listing_acquisitions','store_listing_conversion_rate')
            AND observation.raw_artifact_id=reference.raw_artifact_id AND observation.normalization_revision=reference.normalization_revision
            AND observation.window_start=reference.window_start AND observation.window_end=reference.window_end
            AND observation.fresh_until>now() AND observation.window_end<=now()`;
        const ratio = points.find((p) => p.id === baseline.id),
          visitors = points.find((p) => p.metric === "store_listing_visitors"),
          acquisitions = points.find(
            (p) => p.metric === "store_listing_acquisitions",
          );
        if (
          points.length !== 3 ||
          ratio?.unit !== "ratio" ||
          !visitors ||
          !acquisitions ||
          visitors.unit !== "count" ||
          acquisitions.unit !== "count" ||
          !/^[1-9]\d*$/.test(visitors.value) ||
          !/^\d+$/.test(acquisitions.value) ||
          BigInt(acquisitions.value) > BigInt(visitors.value)
        )
          throw new StoreConversionPlanError(
            "Complete unambiguous same-source visitor and acquisition counts are required",
          );
        if (ratio.normalization_revision !== "google-play-cloud-storage-v4")
          throw new StoreConversionPlanError(
            "This normalization revision has no supported observed-plan definition",
          );
        const rounded =
          Number(
            (BigInt(acquisitions.value) * 1_000_000_000_000n +
              BigInt(visitors.value) / 2n) /
              BigInt(visitors.value),
          ) / 1_000_000_000_000;
        if (rounded !== Number(ratio.value))
          throw new StoreConversionPlanError(
            "Baseline ratio disagrees with canonical count totals",
          );
        plan = StoreConversionMeasurementPlanSchema.parse({
          revision: 1,
          method: "observed_store_conversion_pre_post",
          applicationId,
          experimentId,
          experimentSha256: predictionSha256(experiment),
          planSha256: "0".repeat(64),
          provider: "google-play-cloud-storage",
          normalizationRevision: ratio.normalization_revision,
          rawArtifactId: ratio.raw_artifact_id,
          baseline: {
            ratioObservationId: ratio.id,
            ratioSeriesId: ratio.series_id,
            visitorsObservationId: visitors.id,
            visitorsSeriesId: visitors.series_id,
            acquisitionsObservationId: acquisitions.id,
            acquisitionsSeriesId: acquisitions.series_id,
            visitors: visitors.value,
            acquisitions: acquisitions.value,
            ratio: Number(ratio.value),
            windowStart: ratio.window_start.toISOString(),
            windowEnd: ratio.window_end.toISOString(),
            freshUntil: new Date(
              Math.min(...points.map((p) => p.fresh_until.getTime())),
            ).toISOString(),
          },
          target: experiment.target,
          minimumVisitors: experiment.minimumSample,
          durationDays: experiment.timeboxDays,
          guardrails: experiment.guardrails,
          windowStartsAfter: "separately_approved_verified_publication",
          coverage:
            "Observed exported country buckets only, including privacy-grouped Other. Omitted populations remain unknown; pre/post differences do not establish causal lift.",
          preparedAt: now,
          binding: null,
        });
        plan.planSha256 = planSha256(plan);
      }
      if (!experiment.storeConversionPlan?.binding) {
        if (Date.parse(plan.baseline.freshUntil) <= Date.now())
          throw new StoreConversionPlanError(
            "The saved baseline is stale; do not bind or silently redefine this experiment",
          );
        const source = await tx<
          Array<{ id: string }>
        >`SELECT id::text FROM metric_observations WHERE application_id=${applicationId} AND id IN (${plan.baseline.ratioObservationId},${plan.baseline.visitorsObservationId},${plan.baseline.acquisitionsObservationId}) AND raw_artifact_id=${plan.rawArtifactId} AND normalization_revision=${plan.normalizationRevision} AND fresh_until>now() AND window_end<=now()`;
        if (source.length !== 3)
          throw new StoreConversionPlanError(
            "Baseline source observations are missing or stale",
          );
      }
      if (expectedSha256 && !plan.binding)
        plan = {
          ...plan,
          binding: {
            requestId: actor.requestId,
            boundAt: now,
            boundBy: actor.id,
          },
        };
      const changed =
        canonicalSha256(experiment.storeConversionPlan ?? null) !==
        canonicalSha256(plan);
      const updated = ExperimentSchema.parse({
        ...experiment,
        storeConversionPlan: plan,
        updatedAt: changed ? now : experiment.updatedAt,
      });
      if (receipt) return updated;
      if (changed)
        await tx`UPDATE experiments SET specification=${tx.json(updated)}, version=version+1, updated_at=${now} WHERE application_id=${applicationId} AND id=${experimentId}`;
      await tx`INSERT INTO experiment_events (application_id,experiment_id,from_status,to_status,actor_type,actor_id,request_id,occurred_at,detail) VALUES (${applicationId},${experimentId},'draft','draft',${actor.type},${actor.id},${actor.requestId},${now},${tx.json({ requestSha256, operation, experiment: updated })})`;
      await appendLifecycleEvent(
        tx,
        applicationId,
        "experiment",
        experimentId,
        { planSha256: plan.planSha256, method: plan.method },
        `experiment.${operation}`,
      );
      return updated;
    });
  }
}
