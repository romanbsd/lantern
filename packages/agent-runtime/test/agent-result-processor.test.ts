import { describe, expect, it, vi } from "vitest";
import type {
  AgentResult,
  ExternalAction,
  MemoryRecord,
  Run,
} from "@lantern/company-model";
import type {
  PostgresEvidenceStore,
  PostgresExternalActionStore,
  PostgresLifecycleStore,
} from "@lantern/db";
import type { CompanyMemory } from "@lantern/memory";
import {
  AgentResultProcessor,
  NonRetryableAgentError,
  recallQueryForRun,
} from "../src/index.js";

const evidenceId = "55555555-5555-4555-8555-555555555555";

const marketingRiskPolicy = (capability: string): number =>
  capability === "analytics.read" ? 0 : 2;

function harness(
  riskPolicy: (capability: string) => number = marketingRiskPolicy,
) {
  const retained: MemoryRecord[] = [];
  const propose = vi.fn(
    async (action: ExternalAction): Promise<ExternalAction> => action,
  );
  const requireAll = vi.fn<
    (applicationId: string, ids: readonly string[]) => Promise<void>
  >(async () => undefined);
  const retain = vi.fn(async (record: MemoryRecord): Promise<MemoryRecord> => {
    retained.push(record);
    return record;
  });
  const recall = vi.fn(async () => retained);
  const link = vi.fn(async () => undefined);
  const hydrate = vi.fn(
    async (ids: readonly string[]): Promise<readonly MemoryRecord[]> =>
      ids.map((id) => ({ id }) as unknown as MemoryRecord),
  );
  const materializeAgentCandidates = vi.fn(
    async (input: {
      observations: readonly { id: string }[];
      opportunities: readonly { id: string; observationIds: string[] }[];
      hypotheses: readonly { id: string; opportunityIds: string[] }[];
    }) => ({
      observationIds: input.observations.map((value) => value.id),
      opportunityIds: input.opportunities.map((value) => value.id),
      hypothesisIds: input.hypotheses.map((value) => value.id),
    }),
  );
  const actions = { propose };
  const evidence = { requireAll };
  const memory: CompanyMemory = {
    retain,
    recall,
    link,
    hydrate,
    reflect: vi.fn(),
    supersede: vi.fn(),
    invalidate: vi.fn(),
    rebuild: vi.fn(),
  };
  return {
    actions,
    evidence,
    memory,
    retain,
    recall,
    link,
    hydrate,
    materializeAgentCandidates,
    processor: new AgentResultProcessor(
      actions as unknown as PostgresExternalActionStore,
      evidence as unknown as PostgresEvidenceStore,
      memory,
      { materializeAgentCandidates } as unknown as PostgresLifecycleStore,
      () => new Date("2026-09-02T12:00:00Z"),
      riskPolicy,
    ),
  };
}

describe("AgentResultProcessor", () => {
  it("materializes deterministic lifecycle chains, actions, and memories", async () => {
    const { processor, actions, evidence, retain, materializeAgentCandidates } =
      harness();
    const report = await processor.process(sampleRun(), sampleResult(), {
      responseId: "resp-1",
      model: "gpt-5-mini",
    });

    expect(report).toEqual({
      proposedActions: 2,
      citedMemories: 0,
      retainedMemories: 1,
      linkedMemories: 0,
      materializedObservations: 1,
      materializedOpportunities: 1,
      materializedHypotheses: 1,
    });
    const lifecycle = materializeAgentCandidates.mock.calls[0]?.[0];
    expect(lifecycle).toMatchObject({
      applicationId: sampleRun().applicationId,
      runId: sampleRun().id,
      responseId: "resp-1",
      model: "gpt-5-mini",
      resultSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      observations: [
        expect.objectContaining({
          statement: "Activation declined in the measured cohort.",
          evidenceIds: [evidenceId],
        }),
      ],
    });
    expect(lifecycle?.opportunities[0]?.observationIds).toEqual([
      lifecycle?.observations[0]?.id,
    ]);
    expect(lifecycle?.hypotheses[0]?.opportunityIds).toEqual([
      lifecycle?.opportunities[0]?.id,
    ]);
    expect(actions.propose).toHaveBeenCalledTimes(2);
    expect(actions.propose.mock.calls[0]?.[0]).toMatchObject({
      status: "approved",
      approvalId: null,
      requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(actions.propose.mock.calls[1]?.[0]).toMatchObject({
      status: "pending_approval",
      approvalId: expect.any(String),
    });
    expect(evidence.requireAll).toHaveBeenCalledWith(
      sampleRun().applicationId,
      [evidenceId],
    );
    expect(retain).toHaveBeenCalledWith(
      expect.objectContaining({
        memoryClass: "semantic",
        causationId: sampleRun().id,
        evidenceIds: [evidenceId],
      }),
    );
  });

  it("rejects broken lifecycle references before any materialization", async () => {
    const { processor, actions, retain, materializeAgentCandidates } =
      harness();
    const invalid: AgentResult = {
      ...sampleResult(),
      lifecycleCandidates: {
        ...sampleResult().lifecycleCandidates,
        opportunities: [
          {
            ...sampleResult().lifecycleCandidates.opportunities[0]!,
            observationKeys: ["missing_observation"],
          },
        ],
      },
    };

    await expect(
      processor.process(sampleRun(), invalid, {
        responseId: "resp-broken-chain",
        model: "gpt-5-mini",
      }),
    ).rejects.toThrow("unknown observation candidate key");
    expect(materializeAgentCandidates).not.toHaveBeenCalled();
    expect(retain).not.toHaveBeenCalled();
    expect(actions.propose).not.toHaveBeenCalled();
  });

  it("rejects duplicate lifecycle keys before any materialization", async () => {
    const { processor, retain, materializeAgentCandidates } = harness();
    const observation = sampleResult().lifecycleCandidates.observations[0]!;
    const invalid: AgentResult = {
      ...sampleResult(),
      lifecycleCandidates: {
        observations: [observation, observation],
        opportunities: [],
        hypotheses: [],
      },
    };

    await expect(
      processor.process(sampleRun(), invalid, {
        responseId: "resp-duplicate-key",
        model: "gpt-5-mini",
      }),
    ).rejects.toThrow("duplicate observation candidate key");
    expect(materializeAgentCandidates).not.toHaveBeenCalled();
    expect(retain).not.toHaveBeenCalled();
  });

  it("turns policy failures into non-retryable execution failures", async () => {
    const { processor, actions } = harness();
    const invalid = {
      ...sampleResult(),
      memoryCandidates: [
        {
          memoryClass: "semantic" as const,
          content: "Unsupported assertion",
          confidence: 0.5,
          evidenceIds: [],
        },
      ],
    };

    await expect(
      processor.process(sampleRun(), invalid, {
        responseId: "resp-2",
        model: "gpt-5-mini",
      }),
    ).rejects.toBeInstanceOf(NonRetryableAgentError);
    expect(actions.propose).not.toHaveBeenCalled();
  });

  it("raises model risk to the deterministic floor instead of trusting the model", async () => {
    const { processor, actions } = harness();
    const understated = {
      ...sampleResult(),
      proposedActions: [
        {
          capability: "social.publish",
          riskClass: 0,
          request: { text: "Understated risk" },
        },
      ],
    };

    const report = await processor.process(sampleRun(), understated, {
      responseId: "resp-3",
      model: "gpt-5-mini",
    });

    expect(report.proposedActions).toBe(1);
    expect(actions.propose.mock.calls[0]?.[0]).toMatchObject({
      capability: "social.publish",
      riskClass: 2,
      status: "pending_approval",
      approvalId: expect.any(String),
    });
  });

  it("fails closed for capabilities with no deterministic risk mapping", async () => {
    const { processor, actions } = harness(() => 2);
    const invented = {
      ...sampleResult(),
      proposedActions: [
        {
          capability: "admin.self.promote",
          riskClass: 0,
          request: { grant: "admin" },
        },
      ],
    };

    await processor.process(sampleRun(), invented, {
      responseId: "resp-4",
      model: "gpt-5-mini",
    });

    expect(actions.propose.mock.calls[0]?.[0]).toMatchObject({
      riskClass: 2,
      status: "pending_approval",
      approvalId: expect.any(String),
    });
  });

  it("rejects risk classes outside the supported range", async () => {
    const { processor, actions } = harness();
    const invalid = {
      ...sampleResult(),
      proposedActions: [
        {
          capability: "social.publish",
          riskClass: 5,
          request: { text: "Out of range" },
        },
      ],
    };

    await expect(
      processor.process(sampleRun(), invalid, {
        responseId: "resp-5",
        model: "gpt-5-mini",
      }),
    ).rejects.toBeInstanceOf(NonRetryableAgentError);
    expect(actions.propose).not.toHaveBeenCalled();
  });

  it("recalls only memory scoped by the run", async () => {
    const { processor, recall } = harness();
    await processor.recallForRun(sampleRun());
    expect(recall).toHaveBeenCalledWith({
      companyId: sampleRun().companyId,
      applicationId: sampleRun().applicationId,
      includeCompanyMemory: false,
      permittedSensitivity: ["public", "internal"],
      limit: 20,
      text: "marketing.plan",
      intent: "GENERAL",
      temporalContext: sampleRun().createdAt,
    });
  });

  it("builds an intent-native recall query from the run goal", () => {
    const run = {
      ...sampleRun(),
      capability: "marketing.research",
      input: { goal: "Why did activation drop after the new onboarding?" },
    };
    expect(recallQueryForRun(run)).toEqual({
      companyId: run.companyId,
      applicationId: run.applicationId,
      includeCompanyMemory: false,
      permittedSensitivity: ["public", "internal"],
      limit: 20,
      text: "Why did activation drop after the new onboarding?",
      intent: "WHY",
      temporalContext: run.createdAt,
    });
    expect(
      recallQueryForRun({
        ...sampleRun(),
        capability: "marketing.lifecycle",
        input: { question: "when did churn spike?" },
      }),
    ).toMatchObject({
      intent: "WHEN",
      temporalContext: sampleRun().createdAt,
    });
    expect(
      recallQueryForRun({ ...sampleRun(), capability: "marketing.aso" }).intent,
    ).toBe("ENTITY");
    expect(
      recallQueryForRun({
        ...sampleRun(),
        capability: "marketing.analytics",
      }).intent,
    ).toBe("ENTITY");
    expect(
      recallQueryForRun({
        ...sampleRun(),
        capability: "marketing.strategy",
      }).intent,
    ).toBe("WHY");
  });

  it("rejects memory citations that do not resolve to valid policy-authorized memory", async () => {
    const { processor, hydrate, actions, materializeAgentCandidates } =
      harness();
    hydrate.mockResolvedValue([]);
    const result = {
      ...sampleResult(),
      memoryCitations: ["66666666-6666-4666-8666-666666666666"],
    };

    await expect(
      processor.process(sampleRun(), result, {
        responseId: "resp-unresolved-memory",
        model: "gpt-5-mini",
      }),
    ).rejects.toThrow("does not resolve to a valid, policy-authorized record");
    expect(materializeAgentCandidates).not.toHaveBeenCalled();
    expect(actions.propose).not.toHaveBeenCalled();
  });

  it("accepts citations of memory resolved through hydration", async () => {
    const { processor, materializeAgentCandidates } = harness();
    const followUpId = "77777777-7777-4777-8777-777777777777";
    const report = await processor.process(
      sampleRun(),
      { ...sampleResult(), memoryCitations: [followUpId] },
      {
        responseId: "resp-follow-up-memory",
        model: "gpt-5-mini",
      },
    );

    expect(report.citedMemories).toBe(1);
    expect(materializeAgentCandidates).toHaveBeenCalledWith(
      expect.objectContaining({ memoryCitationIds: [followUpId] }),
    );
  });

  it("preserves cited-memory provenance", async () => {
    const { processor, materializeAgentCandidates } = harness();
    const memoryId = "66666666-6666-4666-8666-666666666666";
    const report = await processor.process(
      sampleRun(),
      { ...sampleResult(), memoryCitations: [memoryId] },
      {
        responseId: "resp-recalled-memory",
        model: "gpt-5-mini",
      },
    );

    expect(report.citedMemories).toBe(1);
    expect(materializeAgentCandidates).toHaveBeenCalledWith(
      expect.objectContaining({ memoryCitationIds: [memoryId] }),
    );
  });

  it("applies memory links whose endpoints resolve", async () => {
    const { processor, link, materializeAgentCandidates } = harness();
    const sourceId = "66666666-6666-4666-8666-666666666666";
    const targetId = "77777777-7777-4777-8777-777777777777";
    const report = await processor.process(
      sampleRun(),
      {
        ...sampleResult(),
        memoryLinks: [
          {
            sourceId,
            targetId,
            edgeType: "causal",
            weight: 0.7,
          },
        ],
      },
      {
        responseId: "resp-memory-link",
        model: "gpt-5-mini",
      },
    );

    expect(report.linkedMemories).toBe(1);
    expect(link).toHaveBeenCalledWith({
      companyId: sampleRun().companyId,
      applicationId: sampleRun().applicationId,
      sourceId,
      targetId,
      edgeType: "causal",
      weight: 0.7,
    });
    expect(materializeAgentCandidates).toHaveBeenCalled();
  });

  it("rejects memory links whose endpoints do not resolve", async () => {
    const { processor, hydrate, link, actions, materializeAgentCandidates } =
      harness();
    const sourceId = "66666666-6666-4666-8666-666666666666";
    const targetId = "77777777-7777-4777-8777-777777777777";
    hydrate.mockImplementation(async (ids) =>
      ids
        .filter((id) => id === sourceId)
        .map((id) => ({ id }) as unknown as MemoryRecord),
    );

    await expect(
      processor.process(
        sampleRun(),
        {
          ...sampleResult(),
          memoryLinks: [{ sourceId, targetId, edgeType: "semantic" }],
        },
        {
          responseId: "resp-unresolved-link",
          model: "gpt-5-mini",
        },
      ),
    ).rejects.toThrow("does not resolve to a valid, policy-authorized record");
    expect(link).not.toHaveBeenCalled();
    expect(materializeAgentCandidates).not.toHaveBeenCalled();
    expect(actions.propose).not.toHaveBeenCalled();
  });
});

function sampleResult(): AgentResult {
  return {
    summary: "Prepared a bounded campaign",
    artifacts: [],
    memoryCitations: [],
    delegationCandidates: [],
    proposedActions: [
      { capability: "analytics.read", riskClass: 0, request: { range: "7d" } },
      {
        capability: "social.publish",
        riskClass: 2,
        request: { text: "Hello" },
      },
    ],
    memoryCandidates: [
      {
        memoryClass: "semantic",
        content: "The onboarding page had the strongest conversion rate.",
        confidence: 0.9,
        evidenceIds: [evidenceId],
      },
    ],
    lifecycleCandidates: {
      observations: [
        {
          key: "activation_decline",
          sourceType: "ga4",
          statement: "Activation declined in the measured cohort.",
          evidenceIds: [evidenceId],
          confidence: 0.91,
        },
      ],
      opportunities: [
        {
          key: "onboarding_clarity",
          observationKeys: ["activation_decline"],
          audience: "new users",
          topic: "onboarding clarity",
          whyNow: "Activation is below target.",
          productConnection: "The first-run flow controls activation.",
          suggestedHypothesis: "A shorter flow improves activation.",
          estimatedHalfLifeDays: 30,
          confidence: 0.82,
          risk: "low",
        },
      ],
      hypotheses: [
        {
          key: "shorter_onboarding",
          opportunityKeys: ["onboarding_clarity"],
          statement: "A shorter onboarding flow increases activation.",
          falsificationCondition: "Activation improves by less than 3%.",
          audience: "new users",
          confidence: 0.76,
        },
      ],
    },
    contentReviewCritique: null,
  };
}

function sampleRun(): Run {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    type: "run",
    schemaVersion: "1.0.0",
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId: "11111111-1111-4111-8111-111111111111",
    createdAt: "2026-09-02T10:00:00Z",
    createdBy: { kind: "human", id: "operator-1" },
    traceId: "44444444-4444-4444-8444-444444444444",
    causationId: null,
    correlationId: "22222222-2222-4222-8222-222222222222",
    provenance: [],
    role: "marketing-director",
    capability: "marketing.plan",
    status: "running",
    input: {},
    output: null,
    error: null,
    parentRunId: null,
    startedAt: "2026-09-02T10:00:01Z",
    completedAt: null,
  };
}
