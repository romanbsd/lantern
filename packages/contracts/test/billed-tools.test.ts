import { describe, expect, it } from "vitest";
import {
  BilledToolAuthorizationSchema,
  BilledToolAuthorizeRequestSchema,
  BilledToolOutcomeSchema,
  EveToolCallIdSchema,
  BilledToolAdmissionSchema,
} from "../src/index.js";

const connectionId = "11111111-1111-4111-8111-111111111111";

describe("billed tool contracts", () => {
  it("binds an admission to its deterministic profile, clock, held funds and hard guards", () => {
    const time = "2026-10-06T00:00:00.000Z";
    const admission = {
      id: connectionId,
      applicationId: connectionId,
      billedToolCallId: connectionId,
      reservationId: connectionId,
      requestSha256: "a".repeat(64),
      capability: "market.research.public_data",
      proposal: {
        capability: "market.research.public_data",
        actionType: "billed_tool_call",
        impactClass: "read_only",
        riskClass: 1,
        reversible: true,
        proposedSpendMicros: "600",
        audienceClass: "internal",
        audienceSize: 0,
        evidence: [],
        requestedAt: time,
      },
      evaluation: {
        disposition: "authorize_without_approval",
        reasons: ["within_policy"],
        policyRevisionId: connectionId,
        policySha256: "a".repeat(64),
        constraints: {},
      },
      guards: {
        supportedTool: true,
        applicationActive: true,
        runActive: true,
        connectionAuthorized: true,
        reservationHeld: true,
      },
      admitted: true,
      evaluatedAt: time,
    };
    expect(BilledToolAdmissionSchema.safeParse(admission).success).toBe(true);
    for (const change of [
      { admitted: false },
      { reservationId: null },
      { guards: { ...admission.guards, supportedTool: false } },
      { proposal: { ...admission.proposal, capability: "unreviewed.tool" } },
      { evaluatedAt: "2026-10-06T00:00:01.000Z" },
      {
        evaluation: {
          ...admission.evaluation,
          policyRevisionId: null,
          policySha256: null,
        },
      },
      {
        evaluation: {
          ...admission.evaluation,
          disposition: "require_approval",
          reasons: ["billed_tool_guard_failed"],
        },
        admitted: false,
      },
    ])
      expect(
        BilledToolAdmissionSchema.safeParse({ ...admission, ...change })
          .success,
      ).toBe(false);
  });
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
