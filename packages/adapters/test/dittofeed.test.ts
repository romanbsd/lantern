import { IntegrationConnectionIdSchema } from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";
import { describe, expect, it } from "vitest";
import {
  DittofeedCredentialError,
  DittofeedLifecycleDeliveryClient,
  parseDittofeedCredential,
} from "../src/dittofeed.js";
import type { LifecycleDeliveryActionRequest } from "@lantern/contracts";

const connectionId = IntegrationConnectionIdSchema.parse(
  "d1111111-1111-4111-8111-111111111111",
);
const credential = {
  baseUrl: "https://dittofeed.example.com",
  apiKey: "api-key-12345678",
};

function journey(
  overrides: Partial<LifecycleDeliveryActionRequest["journey"]> = {},
) {
  return {
    journeyKey: "onboarding-day-1",
    revision: 1,
    purpose: "onboarding" as const,
    channel: "email" as const,
    audience: {
      segmentKey: "eligible-users",
      segmentRevision: 1,
      criteriaSha256: "b".repeat(64),
    },
    consentPolicy: {
      purposeKey: "product-growth",
      legalBasis: "explicit_consent" as const,
      policyVersion: "1",
      policySha256: "c".repeat(64),
    },
    localePolicy: { primaryLocale: "en-US", allowedLocales: ["en-US"] },
    frequencyCap: { max: 3, windowHours: 168 },
    suppressionClasses: [
      "unsubscribed" as const,
      "complaint" as const,
      "hard_bounce" as const,
    ],
    measurement: {
      metricKey: "activation_rate",
      attributionWindowHours: 72,
      guardrailKeys: [],
      evidenceCutoffAt: "2030-09-10T00:00:00.000Z",
    },
    connectionId,
    ...overrides,
  };
}

function actionRequest(
  command: LifecycleDeliveryActionRequest["command"] = {
    kind: "create_journey",
  },
  journeyOverrides: Partial<LifecycleDeliveryActionRequest["journey"]> = {},
): LifecycleDeliveryActionRequest {
  return {
    kind: command.kind,
    connectionId,
    journey: journey(journeyOverrides),
    selectionPolicySha256: "a".repeat(64),
    audienceEvidenceId: "e1111111-1111-4111-8111-111111111111",
    audienceEvidenceSha256: "b".repeat(64),
    audienceProviderSnapshotId: "snapshot-1",
    audienceSelected: 60,
    command,
  };
}

type RecordedCall = {
  url: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
};

function journeyLookup() {
  return {
    id: "journey-internal",
    externalId: `${connectionId}:onboarding-day-1`,
    revision: 1,
    selectionPolicySha256: "a".repeat(64),
  };
}

function fakeFetch(
  responder: (call: RecordedCall) => Response | Promise<Response>,
): { fetch: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const implementation = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(
        ([key, value]) => [key.toLowerCase(), value],
      ),
    );
    const call = { url, method, body, headers };
    calls.push(call);
    return responder(call);
  }) as typeof fetch;
  return { fetch: implementation, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("parseDittofeedCredential", () => {
  it("parses a valid credential and rejects malformed input", () => {
    expect(
      parseDittofeedCredential(
        JSON.stringify({
          baseUrl: "https://d.example.com",
          apiKey: "key-12345678",
        }),
      ),
    ).toMatchObject({ baseUrl: "https://d.example.com" });
    expect(() => parseDittofeedCredential("not-json")).toThrow(
      DittofeedCredentialError,
    );
    expect(() =>
      parseDittofeedCredential(JSON.stringify({ baseUrl: "https://d" })),
    ).toThrow(DittofeedCredentialError);
  });
});

describe("DittofeedLifecycleDeliveryClient", () => {
  it("reconciles a create that already landed instead of posting twice", async () => {
    const { fetch, calls } = fakeFetch(() =>
      jsonResponse({
        id: "journey-existing",
        externalId: `${connectionId}:onboarding-day-1`,
        revision: 1,
        selectionPolicySha256: "a".repeat(64),
      }),
    );
    const client = new DittofeedLifecycleDeliveryClient(1_000, fetch);
    const outcome = await client.createJourney({
      request: actionRequest(),
      credential,
      idempotencyKey: "idem-1",
      signal: new AbortController().signal,
    });
    expect(outcome.providerJourneyId).toBe("journey-existing");
    expect(calls.map((call) => call.method)).toEqual(["GET"]);
  });

  it("fails closed when an existing external id holds a different revision", async () => {
    const { fetch } = fakeFetch(() =>
      jsonResponse({
        id: "journey-existing",
        externalId: `${connectionId}:onboarding-day-1`,
        revision: 99,
        selectionPolicySha256: "a".repeat(64),
      }),
    );
    const client = new DittofeedLifecycleDeliveryClient(1_000, fetch);
    await expect(
      client.createJourney({
        request: actionRequest(),
        credential,
        idempotencyKey: "idem-1",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ kind: "conflict", retryable: false });
  });

  it("creates a journey and sends the external idempotency identity", async () => {
    const { fetch, calls } = fakeFetch((call) =>
      call.method === "GET"
        ? jsonResponse({ error: "not found" }, 404)
        : jsonResponse({ id: "journey-new" }, 201),
    );
    const client = new DittofeedLifecycleDeliveryClient(1_000, fetch);
    const outcome = await client.createJourney({
      request: actionRequest(),
      credential,
      idempotencyKey: "idem-1",
      signal: new AbortController().signal,
    });
    expect(outcome.providerJourneyId).toBe("journey-new");
    const post = calls.find((call) => call.method === "POST");
    expect(post?.body).toMatchObject({
      externalId: `${connectionId}:onboarding-day-1`,
      selectionPolicySha256: "a".repeat(64),
    });
  });

  it("treats an unparseable write response as an ambiguous outcome", async () => {
    const { fetch } = fakeFetch((call) =>
      call.method === "GET"
        ? jsonResponse({ error: "not found" }, 404)
        : jsonResponse({}, 201),
    );
    await expect(
      new DittofeedLifecycleDeliveryClient(1_000, fetch).createJourney({
        request: actionRequest(),
        credential,
        idempotencyKey: "idem-1",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      kind: "invalid_response",
      retryable: false,
      outcomeUnknown: true,
    });
  });

  it("rejects an oversized provider response before buffering it", async () => {
    const huge = `{"id":"${"x".repeat(300_000)}"}`;
    const { fetch } = fakeFetch((call) =>
      call.method === "GET"
        ? jsonResponse({ error: "not found" }, 404)
        : new Response(huge, { status: 201 }),
    );
    await expect(
      new DittofeedLifecycleDeliveryClient(1_000, fetch).createJourney({
        request: actionRequest(),
        credential,
        idempotencyKey: "idem-1",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      kind: "invalid_response",
      outcomeUnknown: true,
    });
  });

  it("retries a rate limit but reconciles an ambiguous write failure", async () => {
    const rateLimited = fakeFetch((call) =>
      call.url.includes("/by-external-id/")
        ? jsonResponse(journeyLookup())
        : jsonResponse({ error: "busy" }, 429),
    );
    await expect(
      new DittofeedLifecycleDeliveryClient(
        1_000,
        rateLimited.fetch,
      ).updateJourney({
        request: actionRequest(
          {
            kind: "update_journey",
          },
          { revision: 2 },
        ),
        credential,
        idempotencyKey: "idem-1",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ retryable: true, outcomeUnknown: false });

    const ambiguous = fakeFetch((call) =>
      call.url.includes("/by-external-id/")
        ? jsonResponse(journeyLookup())
        : jsonResponse({ error: "boom" }, 500),
    );
    await expect(
      new DittofeedLifecycleDeliveryClient(
        1_000,
        ambiguous.fetch,
      ).updateJourney({
        request: actionRequest(
          {
            kind: "update_journey",
          },
          { revision: 2 },
        ),
        credential,
        idempotencyKey: "idem-1",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      kind: "server_error",
      retryable: false,
      outcomeUnknown: true,
    });
  });

  it("classifies read and write timeouts by their side-effect risk", async () => {
    const hangingFetch = (async (
      _input: string | URL | Request,
      init?: RequestInit,
    ) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      })) as typeof fetch;
    // A read that times out is safe to retry.
    await expect(
      new DittofeedLifecycleDeliveryClient(10, hangingFetch).createJourney({
        request: actionRequest(),
        credential,
        idempotencyKey: "idem-1",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      kind: "timeout",
      retryable: true,
      outcomeUnknown: false,
    });

    // A write that times out after dispatch is ambiguous.
    const writeTimeout = fakeFetch((call) =>
      call.url.includes("/by-external-id/")
        ? jsonResponse(journeyLookup())
        : new Promise<Response>((_resolve, reject) => {
            setTimeout(
              () => reject(new DOMException("Aborted", "AbortError")),
              5,
            );
          }),
    );
    await expect(
      new DittofeedLifecycleDeliveryClient(
        10,
        writeTimeout.fetch,
      ).updateJourney({
        request: actionRequest({ kind: "update_journey" }, { revision: 2 }),
        credential,
        idempotencyKey: "idem-1",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      kind: "timeout",
      retryable: false,
      outcomeUnknown: true,
    });
  });

  it("maps observed aggregates and never reports no-data as zero", async () => {
    const observed = fakeFetch((call) =>
      call.url.includes("/by-external-id/")
        ? jsonResponse(journeyLookup())
        : jsonResponse({
            status: "observed",
            snapshotId: "snapshot-1",
            observedAt: "2026-09-11T00:00:00.000Z",
            counts: {
              accepted: 5,
              delivered: 4,
              failed: 1,
              unsubscribed: 0,
              suppressed: 1,
              paused: 0,
            },
          }),
    );
    const client = new DittofeedLifecycleDeliveryClient(1_000, observed.fetch);
    const observation = await client.fetchObservation({
      connectionId,
      journeyKey: "onboarding-day-1",
      scheduleReference: null,
      credential,
      signal: new AbortController().signal,
    });
    expect(observation.status).toBe("observed");
    expect(observation.counts.delivered).toBe(4);
    expect(observation.providerSnapshotId).toMatch(/^[a-f0-9]{64}$/);

    const none = fakeFetch((call) =>
      call.url.includes("/by-external-id/")
        ? jsonResponse(journeyLookup())
        : jsonResponse({ status: "no_data" }),
    );
    const clientNone = new DittofeedLifecycleDeliveryClient(1_000, none.fetch);
    const noData = await clientNone.fetchObservation({
      connectionId,
      journeyKey: "onboarding-day-1",
      scheduleReference: null,
      credential,
      signal: new AbortController().signal,
    });
    expect(noData.status).toBe("no_data");
    expect(noData.counts.accepted).toBe(0);
  });

  it("does not log the opaque test recipient reference", async () => {
    const { fetch, calls } = fakeFetch((call) => {
      if (call.url.includes("/by-external-id/")) {
        return jsonResponse(journeyLookup());
      }
      if (call.url.endsWith("/observations")) {
        return jsonResponse({ status: "no_data" });
      }
      return jsonResponse({ id: "journey-internal" }, 200);
    });
    const logs: unknown[] = [];
    const logger = {
      info: (context: unknown) => logs.push(context),
      error: (context: unknown) => logs.push(context),
      child: () => logger,
    } as unknown as LanternLogger;
    const client = new DittofeedLifecycleDeliveryClient(1_000, fetch, logger);
    await client.sendTest({
      request: actionRequest({
        kind: "test_send",
        templateKey: "welcome",
        testRecipientRef: "a1111111-1111-4111-8111-111111111111",
      }),
      credential,
      idempotencyKey: "idem-1",
      signal: new AbortController().signal,
    });
    expect(calls.some((call) => call.method === "POST")).toBe(true);
    expect(JSON.stringify(logs)).not.toContain(
      "a1111111-1111-4111-8111-111111111111",
    );
  });

  it("reports a 4xx invalid request as permanent", async () => {
    const { fetch } = fakeFetch((call) =>
      call.url.includes("/by-external-id/")
        ? jsonResponse(journeyLookup())
        : jsonResponse({ error: "bad" }, 422),
    );
    const client = new DittofeedLifecycleDeliveryClient(1_000, fetch);
    await expect(
      client.scheduleCohort({
        request: actionRequest({
          kind: "schedule_cohort",
          cohortKey: "snapshot-1",
          cohortSize: 5,
          scheduledAt: "2026-09-12T00:00:00.000Z",
        }),
        credential,
        idempotencyKey: "idem-1",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ kind: "invalid_request", retryable: false });
  });

  it("keeps the schedule reference and logs when the immediate read fails", async () => {
    const { fetch, calls } = fakeFetch((call) => {
      if (call.url.includes("/by-external-id/")) {
        return jsonResponse(journeyLookup());
      }
      if (call.method === "POST") {
        return jsonResponse({ id: "schedule-9" }, 201);
      }
      return jsonResponse({ error: "down" }, 500);
    });
    const warnings: Array<Record<string, unknown>> = [];
    const logger = {
      warn: (context: Record<string, unknown>) => warnings.push(context),
    } as unknown as LanternLogger;
    const outcome = await new DittofeedLifecycleDeliveryClient(
      1_000,
      fetch,
      logger,
    ).scheduleCohort({
      request: actionRequest({
        kind: "schedule_cohort",
        cohortKey: "snapshot-1",
        cohortSize: 5,
        scheduledAt: "2026-09-12T00:00:00.000Z",
      }),
      credential,
      idempotencyKey: "idem-1",
      signal: new AbortController().signal,
    });
    expect(outcome.scheduleReference).toBe("schedule-9");
    expect(outcome.observation).toBeNull();
    expect(calls.some((call) => call.method === "PATCH")).toBe(false);
    expect(warnings).toContainEqual(
      expect.objectContaining({
        eventType: "adapter.dittofeed.post_schedule_observation_failed",
        scheduleReference: "schedule-9",
      }),
    );
  });

  it("reconciles an update that is already applied", async () => {
    const { fetch, calls } = fakeFetch(() => jsonResponse(journeyLookup()));
    const outcome = await new DittofeedLifecycleDeliveryClient(
      1_000,
      fetch,
    ).updateJourney({
      request: actionRequest({ kind: "update_journey" }),
      credential,
      idempotencyKey: "idem-1",
      signal: new AbortController().signal,
    });
    expect(outcome.providerJourneyId).toBe("journey-internal");
    expect(calls.some((call) => call.method === "PATCH")).toBe(false);
  });

  it("attributes a scheduled cohort to its schedule reference", async () => {
    const { fetch, calls } = fakeFetch((call) => {
      if (call.url.includes("/by-external-id/")) {
        return jsonResponse(journeyLookup());
      }
      if (call.method === "POST") {
        return jsonResponse({ id: "schedule-9" }, 201);
      }
      return jsonResponse({ status: "no_data" });
    });
    const outcome = await new DittofeedLifecycleDeliveryClient(
      1_000,
      fetch,
    ).scheduleCohort({
      request: actionRequest({
        kind: "schedule_cohort",
        cohortKey: "snapshot-1",
        cohortSize: 5,
        scheduledAt: "2026-09-12T00:00:00.000Z",
      }),
      credential,
      idempotencyKey: "idem-1",
      signal: new AbortController().signal,
    });
    expect(outcome.scheduleReference).toBe("schedule-9");
    expect(
      calls.some((call) =>
        call.url.includes("/schedules/schedule-9/observations"),
      ),
    ).toBe(true);
  });

  it("classifies conflicts, credentials, network failures, and cancellation", async () => {
    const conflict = fakeFetch(() => jsonResponse({ error: "conflict" }, 409));
    await expect(
      new DittofeedLifecycleDeliveryClient(1_000, conflict.fetch).createJourney(
        {
          request: actionRequest(),
          credential,
          idempotencyKey: "idem-1",
          signal: new AbortController().signal,
        },
      ),
    ).rejects.toMatchObject({ kind: "conflict", retryable: false });

    const unauthorized = fakeFetch(() =>
      jsonResponse({ error: "unauthorized" }, 401),
    );
    await expect(
      new DittofeedLifecycleDeliveryClient(
        1_000,
        unauthorized.fetch,
      ).createJourney({
        request: actionRequest(),
        credential,
        idempotencyKey: "idem-1",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ kind: "unauthorized", retryable: false });

    const networkFetch = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(
      new DittofeedLifecycleDeliveryClient(1_000, networkFetch).createJourney({
        request: actionRequest(),
        credential,
        idempotencyKey: "idem-1",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ kind: "network", retryable: true });

    const controller = new AbortController();
    controller.abort();
    const cancelledFetch = (async (
      _input: string | URL | Request,
      init?: RequestInit,
    ) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
        if (init?.signal?.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
        }
      })) as typeof fetch;
    await expect(
      new DittofeedLifecycleDeliveryClient(1_000, cancelledFetch).createJourney(
        {
          request: actionRequest(),
          credential,
          idempotencyKey: "idem-1",
          signal: controller.signal,
        },
      ),
    ).rejects.toMatchObject({ kind: "timeout", outcomeUnknown: false });
  });

  it("rejects malformed provider responses", async () => {
    const malformed = fakeFetch(
      () => new Response("not-json", { status: 200 }),
    );
    await expect(
      new DittofeedLifecycleDeliveryClient(
        1_000,
        malformed.fetch,
      ).createJourney({
        request: actionRequest(),
        credential,
        idempotencyKey: "idem-1",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ kind: "invalid_response", retryable: false });

    const invalidObservation = fakeFetch(() =>
      jsonResponse({ status: "observed" }),
    );
    await expect(
      new DittofeedLifecycleDeliveryClient(
        1_000,
        invalidObservation.fetch,
      ).fetchObservation({
        connectionId,
        journeyKey: "onboarding-day-1",
        scheduleReference: null,
        credential,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("forwards the idempotency key and omits journey aggregates for a test", async () => {
    const { fetch, calls } = fakeFetch((call) => {
      if (call.url.includes("/by-external-id/")) {
        return jsonResponse(journeyLookup());
      }
      return jsonResponse({ id: "journey-internal" }, 200);
    });
    const client = new DittofeedLifecycleDeliveryClient(1_000, fetch);
    const outcome = await client.sendTest({
      request: actionRequest({
        kind: "test_send",
        templateKey: "welcome",
        testRecipientRef: "a1111111-1111-4111-8111-111111111111",
      }),
      credential,
      idempotencyKey: "lifecycle-delivery:idem-42",
      signal: new AbortController().signal,
    });
    expect(outcome.observation).toBeNull();
    expect(calls.some((call) => call.url.endsWith("/observations"))).toBe(
      false,
    );

    const post = calls.find((call) => call.method === "POST");
    expect(post?.headers["idempotency-key"]).toBe("lifecycle-delivery:idem-42");
  });
});
