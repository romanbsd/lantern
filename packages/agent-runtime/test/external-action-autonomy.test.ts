import { describe, expect, it, vi } from "vitest";
import { createLogger } from "@lantern/observability";
import {
  ApplicationIdSchema,
  PayloadOperatorCommandSchema,
  ExternalActionAutonomyPreviewResultSchema,
} from "@lantern/contracts";
import { canonicalSha256, socialExportPackageSha256 } from "@lantern/core";
import { SocialExportNotFoundError } from "@lantern/db";
import { z } from "zod";
import { actionAutonomyFixture } from "../../../test-support/external-action-autonomy-fixture.js";
import {
  ExternalActionAutonomyService,
  ExternalActionAutonomyIntegrityError,
  ExternalActionAutonomyConflictError,
  ExternalActionAutonomyUnsupportedError,
} from "../src/external-action-autonomy.js";

const actor = { kind: "human", id: "operator" } as const;
function harness() {
  const fixture = actionAutonomyFixture();
  const get = vi.fn(async () => fixture.action);
  const getRevision = vi.fn(async () => fixture.revision);
  const preview = vi.fn(async () => ({
    disposition: "require_approval" as const,
    reasons: ["irreversible_action" as const],
    policyRevisionId: null,
    policySha256: null,
    constraints: {},
  }));
  const service = new ExternalActionAutonomyService(
    { get },
    { getRevision },
    { preview },
    createLogger({ service: "test", level: "silent" }),
  );
  return { ...fixture, get, getRevision, preview, service };
}
describe("action-bound canonical policy profile", () => {
  it("derives a conservative profile from canonical sources and exposes no content or account identifiers", async () => {
    const h = harness();
    const before = structuredClone({ action: h.action, revision: h.revision });
    const result = await h.service.preview(
      h.action.applicationId,
      h.action.id,
      h.input,
      actor,
    );
    expect(h.preview).toHaveBeenCalledWith(h.action.applicationId, {
      capability: h.action.capability,
      actionType: "publish_status",
      impactClass: "external_mutation",
      riskClass: 4,
      reversible: false,
      audienceClass: "public",
      proposedSpendMicros: "0",
      evidence: h.revision.sourceEvidenceIds.map((id) => ({ id })),
    });
    expect(h.getRevision).toHaveBeenCalledWith(
      h.action.applicationId,
      h.revision.packageId,
      1,
    );
    expect(result).toMatchObject({
      advisoryOnly: true,
      dispatchPermissionGranted: false,
      action: { id: h.action.id, requestSha256: h.action.requestSha256 },
      package: { sha256: h.revision.sha256 },
    });
    expect(JSON.stringify(result)).not.toContain(h.revision.copy);
    expect(JSON.stringify(result)).not.toContain("fixture.example");
    expect({ action: h.action, revision: h.revision }).toEqual(before);
  });
  it.each(["missing", "foreign", "wrong_id"])(
    "refuses %s actions before evaluating",
    async (kind) => {
      const h = harness();
      if (kind === "missing") h.get.mockResolvedValueOnce(null as never);
      else if (kind === "foreign")
        h.action.applicationId = "33333333-3333-4333-8333-333333333333";
      else h.action.id = "33333333-3333-4333-8333-333333333333";
      await expect(
        h.service.preview(
          "11111111-1111-4111-8111-111111111111",
          kind === "wrong_id"
            ? "44444444-4444-4444-8444-444444444444"
            : h.action.id,
          h.input,
          actor,
        ),
      ).rejects.toThrow("External action was not found");
      expect(h.preview).not.toHaveBeenCalled();
      expect(h.getRevision).not.toHaveBeenCalled();
    },
  );
  it("refuses stale pins, unsupported capabilities and caller descriptors", async () => {
    const h = harness();
    await expect(
      h.service.preview(
        h.action.applicationId,
        h.action.id,
        { expectedRequestSha256: "b".repeat(64) },
        actor,
      ),
    ).rejects.toBeInstanceOf(ExternalActionAutonomyConflictError);
    h.action.capability = "unsupported.write";
    await expect(
      h.service.preview(h.action.applicationId, h.action.id, h.input, actor),
    ).rejects.toBeInstanceOf(ExternalActionAutonomyUnsupportedError);
    h.get.mockClear();
    for (const extras of [
      { riskClass: 0 },
      { evidence: [] },
      { proposal: {} },
      { requestedAt: "2026-01-01T00:00:00Z" },
    ]) {
      await expect(
        h.service.preview(
          h.action.applicationId,
          h.action.id,
          { ...h.input, ...extras },
          actor,
        ),
      ).rejects.toThrow();
      expect(
        PayloadOperatorCommandSchema.safeParse({
          type: "capability_autonomy.external_action.preview",
          applicationId: h.action.applicationId,
          actionId: h.action.id,
          input: { ...h.input, ...extras },
        }).success,
      ).toBe(false);
    }
    expect(h.get).not.toHaveBeenCalled();
    expect(h.preview).not.toHaveBeenCalled();
  });
  it.each([
    "request_digest",
    "request_schema",
    "revision_scope",
    "revision_id",
    "revision_number",
    "revision_digest",
    "frozen_copy",
    "metadata",
    "duplicate_ids",
    "too_many_ids",
  ])("refuses canonical %s corruption", async (kind) => {
    const h = harness();
    if (kind === "request_digest")
      h.action.requestSha256 = h.input.expectedRequestSha256 = "b".repeat(64);
    if (kind === "request_schema") h.action.request = { forged: true };
    if (kind === "revision_scope")
      h.request.revision.applicationId = ApplicationIdSchema.parse(
        "33333333-3333-4333-8333-333333333333",
      );
    if (kind === "revision_id")
      h.revision.packageId = "33333333-3333-4333-8333-333333333333";
    if (kind === "revision_number") h.revision.revision = 2;
    if (kind === "revision_digest") h.revision.sha256 = "b".repeat(64);
    if (kind === "frozen_copy")
      h.request.revision.copy = "Different frozen content";
    if (kind === "metadata") h.revision.createdBy = "different-author";
    if (["duplicate_ids", "too_many_ids"].includes(kind)) {
      h.revision.sourceEvidenceIds = Array.from(
        { length: kind === "duplicate_ids" ? 2 : 201 },
        () => h.revision.sourceEvidenceIds[0]!,
      );
      h.revision.sha256 = socialExportPackageSha256(h.revision);
      h.request.revision = structuredClone(h.revision);
      h.request.revisionSha256 = h.revision.sha256;
    }
    if (!["request_digest"].includes(kind)) {
      h.action.request = h.request as never;
      if (kind === "request_schema") h.action.request = { forged: true };
      h.action.requestSha256 = h.input.expectedRequestSha256 = canonicalSha256(
        h.action.request,
      );
    }
    await expect(
      h.service.preview(h.action.applicationId, h.action.id, h.input, actor),
    ).rejects.toBeInstanceOf(ExternalActionAutonomyIntegrityError);
    expect(h.preview).not.toHaveBeenCalled();
  });
  it("preserves denials, never lowers recorded high risk and propagates backend failures", async () => {
    const h = harness();
    h.action.riskClass = 4;
    h.preview.mockResolvedValueOnce({
      disposition: "deny",
      reasons: ["evidence_reference_unavailable"],
      policyRevisionId: null,
      policySha256: null,
      constraints: {},
    } as never);
    expect(
      (
        await h.service.preview(
          h.action.applicationId,
          h.action.id,
          h.input,
          actor,
        )
      ).evaluation.disposition,
    ).toBe("deny");
    const failure = new Error("Backend unavailable");
    h.getRevision.mockRejectedValueOnce(failure);
    await expect(
      h.service.preview(h.action.applicationId, h.action.id, h.input, actor),
    ).rejects.toBe(failure);
    h.getRevision.mockResolvedValueOnce(null as never);
    await expect(
      h.service.preview(h.action.applicationId, h.action.id, h.input, actor),
    ).rejects.toBeInstanceOf(ExternalActionAutonomyIntegrityError);
  });
  it.each(["missing", "malformed"])(
    "treats a %s pinned revision as persisted corruption, not a caller error",
    async (kind) => {
      const h = harness();
      const cause =
        kind === "missing"
          ? new SocialExportNotFoundError("Pinned revision missing")
          : z.string().safeParse(null).error!;
      h.getRevision.mockRejectedValueOnce(cause);
      await expect(
        h.service.preview(h.action.applicationId, h.action.id, h.input, actor),
      ).rejects.toMatchObject({
        name: "ExternalActionAutonomyIntegrityError",
        cause,
      });
      expect(h.preview).not.toHaveBeenCalled();
    },
  );
  it("rejects envelopes that lower conservatism, leak fields or claim authority", async () => {
    const h = harness();
    const result = await h.service.preview(
      h.action.applicationId,
      h.action.id,
      h.input,
      actor,
    );
    for (const corrupt of [
      { ...result, dispatchPermissionGranted: true },
      { ...result, copy: "private" },
      { ...result, proposal: { ...result.proposal, riskClass: 1 } },
      { ...result, proposal: { ...result.proposal, audienceSize: 1 } },
      { ...result, proposal: { ...result.proposal, reversible: true } },
    ])
      expect(
        ExternalActionAutonomyPreviewResultSchema.safeParse(corrupt).success,
      ).toBe(false);
  });
});
