import { randomUUID } from "node:crypto";
import {
  ApplicationIdSchema,
  RoadmapDecisionIdSchema,
  RoadmapItemIdSchema,
  EvidenceIdSchema,
  GoalCommitmentIdSchema,
} from "@lantern/contracts";
import type {
  RoadmapDecision,
  RoadmapDecisionRequest,
  RoadmapItem,
  RoadmapItemCreateInput,
} from "@lantern/contracts";
import {
  ApplicationNotFoundError,
  type ProductRoadmapDecisionStore,
} from "@lantern/db";
import { describe, expect, it, vi } from "vitest";
import { ProductRoadmapDecisionService } from "../src/product-roadmap-decision-service.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const roadmapItemId = "22222222-2222-4222-8222-222222222222";
const evidenceId = EvidenceIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);
const now = () => new Date("2026-09-20T12:00:00.000Z");

class MemoryRoadmapStore implements ProductRoadmapDecisionStore {
  readonly items: RoadmapItem[] = [];
  readonly decisions: RoadmapDecision[] = [];

  async createItem(item: RoadmapItem) {
    this.items.push(item);
    return { item, replayed: false };
  }
  async getItem(application: string, id: string) {
    return (
      this.items.find(
        (value) => value.applicationId === application && value.id === id,
      ) ?? null
    );
  }
  async createDecision(input: {
    id: string;
    applicationId: string;
    roadmapItemId: string;
    requestId: string;
    requestSha256: string;
    action: RoadmapDecisionRequest["action"];
    citedEvidenceId: string;
    supersedesDecisionId: string | null;
    rationale: string;
    createdBy: string;
    createdAt: string;
  }) {
    const decision: RoadmapDecision = {
      id: RoadmapDecisionIdSchema.parse(input.id),
      applicationId: ApplicationIdSchema.parse(input.applicationId),
      roadmapItemId: RoadmapItemIdSchema.parse(input.roadmapItemId),
      requestId: input.requestId,
      requestSha256: input.requestSha256,
      action: input.action,
      citedEvidenceId: EvidenceIdSchema.parse(input.citedEvidenceId),
      supersedesDecisionId: input.supersedesDecisionId
        ? RoadmapDecisionIdSchema.parse(input.supersedesDecisionId)
        : null,
      rationale: input.rationale,
      verdict: "accepted",
      reasonCodes: [],
      policyVersion: "1.0.0",
      createdBy: input.createdBy,
      createdAt: input.createdAt,
    };
    this.decisions.push(decision);
    return { decision, replayed: false };
  }
  async listDecisions(application: string, item: string) {
    return this.decisions.filter(
      (value) =>
        value.applicationId === application && value.roadmapItemId === item,
    );
  }
  async listItems(application: string) {
    return this.items
      .filter((item) => item.applicationId === application)
      .map((item) => ({
        item,
        activeDecision:
          this.decisions.find(
            (decision) =>
              decision.applicationId === application &&
              decision.roadmapItemId === item.id &&
              decision.verdict === "accepted",
          ) ?? null,
      }));
  }
}

function harness(resolvedCompanyId: string | null = companyId) {
  const store = new MemoryRoadmapStore();
  const audit = vi.fn(async () => {});
  const service = new ProductRoadmapDecisionService(
    store,
    { companyId: async () => resolvedCompanyId },
    audit,
    now,
  );
  return { store, service, audit };
}

function itemInput(
  patch: Partial<RoadmapItemCreateInput> = {},
): RoadmapItemCreateInput {
  return {
    requestId: randomUUID(),
    title: "Reduce onboarding drop-off",
    problem: "Users abandon onboarding before activation",
    originEvidenceId: evidenceId,
    originOpportunityId: null,
    ...patch,
  };
}

function decisionRequest(
  patch: Partial<RoadmapDecisionRequest> = {},
): RoadmapDecisionRequest {
  return {
    requestId: randomUUID(),
    action: "propose",
    citedEvidenceId: evidenceId,
    supersedesDecisionId: null,
    rationale: "Backed by activation drop-off metric",
    ...patch,
  };
}

describe("ProductRoadmapDecisionService", () => {
  it("persists and binds the full feedback proposal context without auditing its text", async () => {
    const { service, audit } = harness();
    const input = itemInput({
      feedbackProposal: {
        schemaVersion: "1.0.0",
        feedbackId: randomUUID(),
        feedbackVersion: 2,
        goalCommitmentId: GoalCommitmentIdSchema.parse(randomUUID()),
        priority: "high",
        prediction: "The weekly view improves activation",
        alternatives: ["Keep the current workflow"],
        uncertainty: "Small sample, no causal evidence",
      },
    });
    const first = await service.createItem(applicationId, input, "operator-1");
    expect(first.item.feedbackProposal).toEqual(input.feedbackProposal);
    const second = await service.createItem(
      applicationId,
      {
        ...input,
        feedbackProposal: { ...input.feedbackProposal!, priority: "low" },
      },
      "operator-1",
    );
    expect(second.item.requestSha256).not.toBe(first.item.requestSha256);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          feedbackId: input.feedbackProposal!.feedbackId,
          goalCommitmentId: input.feedbackProposal!.goalCommitmentId,
        }),
      }),
    );
    expect(JSON.stringify(audit.mock.calls)).not.toContain(
      input.feedbackProposal!.prediction,
    );
  });
  it("records a roadmap item with a deterministic content digest", async () => {
    const { service, store, audit } = harness();
    const result = await service.createItem(
      applicationId,
      itemInput(),
      "operator-1",
    );
    expect(result.replayed).toBe(false);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "product.roadmap_item_created",
        companyId,
        applicationId,
      }),
    );
    expect(store.items[0]).toMatchObject({
      applicationId,
      title: "Reduce onboarding drop-off",
      originEvidenceId: evidenceId,
      originOpportunityId: null,
      createdBy: "operator-1",
      createdAt: now().toISOString(),
    });
    expect(store.items[0]?.requestSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("computes the same digest for identical item requests", async () => {
    const { service } = harness();
    const requestId = randomUUID();
    const first = await service.createItem(
      applicationId,
      itemInput({ requestId }),
      "operator-1",
    );
    const second = await service.createItem(
      applicationId,
      itemInput({ requestId }),
      "operator-1",
    );
    expect(first.item.requestSha256).toBe(second.item.requestSha256);
  });

  it("retrieves a roadmap item by id, scoped to the application", async () => {
    const { service, store } = harness();
    await service.createItem(applicationId, itemInput(), "operator-1");
    const stored = store.items[0]!;
    await expect(service.getItem(applicationId, stored.id)).resolves.toEqual(
      stored,
    );
    await expect(
      service.getItem("99999999-9999-4999-8999-999999999999", stored.id),
    ).resolves.toBeNull();
  });

  it("refuses a roadmap mutation when the application does not exist", async () => {
    const { service, store } = harness(null);
    await expect(
      service.createItem(applicationId, itemInput(), "operator-1"),
    ).rejects.toBeInstanceOf(ApplicationNotFoundError);
    await expect(
      service.decide(
        applicationId,
        roadmapItemId,
        decisionRequest(),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(ApplicationNotFoundError);
    expect(store.items).toHaveLength(0);
    expect(store.decisions).toHaveLength(0);
  });

  it("records a decision, passing the store's verdict through unchanged", async () => {
    const { service, store, audit } = harness();
    const result = await service.decide(
      applicationId,
      roadmapItemId,
      decisionRequest(),
      "operator-1",
    );
    expect(result.replayed).toBe(false);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "product.roadmap_decision_recorded",
        companyId,
        applicationId,
      }),
    );
    expect(result.decision).toMatchObject({
      applicationId,
      roadmapItemId,
      action: "propose",
      citedEvidenceId: evidenceId,
      verdict: "accepted",
      reasonCodes: [],
      createdBy: "operator-1",
      createdAt: now().toISOString(),
    });
    expect(store.decisions[0]?.requestSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("lists an item's decision history scoped to the application", async () => {
    const { service } = harness();
    await service.decide(
      applicationId,
      roadmapItemId,
      decisionRequest(),
      "operator-1",
    );
    await service.decide(
      applicationId,
      "44444444-4444-4444-8444-444444444444",
      decisionRequest(),
      "operator-1",
    );
    const history = await service.listDecisions(applicationId, roadmapItemId);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ roadmapItemId });
  });

  it("lists items scoped to the application with their current accepted decision", async () => {
    const { service } = harness();
    const created = await service.createItem(
      applicationId,
      itemInput(),
      "operator-1",
    );
    await service.decide(
      applicationId,
      created.item.id,
      decisionRequest(),
      "operator-1",
    );
    await service.createItem(
      "99999999-9999-4999-8999-999999999999",
      itemInput({ requestId: randomUUID() }),
      "operator-1",
    );

    const items = await service.listItems(applicationId);
    expect(items).toHaveLength(1);
    expect(items[0]?.item.id).toBe(created.item.id);
    expect(items[0]?.activeDecision).toMatchObject({
      roadmapItemId: created.item.id,
      verdict: "accepted",
    });
  });
});
