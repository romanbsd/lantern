import { describe, expect, it } from "vitest";
import { billedToolAdmissionHistoryFixture } from "../../../test-support/billed-tool-admission-fixture.js";
import {
  BilledToolAdmissionHistorySchema,
  BilledToolAdmissionHistoryQuerySchema,
} from "../src/index.js";

describe("read-only admission history contracts", () => {
  it("does not conflate historical refusal with current successful work or measured zero", () => {
    const value = billedToolAdmissionHistoryFixture();
    expect(value.items[0]).toMatchObject({
      admission: { admitted: false },
      currentCall: { state: "succeeded" },
      currentReservation: { actualCostMicros: "0" },
    });
    expect(value.dispatchPermissionGranted).toBe(false);
    const item = value.items[0]!;
    expect(
      new Set([
        item.admission.id,
        item.admission.evaluation.policyRevisionId,
        item.currentCall.id,
        item.currentCall.runId,
        item.currentCall.connectionId,
        item.currentReservation!.id,
      ]).size,
    ).toBe(6);
    expect(BilledToolAdmissionHistoryQuerySchema.parse({ limit: "2" })).toEqual(
      { limit: 2 },
    );
  });
  it("rejects foreign links, manufactured authority, arbitrary cursors and provider fields", () => {
    const value = billedToolAdmissionHistoryFixture();
    const item = value.items[0]!;
    for (const change of [
      { dispatchPermissionGranted: true },
      { nextCursor: value.applicationId },
      {
        items: [
          {
            ...item,
            currentCall: {
              ...item.currentCall,
              applicationId: item.admission.id,
            },
          },
        ],
      },
      {
        items: [
          {
            ...item,
            currentReservation: {
              ...item.currentReservation,
              id: item.admission.id,
            },
          },
        ],
      },
      {
        items: [
          {
            ...item,
            currentCall: {
              ...item.currentCall,
              outcome: { secret: "provider-content" },
            },
          },
        ],
      },
    ])
      expect(
        BilledToolAdmissionHistorySchema.safeParse({ ...value, ...change })
          .success,
      ).toBe(false);
  });
});
