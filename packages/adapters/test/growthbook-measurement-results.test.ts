import { describe, expect, it } from "vitest";

import {
  GROWTHBOOK_RESULTS_MAX_BODY_BYTES,
  GrowthBookLifecycleMeasurementResultsClient,
  growthBookAssignmentConfigurationSha256,
  parseGrowthBookMeasurementCredential,
} from "../src/growthbook-measurement-results.js";
import { createLifecycleMeasurementResultsClient } from "../src/lifecycle-measurement-client.js";
import {
  HttpLifecycleMeasurementResultsClient,
  LifecycleMeasurementResultsCredentialError,
  LifecycleMeasurementResultsError,
  type LifecycleMeasurementResultsRequest,
} from "../src/lifecycle-measurement-results.js";

const request: LifecycleMeasurementResultsRequest = {
  experiment: "exp_checkout",
  planKey: "checkout-conversion",
  planRevision: 3,
  planRevisionSha256: "a".repeat(64),
  primaryMetricKey: "purchase_rate",
  guardrailMetricKeys: ["refund_rate"],
  confidenceLevel: 0.95,
  eligiblePopulationSha256: "b".repeat(64),
  assignedUnit: "account",
  assignmentMethod: "deterministic_hash",
  allocation: { treatmentPercent: 50, holdoutPercent: 50 },
  exposureWindowStart: "2026-09-10T00:00:00.000Z",
  exposureWindowEnd: "2026-09-11T00:00:00.000Z",
  conversionWindowEnd: "2026-09-12T00:00:00.000Z",
};

const rawCredential = JSON.stringify({
  baseUrl: "https://api.growthbook.io",
  apiKey: "growthbook-secret",
  holdoutVariationId: "var_control",
  treatmentVariationId: "var_treatment",
  metricMappings: {
    purchase_rate: "met_purchase",
    refund_rate: "met_refund",
  },
  calculationVersion: "5.0.1",
  confidenceLevel: 0.95,
  srmThreshold: 0.001,
  frequentistMethod: "two_proportion_z_test",
});

function analysis(overrides: Record<string, unknown> = {}) {
  return {
    engine: "frequentist",
    numerator: 400,
    denominator: 4_000,
    mean: 0.1,
    stddev: 0.3,
    percentChange: 0,
    effectStandardError: 0.01,
    ciLow: -0.1,
    ciHigh: 0.1,
    pValue: 1,
    risk: 0.5,
    chanceToBeatControl: 0.5,
    ...overrides,
  };
}

function metric(
  metricId: string,
  holdout: Record<string, unknown>,
  treatment: Record<string, unknown>,
) {
  return {
    metricId,
    metricName: metricId,
    variations: [
      {
        variationId: "var_control",
        variationName: "Control",
        users: 4_000,
        analyses: [analysis(holdout)],
      },
      {
        variationId: "var_treatment",
        variationName: "Treatment",
        users: 4_100,
        analyses: [analysis(treatment)],
      },
    ],
  };
}

function response(overrides: Record<string, unknown> = {}) {
  return {
    experiment: {
      id: "exp_checkout",
      trackingKey: "checkout-v2",
      hashAttribute: "account_id",
      fallbackAttribute: "",
      hashVersion: 2 as const,
      disableStickyBucketing: false,
      bucketVersion: 1,
      minBucketVersion: 0,
      variations: [
        { variationId: "var_control", key: "0", name: "Control" },
        { variationId: "var_treatment", key: "1", name: "Treatment" },
      ],
      phases: [
        {
          seed: "checkout-v2:phase-0",
          coverage: 1,
          trafficSplit: [
            { variationId: "var_control", weight: 0.5 },
            { variationId: "var_treatment", weight: 0.5 },
          ],
          targetingCondition: '{"country":"US"}',
        },
      ],
    },
    result: {
      id: "snapshot_123",
      dateUpdated: "2026-09-12T06:00:00.000Z",
      experimentId: "exp_checkout",
      phase: "0",
      dateStart: request.exposureWindowStart,
      dateEnd: request.exposureWindowEnd,
      dimension: { type: "none" },
      settings: {
        experimentId: "checkout-v2",
        statsEngine: "frequentist",
        goals: [
          {
            metricId: "met_purchase",
            overrides: { window: "conversion", windowHours: 24 },
          },
        ],
        secondaryMetrics: [],
        guardrails: [
          {
            metricId: "met_refund",
            overrides: { window: "conversion", windowHours: 24 },
          },
        ],
      },
      queryIds: ["query_123"],
      results: [
        {
          dimension: "",
          totalUsers: 8_100,
          checks: { srm: 0.62 },
          metrics: [
            metric(
              "met_purchase",
              {},
              {
                numerator: 492,
                denominator: 4_100,
                mean: 0.12,
                percentChange: 0.2,
                ciLow: 0.05,
                ciHigh: 0.35,
                pValue: 0.01,
                chanceToBeatControl: 0.99,
              },
            ),
            metric("met_refund", { mean: 0.04 }, { mean: 0.04 }),
          ],
        },
      ],
    },
    ...overrides,
  };
}

function fakeFetch(payload: unknown, status = 200) {
  const calls: Array<{ url: string; authorization: string | null }> = [];
  const implementation = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: input.toString(),
      authorization: headers.get("authorization"),
    });
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { implementation, calls };
}

describe("GrowthBook lifecycle measurement results", () => {
  it("is selected only for GrowthBook connections", () => {
    expect(
      createLifecycleMeasurementResultsClient({
        provider: "growthbook",
        credentialRaw: rawCredential,
        timeoutMs: 1_000,
      }),
    ).toBeInstanceOf(GrowthBookLifecycleMeasurementResultsClient);
    expect(
      createLifecycleMeasurementResultsClient({
        provider: "statsig",
        credentialRaw: JSON.stringify({
          baseUrl: "https://statsig.example.com",
          apiKey: "statsig-secret",
        }),
        timeoutMs: 1_000,
      }),
    ).toBeInstanceOf(HttpLifecycleMeasurementResultsClient);
  });

  it("canonicalizes provider assignment configuration before hashing", () => {
    const first = response().experiment;
    const second = response().experiment;
    Object.assign(first.phases[0]!, { namespace: { z: 1, a: 2 } });
    Object.assign(second.phases[0]!, { namespace: { a: 2, z: 1 } });

    expect(growthBookAssignmentConfigurationSha256(first, 0)).toBe(
      growthBookAssignmentConfigurationSha256(second, 0),
    );
  });

  it("reads and normalizes a pinned two-arm frequentist result", async () => {
    const credential = parseGrowthBookMeasurementCredential(rawCredential);
    const upstream = response();
    const { implementation, calls } = fakeFetch(upstream);
    const client = new GrowthBookLifecycleMeasurementResultsClient(
      credential,
      1_000,
      implementation,
    );

    const read = await client.read({
      request,
      signal: new AbortController().signal,
    });

    expect(calls).toEqual([
      {
        url: "https://api.growthbook.io/api/v1/experiments/exp_checkout/results",
        authorization: "Bearer growthbook-secret",
      },
    ]);
    expect(read.payload).toMatchObject({
      experiment: "exp_checkout",
      periodStart: request.exposureWindowStart,
      periodEnd: request.exposureWindowEnd,
      conversionWindowEnd: request.conversionWindowEnd,
      aggregate: {
        status: "complete",
        arms: {
          holdout: {
            assigned: 4_000,
            exposed: 4_000,
            conversions: 400,
            metricValue: 0.1,
          },
          treatment: {
            assigned: 4_100,
            exposed: 4_100,
            conversions: 492,
            metricValue: 0.12,
          },
        },
        result: {
          calculationVersion: "5.0.1",
          significance: {
            method: "two_proportion_z_test",
            confidenceLevel: 0.95,
            significant: true,
            pValue: 0.01,
          },
          effect: {
            absoluteEffect: expect.any(Number),
            relativeEffectPercent: 20,
            confidenceInterval: {
              lower: expect.any(Number),
              upper: expect.any(Number),
            },
          },
          guardrails: [
            {
              metricKey: "refund_rate",
              holdoutValue: 0.04,
              treatmentValue: 0.04,
            },
          ],
          stopRuleSatisfied: null,
        },
      },
    });
    expect(read.payload.configuration.assignmentConfigurationSha256).toBe(
      growthBookAssignmentConfigurationSha256(upstream.experiment, 0),
    );
    expect(read.payload.aggregate.result?.effect.absoluteEffect).toBeCloseTo(
      0.02,
    );
    expect(
      read.payload.aggregate.result?.effect.confidenceInterval.lower,
    ).toBeCloseTo(0.005);
    expect(
      read.payload.aggregate.result?.effect.confidenceInterval.upper,
    ).toBeCloseTo(0.035);
  });

  it("fails closed on a mismatched period before normalization", async () => {
    const upstream = response();
    upstream.result.dateEnd = "2026-09-11T01:00:00.000Z";
    const { implementation } = fakeFetch(upstream);
    const client = new GrowthBookLifecycleMeasurementResultsClient(
      parseGrowthBookMeasurementCredential(rawCredential),
      1_000,
      implementation,
    );

    const failure = await client
      .read({ request, signal: new AbortController().signal })
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({
      name: "LifecycleMeasurementResultsError",
      kind: "invalid_response",
      retryable: false,
    });
  });

  it("refuses a GrowthBook confidence level not committed by the plan", async () => {
    const credential = parseGrowthBookMeasurementCredential(
      JSON.stringify({ ...JSON.parse(rawCredential), confidenceLevel: 0.9 }),
    );
    const { implementation } = fakeFetch(response());
    const client = new GrowthBookLifecycleMeasurementResultsClient(
      credential,
      1_000,
      implementation,
    );

    await expect(
      client.read({ request, signal: new AbortController().signal }),
    ).rejects.toMatchObject({ kind: "invalid_response", retryable: false });
  });

  it("preserves GrowthBook Bayesian credible-interval significance", async () => {
    const upstream = response();
    upstream.result.settings.statsEngine = "bayesian";
    for (const resultMetric of upstream.result.results[0]!.metrics) {
      for (const variation of resultMetric.variations) {
        variation.analyses[0]!.engine = "bayesian";
      }
    }
    const { implementation } = fakeFetch(upstream);
    const client = new GrowthBookLifecycleMeasurementResultsClient(
      parseGrowthBookMeasurementCredential(rawCredential),
      1_000,
      implementation,
    );

    const read = await client.read({
      request,
      signal: new AbortController().signal,
    });

    expect(read.payload.aggregate.result?.significance).toEqual({
      method: "bayesian_credible_interval",
      confidenceLevel: 0.95,
      significant: true,
      pValue: null,
    });
  });

  it("rejects sample-ratio mismatch and contradictory frequentist statistics", async () => {
    const withSrm = response();
    withSrm.result.results[0]!.checks.srm = 0.0001;
    const srmFetch = fakeFetch(withSrm);
    const srmClient = new GrowthBookLifecycleMeasurementResultsClient(
      parseGrowthBookMeasurementCredential(rawCredential),
      1_000,
      srmFetch.implementation,
    );
    await expect(
      srmClient.read({ request, signal: new AbortController().signal }),
    ).rejects.toMatchObject({ kind: "invalid_response" });

    const contradictory = response();
    const treatment =
      contradictory.result.results[0]!.metrics[0]!.variations[1]!;
    treatment.analyses[0]!.pValue = 0.5;
    const contradictionFetch = fakeFetch(contradictory);
    const contradictionClient = new GrowthBookLifecycleMeasurementResultsClient(
      parseGrowthBookMeasurementCredential(rawCredential),
      1_000,
      contradictionFetch.implementation,
    );
    await expect(
      contradictionClient.read({
        request,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("refuses provider allocation drift", async () => {
    const upstream = response();
    upstream.experiment.phases[0]!.trafficSplit = [
      { variationId: "var_control", weight: 0.1 },
      { variationId: "var_treatment", weight: 0.9 },
    ];
    const { implementation } = fakeFetch(upstream);
    const client = new GrowthBookLifecycleMeasurementResultsClient(
      parseGrowthBookMeasurementCredential(rawCredential),
      1_000,
      implementation,
    );

    await expect(
      client.read({ request, signal: new AbortController().signal }),
    ).rejects.toMatchObject({ kind: "invalid_response", retryable: false });
  });

  it("rejects malformed credentials and oversized responses", async () => {
    expect(() =>
      parseGrowthBookMeasurementCredential(
        JSON.stringify({
          ...JSON.parse(rawCredential),
          baseUrl: "http://growthbook.internal",
        }),
      ),
    ).toThrow(LifecycleMeasurementResultsCredentialError);

    const body = "x".repeat(GROWTHBOOK_RESULTS_MAX_BODY_BYTES + 1);
    const implementation = (async () =>
      new Response(body, {
        status: 200,
        headers: { "content-length": String(Buffer.byteLength(body)) },
      })) as typeof fetch;
    const client = new GrowthBookLifecycleMeasurementResultsClient(
      parseGrowthBookMeasurementCredential(rawCredential),
      1_000,
      implementation,
    );
    const failure = await client
      .read({ request, signal: new AbortController().signal })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LifecycleMeasurementResultsError);
    expect(failure).toMatchObject({
      kind: "invalid_response",
      retryable: false,
    });
  });
});
