import { createHash } from "node:crypto";

import {
  LifecycleMeasurementProviderResultEnvelopeSchema,
  type LifecycleMeasurementProviderResultEnvelope,
} from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";
import { canonicalize } from "json-canonicalize";
import { z } from "zod";

import {
  classifyLifecycleMeasurementResultsStatus,
  LifecycleMeasurementResultsCredentialError,
  LifecycleMeasurementResultsError,
  type LifecycleMeasurementResultsPort,
  type LifecycleMeasurementResultsPortInput,
  type LifecycleMeasurementResultsRead,
} from "./lifecycle-measurement-results.js";

/**
 * GrowthBook's public results endpoint can include every configured metric.
 * Keep the bound above Lantern's normalized-provider endpoint while still
 * refusing an unbounded upstream response.
 */
export const GROWTHBOOK_RESULTS_MAX_BODY_BYTES = 512 * 1_024;

const CredentialUrlSchema = z.url().refine((value) => {
  const url = new URL(value);
  return (
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === ""
  );
}, "baseUrl must be a credential-free HTTPS URL without query or fragment");

const MetricMappingSchema = z
  .record(z.string().trim().min(2).max(200), z.string().trim().min(1).max(200))
  .refine((mapping) => Object.keys(mapping).length > 0, {
    message: "metricMappings must contain at least the primary metric",
  });

export const growthBookMeasurementCredentialSchema = z
  .object({
    baseUrl: CredentialUrlSchema,
    apiKey: z.string().trim().min(8).max(500),
    holdoutVariationId: z.string().trim().min(1).max(200),
    treatmentVariationId: z.string().trim().min(1).max(200),
    metricMappings: MetricMappingSchema,
    /** Version of GrowthBook that produced the provider calculation. */
    calculationVersion: z
      .string()
      .trim()
      .regex(
        /^v?[0-9]{1,6}(?:\.[0-9]{1,6}){1,3}(?:[-+][0-9A-Za-z][0-9A-Za-z.-]{0,15})?$/,
      ),
    /** Confidence level configured for GrowthBook result intervals. */
    confidenceLevel: z.number().gt(0.5).lt(1),
    /** GrowthBook project/organization sample-ratio-mismatch threshold. */
    srmThreshold: z.number().min(0.001).max(0.01),
    /** Native test used by a frequentist GrowthBook deployment. */
    frequentistMethod: z
      .enum(["two_proportion_z_test", "welch_t_test"])
      .default("welch_t_test"),
  })
  .strict()
  .refine((value) => value.holdoutVariationId !== value.treatmentVariationId, {
    path: ["treatmentVariationId"],
    message: "treatment and holdout variations must be distinct",
  });

export type GrowthBookMeasurementCredential = z.infer<
  typeof growthBookMeasurementCredentialSchema
>;

export function parseGrowthBookMeasurementCredential(
  raw: string,
): GrowthBookMeasurementCredential {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new LifecycleMeasurementResultsCredentialError(
      "GrowthBook measurement credential is not valid JSON",
      { cause: error },
    );
  }
  const parsed = growthBookMeasurementCredentialSchema.safeParse(value);
  if (!parsed.success) {
    throw new LifecycleMeasurementResultsCredentialError(
      "GrowthBook measurement credential is invalid",
      { cause: parsed.error },
    );
  }
  return parsed.data;
}

const GrowthBookAnalysisSchema = z.looseObject({
  engine: z.enum(["bayesian", "frequentist"]),
  numerator: z.number().nonnegative(),
  denominator: z.number().nonnegative(),
  mean: z.number().nonnegative(),
  stddev: z.number().nonnegative(),
  percentChange: z.number(),
  effectStandardError: z.number().nonnegative(),
  ciLow: z.number(),
  ciHigh: z.number(),
  pValue: z.number().min(0).max(1).optional(),
  risk: z.number().optional(),
  chanceToBeatControl: z.number().min(0).max(1).optional(),
  errorMessage: z.string().min(1).max(1_000).optional(),
});

const GrowthBookVariationResultSchema = z.looseObject({
  variationId: z.string().min(1).max(200),
  users: z.number().int().nonnegative(),
  analyses: z.array(GrowthBookAnalysisSchema).min(1),
});

const GrowthBookMetricResultSchema = z.looseObject({
  metricId: z.string().min(1).max(200),
  variations: z.array(GrowthBookVariationResultSchema).min(2),
});

const GrowthBookMetricSettingSchema = z.looseObject({
  metricId: z.string().min(1).max(200),
  overrides: z.looseObject({
    window: z.enum(["conversion", "lookback", ""]),
    windowHours: z.number().positive(),
  }),
});

const GrowthBookTrafficSplitSchema = z
  .object({
    variationId: z.string().min(1).max(200),
    weight: z.number().min(0).max(1),
  })
  .strict();

const GrowthBookPhaseSchema = z.looseObject({
  seed: z.string().max(500),
  coverage: z.number().gt(0).max(1),
  trafficSplit: z.array(GrowthBookTrafficSplitSchema).min(2),
  namespace: z.unknown().optional(),
  targetingCondition: z.string().optional(),
  prerequisites: z.unknown().optional(),
  savedGroupTargeting: z.unknown().optional(),
});

const GrowthBookExperimentSchema = z.looseObject({
  id: z.string().min(1).max(200),
  trackingKey: z.string().min(1).max(500),
  hashAttribute: z.string().min(1).max(200),
  fallbackAttribute: z.string().max(200).optional(),
  hashVersion: z.union([z.literal(1), z.literal(2)]),
  disableStickyBucketing: z.boolean(),
  bucketVersion: z.number().int().nonnegative(),
  minBucketVersion: z.number().int().nonnegative(),
  variations: z
    .array(
      z.looseObject({
        variationId: z.string().min(1).max(200),
        key: z.string().max(200),
      }),
    )
    .min(2),
  phases: z.array(GrowthBookPhaseSchema).min(1),
});

const GrowthBookResultsSchema = z
  .object({
    experiment: GrowthBookExperimentSchema,
    result: z.looseObject({
      id: z.string().min(1).max(500),
      dateUpdated: z.iso.datetime({ offset: true }),
      experimentId: z.string().min(1).max(200),
      phase: z.string().regex(/^\d+$/),
      dateStart: z.iso.datetime({ offset: true }),
      dateEnd: z.iso.datetime({ offset: true }),
      dimension: z.looseObject({ type: z.string() }),
      settings: z.looseObject({
        experimentId: z.string().min(1).max(500),
        statsEngine: z.enum(["bayesian", "frequentist"]),
        goals: z.array(GrowthBookMetricSettingSchema),
        secondaryMetrics: z.array(GrowthBookMetricSettingSchema),
        guardrails: z.array(GrowthBookMetricSettingSchema),
      }),
      results: z
        .array(
          z.looseObject({
            dimension: z.string(),
            totalUsers: z.number().int().nonnegative(),
            checks: z.looseObject({
              srm: z.number().min(0).max(1),
            }),
            metrics: z.array(GrowthBookMetricResultSchema),
          }),
        )
        .min(1),
    }),
  })
  .strict();

type GrowthBookResults = z.infer<typeof GrowthBookResultsSchema>;
type GrowthBookMetricResult = z.infer<typeof GrowthBookMetricResultSchema>;
type GrowthBookVariationResult = z.infer<
  typeof GrowthBookVariationResultSchema
>;
type GrowthBookAnalysis = z.infer<typeof GrowthBookAnalysisSchema>;

/**
 * Stable identity of the GrowthBook assignment actually analyzed. Plan
 * creation can call this same helper before committing the expected digest.
 */
export function growthBookAssignmentConfigurationSha256(
  experiment: z.infer<typeof GrowthBookExperimentSchema>,
  phaseIndex: number,
): string {
  const phase = experiment.phases[phaseIndex];
  if (!phase) {
    throw invalidResponse(
      "GrowthBook result names a phase that does not exist",
    );
  }
  const canonical = canonicalize({
    experimentId: experiment.id,
    trackingKey: experiment.trackingKey,
    hashAttribute: experiment.hashAttribute,
    fallbackAttribute: experiment.fallbackAttribute ?? null,
    hashVersion: experiment.hashVersion,
    disableStickyBucketing: experiment.disableStickyBucketing,
    bucketVersion: experiment.bucketVersion,
    minBucketVersion: experiment.minBucketVersion,
    variations: experiment.variations.map((variation) => ({
      variationId: variation.variationId,
      key: variation.key,
    })),
    phase: {
      seed: phase.seed,
      coverage: phase.coverage,
      trafficSplit: phase.trafficSplit,
      namespace: phase.namespace ?? null,
      targetingCondition: phase.targetingCondition ?? null,
      prerequisites: phase.prerequisites ?? null,
      savedGroupTargeting: phase.savedGroupTargeting ?? null,
    },
  });
  if (typeof canonical !== "string") {
    throw invalidResponse("GrowthBook assignment configuration is not JSON");
  }
  return sha256(canonical);
}

export class GrowthBookLifecycleMeasurementResultsClient implements LifecycleMeasurementResultsPort {
  constructor(
    private readonly credential: GrowthBookMeasurementCredential,
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {}

  async read(
    input: LifecycleMeasurementResultsPortInput,
  ): Promise<LifecycleMeasurementResultsRead> {
    const url = new URL(
      `api/v1/experiments/${encodeURIComponent(input.request.experiment)}/results`,
      ensureTrailingSlash(this.credential.baseUrl),
    );
    const body = await this.get(url, input.signal);
    const parsed = GrowthBookResultsSchema.safeParse(parseJson(body));
    if (!parsed.success) {
      throw new LifecycleMeasurementResultsError(
        "GrowthBook returned an invalid experiment-results document",
        "invalid_response",
        false,
        undefined,
        { cause: parsed.error },
      );
    }
    const payload = normalizeGrowthBookResults(
      parsed.data,
      input.request,
      this.credential,
    );
    this.logger?.info(
      {
        eventType: "adapter.growthbook.measurement_result_read",
        planKey: input.request.planKey,
        planRevision: input.request.planRevision,
        providerSnapshotId: payload.aggregate.providerSnapshotId,
        status: payload.aggregate.status,
      },
      "GrowthBook experiment result read",
    );
    return { payload };
  }

  private async get(url: URL, cancellation: AbortSignal): Promise<string> {
    if (cancellation.aborted) {
      throw new LifecycleMeasurementResultsError(
        "GrowthBook measurement read cancelled before dispatch",
        "timeout",
        false,
      );
    }
    const deadline = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      deadline.abort();
    }, this.timeoutMs);
    const onAbort = () => deadline.abort();
    cancellation.addEventListener("abort", onAbort, { once: true });
    try {
      let response: Response;
      try {
        response = await this.fetchImplementation(url, {
          method: "GET",
          headers: {
            accept: "application/json",
            authorization: `Bearer ${this.credential.apiKey}`,
          },
          redirect: "error",
          signal: deadline.signal,
        });
      } catch (error) {
        if (
          error instanceof Error &&
          (error.name === "AbortError" || error.name === "TimeoutError")
        ) {
          throw new LifecycleMeasurementResultsError(
            isAborted(cancellation)
              ? "GrowthBook measurement read cancelled during dispatch"
              : "GrowthBook measurement read timed out",
            "timeout",
            !isAborted(cancellation),
            undefined,
            { cause: error },
          );
        }
        throw new LifecycleMeasurementResultsError(
          "GrowthBook measurement request failed before a response was read",
          "network",
          true,
          undefined,
          { cause: error },
        );
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw classifyLifecycleMeasurementResultsStatus(response.status);
      }
      return await readBoundedBody(
        response,
        deadline.signal,
        cancellation,
        () => timedOut,
      );
    } finally {
      clearTimeout(timer);
      cancellation.removeEventListener("abort", onAbort);
    }
  }
}

function normalizeGrowthBookResults(
  value: GrowthBookResults,
  request: LifecycleMeasurementResultsPortInput["request"],
  credential: GrowthBookMeasurementCredential,
): LifecycleMeasurementProviderResultEnvelope {
  if (
    value.experiment.id !== request.experiment ||
    value.result.experimentId !== request.experiment ||
    value.result.settings.experimentId !== value.experiment.trackingKey
  ) {
    throw invalidResponse(
      "GrowthBook result does not identify requested experiment",
    );
  }
  if (
    value.result.dateStart !== request.exposureWindowStart ||
    value.result.dateEnd !== request.exposureWindowEnd
  ) {
    throw invalidResponse(
      "GrowthBook result does not cover requested exposure window",
    );
  }
  if (credential.confidenceLevel !== request.confidenceLevel) {
    throw invalidResponse(
      "GrowthBook confidence level differs from the committed plan",
    );
  }
  if (
    value.result.dimension.type !== "none" ||
    value.result.results.length !== 1
  ) {
    throw invalidResponse(
      "GrowthBook result must be the undimensioned analysis",
    );
  }

  const phaseIndex = Number(value.result.phase);
  assertArmConfiguration(value, phaseIndex, request, credential);
  assertMetricWindow(value, request, credential);

  const row = value.result.results[0];
  if (row?.dimension !== "") {
    throw invalidResponse(
      "GrowthBook result contains an unexpected dimension slice",
    );
  }
  if (row.checks.srm < credential.srmThreshold) {
    throw invalidResponse("GrowthBook reports a sample-ratio mismatch");
  }

  const primary = metricByLanternKey(
    row.metrics,
    request.primaryMetricKey,
    credential,
  );
  const primaryArms = metricArms(
    primary,
    credential,
    value.result.settings.statsEngine,
  );
  const holdoutAnalysis = onlyAnalysis(
    primaryArms.holdout,
    value.result.settings.statsEngine,
  );
  const treatmentAnalysis = onlyAnalysis(
    primaryArms.treatment,
    value.result.settings.statsEngine,
  );
  if (holdoutAnalysis.mean === 0) {
    throw invalidResponse(
      "GrowthBook relative result cannot be normalized from a zero holdout mean",
    );
  }
  if (treatmentAnalysis.ciLow > treatmentAnalysis.ciHigh) {
    throw invalidResponse(
      "GrowthBook result has a reversed confidence interval",
    );
  }

  const intervalExcludesZero =
    treatmentAnalysis.ciLow > 0 || treatmentAnalysis.ciHigh < 0;
  const significant = significanceFromGrowthBook(
    treatmentAnalysis,
    credential.confidenceLevel,
    intervalExcludesZero,
  );
  const absoluteEffect = treatmentAnalysis.mean - holdoutAnalysis.mean;
  const guardrails = request.guardrailMetricKeys.map((metricKey) => {
    const metric = metricByLanternKey(row.metrics, metricKey, credential);
    const arms = metricArms(
      metric,
      credential,
      value.result.settings.statsEngine,
    );
    return {
      metricKey,
      treatmentValue: onlyAnalysis(
        arms.treatment,
        value.result.settings.statsEngine,
      ).mean,
      holdoutValue: onlyAnalysis(
        arms.holdout,
        value.result.settings.statsEngine,
      ).mean,
    };
  });

  const assignmentConfigurationSha256 = growthBookAssignmentConfigurationSha256(
    value.experiment,
    phaseIndex,
  );
  const aggregate = {
    providerSnapshotId: sha256(
      JSON.stringify({
        snapshotId: value.result.id,
        metricId: primary.metricId,
        phase: value.result.phase,
      }),
    ),
    observedAt: value.result.dateUpdated,
    status: "complete" as const,
    arms: {
      treatment: armMeasurement(primaryArms.treatment, treatmentAnalysis),
      holdout: armMeasurement(primaryArms.holdout, holdoutAnalysis),
    },
    result: {
      calculationId: sha256(
        JSON.stringify({
          snapshotId: value.result.id,
          metricId: primary.metricId,
          engine: value.result.settings.statsEngine,
        }),
      ),
      calculationVersion: credential.calculationVersion,
      computedAt: value.result.dateUpdated,
      significance: {
        method:
          value.result.settings.statsEngine === "bayesian"
            ? ("bayesian_credible_interval" as const)
            : credential.frequentistMethod,
        confidenceLevel: credential.confidenceLevel,
        significant,
        pValue:
          value.result.settings.statsEngine === "frequentist"
            ? (treatmentAnalysis.pValue ?? null)
            : null,
      },
      effect: {
        absoluteEffect,
        relativeEffectPercent: treatmentAnalysis.percentChange * 100,
        confidenceInterval: {
          lower: treatmentAnalysis.ciLow * holdoutAnalysis.mean,
          upper: treatmentAnalysis.ciHigh * holdoutAnalysis.mean,
        },
      },
      guardrails,
      stopRuleSatisfied: null,
    },
  };

  const parsed = LifecycleMeasurementProviderResultEnvelopeSchema.safeParse({
    experiment: value.experiment.id,
    configuration: {
      planKey: request.planKey,
      planRevision: request.planRevision,
      planRevisionSha256: request.planRevisionSha256,
      primaryMetricKey: request.primaryMetricKey,
      eligiblePopulationSha256: request.eligiblePopulationSha256,
      assignedUnit: request.assignedUnit,
      assignmentMethod: request.assignmentMethod,
      assignmentConfigurationSha256,
    },
    periodStart: value.result.dateStart,
    periodEnd: value.result.dateEnd,
    conversionWindowEnd: request.conversionWindowEnd,
    aggregate,
  });
  if (!parsed.success) {
    throw new LifecycleMeasurementResultsError(
      "GrowthBook result could not be normalized into Lantern measurement contract",
      "invalid_response",
      false,
      undefined,
      { cause: parsed.error },
    );
  }
  return parsed.data;
}

function assertArmConfiguration(
  value: GrowthBookResults,
  phaseIndex: number,
  request: LifecycleMeasurementResultsPortInput["request"],
  credential: GrowthBookMeasurementCredential,
): void {
  const phase = value.experiment.phases[phaseIndex];
  if (!phase) throw invalidResponse("GrowthBook result phase is missing");
  const configured = new Set([
    credential.holdoutVariationId,
    credential.treatmentVariationId,
  ]);
  if (
    value.experiment.variations.length !== 2 ||
    phase.trafficSplit.length !== 2 ||
    value.experiment.variations.some(
      (variation) => !configured.has(variation.variationId),
    ) ||
    phase.trafficSplit.some((split) => !configured.has(split.variationId))
  ) {
    throw invalidResponse(
      "GrowthBook adapter supports exactly the configured treatment and holdout arms",
    );
  }
  const totalWeight = phase.trafficSplit.reduce(
    (sum, split) => sum + split.weight,
    0,
  );
  if (Math.abs(totalWeight - 1) > Number.EPSILON * 8) {
    throw invalidResponse("GrowthBook phase allocation does not total one");
  }
  const holdoutWeight = phase.trafficSplit.find(
    (split) => split.variationId === credential.holdoutVariationId,
  )?.weight;
  const treatmentWeight = phase.trafficSplit.find(
    (split) => split.variationId === credential.treatmentVariationId,
  )?.weight;
  if (
    holdoutWeight === undefined ||
    treatmentWeight === undefined ||
    Math.abs(holdoutWeight * 100 - request.allocation.holdoutPercent) > 1e-9 ||
    Math.abs(treatmentWeight * 100 - request.allocation.treatmentPercent) > 1e-9
  ) {
    throw invalidResponse(
      "GrowthBook phase allocation differs from the committed plan",
    );
  }
}

function assertMetricWindow(
  value: GrowthBookResults,
  request: LifecycleMeasurementResultsPortInput["request"],
  credential: GrowthBookMeasurementCredential,
): void {
  const providerMetricId = credential.metricMappings[request.primaryMetricKey];
  if (!providerMetricId) {
    throw invalidResponse(
      "GrowthBook credential does not map the primary metric",
    );
  }
  const settings = [
    ...value.result.settings.goals,
    ...value.result.settings.secondaryMetrics,
    ...value.result.settings.guardrails,
  ].find((metric) => metric.metricId === providerMetricId);
  if (settings?.overrides.window !== "conversion") {
    throw invalidResponse(
      "GrowthBook primary metric must declare an explicit conversion window",
    );
  }
  const conversionHours =
    (Date.parse(request.conversionWindowEnd) -
      Date.parse(request.exposureWindowEnd)) /
    3_600_000;
  if (settings.overrides.windowHours !== conversionHours) {
    throw invalidResponse(
      "GrowthBook primary metric conversion window differs from the committed plan",
    );
  }
}

function metricByLanternKey(
  metrics: readonly GrowthBookMetricResult[],
  lanternKey: string,
  credential: GrowthBookMeasurementCredential,
): GrowthBookMetricResult {
  const providerMetricId = credential.metricMappings[lanternKey];
  if (!providerMetricId) {
    throw invalidResponse(
      `GrowthBook credential does not map metric ${lanternKey}`,
    );
  }
  const matches = metrics.filter(
    (metric) => metric.metricId === providerMetricId,
  );
  if (matches.length !== 1 || !matches[0]) {
    throw invalidResponse(
      `GrowthBook result does not contain metric ${lanternKey} exactly once`,
    );
  }
  return matches[0];
}

function metricArms(
  metric: GrowthBookMetricResult,
  credential: GrowthBookMeasurementCredential,
  engine: "bayesian" | "frequentist",
): {
  holdout: GrowthBookVariationResult;
  treatment: GrowthBookVariationResult;
} {
  if (metric.variations.length !== 2) {
    throw invalidResponse(
      "GrowthBook metric result must contain exactly two arms",
    );
  }
  const holdout = metric.variations.find(
    (variation) => variation.variationId === credential.holdoutVariationId,
  );
  const treatment = metric.variations.find(
    (variation) => variation.variationId === credential.treatmentVariationId,
  );
  if (!holdout || !treatment) {
    throw invalidResponse("GrowthBook metric result is missing configured arm");
  }
  onlyAnalysis(holdout, engine);
  onlyAnalysis(treatment, engine);
  return { holdout, treatment };
}

function onlyAnalysis(
  variation: GrowthBookVariationResult,
  engine: "bayesian" | "frequentist",
): GrowthBookAnalysis {
  const analyses = variation.analyses.filter(
    (analysis) => analysis.engine === engine,
  );
  if (analyses.length !== 1 || !analyses[0] || analyses[0].errorMessage) {
    throw invalidResponse(
      "GrowthBook arm must contain exactly one successful configured analysis",
    );
  }
  return analyses[0];
}

function significanceFromGrowthBook(
  analysis: GrowthBookAnalysis,
  confidenceLevel: number,
  intervalExcludesZero: boolean,
): boolean {
  if (analysis.engine === "bayesian") return intervalExcludesZero;
  if (analysis.pValue === undefined) {
    throw invalidResponse(
      "GrowthBook frequentist result does not report a p-value",
    );
  }
  const pValueSignificant = analysis.pValue <= 1 - confidenceLevel;
  if (pValueSignificant !== intervalExcludesZero) {
    throw invalidResponse(
      "GrowthBook frequentist p-value and confidence interval disagree",
    );
  }
  return pValueSignificant;
}

function armMeasurement(
  variation: GrowthBookVariationResult,
  analysis: GrowthBookAnalysis,
): {
  assigned: number;
  exposed: number;
  conversions: number;
  metricValue: number;
} {
  const conversions =
    Number.isInteger(analysis.numerator) &&
    analysis.numerator <= variation.users
      ? analysis.numerator
      : 0;
  return {
    // GrowthBook's public result exposes analyzed/exposed units, not a
    // separate pre-exposure assignment count. Keeping both equal avoids
    // inventing missing assignment telemetry while preserving cohort checks.
    assigned: variation.users,
    exposed: variation.users,
    conversions,
    metricValue: analysis.mean,
  };
}

async function readBoundedBody(
  response: Response,
  deadline: AbortSignal,
  cancellation: AbortSignal,
  timedOut: () => boolean,
): Promise<string> {
  const declared = response.headers.get("content-length");
  if (
    declared !== null &&
    Number.isFinite(Number(declared)) &&
    Number(declared) > GROWTHBOOK_RESULTS_MAX_BODY_BYTES
  ) {
    await response.body?.cancel().catch(() => undefined);
    throw invalidResponse("GrowthBook response exceeded the body limit");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const result = await readChunk(reader, deadline);
      if (result.done) break;
      bytes += result.value.byteLength;
      if (bytes > GROWTHBOOK_RESULTS_MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw invalidResponse("GrowthBook response exceeded the body limit");
      }
      chunks.push(result.value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof LifecycleMeasurementResultsError) throw error;
    throw new LifecycleMeasurementResultsError(
      cancellation.aborted
        ? "GrowthBook measurement read cancelled while reading response"
        : timedOut()
          ? "GrowthBook measurement response timed out"
          : "GrowthBook measurement response could not be read",
      cancellation.aborted || timedOut() ? "timeout" : "network",
      !cancellation.aborted,
      undefined,
      { cause: error },
    );
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString(
    "utf8",
  );
}

async function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<
  Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>
> {
  if (signal.aborted) throw abortReason(signal);
  return await new Promise((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    reader.read().then(
      (result) => {
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("The GrowthBook measurement read was aborted");
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (error) {
    throw new LifecycleMeasurementResultsError(
      "GrowthBook returned invalid JSON",
      "invalid_response",
      false,
      undefined,
      { cause: error },
    );
  }
}

function invalidResponse(message: string): LifecycleMeasurementResultsError {
  return new LifecycleMeasurementResultsError(
    message,
    "invalid_response",
    false,
  );
}

function ensureTrailingSlash(value: string): string {
  return value.endsWith("/") ? value : `${value}/`;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
