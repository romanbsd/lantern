import { describe, expect, it } from "vitest";
import {
  OperationalAlertRecoveryResolveInputSchema,
  OperationalAlertTriageReadInputSchema,
  PayloadOperatorCommandSchema,
} from "../src/index.js";

describe("operational alert triage contracts", () => {
  it("accepts scoped reads and recovery requests with stable request IDs", () => {
    expect(OperationalAlertTriageReadInputSchema.parse({})).toEqual({});
    const command = PayloadOperatorCommandSchema.parse({
      type: "operational_alert.recovery.resolve",
      applicationId: "91919191-9191-4919-8919-919191919191",
      input: {
        alertId: "92929292-9292-4929-8929-929292929292",
        occurrenceCount: 2,
        recoveryRunId: "93939393-9393-4939-8939-939393939393",
        requestId: "94949494-9494-4949-8949-949494949494",
        reason: "Verified matching run completed the same mission",
      },
    });
    expect(command.type).toBe("operational_alert.recovery.resolve");
  });

  it("rejects unsupported fields, stale occurrence values, and blank reasons", () => {
    expect(
      OperationalAlertRecoveryResolveInputSchema.safeParse({
        alertId: "92929292-9292-4929-8929-929292929292",
        occurrenceCount: 0,
        recoveryRunId: "93939393-9393-4939-8939-939393939393",
        requestId: "94949494-9494-4949-8949-949494949494",
        reason: " ",
      }).success,
    ).toBe(false);
    expect(
      OperationalAlertTriageReadInputSchema.safeParse({ applicationId: "bad" })
        .success,
    ).toBe(false);
  });
});
