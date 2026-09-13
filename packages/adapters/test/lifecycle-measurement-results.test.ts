import { describe, expect, it, vi } from "vitest";
import type { LanternLogger } from "@lantern/observability";
import {
  HttpLifecycleMeasurementResultsClient,
  LIFECYCLE_MEASUREMENT_RESULTS_MAX_BODY_BYTES,
  LifecycleMeasurementResultsCredentialError,
  LifecycleMeasurementResultsError,
  parseLifecycleMeasurementResultsCredential,
  type LifecycleMeasurementResultsRequest,
} from "../src/lifecycle-measurement-results.js";

const credential = {
  baseUrl: "https://statsig.example.com",
  apiKey: "api-key-12345678",
};

const request: LifecycleMeasurementResultsRequest = {
  experiment: "experiment/onboarding-holdout",
  planKey: "onboarding-holdout",
  planRevision: 2,
  planRevisionSha256: "a".repeat(64),
  primaryMetricKey: "activation_rate",
  eligiblePopulationSha256: "d".repeat(64),
  assignedUnit: "account",
  assignmentMethod: "deterministic_hash",
  assignmentConfigurationSha256: "c3".repeat(32),
  exposureWindowStart: "2026-09-10T00:00:00.000Z",
  exposureWindowEnd: "2026-09-11T00:00:00.000Z",
  conversionWindowEnd: "2026-09-12T00:00:00.000Z",
};

function aggregate(overrides: Record<string, unknown> = {}): unknown {
  return {
    experiment: request.experiment,
    configuration: {
      planKey: request.planKey,
      planRevision: request.planRevision,
      planRevisionSha256: request.planRevisionSha256,
      primaryMetricKey: request.primaryMetricKey,
      eligiblePopulationSha256: request.eligiblePopulationSha256,
      assignedUnit: request.assignedUnit,
      assignmentMethod: request.assignmentMethod,
      assignmentConfigurationSha256: request.assignmentConfigurationSha256,
    },
    periodStart: request.exposureWindowStart,
    periodEnd: request.exposureWindowEnd,
    conversionWindowEnd: request.conversionWindowEnd,
    aggregate: {
      providerSnapshotId: "b".repeat(64),
      observedAt: "2026-09-12T06:00:00.000Z",
      status: "complete",
      arms: {
        treatment: {
          assigned: 5_000,
          exposed: 4_000,
          conversions: 400,
          metricValue: 0.1,
        },
        holdout: {
          assigned: 5_000,
          exposed: 3_900,
          conversions: 340,
          metricValue: 0.0872,
        },
      },
      result: {
        calculationId: "c".repeat(64),
        calculationVersion: "2.1.0",
        computedAt: "2026-09-12T05:00:00.000Z",
        significance: {
          method: "two_proportion_z_test",
          confidenceLevel: 0.95,
          significant: true,
          pValue: 0.01,
        },
        effect: {
          absoluteEffect: 0.0128,
          relativeEffectPercent: 14.7,
          confidenceInterval: { lower: 0.004, upper: 0.021 },
        },
        guardrails: [],
        stopRuleSatisfied: true,
      },
      ...overrides,
    },
  };
}

type RecordedCall = {
  url: string;
  method: string;
  headers: Record<string, string>;
};

function fakeFetch(
  responder: (call: RecordedCall) => Response | Promise<Response>,
): { fetch: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const implementation = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const call = {
      url: typeof input === "string" ? input : input.toString(),
      method: init?.method ?? "GET",
      headers: Object.fromEntries(
        Object.entries((init?.headers ?? {}) as Record<string, string>).map(
          ([key, value]) => [key.toLowerCase(), value],
        ),
      ),
    };
    calls.push(call);
    return responder(call);
  }) as typeof fetch;
  return { fetch: implementation, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function client(
  fetchImplementation: typeof fetch,
  timeoutMs = 1_000,
  logger?: LanternLogger,
) {
  return new HttpLifecycleMeasurementResultsClient(
    credential,
    timeoutMs,
    fetchImplementation,
    logger,
  );
}

describe("parseLifecycleMeasurementResultsCredential", () => {
  it("parses a credential and refuses anything else", () => {
    expect(
      parseLifecycleMeasurementResultsCredential(
        JSON.stringify({
          baseUrl: "https://s.example.com",
          apiKey: "k-12345678",
        }),
      ),
    ).toMatchObject({ baseUrl: "https://s.example.com" });
    expect(() =>
      parseLifecycleMeasurementResultsCredential("not-json"),
    ).toThrow(LifecycleMeasurementResultsCredentialError);
    expect(() =>
      parseLifecycleMeasurementResultsCredential(
        JSON.stringify({ baseUrl: "https://s.example.com" }),
      ),
    ).toThrow(LifecycleMeasurementResultsCredentialError);
  });
});

describe("HttpLifecycleMeasurementResultsClient", () => {
  it("reads the precommitted period, sending the plan's own bounds", async () => {
    const { fetch, calls } = fakeFetch(() => jsonResponse(aggregate()));
    const read = await client(fetch).read({
      request,
      signal: new AbortController().signal,
    });
    expect(calls[0]?.url).toContain("api/v1/measurement-aggregates");
    const url = new URL(calls[0]?.url ?? "");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      experiment: "experiment/onboarding-holdout",
      planKey: "onboarding-holdout",
      planRevision: "2",
      planRevisionSha256: "a".repeat(64),
      primaryMetricKey: "activation_rate",
      eligiblePopulationSha256: "d".repeat(64),
      assignedUnit: "account",
      assignmentMethod: "deterministic_hash",
      assignmentConfigurationSha256: request.assignmentConfigurationSha256,
      periodStart: request.exposureWindowStart,
      periodEnd: request.exposureWindowEnd,
      conversionWindowEnd: request.conversionWindowEnd,
    });
    // The request names the measurement, not only the period: the answer states
    // what it computed for, and a reader that did not ask for one would have
    // nothing to refuse it against.
    expect(Object.keys(Object.fromEntries(url.searchParams))).toHaveLength(12);
    expect(calls[0]?.headers.authorization).toBe("Bearer api-key-12345678");
    // One read answers with one value: the envelope, whose own aggregate is
    // the only aggregate a caller can evaluate.
    expect(read.payload.aggregate.providerSnapshotId).toBe("b".repeat(64));
    // The reader hands back the graded envelope, which is what is retained as
    // the export a readout cites: the period and experiment it answered for,
    // and the aggregate, with no unparsed provider string left over.
    expect(read.payload).toEqual(aggregate());
  });

  it("logs the read's own correlation without the experiment reference", async () => {
    const info = vi.fn();
    const { fetch } = fakeFetch(() => jsonResponse(aggregate()));
    await client(fetch, 1_000, { info } as unknown as LanternLogger).read({
      request,
      signal: new AbortController().signal,
    });
    const [line] = info.mock.calls[0] as [Record<string, unknown>];
    // The reference is sent to the provider, and the export a caller retains
    // holds a digest of it rather than the value; the log store is not another
    // place it is duplicated into, in the clear or as a digest that names it.
    expect(Object.values(line)).not.toContain(request.experiment);
    expect(Object.keys(line)).not.toContain("experiment");
    expect(line.planKey).toBe(request.planKey);
    expect(line.planRevision).toBe(request.planRevision);
    expect(line.providerSnapshotId).toBe("b".repeat(64));
  });

  it("refuses a response that answers for another period", async () => {
    const { fetch } = fakeFetch(() =>
      jsonResponse({
        ...(aggregate() as Record<string, unknown>),
        periodStart: "2026-09-09T00:00:00.000Z",
      }),
    );
    await expect(
      client(fetch).read({ request, signal: new AbortController().signal }),
    ).rejects.toThrow(/periodStart/);
  });

  it("refuses an answer computed for another metric rather than relabeling it", async () => {
    // The counts cannot be recomputed here, so an answer computed for another
    // metric is indistinguishable from the plan's measurement once the metric's
    // name has been written over it. The name the answer states is the only
    // thing that tells them apart, and the field is named back so a reader's
    // mistake and a provider's are told apart.
    const { fetch } = fakeFetch(() =>
      jsonResponse({
        ...(aggregate() as Record<string, unknown>),
        configuration: {
          ...(aggregate() as { configuration: Record<string, unknown> })
            .configuration,
          primaryMetricKey: "purchase_rate",
        },
      }),
    );
    await expect(
      client(fetch).read({ request, signal: new AbortController().signal }),
    ).rejects.toThrow(/primaryMetricKey/);
  });

  it("refuses an answer computed over another population", async () => {
    const { fetch } = fakeFetch(() =>
      jsonResponse({
        ...(aggregate() as Record<string, unknown>),
        configuration: {
          ...(aggregate() as { configuration: Record<string, unknown> })
            .configuration,
          eligiblePopulationSha256: "f".repeat(64),
        },
      }),
    );
    await expect(
      client(fetch).read({ request, signal: new AbortController().signal }),
    ).rejects.toThrow(/eligiblePopulationSha256/);
  });

  it("refuses an answer computed for another assignment", async () => {
    const { fetch } = fakeFetch(() =>
      jsonResponse({
        ...(aggregate() as Record<string, unknown>),
        configuration: {
          ...(aggregate() as { configuration: Record<string, unknown> })
            .configuration,
          assignmentMethod: "randomized_unit",
        },
      }),
    );
    await expect(
      client(fetch).read({ request, signal: new AbortController().signal }),
    ).rejects.toThrow(/assignmentMethod/);
  });

  it("refuses an answer whose arms were drawn from another assignment", async () => {
    // The method says how units are assigned; this says which assignment was
    // made. A provider could report the same population, unit, method, and
    // allocation while aggregating an assignment another seed put together, so
    // the identity the plan precommitted is what the arms are checked against.
    const { fetch } = fakeFetch(() =>
      jsonResponse({
        ...(aggregate() as Record<string, unknown>),
        configuration: {
          ...(aggregate() as { configuration: Record<string, unknown> })
            .configuration,
          assignmentConfigurationSha256: "9f".repeat(32),
        },
      }),
    );
    await expect(
      client(fetch).read({ request, signal: new AbortController().signal }),
    ).rejects.toThrow(/assignmentConfigurationSha256/);
  });

  it("refuses an answer that names another plan revision", async () => {
    const { fetch } = fakeFetch(() =>
      jsonResponse({
        ...(aggregate() as Record<string, unknown>),
        configuration: {
          ...(aggregate() as { configuration: Record<string, unknown> })
            .configuration,
          planRevisionSha256: "e".repeat(64),
        },
      }),
    );
    await expect(
      client(fetch).read({ request, signal: new AbortController().signal }),
    ).rejects.toThrow(/planRevisionSha256/);
  });

  it("refuses an answer whose configuration is missing rather than assuming the plan's", async () => {
    const withoutConfiguration: Record<string, unknown> = {
      ...(aggregate() as Record<string, unknown>),
    };
    delete withoutConfiguration.configuration;
    const { fetch } = fakeFetch(() => jsonResponse(withoutConfiguration));
    await expect(
      client(fetch).read({ request, signal: new AbortController().signal }),
    ).rejects.toThrow(LifecycleMeasurementResultsError);
  });

  it("refuses a response that is not a normalized aggregate", async () => {
    const { fetch } = fakeFetch(() =>
      jsonResponse({
        ...(aggregate() as Record<string, unknown>),
        aggregate: { providerSnapshotId: "b".repeat(64) },
      }),
    );
    await expect(
      client(fetch).read({ request, signal: new AbortController().signal }),
    ).rejects.toThrow(LifecycleMeasurementResultsError);
  });

  it("refuses a malformed body rather than guessing", async () => {
    const { fetch } = fakeFetch(() => jsonResponse("{not json", 200));
    await expect(
      client(fetch).read({ request, signal: new AbortController().signal }),
    ).rejects.toThrow(/malformed JSON/);
  });

  it("refuses a payload larger than one readout may retain", async () => {
    const { fetch } = fakeFetch(() =>
      jsonResponse(
        "x".repeat(LIFECYCLE_MEASUREMENT_RESULTS_MAX_BODY_BYTES + 1),
      ),
    );
    await expect(
      client(fetch).read({ request, signal: new AbortController().signal }),
    ).rejects.toThrow(/larger than one readout may retain/);
  });

  it("classifies a refusal by whether a retry can help", async () => {
    const cases: readonly [number, string, boolean][] = [
      [401, "unauthorized", false],
      [404, "not_found", false],
      [408, "server_error", true],
      [425, "server_error", true],
      [429, "rate_limited", true],
      [503, "server_error", true],
      [400, "invalid_request", false],
    ];
    for (const [status, kind, retryable] of cases) {
      const { fetch } = fakeFetch(() => jsonResponse({ error: "no" }, status));
      const failure = await client(fetch)
        .read({ request, signal: new AbortController().signal })
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(LifecycleMeasurementResultsError);
      expect(failure).toMatchObject({ kind, retryable, status });
    }
  });

  it("holds the deadline over a body that arrives after the headers", async () => {
    // The headers arrive at once and the body never does. A read that stopped
    // watching the deadline once the response was in would wait here forever.
    const { fetch } = fakeFetch(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull: async () => {
              await new Promise((resolve) => setTimeout(resolve, 60));
            },
          }),
          { status: 200 },
        ),
    );
    const failure = await client(fetch, 10)
      .read({ request, signal: new AbortController().signal })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ kind: "timeout", retryable: true });
  });

  it("stops reading a chunked body at the cap instead of buffering it", async () => {
    const chunk = new Uint8Array(4_096).fill(0x78);
    // Far more than the cap, and far more than any buffering read would stop
    // at: the stream is cancelled at the fourth chunk rather than drained.
    const totalChunks = 64;
    let cancelCount = 0;
    let pulls = 0;
    const { fetch } = fakeFetch(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              if (pulls === totalChunks) {
                controller.close();
                return;
              }
              pulls += 1;
              controller.enqueue(chunk);
            },
            cancel() {
              cancelCount += 1;
            },
          }),
          { status: 200 },
        ),
    );
    const failure = await client(fetch)
      .read({ request, signal: new AbortController().signal })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LifecycleMeasurementResultsError);
    expect(failure).toMatchObject({
      kind: "invalid_response",
      retryable: false,
    });
    // The cap is crossed by the fourth chunk; the stream is cancelled rather
    // than drained, so an unbounded body cannot be read into memory.
    expect(cancelCount).toBe(1);
    expect(pulls).toBeLessThanOrEqual(6);
  });

  it("times the read out and leaves a cancelled read unretryable", async () => {
    const hanging = (async (
      _input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> =>
      await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      })) as typeof fetch;
    const failure = await client(hanging, 10)
      .read({ request, signal: new AbortController().signal })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ kind: "timeout", retryable: true });

    const aborted = await client(hanging, 1_000)
      .read({ request, signal: AbortSignal.abort() })
      .catch((error: unknown) => error);
    expect(aborted).toMatchObject({ kind: "timeout", retryable: false });
  });

  it("reports a transport failure as retryable", async () => {
    const failing = (async (): Promise<Response> => {
      throw new Error("socket closed");
    }) as typeof fetch;
    const failure = await client(failing)
      .read({ request, signal: new AbortController().signal })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ kind: "network", retryable: true });
  });
});
