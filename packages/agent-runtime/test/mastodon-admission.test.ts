import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ExternalActionAdmissionSchema } from "@lantern/contracts";
import { deriveMastodonAutonomyProfile } from "@lantern/core";
import { createLogger } from "@lantern/observability";
import { actionAutonomyFixture } from "../../../test-support/external-action-autonomy-fixture.js";
import { createMastodonAdmissionGate } from "../src/mastodon-admission.js";
import type { ExternalActionAdapterContext } from "../src/external-action-runtime.js";
function fixture() {
  const f = actionAutonomyFixture();
  const at = "2026-10-07T12:00:00.000Z";
  const claim = { leaseId: randomUUID(), attempt: 1 };
  const { proposal } = deriveMastodonAutonomyProfile(
    f.action.applicationId,
    f.action,
    f.action.requestSha256,
    f.revision,
  );
  const record = ExternalActionAdmissionSchema.parse({
    id: randomUUID(),
    applicationId: f.action.applicationId,
    companyId: f.action.companyId,
    actionId: f.action.id,
    leaseId: claim.leaseId,
    attempt: 1,
    dispatchSequence: 1,
    requestSha256: f.action.requestSha256,
    profile: "mastodon_public_text_v1",
    package: {
      id: f.revision.packageId,
      revision: 1,
      sha256: f.revision.sha256,
    },
    proposal: {
      ...proposal,
      requestedAt: at,
      evidence: proposal.evidence.map((r) => ({ ...r, observedAt: at })),
    },
    evaluation: {
      disposition: "require_approval",
      reasons: ["irreversible_action"],
      policyRevisionId: randomUUID(),
      policySha256: "a".repeat(64),
      constraints: {},
    },
    evidenceSnapshot: {
      source: "canonical_public_evidence",
      applicationId: f.action.applicationId,
      capability: proposal.capability,
      actionType: proposal.actionType,
      asOf: at,
      available: true,
      references: proposal.evidence.map((r) => ({
        ...r,
        observedAt: at,
        expiresAt: null,
        contentSha256: "b".repeat(64),
      })),
      unavailableIds: [],
      dispatchPermissionGranted: false,
    },
    guards: {
      applicationActive: true,
      actionExecuting: true,
      leaseCurrent: true,
      leaseFresh: true,
      approvalBound: true,
      dispatchSequenceValid: true,
      publishingEnabled: true,
      connectionAuthorized: true,
    },
    admitted: true,
    evaluatedAt: at,
  });
  const admit = vi.fn(async () => ({ admission: record, replayed: false }));
  const logger = createLogger({ service: "admission-test", level: "silent" });
  const info = vi.spyOn(logger, "info");
  const warn = vi.spyOn(logger, "warn");
  const errorLog = vi.spyOn(logger, "error");
  const context = {
    action: f.action,
    idempotencyKey: f.action.idempotencyKey,
    signal: new AbortController().signal,
    executionClaim: claim,
  };
  return {
    ...f,
    record,
    admit,
    info,
    warn,
    errorLog,
    context,
    gate: (current: ExternalActionAdapterContext, sequence: number) =>
      createMastodonAdmissionGate({ admit }, logger)(
        current,
        sequence,
        "FIXTURE_TOKEN_REF",
      ),
  };
}
describe("Mastodon write-boundary admission", () => {
  it("requires a real execution claim before consulting the store", async () => {
    const f = fixture();
    const without = {
      action: f.context.action,
      idempotencyKey: f.context.idempotencyKey,
      signal: f.context.signal,
    };
    await expect(f.gate(without, 1)).rejects.toMatchObject({
      code: "social_publication_admission_claim_missing",
      retryable: false,
    });
    expect(f.admit).not.toHaveBeenCalled();
  });
  it("accepts only a fresh exact receipt and logs safe attribution", async () => {
    const f = fixture();
    await f.gate(f.context, 1);
    expect(f.admit).toHaveBeenCalledWith({
      applicationId: f.action.applicationId,
      actionId: f.action.id,
      expectedRequestSha256: f.action.requestSha256,
      verifiedSecretRef: "FIXTURE_TOKEN_REF",
      leaseId: f.context.executionClaim.leaseId,
      attempt: 1,
      dispatchSequence: 1,
    });
    expect(f.info).toHaveBeenCalledOnce();
    expect(f.info).toHaveBeenCalledWith(
      expect.objectContaining({
        attempt: 1,
        leaseId: f.context.executionClaim.leaseId,
        guards: { ...f.record.guards },
      }),
      expect.any(String),
    );
    expect(f.warn).not.toHaveBeenCalled();
    expect(JSON.stringify(f.info.mock.calls)).not.toContain(f.revision.copy);
    expect(JSON.stringify(f.info.mock.calls)).not.toContain("fixture.example");
  });
  it("rejects a hard refusal and a historical allowed receipt without provider-retry authority", async () => {
    const f = fixture();
    f.record.admitted = false;
    f.record.guards.approvalBound = false;
    f.record.evaluation.disposition = "deny";
    f.record.evaluation.reasons = ["external_action_guard_failed"];
    await expect(f.gate(f.context, 1)).rejects.toMatchObject({
      code: "social_publication_admission_refused",
      retryable: false,
      outcomeUnknown: false,
    });
    expect(f.warn).toHaveBeenCalledOnce();
    const replay = fixture();
    replay.admit.mockResolvedValueOnce({
      admission: replay.record,
      replayed: true,
    });
    await expect(replay.gate(replay.context, 1)).rejects.toMatchObject({
      code: "social_publication_admission_replay",
      retryable: false,
    });
  });
  it.each([
    "applicationId",
    "companyId",
    "actionId",
    "leaseId",
    "attempt",
    "dispatchSequence",
    "requestSha256",
  ])("refuses %s receipt identity drift", async (field) => {
    const f = fixture();
    const drift: Record<string, unknown> = structuredClone(f.record);
    drift[field] =
      field === "attempt" || field === "dispatchSequence"
        ? 2
        : field === "requestSha256"
          ? "d".repeat(64)
          : randomUUID();
    if (field === "applicationId")
      (drift.evidenceSnapshot as Record<string, unknown>).applicationId =
        drift.applicationId;
    f.admit.mockResolvedValueOnce({
      admission: drift as typeof f.record,
      replayed: false,
    });
    await expect(f.gate(f.context, 1)).rejects.toMatchObject({
      code: "social_publication_admission_identity_mismatch",
    });
    expect(f.info).not.toHaveBeenCalled();
    expect(f.errorLog).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "external_action.dispatch_admission_identity_mismatch",
        applicationId: f.action.applicationId,
        companyId: f.action.companyId,
        actionId: f.action.id,
        admissionId: f.record.id,
        attempt: 1,
      }),
      expect.any(String),
    );
  });
  it("refuses malformed, downgraded or mismatched-clock profiles and propagates backend failure", async () => {
    const f = fixture();
    for (const drift of [
      { ...f.record, proposal: { ...f.record.proposal, riskClass: 0 } },
      { ...f.record, evaluatedAt: "2026-10-08T12:00:00.000Z" },
      {
        ...f.record,
        admitted: true,
        guards: { ...f.record.guards, approvalBound: false },
      },
    ]) {
      f.admit.mockResolvedValueOnce({
        admission: drift as typeof f.record,
        replayed: false,
      });
      await expect(f.gate(f.context, 1)).rejects.toThrow();
    }
    const error = new Error("Database unavailable");
    f.admit.mockRejectedValueOnce(error);
    await expect(f.gate(f.context, 1)).rejects.toBe(error);
    await expect(f.gate(f.context, 3)).rejects.toThrow();
    expect(f.admit).toHaveBeenCalledTimes(4);
  });
});
