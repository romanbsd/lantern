import { ApplicationIdSchema, MoneyMicrosSchema } from "@lantern/contracts";
import { randomUUID } from "node:crypto";
import type {
  CapabilityActionPreview,
  CapabilityAutonomyPolicyBody,
  CapabilityAutonomyPolicyRevision,
  AutonomyEvidenceSnapshot,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import { CapabilityAutonomyNotFoundError } from "@lantern/db";
import { createLogger, type AuditRecorderEvent } from "@lantern/observability";
import { describe, expect, it, vi } from "vitest";
import {
  CapabilityAutonomyService,
  type CapabilityAutonomyStore,
} from "../src/capability-autonomy-service.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const now = () => new Date("2026-06-01T12:00:00.000Z");
const human = { kind: "human", id: "operator-1" } as const;

const policy: CapabilityAutonomyPolicyBody = {
  capability: "social.publish",
  actionType: "mastodon_post",
  autonomyLevel: "low_risk_execute",
  maxRiskClass: 1,
  reversibleOnly: true,
  permittedAudienceClasses: ["existing_users"],
  maxAudienceSize: null,
  timeWindows: null,
  maxSpendPerActionMicros: MoneyMicrosSchema.parse("0"),
  rollingSpendCeiling: null,
  evidence: { minimumCount: 1, maxAgeSeconds: 3600 },
  effectiveFrom: "2026-01-01T00:00:00.000Z",
  expiresAt: "2027-01-01T00:00:00.000Z",
};

const revision: CapabilityAutonomyPolicyRevision = {
  id: randomUUID(),
  applicationId,
  version: 1,
  status: "active",
  policy,
  policySha256: canonicalSha256(policy),
  requestId: randomUUID(),
  requestSha256: "c".repeat(64),
  supersedesRevisionId: null,
  createdBy: human,
  creationReason: "start small",
  createdAt: "2026-01-01T00:00:00.000Z",
  activatedBy: human,
  activationReason: "reviewed",
  activatedAt: "2026-01-01T00:00:00.000Z",
  retiredBy: null,
  retirementReason: null,
  retiredAt: null,
};

const proposal: CapabilityActionPreview = {
  capability: "social.publish",
  actionType: "mastodon_post",
  impactClass: "external_mutation",
  riskClass: 1,
  reversible: true,
  proposedSpendMicros: MoneyMicrosSchema.parse("0"),
  audienceClass: "existing_users",
  evidence: [{ id: "66666666-6666-4666-8666-666666666666" }],
};

function harness(emergencyStop: () => Promise<boolean> = async () => false) {
  const store = {
    createDraft: vi.fn(async () => ({
      result: { revision: { ...revision, status: "draft" as const } },
      replayed: false,
    })),
    setKill: vi.fn(async () => ({
      result: { control: { killed: true } },
      replayed: true,
    })),
    evaluationContext: vi.fn(
      async (): Promise<{
        externalActionsEnabled: boolean;
        capabilityKilled: boolean;
        killControl: null;
        activeRevisions: CapabilityAutonomyPolicyRevision[];
        evidenceSnapshot?: AutonomyEvidenceSnapshot;
      } | null> => ({
        externalActionsEnabled: true,
        capabilityKilled: false,
        killControl: null,
        activeRevisions: [revision],
        evidenceSnapshot: {
          source: "canonical_public_evidence",
          available: true,
          applicationId,
          capability: proposal.capability,
          actionType: proposal.actionType,
          asOf: now().toISOString(),
          dispatchPermissionGranted: false,
          unavailableIds: [],
          references: [
            {
              id: proposal.evidence[0]!.id,
              observedAt: "2026-06-01T11:30:00.000Z",
              expiresAt: null,
              contentSha256: "d".repeat(64),
            },
          ],
        },
      }),
    ),
    listRevisions: vi.fn(async () => []),
    applicationExists: vi.fn(async () => true),
  };
  const events: AuditRecorderEvent[] = [];
  const service = new CapabilityAutonomyService(
    store as unknown as CapabilityAutonomyStore,
    async (event) => {
      events.push(event);
    },
    emergencyStop,
    now,
  );
  return { store, events, service };
}

describe("CapabilityAutonomyService", () => {
  it("digests the logical command and audits the stored result", async () => {
    const { store, events, service } = harness();
    const requestId = randomUUID();
    const input = { requestId, policy, reason: "start small" };
    await service.createDraft(applicationId, input, human);
    await service.createDraft(applicationId, input, human);
    await service.createDraft(
      applicationId,
      { ...input, reason: "different" },
      human,
    );

    const calls = store.createDraft.mock.calls as unknown as [
      { requestSha256: string; policySha256: string; now: string },
    ][];
    const expected = canonicalSha256({
      command: "create_draft",
      applicationId,
      actor: human,
      policy,
      reason: "start small",
    });
    expect(calls[0]?.[0].requestSha256).toBe(expected);
    expect(calls[1]?.[0].requestSha256).toBe(expected);
    expect(calls[2]?.[0].requestSha256).not.toBe(expected);
    expect(calls[0]?.[0].policySha256).toBe(canonicalSha256(policy));
    expect(calls[0]?.[0].now).toBe("2026-06-01T12:00:00.000Z");
    expect(events[0]).toMatchObject({
      eventType: "capability_autonomy.draft_created",
      level: "info",
      applicationId,
      actor: human,
      metadata: {
        revisionId: revision.id,
        policySha256: revision.policySha256,
        requestId,
        replayed: false,
      },
    });
  });

  it("refuses wildcards and forged actors before the store", async () => {
    const { store, events, service } = harness();
    await expect(
      service.createDraft(
        applicationId,
        {
          requestId: randomUUID(),
          policy: { ...policy, capability: "social.*" },
          reason: "broad",
        },
        human,
      ),
    ).rejects.toThrow();
    await expect(
      service.createDraft(
        applicationId,
        { requestId: randomUUID(), policy, reason: "forged" },
        { kind: "root", id: "x" } as never,
      ),
    ).rejects.toThrow();
    expect(store.createDraft).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("audits kills at warn with their reason and propagates replay", async () => {
    const { events, service } = harness();
    const requestId = randomUUID();
    const result = await service.setKill(
      applicationId,
      "social.publish",
      { requestId, killed: true, reason: "complaints" },
      human,
    );
    expect(result).toEqual({ control: { killed: true }, replayed: true });
    expect(events).toEqual([
      expect.objectContaining({
        eventType: "capability_autonomy.capability_killed",
        level: "warn",
        metadata: {
          capability: "social.publish",
          killed: true,
          reason: "complaints",
          requestId,
          replayed: true,
        },
      }),
    ]);
  });

  it("previews at the server clock and refuses a caller clock", async () => {
    const { store, service } = harness();
    const evaluation = await service.preview(applicationId, proposal);
    expect(evaluation.disposition).toBe("authorize_without_approval");
    expect(evaluation.constraints.effective).toHaveProperty(
      "requestedAt",
      "2026-06-01T12:00:00.000Z",
    );
    await expect(
      service.preview(applicationId, {
        ...proposal,
        requestedAt: "2026-01-01T00:00:00.000Z",
      } as CapabilityActionPreview),
    ).rejects.toThrow();
    expect(store.evaluationContext).toHaveBeenCalledTimes(1);
  });

  it("logs preview scope and structured service attribution without writing audit state", async () => {
    const { store } = harness();
    const logger = createLogger({ service: "preview-test", level: "silent" });
    const log = vi.spyOn(logger, "info");
    const audit = vi.fn(async () => {});
    const service = new CapabilityAutonomyService(
      store as unknown as CapabilityAutonomyStore,
      audit,
      async () => false,
      now,
      logger,
    );
    await service.preview(applicationId, proposal);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "capability_autonomy.preview_evaluated",
        applicationId,
        actor: { kind: "service", id: "capability-autonomy-service" },
        capability: proposal.capability,
        actionType: proposal.actionType,
        disposition: "authorize_without_approval",
      }),
      expect.any(String),
    );
    expect(audit).not.toHaveBeenCalled();
    expect(store.createDraft).not.toHaveBeenCalled();
    expect(store.setKill).not.toHaveBeenCalled();
  });

  it("fails closed on emergency stop and its errors", async () => {
    const stopped = harness(async () => true);
    expect(
      (await stopped.service.preview(applicationId, proposal)).disposition,
    ).toBe("deny");
    const broken = harness(async () => {
      throw new Error("stop source down");
    });
    await expect(
      broken.service.preview(applicationId, proposal),
    ).rejects.toThrow("stop source down");
  });

  it("reports missing applications and bad history limits", async () => {
    const { store, service } = harness();
    store.evaluationContext.mockResolvedValueOnce(null);
    await expect(
      service.preview(applicationId, proposal),
    ).rejects.toBeInstanceOf(CapabilityAutonomyNotFoundError);
    await expect(
      service.history(applicationId, "social.publish", "mastodon_post", 201),
    ).rejects.toThrow();
    store.applicationExists.mockResolvedValueOnce(false);
    await expect(
      service.history(applicationId, "social.publish", "mastodon_post", 10),
    ).rejects.toBeInstanceOf(CapabilityAutonomyNotFoundError);
    expect(store.listRevisions).not.toHaveBeenCalled();
  });
});
