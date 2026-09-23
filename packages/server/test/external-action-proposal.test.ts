import { describe, expect, it, vi } from "vitest";
import type { ExternalAction } from "@lantern/company-model";
import {
  findExternalActionReplay,
  proposeAndAuditExternalAction,
  proposeExternalAction,
} from "../src/external-action-proposal.js";

function action(overrides: Partial<ExternalAction> = {}): ExternalAction {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    type: "external_action",
    schemaVersion: "1.0.0",
    companyId: "22222222-2222-4222-8222-222222222222",
    applicationId: "33333333-3333-4333-8333-333333333333",
    createdAt: "2026-09-23T12:00:00.000Z",
    createdBy: { kind: "human", id: "operator-1" },
    traceId: "44444444-4444-4444-8444-444444444444",
    causationId: null,
    correlationId: null,
    provenance: [],
    runId: null,
    capability: "social.mastodon.publish",
    riskClass: 2,
    status: "pending_approval",
    request: { connectionId: "conn-1", packageId: "pkg-1" },
    requestSha256: "a".repeat(64),
    idempotencyKey: "social-publication:deadbeef",
    approvalId: "55555555-5555-4555-8555-555555555555",
    providerReference: null,
    ...overrides,
  };
}

describe("findExternalActionReplay", () => {
  it("returns the stored action when isSameRequest accepts it", async () => {
    const existing = action();
    const externalActions = {
      findByIdempotencyKey: vi.fn(async () => existing),
    };

    const replay = await findExternalActionReplay({
      externalActions,
      applicationId: existing.applicationId,
      capability: existing.capability,
      idempotencyKey: existing.idempotencyKey,
      isSameRequest: () => true,
    });

    expect(replay).toBe(existing);
    expect(externalActions.findByIdempotencyKey).toHaveBeenCalledWith(
      existing.applicationId,
      existing.capability,
      existing.idempotencyKey,
    );
  });

  it("returns null when nothing is stored", async () => {
    const replay = await findExternalActionReplay({
      externalActions: {
        findByIdempotencyKey: vi.fn(async () => null),
      },
      applicationId: "33333333-3333-4333-8333-333333333333",
      capability: "social.mastodon.publish",
      idempotencyKey: "missing",
      isSameRequest: () => true,
    });

    expect(replay).toBeNull();
  });

  it("returns null when the stored action is a different logical request", async () => {
    const existing = action();
    const replay = await findExternalActionReplay({
      externalActions: {
        findByIdempotencyKey: vi.fn(async () => existing),
      },
      applicationId: existing.applicationId,
      capability: existing.capability,
      idempotencyKey: existing.idempotencyKey,
      isSameRequest: () => false,
    });

    expect(replay).toBeNull();
  });
});

describe("proposeExternalAction", () => {
  it("forwards notBefore and guard to propose", async () => {
    const proposed = action();
    const guard = vi.fn(async () => undefined);
    const externalActions = {
      propose: vi.fn(async () => proposed),
    };

    await proposeExternalAction({
      externalActions,
      action: proposed,
      notBefore: "2026-09-24T00:00:00.000Z",
      guard,
    });

    expect(externalActions.propose).toHaveBeenCalledWith(
      proposed,
      "2026-09-24T00:00:00.000Z",
      guard,
    );
  });

  it("omits optional args when not provided", async () => {
    const proposed = action();
    const externalActions = {
      propose: vi.fn(async () => proposed),
    };

    await proposeExternalAction({
      externalActions,
      action: proposed,
    });

    expect(externalActions.propose).toHaveBeenCalledWith(proposed);
  });
});

describe("proposeAndAuditExternalAction", () => {
  it("persists the action and writes one audit event", async () => {
    const proposed = action({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
    const externalActions = {
      propose: vi.fn(async () => proposed),
    };
    const audit = vi.fn(async () => undefined);

    const stored = await proposeAndAuditExternalAction({
      externalActions,
      audit,
      action: proposed,
      auditEventType: "social_publisher.publication_proposed",
      auditMessage: "Official Mastodon publication proposed",
      companyId: proposed.companyId,
      applicationId: proposed.applicationId,
      actorId: "operator-1",
      auditMetadata: (candidate) => ({
        actionId: candidate.id,
        requestSha256: candidate.requestSha256,
      }),
    });

    expect(stored).toBe(proposed);
    expect(externalActions.propose).toHaveBeenCalledWith(proposed);
    expect(audit).toHaveBeenCalledWith({
      eventType: "social_publisher.publication_proposed",
      message: "Official Mastodon publication proposed",
      companyId: proposed.companyId,
      applicationId: proposed.applicationId,
      actor: { kind: "human", id: "operator-1" },
      metadata: {
        actionId: proposed.id,
        requestSha256: proposed.requestSha256,
      },
    });
  });

  it("forwards notBefore and guard when they are present", async () => {
    const proposed = action();
    const guard = vi.fn(async () => undefined);
    const externalActions = {
      propose: vi.fn(async () => proposed),
    };
    const audit = vi.fn(async () => undefined);

    await proposeAndAuditExternalAction({
      externalActions,
      audit,
      action: proposed,
      notBefore: "2026-09-24T00:00:00.000Z",
      guard,
      auditEventType: "social_publisher.publication_proposed",
      auditMessage: "Official Mastodon publication proposed",
      companyId: proposed.companyId,
      applicationId: proposed.applicationId,
      actorId: "operator-1",
      auditMetadata: () => ({}),
    });

    expect(externalActions.propose).toHaveBeenCalledWith(
      proposed,
      "2026-09-24T00:00:00.000Z",
      guard,
    );
    expect(audit).toHaveBeenCalledOnce();
  });
});
