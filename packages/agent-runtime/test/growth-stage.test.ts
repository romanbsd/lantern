import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExternalAction } from "@lantern/company-model";
import {
  GooglePlayPublicationActionRequestSchema,
  googlePlayListingPublicationCapability,
} from "@lantern/contracts";
import {
  PostgresGrowthStageStore,
  PostgresStoreConversionPlanStore,
  PostgresExternalActionStore,
  ExternalActionApprovalStateError,
  canonicalSha256,
  type DatabaseClient,
} from "@lantern/db";
import { deterministicUuid } from "@lantern/core";
import { growthStageFixture } from "../../../test-support/growth-stage-fixture.js";
import { GrowthStageService } from "../src/growth-stage.js";
import { proposeGooglePlayPublication } from "../src/google-play-publication-proposal.js";

vi.mock("../src/google-play-publication-proposal.js", () => ({
  proposeGooglePlayPublication: vi.fn(),
}));
afterEach(() => vi.restoreAllMocks());
function setup() {
  const { review } = growthStageFixture();
  const request = GooglePlayPublicationActionRequestSchema.parse({
    connectionId: review.connectionId,
    packageName: review.proposal!.externalAppId,
    proposal: review.proposal,
    previewDiff: review.proposal!.diff,
  });
  const action: ExternalAction = {
    type: "external_action",
    schemaVersion: "1.0.0",
    createdAt: "2026-09-15T00:00:00Z",
    createdBy: { kind: "human", id: "operator" },
    traceId: randomUUID(),
    causationId: null,
    correlationId: null,
    provenance: [],
    runId: null,
    riskClass: 2,
    idempotencyKey: "listing-publication-approval",
    approvalId: randomUUID(),
    providerReference: null,
    id: randomUUID(),
    applicationId: review.applicationId,
    companyId: review.companyId,
    capability: googlePlayListingPublicationCapability,
    status: "pending_approval",
    request: JSON.parse(JSON.stringify(request)) as ExternalAction["request"],
    requestSha256: canonicalSha256(request),
  };
  const sql = vi.fn().mockResolvedValue([]);
  const load = vi
    .spyOn(PostgresGrowthStageStore.prototype, "review")
    .mockResolvedValue(review);
  const bind = vi
    .spyOn(PostgresStoreConversionPlanStore.prototype, "bind")
    .mockResolvedValue(review.experiment!);
  const resolve = vi
    .spyOn(PostgresExternalActionStore.prototype, "resolve")
    .mockImplementation(
      async (_app, _id, _status, _actor, _reason, _after, before) => {
        await before?.(sql as never, action, "approved");
        action.status = "approved";
        return action;
      },
    );
  vi.mocked(proposeGooglePlayPublication).mockReset().mockResolvedValue(action);
  const audit = vi.fn().mockResolvedValue(undefined);
  const service = new GrowthStageService(
    { sql } as unknown as DatabaseClient,
    audit,
  );
  const input = { stageSha256: review.stageSha256!, requestId: randomUUID() };
  return { review, action, load, bind, resolve, audit, service, input, sql };
}

describe("one exact pilot stage approval", () => {
  it("binds the reviewed plan, proposes exact publication and resolves it through the authoritative guard", async () => {
    const f = setup();
    expect(
      await f.service.approve(f.review.applicationId, f.input, {
        kind: "human",
        id: "operator",
      }),
    ).toMatchObject({ actionId: f.action.id, status: "approved" });
    expect(f.bind).toHaveBeenCalledWith(
      f.review.applicationId,
      f.review.experiment!.id,
      f.review.experiment!.storeConversionPlan!.planSha256,
      {
        type: "operator",
        id: "operator",
        requestId: deterministicUuid(
          `growth-stage:${f.input.stageSha256}:bind`,
        ),
      },
      {
        listingProposalId: f.review.proposal!.id,
        targetContentSha256: f.review.proposal!.targetContentSha256,
      },
    );
    expect(proposeGooglePlayPublication).toHaveBeenCalledWith(
      expect.anything(),
      f.review.applicationId,
      {
        connectionId: f.review.connectionId,
        proposalId: f.review.proposal!.id,
        requestId: `growth-stage:${f.input.stageSha256}`,
      },
      { kind: "human", id: "operator" },
    );
    expect(f.resolve).toHaveBeenCalledOnce();
    expect(f.audit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        eventType: "growth_stage.approved",
        actor: { kind: "human", id: "operator" },
      }),
    );
  });
  it.each([
    "changed_digest",
    "foreign_application",
    "publishing_off",
    "service_without_policy",
  ])("refuses %s before any mutation", async (reason) => {
    const f = setup();
    if (reason === "changed_digest") f.input.stageSha256 = "f".repeat(64);
    if (reason === "publishing_off") {
      f.review.state = "blocked";
      f.review.blockers = ["Publishing is off."];
    }
    const applicationId =
      reason === "foreign_application" ? randomUUID() : f.review.applicationId;
    const actor = {
      kind:
        reason === "service_without_policy"
          ? ("service" as const)
          : ("human" as const),
      id: "operator",
    };
    await expect(
      f.service.approve(applicationId, f.input, actor),
    ).rejects.toThrow();
    expect(f.bind).not.toHaveBeenCalled();
    expect(proposeGooglePlayPublication).not.toHaveBeenCalled();
    expect(f.resolve).not.toHaveBeenCalled();
    expect(f.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "growth_stage.approval_refused",
        level: "warn",
      }),
    );
  });
  it("rechecks stage identity before resolving approval, preserving a staged but unapproved action on drift", async () => {
    const f = setup();
    f.load
      .mockResolvedValueOnce(f.review)
      .mockResolvedValue({ ...f.review, stageSha256: "d".repeat(64) });
    await expect(
      f.service.approve(f.review.applicationId, f.input, {
        kind: "human",
        id: "operator",
      }),
    ).rejects.toThrow("stage changed");
    expect(f.bind).toHaveBeenCalledOnce();
    expect(f.action.status).toBe("pending_approval");
  });
  it("keeps internal receipt and external intent identity across partial preparation failure", async () => {
    const f = setup();
    vi.mocked(proposeGooglePlayPublication)
      .mockRejectedValueOnce(new Error("fixture persistence unavailable"))
      .mockResolvedValueOnce(f.action);
    await expect(
      f.service.approve(f.review.applicationId, f.input, {
        kind: "human",
        id: "operator",
      }),
    ).rejects.toThrow("persistence unavailable");
    expect(f.resolve).not.toHaveBeenCalled();
    await f.service.approve(
      f.review.applicationId,
      { ...f.input, requestId: randomUUID() },
      { kind: "human", id: "operator" },
    );
    expect(f.bind.mock.calls[0]?.[3].requestId).toBe(
      f.bind.mock.calls[1]?.[3].requestId,
    );
    expect(vi.mocked(proposeGooglePlayPublication).mock.calls[0]?.[2]).toEqual(
      vi.mocked(proposeGooglePlayPublication).mock.calls[1]?.[2],
    );
    expect(f.resolve).toHaveBeenCalledOnce();
  });
  it("reconciles a concurrent exact approval instead of reporting a spurious failure", async () => {
    const f = setup();
    f.resolve.mockImplementationOnce(async () => {
      throw new ExternalActionApprovalStateError(
        "External action changed during guarded resolution",
      );
    });
    f.load.mockResolvedValueOnce(f.review).mockResolvedValue({
      ...f.review,
      actionId: f.action.id,
      actionStatus: "approved",
      state: "executing",
    });
    vi.spyOn(PostgresExternalActionStore.prototype, "get").mockResolvedValue({
      ...f.action,
      status: "approved",
    });
    await expect(
      f.service.approve(f.review.applicationId, f.input, {
        kind: "human",
        id: "operator",
      }),
    ).resolves.toMatchObject({ actionId: f.action.id, status: "approved" });
    expect(f.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "growth_stage.approval_reconciled",
      }),
    );
    expect(proposeGooglePlayPublication).toHaveBeenCalledOnce();
  });
  it.each(["approved", "executing", "reconciling", "succeeded"])(
    "does not replay provider work already %s",
    async (status) => {
      const f = setup();
      Object.assign(f.review, {
        actionId: f.action.id,
        actionStatus: status,
        state: status === "succeeded" ? "awaiting_publication" : "executing",
      });
      await expect(
        f.service.approve(f.review.applicationId, f.input, {
          kind: "human",
          id: "operator",
        }),
      ).resolves.toMatchObject({ actionId: f.action.id, status });
      expect(f.bind).not.toHaveBeenCalled();
      expect(proposeGooglePlayPublication).not.toHaveBeenCalled();
      expect(f.resolve).not.toHaveBeenCalled();
    },
  );
  it("uses explicit service attribution only when the app permits automatic stages", async () => {
    const f = setup();
    expect(
      await f.service.advanceAutomatic(f.review.applicationId, {
        listingProposalId: f.review.proposal!.id,
        experimentId: f.review.experiment!.id,
      }),
    ).toBeNull();
    expect(f.bind).not.toHaveBeenCalled();
    f.review.requireStageApproval = false;
    await f.service.advanceAutomatic(f.review.applicationId, {
      listingProposalId: f.review.proposal!.id,
      experimentId: f.review.experiment!.id,
    });
    expect(proposeGooglePlayPublication).toHaveBeenCalledWith(
      expect.anything(),
      f.review.applicationId,
      expect.anything(),
      { kind: "service", id: "growth-mission" },
    );
    expect(f.resolve.mock.calls[0]?.[3]).toBe("service:growth-mission");
    expect(f.audit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        actor: { kind: "service", id: "growth-mission" },
        metadata: expect.objectContaining({ automatic: true }),
      }),
    );
  });
  it("will not automatically switch to another prepared experiment", async () => {
    const f = setup();
    f.review.requireStageApproval = false;
    expect(
      await f.service.advanceAutomatic(f.review.applicationId, {
        listingProposalId: f.review.proposal!.id,
        experimentId: randomUUID(),
      }),
    ).toBeNull();
    expect(f.bind).not.toHaveBeenCalled();
    expect(f.resolve).not.toHaveBeenCalled();
  });
});
