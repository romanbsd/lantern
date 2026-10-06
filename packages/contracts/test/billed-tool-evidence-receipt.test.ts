import { describe, expect, it } from "vitest";
import {
  BilledToolEvidenceProjectionInputSchema,
  BilledToolEvidenceReceiptSchema,
  BilledToolDiagnosticSchema,
} from "../src/billed-tools.js";
import { billedToolDiagnosticFixture } from "../../../test-support/billed-tool-diagnostic-fixture.js";

describe("billed research evidence contracts", () => {
  it("refuses duplicate links, unbounded counts and injected accounting or permissions", () => {
    const d = billedToolDiagnosticFixture();
    const link = {
      evidenceId: d.call.id,
      observationId: d.call.runId,
      evidenceSha256: "a".repeat(64),
      observationSha256: "b".repeat(64),
    };
    const input = {
      applicationId: d.applicationId,
      billedToolCallId: d.call.id,
      links: [link],
      skippedResultCount: 0,
    };
    expect(
      BilledToolEvidenceProjectionInputSchema.safeParse(input).success,
    ).toBe(true);
    for (const bad of [
      { ...input, links: [link, link] },
      { ...input, skippedResultCount: 20 },
      { ...input, actualCostMicros: "0" },
      { ...input, links: [{ ...link, actualCostMicros: "100" }] },
      { ...input, dispatchPermissionGranted: true },
    ])
      expect(
        BilledToolEvidenceProjectionInputSchema.safeParse(bad).success,
      ).toBe(false);
  });
  it("retains zero-output costs but refuses a receipt unrelated to the diagnostic accounting", () => {
    const d = billedToolDiagnosticFixture();
    const receipt = BilledToolEvidenceReceiptSchema.parse({
      applicationId: d.applicationId,
      billedToolCallId: d.call.id,
      links: [],
      skippedResultCount: 0,
      schemaVersion: "1.0.0",
      runId: d.call.runId,
      reservationId: d.call.budgetReservationId,
      toolId: d.call.toolId,
      capability: d.attribution?.capability,
      outcomeSha256: "a".repeat(64),
      actualCostMicros: "100",
      settledAt: d.readCompletedAt,
      projectedAt: d.readCompletedAt,
      dispatchPermissionGranted: false,
    });
    expect(
      BilledToolDiagnosticSchema.safeParse({ ...d, evidenceReceipt: receipt })
        .success,
    ).toBe(false);
    d.call.state = "succeeded";
    d.outcome = {
      recorded: true,
      sha256: receipt.outcomeSha256,
      kind: "success",
    };
    const reservation = d.reservations[0]!;
    reservation.status = "settled";
    reservation.actualCostMicros = receipt.actualCostMicros;
    reservation.settledAt = receipt.settledAt;
    expect(
      BilledToolDiagnosticSchema.safeParse({ ...d, evidenceReceipt: receipt })
        .success,
    ).toBe(true);
    for (const patch of [
      { actualCostMicros: "0" },
      { runId: d.applicationId },
      { outcomeSha256: "b".repeat(64) },
      { applicationId: d.call.id },
    ])
      expect(
        BilledToolDiagnosticSchema.safeParse({
          ...d,
          evidenceReceipt: { ...receipt, ...patch },
        }).success,
      ).toBe(false);
  });
});
