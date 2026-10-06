import { describe, expect, it, vi } from "vitest";
import { CapabilityAutonomyPolicyRevisionSchema } from "@lantern/contracts";
import { ledgerDiagnosticFixture } from "../../../test-support/ledger-diagnostic-fixture.js";
import {
  CapabilityAutonomyService,
  type CapabilityAutonomyStore,
} from "../src/capability-autonomy-service.js";
const d = ledgerDiagnosticFixture();
const policy = CapabilityAutonomyPolicyRevisionSchema.parse({
  id: d.policyRevisionId,
  applicationId: d.applicationId,
  version: 1,
  status: "active",
  policy: {
    capability: d.capability,
    actionType: "billed_tool_call",
    autonomyLevel: "bounded_spend",
    maxRiskClass: 1,
    reversibleOnly: true,
    permittedAudienceClasses: ["internal"],
    maxAudienceSize: null,
    timeWindows: null,
    maxSpendPerActionMicros: "1000",
    rollingSpendCeiling: { periodDays: 7, ceilingMicros: "1000" },
    evidence: { minimumCount: 0, maxAgeSeconds: 3600 },
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    expiresAt: "2027-01-01T00:00:00.000Z",
  },
  policySha256: d.policySha256,
  requestId: d.policyRevisionId,
  requestSha256: "b".repeat(64),
  supersedesRevisionId: null,
  createdBy: { kind: "human", id: "operator" },
  creationReason: "fixture",
  createdAt: "2026-01-01T00:00:00.000Z",
  activatedBy: { kind: "human", id: "operator" },
  activationReason: "fixture",
  activatedAt: "2026-01-01T00:00:00.000Z",
  retiredBy: null,
  retirementReason: null,
  retiredAt: null,
});
const proposal = {
  capability: d.capability,
  actionType: "billed_tool_call",
  impactClass: "external_mutation",
  riskClass: 1,
  reversible: true,
  proposedSpendMicros: "10",
  audienceClass: "internal",
  evidence: [],
};
function fixture(diagnostics: unknown[]) {
  const store = {
    evaluationContext: vi.fn(async () => ({
      externalActionsEnabled: true,
      capabilityKilled: false,
      killControl: null,
      activeRevisions: [policy],
      rollingSpendSnapshots: [],
      ledgerDiagnostics: diagnostics,
    })),
  };
  const service = new CapabilityAutonomyService(
    store as unknown as CapabilityAutonomyStore,
    async () => {},
    async () => false,
    () => new Date(d.asOf),
  );
  return { service, store };
}
describe("advisory ledger diagnostics in canonical previews", () => {
  it("explains missing spend while retaining denial and does not treat complete diagnostics as a spend snapshot", async () => {
    const f = fixture([d]);
    const result = await f.service.preview(d.applicationId, proposal as never);
    expect(result.disposition).toBe("deny");
    expect(result.reasons).toContain("rolling_spend_unavailable");
    expect(result.constraints.ledgerCompleteness).toEqual(d);
    const complete = fixture([
      { ...d, status: "complete", blockerCount: 0, blockers: [] },
    ]);
    expect(
      (await complete.service.preview(d.applicationId, proposal as never))
        .reasons,
    ).toContain("rolling_spend_unavailable");
  });
  it.each([
    { ...d, applicationId: "99999999-9999-4999-8999-999999999999" },
    { ...d, capability: "other.capability" },
    { ...d, policySha256: "c".repeat(64) },
    { ...d, excludedReservationId: d.policyRevisionId },
    {
      ...d,
      asOf: "2026-06-02T12:00:00.000Z",
      windowStart: "2026-05-26T12:00:00.000Z",
    },
    { ...d, periodDays: 8, windowStart: "2026-05-24T12:00:00.000Z" },
  ])("rejects wrong/stale provenance %j", async (raw) => {
    await expect(
      fixture([raw]).service.preview(d.applicationId, proposal as never),
    ).rejects.toThrow("provenance mismatch");
  });
  it("rejects malformed or duplicate diagnostics instead of claiming authoritative completeness", async () => {
    await expect(
      fixture([{ ...d, dispatchPermissionGranted: true }]).service.preview(
        d.applicationId,
        proposal as never,
      ),
    ).rejects.toThrow("Invalid ledger diagnostic context");
    await expect(
      fixture([d, d]).service.preview(d.applicationId, proposal as never),
    ).rejects.toThrow("Duplicate ledger diagnostic context");
  });
});
