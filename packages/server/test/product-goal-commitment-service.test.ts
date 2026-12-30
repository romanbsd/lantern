import {
  RoadmapItemGoalCommitmentLinkIdSchema,
  RoadmapItemIdSchema,
} from "@lantern/contracts";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  GoalCommitmentIdSchema,
} from "@lantern/contracts";
import { randomUUID } from "node:crypto";
import type {
  GoalCommitment,
  GoalCommitmentCreateInput,
  RoadmapItemGoalCommitmentLink,
  RoadmapItemGoalCommitmentLinkCreateInput,
} from "@lantern/contracts";
import {
  ApplicationNotFoundError,
  type ProductGoalCommitmentStore,
} from "@lantern/db";
import { describe, expect, it, vi } from "vitest";
import { ProductGoalCommitmentService } from "../src/product-goal-commitment-service.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const roadmapItemId = "22222222-2222-4222-8222-222222222222";
const evidenceId = EvidenceIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);
const seriesId = "44444444-4444-4444-8444-444444444444";
const now = () => new Date("2026-09-20T12:00:00.000Z");

class MemoryGoalCommitmentStore implements ProductGoalCommitmentStore {
  readonly commitments: GoalCommitment[] = [];
  readonly links: RoadmapItemGoalCommitmentLink[] = [];

  async createCommitment(input: {
    id: string;
    applicationId: string;
    requestId: string;
    requestSha256: string;
    goalSlug: string;
    seriesId: string;
    targetDirection: GoalCommitment["targetDirection"];
    targetValue: string;
    evaluationWindowDays: number;
    baselineObservationId: string | null;
    citedEvidenceId: string;
    supersedesCommitmentId: string | null;
    createdBy: string;
    createdAt: string;
  }) {
    const commitment: GoalCommitment = {
      id: GoalCommitmentIdSchema.parse(input.id),
      applicationId: ApplicationIdSchema.parse(input.applicationId),
      requestId: input.requestId,
      requestSha256: input.requestSha256,
      goalSlug: input.goalSlug,
      goalTitle: "Improve activation",
      goalDescription: "Increase the share of new users who activate",
      goalTargetMetric: "signup_rate",
      configurationSha256: "a".repeat(64),
      series: {
        id: input.seriesId,
        provider: "posthog",
        stream: "events",
        metric: "signup_rate",
        unit: "ratio",
        definitionSha256: "b".repeat(64),
      },
      targetDirection: input.targetDirection,
      targetValue: input.targetValue,
      evaluationWindowDays: input.evaluationWindowDays,
      baseline: null,
      citedEvidenceId: EvidenceIdSchema.parse(input.citedEvidenceId),
      supersedesCommitmentId: input.supersedesCommitmentId
        ? GoalCommitmentIdSchema.parse(input.supersedesCommitmentId)
        : null,
      createdBy: input.createdBy,
      createdAt: input.createdAt,
    };
    this.commitments.push(commitment);
    return { commitment, replayed: false };
  }

  async getCommitment(application: string, id: string) {
    return (
      this.commitments.find(
        (value) => value.applicationId === application && value.id === id,
      ) ?? null
    );
  }

  async listCommitments(application: string, goalSlug?: string) {
    return this.commitments.filter(
      (value) =>
        value.applicationId === application &&
        (!goalSlug || value.goalSlug === goalSlug),
    );
  }

  async createLink(input: {
    id: string;
    applicationId: string;
    roadmapItemId: string;
    goalCommitmentId: string;
    requestId: string;
    requestSha256: string;
    createdBy: string;
    createdAt: string;
  }) {
    const link: RoadmapItemGoalCommitmentLink = {
      ...input,
      applicationId: ApplicationIdSchema.parse(input.applicationId),
      roadmapItemId: RoadmapItemIdSchema.parse(input.roadmapItemId),
      goalCommitmentId: GoalCommitmentIdSchema.parse(input.goalCommitmentId),
      id: RoadmapItemGoalCommitmentLinkIdSchema.parse(input.id),
    };
    this.links.push(link);
    return { link, replayed: false };
  }

  async listLinksByRoadmapItem(application: string, item: string) {
    return this.links.filter(
      (value) =>
        value.applicationId === application && value.roadmapItemId === item,
    );
  }

  async listLinksByCommitment(application: string, commitmentId: string) {
    return this.links.filter(
      (value) =>
        value.applicationId === application &&
        value.goalCommitmentId === commitmentId,
    );
  }
}

function harness(resolvedCompanyId: string | null = companyId) {
  const store = new MemoryGoalCommitmentStore();
  const audit = vi.fn(async () => {});
  const service = new ProductGoalCommitmentService(
    store,
    { companyId: async () => resolvedCompanyId },
    audit,
    now,
  );
  return { store, service, audit };
}

function commitmentInput(
  patch: Partial<GoalCommitmentCreateInput> = {},
): GoalCommitmentCreateInput {
  return {
    requestId: randomUUID(),
    goalSlug: "activation",
    seriesId,
    targetDirection: "increase",
    targetValue: "0.5",
    evaluationWindowDays: 30,
    baselineObservationId: null,
    citedEvidenceId: evidenceId,
    supersedesCommitmentId: null,
    ...patch,
  };
}

function linkInput(
  patch: Partial<RoadmapItemGoalCommitmentLinkCreateInput> = {},
): RoadmapItemGoalCommitmentLinkCreateInput {
  return {
    requestId: randomUUID(),
    goalCommitmentId: GoalCommitmentIdSchema.parse(randomUUID()),
    ...patch,
  };
}

describe("ProductGoalCommitmentService", () => {
  it("records a goal commitment with a deterministic content digest", async () => {
    const { service, store, audit } = harness();
    const result = await service.createCommitment(
      applicationId,
      commitmentInput(),
      "operator-1",
    );
    expect(result.replayed).toBe(false);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "product.goal_commitment_recorded",
        companyId,
        applicationId,
      }),
    );
    expect(store.commitments[0]).toMatchObject({
      applicationId,
      goalSlug: "activation",
      targetDirection: "increase",
      targetValue: "0.5",
      citedEvidenceId: evidenceId,
      createdBy: "operator-1",
      createdAt: now().toISOString(),
    });
    expect(store.commitments[0]?.requestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(store.commitments[0]?.series.id).toBe(seriesId);
  });

  it("computes the same digest for identical commitment requests", async () => {
    const { service } = harness();
    const requestId = randomUUID();
    const first = await service.createCommitment(
      applicationId,
      commitmentInput({ requestId }),
      "operator-1",
    );
    const second = await service.createCommitment(
      applicationId,
      commitmentInput({ requestId }),
      "operator-1",
    );
    expect(first.commitment.requestSha256).toBe(
      second.commitment.requestSha256,
    );
  });

  it("retrieves a goal commitment by id, scoped to the application", async () => {
    const { service, store } = harness();
    await service.createCommitment(
      applicationId,
      commitmentInput(),
      "operator-1",
    );
    const stored = store.commitments[0]!;
    await expect(
      service.getCommitment(applicationId, stored.id),
    ).resolves.toEqual(stored);
    await expect(
      service.getCommitment("99999999-9999-4999-8999-999999999999", stored.id),
    ).resolves.toBeNull();
  });

  it("lists commitments scoped to the application and optionally by goal slug", async () => {
    const { service } = harness();
    await service.createCommitment(
      applicationId,
      commitmentInput(),
      "operator-1",
    );
    await service.createCommitment(
      applicationId,
      commitmentInput({ goalSlug: "retention" }),
      "operator-1",
    );
    await service.createCommitment(
      "99999999-9999-4999-8999-999999999999",
      commitmentInput({ requestId: randomUUID() }),
      "operator-1",
    );

    const all = await service.listCommitments(applicationId);
    expect(all).toHaveLength(2);
    const activation = await service.listCommitments(
      applicationId,
      "activation",
    );
    expect(activation).toHaveLength(1);
    expect(activation[0]?.goalSlug).toBe("activation");
  });

  it("refuses a goal mutation when the application does not exist", async () => {
    const { service, store } = harness(null);
    await expect(
      service.createCommitment(applicationId, commitmentInput(), "operator-1"),
    ).rejects.toBeInstanceOf(ApplicationNotFoundError);
    await expect(
      service.createLink(
        applicationId,
        roadmapItemId,
        linkInput(),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(ApplicationNotFoundError);
    expect(store.commitments).toHaveLength(0);
    expect(store.links).toHaveLength(0);
  });

  it("links a roadmap item to a goal commitment with a deterministic digest", async () => {
    const { service, store, audit } = harness();
    const commitmentId = GoalCommitmentIdSchema.parse(randomUUID());
    const result = await service.createLink(
      applicationId,
      roadmapItemId,
      linkInput({ goalCommitmentId: commitmentId }),
      "operator-1",
    );
    expect(result.replayed).toBe(false);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "product.roadmap_item_goal_commitment_linked",
        companyId,
        applicationId,
      }),
    );
    expect(store.links[0]).toMatchObject({
      applicationId,
      roadmapItemId,
      goalCommitmentId: commitmentId,
      createdBy: "operator-1",
      createdAt: now().toISOString(),
    });
    expect(store.links[0]?.requestSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("lists links scoped to the application by roadmap item and by commitment", async () => {
    const { service } = harness();
    const commitmentId = GoalCommitmentIdSchema.parse(randomUUID());
    await service.createLink(
      applicationId,
      roadmapItemId,
      linkInput({ goalCommitmentId: commitmentId }),
      "operator-1",
    );
    await service.createLink(
      applicationId,
      "55555555-5555-4555-8555-555555555555",
      linkInput({
        goalCommitmentId: GoalCommitmentIdSchema.parse(randomUUID()),
      }),
      "operator-1",
    );

    const byItem = await service.listLinksByRoadmapItem(
      applicationId,
      roadmapItemId,
    );
    expect(byItem).toHaveLength(1);
    expect(byItem[0]?.goalCommitmentId).toBe(commitmentId);

    const byCommitment = await service.listLinksByCommitment(
      applicationId,
      commitmentId,
    );
    expect(byCommitment).toHaveLength(1);
    expect(byCommitment[0]?.roadmapItemId).toBe(roadmapItemId);
  });
});
