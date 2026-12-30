import { IntegrationConnectionIdSchema } from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import { runUnifapiPublicDataTool } from "../src/unifapi-public-data.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const runId = "22222222-2222-4222-8222-222222222222";
const billedCallId = "33333333-3333-4333-8333-333333333333";
const connectionId = IntegrationConnectionIdSchema.parse(
  "44444444-4444-4444-8444-444444444444",
);

const result = {
  provider: "unifapi" as const,
  operation: "seo.serp" as const,
  providerRequestId: "provider-request-1",
  query: "mushroom grow app",
  location: "United States",
  language: "en",
  device: "mobile" as const,
  observedAt: "2026-09-08T08:00:00.000Z",
  totalResults: 10,
  serpFeatures: [],
  questions: [],
  results: [],
  creditsCharged: 10,
  recordsCharged: 0,
  truncatedDueToBalance: false,
};

function call(
  state: "authorized" | "executing" | "succeeded",
  outcome: unknown = null,
) {
  return {
    id: billedCallId,
    applicationId,
    runId,
    sessionId: "session-1",
    callId: "tool-call-1",
    toolId: "unifapi.public_data",
    connectionId,
    requestSha256: "a".repeat(64),
    estimatedCostMicros: "20000",
    budgetReservationId: "55555555-5555-4555-8555-555555555555",
    state,
    outcomeSha256: outcome ? "b".repeat(64) : null,
    outcome,
    ambiguityReason: null,
    createdAt: "2026-09-08T08:00:00.000Z",
    updatedAt: "2026-09-08T08:00:00.000Z",
  };
}

function providerResponse() {
  return {
    request_id: result.providerRequestId,
    data: {
      query: result.query,
      location: result.location,
      language: result.language,
      device: result.device,
      observed_at: result.observedAt,
      total_results: 10,
      serp_features: [],
      questions: [],
      results: [],
    },
    billing: {
      credits_charged: 10,
      records_charged: 0,
      balance_remaining: 90,
      truncated_due_to_balance: false,
    },
  };
}

function request() {
  return {
    connectionId,
    query: result.query,
    location: "us",
    language: "en",
    device: "mobile" as const,
    page: 1,
    limit: 10,
  };
}

describe("runUnifapiPublicDataTool", () => {
  it("authorizes, dispatches, calls provider, then settles actual credits", async () => {
    const operations: string[] = [];
    const internalFetch = vi.fn<typeof fetch>(async (raw, init) => {
      const operation = new URL(String(raw)).pathname.split("/").at(-1) ?? "";
      operations.push(operation);
      const body = JSON.parse(String(init?.body));
      if (operation === "serp-evidence") {
        return Response.json({
          projection: {
            evidenceIds: [],
            observationIds: [],
            skippedResultCount: 0,
          },
        });
      }
      if (operation === "authorize") {
        expect(body).toMatchObject({
          callId: "tool-call-1",
          connectionId,
          estimatedCostMicros: "20000",
          request: { operation: "seo.serp", query: result.query },
        });
        return Response.json({
          call: call("authorized"),
          disposition: "execute",
          secretRef: "UNIFAPI_API_KEY",
        });
      }
      if (operation === "dispatch")
        return Response.json({ call: call("executing") });
      expect(body.outcome).toMatchObject({
        kind: "success",
        actualCostMicros: "10000",
      });
      return Response.json({ call: call("succeeded", body.outcome) });
    });
    const providerFetch = vi.fn<typeof fetch>(async (_raw, init) => {
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer provider-secret",
      );
      return Response.json(providerResponse());
    });

    await expect(
      runUnifapiPublicDataTool({
        request: request(),
        sessionId: "session-1",
        callId: "tool-call-1",
        lanternUrl: "http://lantern.internal/",
        environment: { UNIFAPI_API_KEY: "provider-secret" },
        internalFetch,
        providerFetch,
      }),
    ).resolves.toEqual({
      serp: result,
      evidenceIds: [],
      observationIds: [],
      skippedResultCount: 0,
    });
    expect(operations).toEqual([
      "authorize",
      "dispatch",
      "complete",
      "serp-evidence",
    ]);
    expect(providerFetch).toHaveBeenCalledOnce();
  });

  it("replays a terminal result without redispatching the provider", async () => {
    const outcome = {
      kind: "success",
      actualCostMicros: "10000",
      providerRequestId: result.providerRequestId,
      result,
    };
    const internalFetch = vi.fn<typeof fetch>(async (raw) =>
      String(raw).endsWith("/serp-evidence")
        ? Response.json({
            projection: {
              evidenceIds: [],
              observationIds: [],
              skippedResultCount: 0,
            },
          })
        : Response.json({
            call: call("succeeded", outcome),
            disposition: "replay",
            secretRef: "UNIFAPI_API_KEY",
          }),
    );
    const providerFetch = vi.fn<typeof fetch>();
    await expect(
      runUnifapiPublicDataTool({
        request: request(),
        sessionId: "session-1",
        callId: "tool-call-1",
        internalFetch,
        providerFetch,
      }),
    ).resolves.toEqual({
      serp: result,
      evidenceIds: [],
      observationIds: [],
      skippedResultCount: 0,
    });
    expect(internalFetch).toHaveBeenCalledTimes(2);
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("releases the reservation before dispatch when the authorized secret is absent", async () => {
    const operations: string[] = [];
    const internalFetch = vi.fn<typeof fetch>(async (raw, init) => {
      const operation = new URL(String(raw)).pathname.split("/").at(-1) ?? "";
      operations.push(operation);
      if (operation === "authorize") {
        return Response.json({
          call: call("authorized"),
          disposition: "execute",
          secretRef: "UNIFAPI_API_KEY",
        });
      }
      expect(JSON.parse(String(init?.body)).outcome).toEqual({
        kind: "release",
        reasonCode: "provider_secret_unavailable",
      });
      return Response.json({
        call: { ...call("authorized"), state: "released" },
      });
    });
    const providerFetch = vi.fn<typeof fetch>();
    await expect(
      runUnifapiPublicDataTool({
        request: request(),
        sessionId: "session-1",
        callId: "tool-call-1",
        environment: {},
        internalFetch,
        providerFetch,
      }),
    ).rejects.toThrow("Authorized UnifAPI secret could not be resolved");
    expect(operations).toEqual(["authorize", "complete"]);
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("refuses a replay without a successful persisted result", async () => {
    const internalFetch = vi.fn<typeof fetch>(async () =>
      Response.json({
        call: { ...call("authorized"), state: "released" },
        disposition: "replay",
        secretRef: "UNIFAPI_API_KEY",
      }),
    );
    await expect(
      runUnifapiPublicDataTool({
        request: request(),
        sessionId: "session-1",
        callId: "tool-call-1",
        internalFetch,
      }),
    ).rejects.toThrow("lacks a successful persisted outcome");
  });

  it("settles a definitive provider refusal", async () => {
    const operations: string[] = [];
    const internalFetch = vi.fn<typeof fetch>(async (raw, init) => {
      const operation = new URL(String(raw)).pathname.split("/").at(-1) ?? "";
      operations.push(operation);
      if (operation === "authorize")
        return Response.json({
          call: call("authorized"),
          disposition: "execute",
          secretRef: "UNIFAPI_API_KEY",
        });
      if (operation === "dispatch")
        return Response.json({ call: call("executing") });
      const body = JSON.parse(String(init?.body));
      expect(body.outcome).toMatchObject({
        kind: "failure",
        errorCode: "invalid_request",
        retryable: false,
      });
      return Response.json({ call: { ...call("succeeded"), state: "failed" } });
    });
    await expect(
      runUnifapiPublicDataTool({
        request: request(),
        sessionId: "session-1",
        callId: "tool-call-1",
        environment: { UNIFAPI_API_KEY: "provider-secret" },
        internalFetch,
        providerFetch: async () =>
          Response.json(
            { error: { type: "invalid_request", message: "bad query" } },
            { status: 400 },
          ),
      }),
    ).rejects.toMatchObject({ code: "invalid_request", definitive: true });
    expect(operations).toEqual(["authorize", "dispatch", "complete"]);
  });

  it("marks an uncertain provider transport without automatic replay", async () => {
    const operations: string[] = [];
    const internalFetch = vi.fn<typeof fetch>(async (raw) => {
      const operation = new URL(String(raw)).pathname.split("/").at(-1) ?? "";
      operations.push(operation);
      if (operation === "authorize")
        return Response.json({
          call: call("authorized"),
          disposition: "execute",
          secretRef: "UNIFAPI_API_KEY",
        });
      if (operation === "dispatch")
        return Response.json({ call: call("executing") });
      return Response.json(
        {
          call: {
            ...call("executing"),
            state: "ambiguous",
            ambiguityReason: "provider_transport_uncertain",
          },
        },
        { status: 409 },
      );
    });
    await expect(
      runUnifapiPublicDataTool({
        request: request(),
        sessionId: "session-1",
        callId: "tool-call-1",
        environment: { UNIFAPI_API_KEY: "provider-secret" },
        internalFetch,
        providerFetch: async () => {
          throw new TypeError("connection reset");
        },
      }),
    ).rejects.toMatchObject({ code: "ambiguous_transport" });
    expect(operations).toEqual(["authorize", "dispatch", "ambiguous"]);
  });
});
