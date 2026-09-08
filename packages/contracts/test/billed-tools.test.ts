import { describe, expect, it } from "vitest";
import {
  BilledToolAuthorizationSchema,
  BilledToolAuthorizeRequestSchema,
  BilledToolOutcomeSchema,
  EveToolCallIdSchema,
} from "../src/index.js";

const connectionId = "11111111-1111-4111-8111-111111111111";

describe("billed tool contracts", () => {
  it("returns only the authorized environment secret reference, never a value", () => {
    const authorization = BilledToolAuthorizationSchema.parse({
      call: {
        id: connectionId,
        applicationId: connectionId,
        runId: connectionId,
        sessionId: "session-1",
        callId: "call-1",
        toolId: "unifapi.public_data",
        connectionId,
        estimatedCostMicros: "20000",
        budgetReservationId: null,
        state: "authorized",
        requestSha256: "a".repeat(64),
        outcome: null,
        outcomeSha256: null,
        ambiguityReason: null,
        createdAt: "2026-09-08T08:00:00.000Z",
        updatedAt: "2026-09-08T08:00:00.000Z",
      },
      disposition: "execute",
      secretRef: "UNIFAPI_API_KEY",
    });
    expect(authorization.secretRef).toBe("UNIFAPI_API_KEY");
  });

  it("accepts a bounded application tool authorization", () => {
    expect(
      BilledToolAuthorizeRequestSchema.parse({
        callId: "call_01:attempt-1",
        toolId: "unifapi.public_data",
        connectionId,
        request: { operation: "youtube.search", query: "mushroom growing" },
        estimatedCostMicros: "100000",
      }),
    ).toMatchObject({
      callId: "call_01:attempt-1",
      estimatedCostMicros: "100000",
    });
  });

  it("rejects unsafe identities, zero estimates, and oversized payloads", () => {
    expect(() => EveToolCallIdSchema.parse("../call")).toThrow();
    expect(() =>
      BilledToolAuthorizeRequestSchema.parse({
        callId: "call-1",
        toolId: "unifapi.public_data",
        connectionId,
        request: {},
        estimatedCostMicros: "0",
      }),
    ).toThrow(/positive/);
    expect(() =>
      BilledToolAuthorizeRequestSchema.parse({
        callId: "call-1",
        toolId: "unifapi.public_data",
        connectionId,
        request: { text: "x".repeat(33_000) },
        estimatedCostMicros: "1",
      }),
    ).toThrow(/32 KiB/);
  });

  it("bounds terminal results and distinguishes billed failures from release", () => {
    expect(
      BilledToolOutcomeSchema.parse({
        kind: "failure",
        actualCostMicros: "3000",
        providerRequestId: "req_123",
        errorCode: "rate_limited",
        errorMessage: "Provider refused the request",
        retryable: true,
      }).kind,
    ).toBe("failure");
    expect(
      BilledToolOutcomeSchema.parse({
        kind: "release",
        reasonCode: "credential_missing",
      }),
    ).toEqual({ kind: "release", reasonCode: "credential_missing" });
    expect(() =>
      BilledToolOutcomeSchema.parse({
        kind: "success",
        actualCostMicros: "1000",
        providerRequestId: null,
        result: { text: "x".repeat(66_000) },
      }),
    ).toThrow(/64 KiB/);
  });
});
