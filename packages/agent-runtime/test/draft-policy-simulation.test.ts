import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApplicationIdSchema,
  MoneyMicrosSchema,
  CapabilityAutonomyPolicyRevisionSchema,
  DraftPolicySimulationResultSchema,
  type DraftPolicySimulationInput,
  type CapabilityKillControl,
  type AutonomyEvidenceSnapshot,
} from "@lantern/contracts";
import { createLogger } from "@lantern/observability";
import { evaluateCapabilityAutonomy } from "@lantern/core";
import {
  CapabilityAutonomyNotFoundError,
  CapabilityAutonomyTransitionError,
} from "@lantern/db";
import {
  CapabilityAutonomyService,
  CapabilityAutonomySimulationConflictError,
  type CapabilityAutonomyStore,
} from "../src/capability-autonomy-service.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const now = "2026-06-01T12:00:00.000Z";
const draft = CapabilityAutonomyPolicyRevisionSchema.parse({
  id: "22222222-2222-4222-8222-222222222222",
  applicationId,
  version: 2,
  status: "draft",
  policy: {
    capability: "social.publish",
    actionType: "mastodon_post",
    autonomyLevel: "low_risk_execute",
    maxRiskClass: 1,
    reversibleOnly: true,
    permittedAudienceClasses: ["existing_users"],
    maxAudienceSize: 10,
    timeWindows: null,
    maxSpendPerActionMicros: "0",
    rollingSpendCeiling: null,
    evidence: { minimumCount: 1, maxAgeSeconds: 3600 },
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    expiresAt: "2027-01-01T00:00:00.000Z",
  },
  policySha256: "a".repeat(64),
  requestId: "33333333-3333-4333-8333-333333333333",
  requestSha256: "b".repeat(64),
  supersedesRevisionId: null,
  createdBy: { kind: "human", id: "operator" },
  creationReason: "Pilot",
  createdAt: "2026-01-01T00:00:00.000Z",
  activatedBy: null,
  activationReason: null,
  activatedAt: null,
  retiredBy: null,
  retirementReason: null,
  retiredAt: null,
});
const active = {
  ...draft,
  id: "44444444-4444-4444-8444-444444444444",
  version: 1,
  status: "active" as const,
  policySha256: "c".repeat(64),
  policy: { ...draft.policy, autonomyLevel: "propose" as const },
};
const input: DraftPolicySimulationInput = {
  requestId: "55555555-5555-4555-8555-555555555555",
  expectedPolicySha256: draft.policySha256,
  proposal: {
    capability: "social.publish",
    actionType: "mastodon_post",
    impactClass: "external_mutation",
    riskClass: 1,
    reversible: true,
    proposedSpendMicros: MoneyMicrosSchema.parse("0"),
    audienceClass: "existing_users",
    audienceSize: 10,
    evidence: [{ id: "66666666-6666-4666-8666-666666666666" }],
  },
};
const actor = { kind: "human", id: "operator" } as const;

describe("saved draft counterfactual simulation", () => {
  let context: {
    activeRevisions: (typeof active)[];
    capabilityKilled: boolean;
    externalActionsEnabled: boolean;
    killControl: CapabilityKillControl | null;
    evidenceSnapshot?: AutonomyEvidenceSnapshot;
  };
  let store: CapabilityAutonomyStore;
  const audit = vi.fn();
  const stop = vi.fn(async () => false);
  const clock = vi.fn(() => new Date(now));
  let service: CapabilityAutonomyService;
  beforeEach(() => {
    vi.clearAllMocks();
    stop.mockResolvedValue(false);
    context = {
      activeRevisions: [active],
      capabilityKilled: false,
      externalActionsEnabled: true,
      killControl: null,
      evidenceSnapshot: {
        source: "canonical_public_evidence",
        available: true,
        applicationId,
        capability: input.proposal.capability,
        actionType: input.proposal.actionType,
        asOf: now,
        dispatchPermissionGranted: false,
        unavailableIds: [],
        references: [
          {
            id: input.proposal.evidence[0]!.id,
            observedAt: "2026-06-01T11:30:00.000Z",
            expiresAt: null,
            contentSha256: "d".repeat(64),
          },
        ],
      },
    };
    store = {
      createDraft: vi.fn<CapabilityAutonomyStore["createDraft"]>(),
      activate: vi.fn<CapabilityAutonomyStore["activate"]>(),
      retire: vi.fn<CapabilityAutonomyStore["retire"]>(),
      setKill: vi.fn<CapabilityAutonomyStore["setKill"]>(),
      getRevision: vi.fn(async () => structuredClone(draft)),
      evaluationContext: vi.fn(async () => context),
      listRevisions: vi.fn(async () => []),
      applicationExists: vi.fn(async () => true),
    };
    service = new CapabilityAutonomyService(
      store,
      audit,
      stop,
      clock,
      createLogger({ service: "test", level: "silent" }),
    );
  });
  it("compares the same action and clock without mutating any draft, ledger or authority", async () => {
    const before = structuredClone({ draft, active, context });
    const result = await service.simulateDraft(
      applicationId,
      draft.id,
      input,
      actor,
    );
    expect(result.currentEvaluation.disposition).toBe("require_approval");
    expect(result.draftEvaluation.reasons).toEqual(["within_policy"]);
    expect(result).toMatchObject({
      mode: "draft_policy_simulation",
      advisoryOnly: true,
      requestId: input.requestId,
      draftRevision: { status: "draft" },
      limitations: {
        dispatchPermissionGranted: false,
        rollingSpendChecked: false,
        evidenceSource: "canonical_public_evidence",
      },
    });
    expect(result.currentEvaluation.constraints.effective).toMatchObject({
      requestedAt: now,
    });
    expect(result.draftEvaluation.constraints.effective).toMatchObject({
      requestedAt: now,
    });
    expect(clock).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
    expect({ draft, active, context }).toEqual(before);
    for (const mutation of [
      store.createDraft,
      store.activate,
      store.retire,
      store.setKill,
      audit,
    ])
      expect(mutation).not.toHaveBeenCalled();
    // Actual evaluation of an inactive draft remains a denial outside simulation.
    expect(
      evaluateCapabilityAutonomy({
        applicationId,
        proposal: result.proposal,
        activeRevisions: [draft],
        capabilityKilled: false,
        applicationControls: { externalActionsEnabled: true },
        platformEmergencyStop: false,
      }).reasons,
    ).toContain("policy_not_active");
  });
  it.each(["platform", "application", "capability"])(
    "preserves the %s stop in both evaluations",
    async (gate) => {
      if (gate === "platform") stop.mockResolvedValue(true);
      if (gate === "application") context.externalActionsEnabled = false;
      if (gate === "capability") {
        context.capabilityKilled = true;
        context.killControl = {
          applicationId: draft.applicationId,
          capability: draft.policy.capability,
          killed: true,
          reason: "Operator stop",
          actor,
          requestId: input.requestId,
          createdAt: now,
          updatedAt: now,
        };
      }
      const result = await service.simulateDraft(
        applicationId,
        draft.id,
        input,
        actor,
      );
      expect(result.currentEvaluation.disposition).toBe("deny");
      expect(result.draftEvaluation.disposition).toBe("deny");
    },
  );
  it("fails closed when the global stop cannot be read", async () => {
    stop.mockRejectedValueOnce(new Error("Stop unavailable"));
    await expect(
      service.simulateDraft(applicationId, draft.id, input, actor),
    ).rejects.toThrow("Stop unavailable");
  });
  it("refuses a missing hydration port rather than trusting request evidence", async () => {
    delete context.evidenceSnapshot;
    const result = await service.simulateDraft(
      applicationId,
      draft.id,
      input,
      actor,
    );
    expect(result.currentEvaluation.disposition).toBe("deny");
    expect(result.draftEvaluation.disposition).toBe("deny");
    expect(result.draftEvaluation.reasons).toContain(
      "evidence_snapshot_unavailable",
    );
    expect(result.proposal.evidence).toEqual([]);
    expect(result.evidenceSnapshot.unavailableIds).toEqual(
      input.proposal.evidence.map(({ id }) => id),
    );
    expect(audit).not.toHaveBeenCalled();
  });
  it.each([
    "application",
    "capability",
    "action",
    "clock",
    "extra",
    "missing",
    "future",
    "expired",
    "digest",
  ])("fails closed on a corrupted %s hydration context", async (field) => {
    const snapshot = context.evidenceSnapshot!;
    if (field === "application")
      snapshot.applicationId = ApplicationIdSchema.parse(
        "77777777-7777-4777-8777-777777777777",
      );
    if (field === "capability") snapshot.capability = "other.read";
    if (field === "action") snapshot.actionType = "other";
    if (field === "clock") snapshot.asOf = "2026-06-01T12:00:01.000Z";
    if (field === "extra")
      snapshot.unavailableIds = ["77777777-7777-4777-8777-777777777777"];
    if (field === "missing") snapshot.references = [];
    if (field === "future")
      snapshot.references[0]!.observedAt = "2026-06-01T12:00:01.000Z";
    if (field === "expired") snapshot.references[0]!.expiresAt = now;
    if (field === "digest") snapshot.references[0]!.contentSha256 = "invalid";
    await expect(
      service.simulateDraft(applicationId, draft.id, input, actor),
    ).rejects.toThrow(
      /canonical autonomy evidence|Canonical autonomy evidence/,
    );
    expect(audit).not.toHaveBeenCalled();
    expect(store.activate).not.toHaveBeenCalled();
  });
  it("uses canonical age and refuses caller timestamps before reading state", async () => {
    context.evidenceSnapshot!.references[0]!.observedAt =
      "2026-05-31T00:00:00.000Z";
    const result = await service.simulateDraft(
      applicationId,
      draft.id,
      input,
      actor,
    );
    expect(result.draftEvaluation.reasons).toContain("evidence_stale");
    expect(result.draftEvaluation.disposition).toBe("require_approval");
    vi.mocked(store.evaluationContext).mockClear();
    await expect(
      service.preview(applicationId, {
        ...input.proposal,
        evidence: [{ id: input.proposal.evidence[0]!.id, observedAt: now }],
      } as never),
    ).rejects.toThrow();
    expect(store.evaluationContext).not.toHaveBeenCalled();
  });
  it("does not authorize a spending draft when rolling accounting is unavailable", async () => {
    vi.mocked(store.getRevision).mockResolvedValueOnce({
      ...draft,
      policy: {
        ...draft.policy,
        autonomyLevel: "bounded_spend",
        maxSpendPerActionMicros: MoneyMicrosSchema.parse("10"),
        rollingSpendCeiling: {
          ceilingMicros: MoneyMicrosSchema.parse("100"),
          periodDays: 30,
        },
      },
    });
    const result = await service.simulateDraft(
      applicationId,
      draft.id,
      input,
      actor,
    );
    expect(result.currentEvaluation.disposition).toBe("require_approval");
    expect(result.draftEvaluation.disposition).toBe("deny");
    expect(result.draftEvaluation.reasons).toEqual([
      "rolling_spend_unavailable",
    ]);
    expect(result.draftEvaluation.constraints).toMatchObject({
      spendMicros: { rollingSpend: { status: "unavailable", snapshot: null } },
    });
    expect(result.limitations).toMatchObject({
      rollingSpendChecked: false,
      dispatchPermissionGranted: false,
    });
    expect(audit).not.toHaveBeenCalled();
    expect(store.activate).not.toHaveBeenCalled();
  });

  it("does not let proposal inputs supply trusted accounting", async () => {
    await expect(
      service.preview(applicationId, {
        ...input.proposal,
        rollingSpendSnapshot: { source: "budget_ledger" },
      } as never),
    ).rejects.toThrow();
    await expect(
      service.simulateDraft(
        applicationId,
        draft.id,
        {
          ...input,
          rollingSpendSnapshot: { source: "budget_ledger" },
        } as never,
        actor,
      ),
    ).rejects.toThrow();
    expect(store.evaluationContext).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
  it("returns missing-current denial while separately simulating the draft", async () => {
    context.activeRevisions = [];
    const result = await service.simulateDraft(
      applicationId,
      draft.id,
      input,
      actor,
    );
    expect(result.currentEvaluation.reasons).toEqual(["policy_missing"]);
    expect(result.draftEvaluation.reasons).toEqual(["within_policy"]);
    expect(result.authorityIncreases).toEqual(["no_active_revision"]);
  });
  it("refuses an ambiguous active baseline rather than describing it as no active policy", async () => {
    context.activeRevisions.push({
      ...active,
      id: "66666666-6666-4666-8666-666666666666",
    });
    await expect(
      service.simulateDraft(applicationId, draft.id, input, actor),
    ).rejects.toBeInstanceOf(CapabilityAutonomySimulationConflictError);
    expect(audit).not.toHaveBeenCalled();
    expect(store.activate).not.toHaveBeenCalled();
  });
  it.each(["scope", "digest", "active", "retired", "missing_application"])(
    "refuses invalid %s state",
    async (failure) => {
      const request = structuredClone(input);
      if (failure === "scope") request.proposal.actionType = "foreign_action";
      if (failure === "digest") request.expectedPolicySha256 = "f".repeat(64);
      if (failure === "active" || failure === "retired")
        vi.mocked(store.getRevision).mockResolvedValueOnce({
          ...draft,
          status: failure,
        });
      if (failure === "missing_application")
        vi.mocked(store.evaluationContext).mockResolvedValueOnce(null);
      const expected =
        failure === "scope" || failure === "missing_application"
          ? CapabilityAutonomyNotFoundError
          : failure === "digest"
            ? CapabilityAutonomySimulationConflictError
            : CapabilityAutonomyTransitionError;
      await expect(
        service.simulateDraft(applicationId, draft.id, request, actor),
      ).rejects.toBeInstanceOf(expected);
      expect(audit).not.toHaveBeenCalled();
      expect(store.activate).not.toHaveBeenCalled();
    },
  );
  it("preserves expired-policy denial when canonical references are unavailable", async () => {
    vi.mocked(store.getRevision).mockResolvedValueOnce({
      ...draft,
      policy: { ...draft.policy, expiresAt: now },
    });
    context.evidenceSnapshot = {
      ...context.evidenceSnapshot!,
      references: [],
      unavailableIds: input.proposal.evidence.map(({ id }) => id),
    };
    const result = await service.simulateDraft(
      applicationId,
      draft.id,
      input,
      actor,
    );
    expect(result.draftEvaluation.reasons).toEqual([
      "policy_expired",
      "evidence_insufficient",
      "evidence_reference_unavailable",
    ]);
  });
  it("rejects caller clocks and policy bodies instead of accepting arbitrary counterfactual authority", async () => {
    await expect(
      service.simulateDraft(
        applicationId,
        draft.id,
        {
          ...input,
          proposal: { ...input.proposal, requestedAt: now },
        } as DraftPolicySimulationInput,
        actor,
      ),
    ).rejects.toThrow();
    expect(store.getRevision).not.toHaveBeenCalled();
  });
  it("rejects result envelopes that misstate scope, stop controls, time or authority", async () => {
    const result = await service.simulateDraft(
      applicationId,
      draft.id,
      input,
      actor,
    );
    for (const corrupted of [
      { ...result, advisoryOnly: false },
      { ...result, applicationId: "66666666-6666-4666-8666-666666666666" },
      {
        ...result,
        controls: { ...result.controls, externalActionsEnabled: false },
      },
      {
        ...result,
        controls: { ...result.controls, capabilityKilled: true },
        currentEvaluation: {
          ...result.currentEvaluation,
          reasons: ["capability_killed"],
        },
        draftEvaluation: {
          ...result.draftEvaluation,
          reasons: ["capability_killed"],
        },
      },
      {
        ...result,
        proposal: {
          ...result.proposal,
          requestedAt: "2026-06-01T12:01:00.000Z",
        },
      },
      {
        ...result,
        limitations: { ...result.limitations, dispatchPermissionGranted: true },
      },
      { ...result, unexpected: true },
      {
        ...result,
        evidenceSnapshot: {
          ...result.evidenceSnapshot,
          applicationId: "77777777-7777-4777-8777-777777777777",
        },
      },
      {
        ...result,
        evidenceSnapshot: {
          ...result.evidenceSnapshot,
          asOf: "2026-06-01T12:00:01.000Z",
        },
      },
      {
        ...result,
        evidenceSnapshot: { ...result.evidenceSnapshot, references: [] },
      },
    ])
      expect(
        DraftPolicySimulationResultSchema.safeParse(corrupted).success,
      ).toBe(false);
    expect(
      DraftPolicySimulationResultSchema.safeParse({
        ...result,
        controls: {
          ...result.controls,
          capabilityKillRequestId: input.requestId,
        },
      }).success,
    ).toBe(true); // A resumed kill control retains its request ID.
  });
  it("compares canonical reference sets and equivalent timestamps without relying on JSON order", async () => {
    const secondId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    context.evidenceSnapshot!.references.push({
      ...context.evidenceSnapshot!.references[0]!,
      id: secondId,
    });
    const result = await service.simulateDraft(
      applicationId,
      draft.id,
      {
        ...input,
        proposal: {
          ...input.proposal,
          evidence: [...input.proposal.evidence, { id: secondId }],
        },
      },
      actor,
    );
    const reordered = {
      ...result,
      evidenceSnapshot: {
        ...result.evidenceSnapshot,
        asOf: "2026-06-01T12:00:00+00:00",
        references: result.evidenceSnapshot.references
          .toReversed()
          .map((reference) => ({
            ...reference,
            id: reference.id.toUpperCase(),
            observedAt: "2026-06-01T11:30:00+00:00",
          })),
      },
    };
    expect(DraftPolicySimulationResultSchema.safeParse(reordered).success).toBe(
      true,
    );
    expect(
      DraftPolicySimulationResultSchema.safeParse({
        ...result,
        proposal: {
          ...result.proposal,
          evidence: [result.proposal.evidence[0], result.proposal.evidence[0]],
        },
      }).success,
    ).toBe(false);
    expect(
      DraftPolicySimulationResultSchema.safeParse({
        ...reordered,
        evidenceSnapshot: {
          ...reordered.evidenceSnapshot,
          asOf: "2026-06-01T12:00:01+00:00",
        },
      }).success,
    ).toBe(false);
    expect(
      DraftPolicySimulationResultSchema.safeParse({
        ...reordered,
        evidenceSnapshot: {
          ...reordered.evidenceSnapshot,
          references: reordered.evidenceSnapshot.references.map(
            (reference) => ({
              ...reference,
              observedAt: "2026-06-01T11:30:01+00:00",
            }),
          ),
        },
      }).success,
    ).toBe(false);
  });
});
