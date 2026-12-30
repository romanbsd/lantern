import { describe, expect, it, vi } from "vitest";
import type { Run } from "@lantern/company-model";
import { boundedRecalledMemory, type RecalledMemory } from "@lantern/memory";
import {
  MarketingRolePackPolicyError,
  MarketingRolePackRegistry,
  RoleDelegationPolicyError,
  RoleDelegationService,
  marketingRolePackRegistry,
  marketingRolePacks,
  marketingRoleIds,
  marketingMemoryGuide,
  createMarketingEveRegistrations,
  type CreateRunRequest,
} from "../src/index.js";

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "11111111-1111-4111-8111-111111111111";
const parentId = "22222222-2222-4222-8222-222222222222";
const evidenceId = "33333333-3333-4333-8333-333333333333";

describe("marketing role packs", () => {
  it("defines all eight immutable roles with exact provenance and least-privilege grants", () => {
    expect(marketingRolePacks.map((pack) => pack.id)).toEqual(marketingRoleIds);
    expect(new Set(marketingRolePacks.map((pack) => pack.revision)).size).toBe(
      8,
    );
    for (const pack of marketingRolePacks) {
      expect(pack.revision).toMatch(/^[a-f0-9]{64}$/);
      expect(pack.sources.length).toBeGreaterThan(0);
      expect(pack.mcpMethodGrants).toEqual([]);
      expect(pack.toolGrants).not.toContain("external-action.execute");
      expect(pack.toolGrants.includes("unifapi.public_data")).toBe(
        pack.id === "researcher",
      );
      expect(Object.isFrozen(pack.delegateRoleIds)).toBe(true);
      if (pack.id === "quality-compliance-editor") {
        expect(pack.toolGrants).not.toContain("memory_recall");
        expect(pack.toolGrants).not.toContain("memory_remember");
      } else {
        expect(pack.toolGrants).toContain("memory_recall");
        expect(pack.toolGrants).toContain("memory_remember");
      }
    }
    expect(
      marketingRolePackRegistry.requireCapability("marketing.strategy").id,
    ).toBe("director");
    expect(
      marketingRolePackRegistry.requireCapability("marketing.content.produce")
        .id,
    ).toBe("creative-producer");
  });

  it("maps every capability to an Eve agent with pinned policy and conservative cost", () => {
    const registrations = createMarketingEveRegistrations({
      defaultModel: {
        model: "gpt-5-mini",
        inputMicrosPerMillionTokens: 1_000_000n,
        outputMicrosPerMillionTokens: 2_000_000n,
      },
      largeModel: {
        model: "gpt-5.5",
        inputMicrosPerMillionTokens: 3_000_000n,
        outputMicrosPerMillionTokens: 4_000_000n,
      },
      maxOutputTokens: 4_000,
    });
    expect(registrations).toHaveLength(
      marketingRolePacks.reduce(
        (total, pack) => total + pack.capabilities.length,
        0,
      ),
    );
    expect(
      registrations.find(
        ({ capability }) => capability === "marketing.strategy",
      ),
    ).toMatchObject({
      agentId: "director",
      model: "gpt-5.5",
      modelClass: "large",
      estimatedCostMicros: 2_000_000,
    });
    for (const registration of registrations) {
      const pack = marketingRolePackRegistry.requireCapability(
        registration.capability,
      );
      expect(registration.agentRevision).toBe(pack.revision);
      expect(registration.toolGrants).toEqual(pack.toolGrants);
      expect(registration.connectionGrants).toEqual([]);
      expect(registration.outputSchema).toBeDefined();
    }
  });

  it("rejects cost rates that cannot be represented safely by the Eve client", () => {
    expect(() =>
      createMarketingEveRegistrations({
        defaultModel: {
          model: "gpt-5-mini",
          inputMicrosPerMillionTokens: BigInt(Number.MAX_SAFE_INTEGER) + 1n,
          outputMicrosPerMillionTokens: 1n,
        },
        largeModel: {
          model: "gpt-5.5",
          inputMicrosPerMillionTokens: 1n,
          outputMicrosPerMillionTokens: 1n,
        },
        maxOutputTokens: 1,
      }),
    ).toThrow(/input cost rate is unsafe/);
  });

  it("rejects duplicate capability ownership and undeclared delegation", () => {
    expect(
      () =>
        new MarketingRolePackRegistry([
          marketingRolePacks[0]!,
          marketingRolePacks[0]!,
        ]),
    ).toThrow(MarketingRolePackPolicyError);
    expect(() =>
      marketingRolePackRegistry.assertDelegation(
        "researcher",
        "creative-producer",
        "marketing.content.produce",
      ),
    ).toThrow(/may not delegate/);
  });
});

describe("durable role delegation", () => {
  it("creates a scoped child run with inherited lineage and pinned role revision", async () => {
    const requests: CreateRunRequest[] = [];
    const coordinator = {
      create: vi.fn(async (request: CreateRunRequest) => {
        requests.push(request);
        return childRun(request);
      }),
    };
    const evidence = { requireAll: vi.fn(async () => undefined) };
    const service = new RoleDelegationService(coordinator, evidence);

    const children = await service.createChildren(parentRun(), [
      {
        key: "market-research",
        roleId: "researcher",
        capability: "marketing.research",
        objective: "Verify the audience need",
        evidenceIds: [evidenceId],
      },
    ]);

    expect(evidence.requireAll).toHaveBeenCalledWith(applicationId, [
      evidenceId,
    ]);
    expect(requests[0]).toMatchObject({
      companyId,
      applicationId,
      role: "researcher",
      capability: "marketing.research",
      parentRunId: parentId,
      traceId: parentId,
      causationId: parentId,
      correlationId: parentId,
      idempotencyKey: `delegate:${parentId}:market-research`,
      requestedBy: { kind: "agent", id: "director" },
    });
    expect(requests[0]!.roleRevision).toBe(
      marketingRolePackRegistry.requireRole("researcher").revision,
    );
    expect(requests[0]!.input).toMatchObject({
      delegationDepth: 1,
      evidenceIds: [evidenceId],
    });
    expect(children).toHaveLength(1);
  });

  it("fails closed for bad revisions, duplicate keys, invalid grants, and depth overflow", async () => {
    const service = new RoleDelegationService(
      { create: vi.fn() },
      { requireAll: vi.fn(async () => undefined) },
    );
    const candidate = {
      key: "draft",
      roleId: "creative-producer" as const,
      capability: "marketing.content.produce" as const,
      objective: "Draft copy",
      evidenceIds: [evidenceId],
    };
    await expect(
      service.createChildren({ ...parentRun(), roleRevision: "stale" }, []),
    ).rejects.toBeInstanceOf(RoleDelegationPolicyError);
    await expect(
      service.createChildren(parentRun(), [candidate]),
    ).rejects.toThrow(/may not delegate/);
    const allowed = {
      ...candidate,
      roleId: "researcher" as const,
      capability: "marketing.research" as const,
    };
    await expect(
      service.createChildren(parentRun(), [allowed, allowed]),
    ).rejects.toThrow(/Duplicate delegation key/);
    await expect(
      service.createChildren(parentRun({ delegationDepth: 3 }), [allowed]),
    ).rejects.toThrow(/reached delegation depth/);
  });

  it("does not enqueue any child when preflight evidence validation fails", async () => {
    const create = vi.fn();
    const service = new RoleDelegationService(
      { create },
      {
        requireAll: vi.fn(async () => {
          throw new Error("evidence belongs to another application");
        }),
      },
    );
    await expect(
      service.createChildren(parentRun(), [
        {
          key: "research",
          roleId: "researcher",
          capability: "marketing.research",
          objective: "Research",
          evidenceIds: [evidenceId],
        },
      ]),
    ).rejects.toThrow(/another application/);
    expect(create).not.toHaveBeenCalled();
  });
});

function parentRun(input: unknown = { objective: "Plan growth" }): Run {
  return {
    id: parentId,
    type: "run",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-05T10:00:00.000Z",
    createdBy: { kind: "human", id: "operator" },
    traceId: parentId,
    causationId: null,
    correlationId: parentId,
    provenance: [],
    role: "marketing-director",
    roleRevision: marketingRolePackRegistry.requireRole("director").revision,
    capability: "marketing.strategy",
    status: "running",
    input: input as Run["input"],
    output: null,
    error: null,
    parentRunId: null,
    startedAt: "2026-09-05T10:00:01.000Z",
    completedAt: null,
  };
}

describe("marketing memory guide", () => {
  it("teaches tool recall and remember for Eve retaining roles", () => {
    const guide = marketingMemoryGuide("researcher");
    expect(guide).toMatch(/not preloaded/i);
    expect(guide).toMatch(/memory_recall/);
    expect(guide).toMatch(/memory_remember/);
    expect(guide).toMatch(/empty memoryCandidates/);
    expect(guide).not.toMatch(/already primed|catalog|one-line/i);
    expect(guide).toMatch(/recall\.intent/);
    expect(guide).toMatch(/recall\.matchedVia/);
    expect(guide).toMatch(/memoryCitations/);
    expect(guide).toMatch(/memoryLinks/);
    expect(guide).toMatch(/cause-to-effect/);
    expect(guide).not.toMatch(/bias toward storing/i);
    expect(guide).not.toMatch(/mnemon /i);
  });

  it("forbids memory writes for the quality-compliance editor", () => {
    const guide = marketingMemoryGuide("quality-compliance-editor");
    expect(guide).toMatch(/Return no memory candidates or memory links/);
    expect(guide).toMatch(/Do not call memory_recall/);
    expect(guide).toMatch(/memory_remember/);
    expect(guide).not.toMatch(/Propose memoryCandidates/);
    expect(guide).not.toMatch(/Propose memoryLinks/);
  });
});

describe("bounded recalled memory", () => {
  it("includes ranking signals when Mnemon ranked the record", () => {
    const records = [
      {
        id: "66666666-6666-4666-8666-666666666666",
        type: "memory_record",
        schemaVersion: "1.0.0",
        companyId,
        applicationId,
        createdAt: "2026-09-05T10:00:00.000Z",
        createdBy: { kind: "human", id: "operator" },
        traceId: parentId,
        causationId: null,
        correlationId: parentId,
        provenance: [],
        scope: "application",
        sensitivity: "internal",
        validFrom: "2026-09-05T10:00:00.000Z",
        validUntil: null,
        supersedesId: null,
        invalidatedAt: null,
        memoryClass: "semantic",
        content: "Activation dropped after the longer onboarding.",
        confidence: 0.8,
        evidenceIds: [evidenceId],
        recall: {
          score: 0.91,
          intent: "WHY",
          matchedVia: "hybrid",
          signals: { keyword: 0.2, entity: 0.1, similarity: 0.8, graph: 0.4 },
        },
      },
    ] satisfies RecalledMemory[];
    expect(boundedRecalledMemory(records)).toEqual([
      {
        id: "66666666-6666-4666-8666-666666666666",
        memoryClass: "semantic",
        content: "Activation dropped after the longer onboarding.",
        confidence: 0.8,
        evidenceIds: [evidenceId],
        recall: {
          score: 0.91,
          intent: "WHY",
          matchedVia: "hybrid",
        },
      },
    ]);
  });
});

function childRun(request: CreateRunRequest): Run {
  return {
    ...parentRun(request.input as Run["input"]),
    id: "44444444-4444-4444-8444-444444444444",
    role: request.role,
    roleRevision: request.roleRevision ?? null,
    capability: request.capability,
    status: "queued",
    parentRunId: request.parentRunId ?? null,
    startedAt: null,
  };
}
