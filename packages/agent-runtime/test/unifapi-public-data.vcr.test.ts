import { IntegrationConnectionIdSchema } from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  unifapiVcrApiKey,
  unifapiVcrCallId,
  unifapiVcrRequest,
  withUnifapiVcr,
} from "../../adapters/test/support/unifapi-vcr.js";
import { runUnifapiPublicDataTool } from "../src/unifapi-public-data.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const runId = "22222222-2222-4222-8222-222222222222";
const connectionId = IntegrationConnectionIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);

describe("UnifAPI recorded tool integration", { concurrent: false }, () => {
  it("settles recorded provider cost before projecting evidence", async () => {
    const operations: string[] = [];
    let completedOutcome: Record<string, unknown> | undefined;
    const internalFetch = vi.fn<typeof fetch>(async (raw, init) => {
      const operation = new URL(String(raw)).pathname.split("/").at(-1) ?? "";
      operations.push(operation);

      if (operation === "serp-evidence") {
        expect(completedOutcome).toMatchObject({ kind: "success" });
        return Response.json({
          projection: {
            evidenceIds: ["44444444-4444-4444-8444-444444444444"],
            observationIds: ["55555555-5555-4555-8555-555555555555"],
            skippedResultCount: 0,
          },
        });
      }

      if (operation === "authorize") {
        return Response.json({
          call: billedCall("authorized"),
          disposition: "execute",
          secretRef: "UNIFAPI_API_KEY",
        });
      }
      if (operation === "dispatch") {
        return Response.json({ call: billedCall("executing") });
      }

      completedOutcome = JSON.parse(String(init?.body)).outcome;
      return Response.json({
        call: billedCall("succeeded", completedOutcome),
      });
    });

    const result = await withUnifapiVcr(() =>
      runUnifapiPublicDataTool({
        request: { ...unifapiVcrRequest, connectionId },
        sessionId: "eve-session-vcr",
        callId: unifapiVcrCallId,
        lanternUrl: "http://lantern.internal",
        environment: { UNIFAPI_API_KEY: unifapiVcrApiKey() },
        internalFetch,
      }),
    );

    expect(operations).toEqual([
      "authorize",
      "dispatch",
      "complete",
      "serp-evidence",
    ]);
    expect(completedOutcome).toMatchObject({
      kind: "success",
      actualCostMicros: String(result.serp.creditsCharged * 1_000),
      providerRequestId: result.serp.providerRequestId,
    });
    expect(result.evidenceIds).toHaveLength(1);
  });
});

function billedCall(
  state: "authorized" | "executing" | "succeeded",
  outcome?: Record<string, unknown>,
) {
  return {
    id: "66666666-6666-4666-8666-666666666666",
    applicationId,
    runId,
    sessionId: "eve-session-vcr",
    callId: unifapiVcrCallId,
    toolId: "unifapi.public_data",
    connectionId,
    requestSha256: "a".repeat(64),
    estimatedCostMicros: "20000",
    budgetReservationId: "77777777-7777-4777-8777-777777777777",
    state,
    outcomeSha256: state === "succeeded" ? "b".repeat(64) : null,
    outcome: outcome ?? null,
    ambiguityReason: null,
    createdAt: "2026-09-08T08:00:00.000Z",
    updatedAt: "2026-09-08T08:00:01.000Z",
  };
}
