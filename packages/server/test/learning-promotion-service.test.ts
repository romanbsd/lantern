import {
  ApplicationIdSchema,
  ExperimentIdSchema,
  HypothesisIdSchema,
} from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import type { MemoryRecord } from "@lantern/company-model";
import type {
  Experiment,
  LearningPromotion,
  LearningPromotionRequest,
} from "@lantern/contracts";
import type {
  LearningPromotionCandidate,
  LearningPromotionStore,
} from "@lantern/db";
import { LearningPromotionEvidenceUnavailableError } from "@lantern/db";
import type { CompanyMemory } from "@lantern/memory";
import type { AuditRecorder } from "@lantern/observability";
import { LearningPromotionService } from "../src/learning-promotion-service.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const evidenceId = "44444444-4444-4444-8444-444444444444";

describe("LearningPromotionService", () => {
  it("promotes once and replays without duplicating canonical memory", async () => {
    const store = new MemoryPromotionStore(candidate());
    const memory = new MemoryCompanyMemory();
    const audit = vi.fn(async () => undefined) as AuditRecorder;
    const service = new LearningPromotionService(
      { companyId: vi.fn(async () => companyId) },
      store,
      memory,
      audit,
      () => new Date("2026-09-20T00:00:00.000Z"),
    );

    const first = await service.promote(applicationId, request(), "operator-1");
    const replay = await service.promote(
      applicationId,
      request(),
      "operator-1",
    );

    expect(first.promotion.status).toBe("promoted");
    expect(first.promotion.memoryId).not.toBeNull();
    expect(replay).toEqual({ promotion: first.promotion, replayed: true });
    expect(memory.retained).toHaveLength(1);
    expect(memory.retained[0]).toMatchObject({
      applicationId,
      companyId,
      evidenceIds: [evidenceId],
      memoryClass: "semantic",
      scope: "application",
      causationId: request().experimentId,
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "learning.promotion.promoted" }),
    );
  });

  it("persists a deterministic rejection without writing memory", async () => {
    const store = new MemoryPromotionStore(
      candidate({ experiment: experiment({ confidence: 0.4 }) }),
    );
    const memory = new MemoryCompanyMemory();
    const service = new LearningPromotionService(
      { companyId: vi.fn(async () => companyId) },
      store,
      memory,
      vi.fn(async () => undefined),
      () => new Date("2026-09-20T00:00:00.000Z"),
    );

    const result = await service.promote(
      applicationId,
      request(),
      "operator-1",
    );

    expect(result.promotion).toMatchObject({
      status: "rejected",
      reasonCodes: ["confidence_below_threshold"],
      memoryId: null,
    });
    expect(memory.retained).toEqual([]);
  });

  it("does not retain or supersede memory when authoritative admission refuses", async () => {
    const store = new MemoryPromotionStore(candidate());
    const refusal = new LearningPromotionEvidenceUnavailableError();
    const begin = vi.spyOn(store, "begin").mockRejectedValue(refusal);
    const memory = new MemoryCompanyMemory();
    const retain = vi.spyOn(memory, "retain");
    const supersede = vi.spyOn(memory, "supersede");
    const service = new LearningPromotionService(
      { companyId: vi.fn(async () => companyId) },
      store,
      memory,
      vi.fn(async () => undefined),
      () => new Date("2026-09-20T00:00:00.000Z"),
    );

    await expect(
      service.promote(
        applicationId,
        {
          ...request(),
          supersedesMemoryId: "88888888-8888-4888-8888-888888888888",
        },
        "operator-1",
      ),
    ).rejects.toBe(refusal);

    expect(begin).toHaveBeenCalledOnce();
    expect(retain).not.toHaveBeenCalled();
    expect(supersede).not.toHaveBeenCalled();
  });

  it("resumes from the durable pending decision after a memory failure", async () => {
    const source = candidate();
    const store = new MemoryPromotionStore(source);
    const memory = new FlakyMemoryCompanyMemory();
    const service = new LearningPromotionService(
      { companyId: vi.fn(async () => companyId) },
      store,
      memory,
      vi.fn(async () => undefined),
      () => new Date("2026-09-20T00:00:00.000Z"),
    );

    await expect(
      service.promote(applicationId, request(), "operator-1"),
    ).rejects.toThrow("injected memory failure");
    source.experiment = experiment({
      status: "retired",
      learning: "A later mutable projection must not replace pending input",
    });

    const resumed = await service.promote(
      applicationId,
      request(),
      "operator-2",
    );
    expect(resumed).toMatchObject({
      replayed: true,
      promotion: {
        status: "promoted",
        learning: "Short onboarding improved activation",
        createdBy: "operator-1",
      },
    });
    expect(memory.retained[0]?.content).toContain(
      "Short onboarding improved activation",
    );
    expect(memory.retained[0]?.createdBy).toEqual({
      kind: "human",
      id: "operator-1",
    });
  });
});

class MemoryPromotionStore implements LearningPromotionStore {
  private readonly byRequest = new Map<string, LearningPromotion>();

  constructor(private readonly value: LearningPromotionCandidate) {}

  async candidate() {
    return this.value;
  }

  async begin(promotion: LearningPromotion) {
    const prior = this.byRequest.get(promotion.requestId);
    if (prior) return { promotion: prior, replayed: true };
    this.byRequest.set(promotion.requestId, promotion);
    return { promotion, replayed: false };
  }

  async complete(promotion: LearningPromotion) {
    this.byRequest.set(promotion.requestId, promotion);
    return promotion;
  }

  async list() {
    return [...this.byRequest.values()];
  }
}

class MemoryCompanyMemory implements Pick<
  CompanyMemory,
  "hydrate" | "retain" | "supersede"
> {
  readonly retained: MemoryRecord[] = [];

  async hydrate(ids: readonly string[]) {
    return this.retained.filter((record) => ids.includes(record.id));
  }

  async retain(record: MemoryRecord) {
    if (!this.retained.some((current) => current.id === record.id))
      this.retained.push(record);
    return record;
  }

  async supersede(_previousId: string, replacement: MemoryRecord) {
    return this.retain(replacement);
  }
}

class FlakyMemoryCompanyMemory extends MemoryCompanyMemory {
  private fail = true;

  override async retain(record: MemoryRecord) {
    if (this.fail) {
      this.fail = false;
      throw new Error("injected memory failure");
    }
    return super.retain(record);
  }
}

function request(): LearningPromotionRequest {
  return {
    requestId: "55555555-5555-4555-8555-555555555555",
    experimentId: ExperimentIdSchema.parse(
      "22222222-2222-4222-8222-222222222222",
    ),
    applicability: "New users entering onboarding from organic search",
    validUntil: null,
    supersedesMemoryId: null,
  };
}

function candidate(
  overrides: Partial<LearningPromotionCandidate> = {},
): LearningPromotionCandidate {
  return {
    companyId,
    experiment: experiment(),
    evidenceIds: [evidenceId],
    ...overrides,
  };
}

function experiment(overrides: Partial<Experiment> = {}): Experiment {
  return {
    id: ExperimentIdSchema.parse("22222222-2222-4222-8222-222222222222"),
    applicationId,
    hypothesisId: HypothesisIdSchema.parse(
      "33333333-3333-4333-8333-333333333333",
    ),
    title: "Short onboarding",
    status: "won",
    audience: "New users",
    channel: "product",
    message: "Shorter onboarding improves activation",
    mechanism: "Reduced friction",
    assetIds: [],
    primaryMetric: "activation_rate",
    guardrails: ["retention"],
    baseline: 0.2,
    target: 0.25,
    minimumSample: 100,
    timeboxDays: 14,
    budgetLimitMicros: "1000000",
    autonomyLevel: "L1",
    result: 0.28,
    confidence: 0.82,
    decision: "scale",
    learning: "Short onboarding improved activation",
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-19T00:00:00.000Z",
    ...overrides,
  };
}
