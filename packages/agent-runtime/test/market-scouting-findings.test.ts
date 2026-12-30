import type { MarketScoutingPendingFindingsProjection } from "@lantern/db";
import type { Evidence } from "@lantern/company-model";
import {
  MarketScoutingPolicyConfigSchema,
  PublicDiscussionEvidenceContentSchema,
  publicDiscussionEvidenceSource,
  publicForumProvider,
  type Hypothesis,
  type Observation,
  type Opportunity,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import { describe, expect, it, vi } from "vitest";
import {
  createMarketScoutingFindingsMaterializer,
  MarketScoutingFindingsProjector,
  type MarketScoutingEvidenceHydrator,
  type MarketScoutingFindingLifecycle,
} from "../src/market-scouting-findings.js";
import type { ApplicationExecutionState } from "../src/application-execution-state.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const evidenceId = "22222222-2222-4222-8222-222222222222";
const capturedAt = "2026-11-08T10:00:00.000Z";

function makeEvidence(overrides: Partial<Evidence> = {}): Evidence {
  const content = { body: "opaque stored source material" };
  return {
    id: evidenceId,
    type: "evidence",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: capturedAt,
    createdBy: { kind: "human", id: "collector" },
    traceId: "33333333-3333-4333-8333-333333333333",
    causationId: null,
    correlationId: null,
    provenance: [],
    source: "social_listening:public_forum",
    observedAt: capturedAt,
    content,
    contentSha256: canonicalSha256(content),
    confidence: 1,
    sensitivity: "internal",
    ...overrides,
  };
}

function setup(candidate: unknown) {
  const evidence = makeEvidence();
  const savedObservations = new Map<string, Observation>();
  const savedOpportunities = new Map<string, Opportunity>();
  const savedHypotheses = new Map<string, Hypothesis>();
  const hydrator: MarketScoutingEvidenceHydrator = {
    getManyForModel: vi.fn<MarketScoutingEvidenceHydrator["getManyForModel"]>(
      async (_applicationId, ids) =>
        ids.includes(evidence.id) ? [evidence] : [],
    ),
  } as unknown as MarketScoutingEvidenceHydrator;
  const lifecycle = {
    createObservation: vi.fn<
      MarketScoutingFindingLifecycle["createObservation"]
    >(async (value) => {
      savedObservations.set(value.id, value);
      return value;
    }),
    ensureOpportunityCandidate: vi.fn<
      MarketScoutingFindingLifecycle["ensureOpportunityCandidate"]
    >(async (value) => {
      const old = [...savedOpportunities.values()].find(
        (item) =>
          item.derivation?.deduplicationKey ===
            value.derivation?.deduplicationKey &&
          Date.parse(value.observedAt) <
            Date.parse(item.derivation?.cooldownUntil ?? ""),
      );
      if (old) return { opportunity: old, created: false };
      savedOpportunities.set(value.id, value);
      return { opportunity: value, created: true };
    }),
    createHypothesis: vi.fn<MarketScoutingFindingLifecycle["createHypothesis"]>(
      async (value) => {
        savedHypotheses.set(value.id, value);
        return value;
      },
    ),
  } satisfies MarketScoutingFindingLifecycle;
  const logger = { warn: vi.fn() };
  const normalizeCandidate = vi.fn(() => candidate as never);
  const materializer = createMarketScoutingFindingsMaterializer({
    evidence: hydrator,
    logger: logger as never,
    isCurrentEvidence: async () => true,
    assertCanWrite: async () => {},
    normalizeCandidate,
    lifecycle,
  });
  return {
    evidence,
    hydrator,
    lifecycle,
    materializer,
    logger,
    normalizeCandidate,
    savedObservations,
    savedOpportunities,
    savedHypotheses,
  };
}

const policy = {
  verifiedProductClaims: ["automated misting controls humidity"],
  allowedTopics: ["misting"],
  forbiddenTopics: ["illegal substances"],
};
const matchingCandidate = {
  workflowCategory: "troubleshooting",
  questionText: "Why is my automated misting inconsistent?",
  contextText: "I need help keeping humidity stable.",
  sourceDate: "2026-11-07T08:00:00.000Z",
};

function setupProjector(
  overrides: {
    currentPolicyDigest?: string;
    currentPolicyRevision?: number;
    active?: boolean;
    currentEvidence?: boolean;
    currentPointer?: boolean;
    sensitivity?: Evidence["sensitivity"];
    useSystemClock?: boolean;
    query?: string;
    configuredQuery?: string;
  } = {},
) {
  const content = PublicDiscussionEvidenceContentSchema.parse({
    kind: "public_discussion",
    schemaVersion: "1.0.0",
    provider: publicForumProvider,
    sourceId: "public-forum:permies",
    externalKeySha256: "c".repeat(64),
    sourceUrl: "https://permies.com/t/123/misting-journal",
    query: overrides.query ?? "local match: mushroom grow journal",
    title: "How do I keep a mushroom grow journal?",
    excerpt: "I need help tracking misting and humidity in my grow journal.",
    sourceRevision: "thread-r1",
    sourceAuthoritySha256: "d".repeat(64),
    sourceContentSha256: "e".repeat(64),
    normalizedContentSha256: "f".repeat(64),
    capturedAt,
    sourceTime: "2026-11-07T08:00:00.000Z",
    coverage: "original_thread",
    lifecycle: "active",
    untrusted: true,
  });
  const evidence = makeEvidence({
    source: publicDiscussionEvidenceSource,
    sensitivity: overrides.sensitivity ?? "public",
    content,
    contentSha256: canonicalSha256(content),
  });
  const config = MarketScoutingPolicyConfigSchema.parse({
    schemaVersion: 1,
    cadenceHours: 6,
    sources: [
      {
        sourceId: "public-forum:permies",
        channel: "forums",
        provider: publicForumProvider,
        connectionId: "44444444-4444-4444-8444-444444444444",
        allowedHosts: ["permies.com"],
        discoveryUrls: ["https://permies.com/forums"],
        queries: [overrides.configuredQuery ?? "mushroom grow journal"],
        maxSearches: 1,
        maxPageReads: 2,
        maxCandidates: 3,
      },
    ],
    limits: {
      maxSearches: 1,
      maxPageReads: 2,
      maxCandidates: 3,
      maxCycleCostMicros: "500000",
      maxDailyCostMicros: "1000000",
    },
  });
  const digest = "b".repeat(64);
  const cycle = {
    cycleId: "55555555-5555-4555-8555-555555555555",
    applicationId,
    companyId,
    receipt: {
      applicationId,
      policyRevision: 1,
      policyDigest: digest,
      status: "partial",
      sources: [
        {
          sourceId: "public-forum:permies",
          provider: publicForumProvider,
          evidenceIds: [evidence.id],
        },
      ],
    },
  } as MarketScoutingPendingFindingsProjection;
  const currentApplication = {
    id: applicationId,
    companyId,
    status: "active",
    controls: { externalActionsEnabled: true },
    configuration: {
      verifiedProductClaims: policy.verifiedProductClaims,
      contentPolicy: {
        allowedTopics: policy.allowedTopics,
        forbiddenTopics: policy.forbiddenTopics,
      },
    },
  } as ApplicationExecutionState;
  const currentPolicy = {
    applicationId,
    companyId,
    revision: overrides.currentPolicyRevision ?? 1,
    policyDigest: overrides.currentPolicyDigest ?? digest,
    lifecycle: overrides.active === false ? "paused" : "active",
    config,
  };
  const store = {
    listPendingFindingsProjections: vi.fn(async () => [cycle]),
    getPolicyRevision: vi.fn(async () => ({
      applicationId,
      companyId,
      revision: 1,
      policyDigest: digest,
      config,
      createdAt: capturedAt,
    })),
    getPolicy: vi.fn(async () => currentPolicy),
    markFindingsProjectionComplete: vi
      .fn<(input: { projection: unknown }) => Promise<boolean>>()
      .mockResolvedValue(true),
  };
  const hydratedEvidence = {
    getManyForModel: vi.fn(async () => [evidence]),
  };
  const lifecycleHarness = setup(matchingCandidate);
  const lifecycle = lifecycleHarness.lifecycle;
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const socialListening = {
    getMentionEvidenceState: vi.fn(async () =>
      overrides.currentEvidence === false
        ? {
            lifecycle: "deleted",
            evidenceId:
              overrides.currentPointer === false
                ? "99999999-9999-4999-8999-999999999999"
                : evidence.id,
            sourceUpdatedAt: capturedAt,
          }
        : {
            lifecycle: "active",
            evidenceId:
              overrides.currentPointer === false
                ? "99999999-9999-4999-8999-999999999999"
                : evidence.id,
            sourceUpdatedAt: capturedAt,
          },
    ),
  };
  const loadApplication = vi.fn(async () => currentApplication);
  const projector = new MarketScoutingFindingsProjector({
    store: store as never,
    evidence: hydratedEvidence as never,
    lifecycle,
    socialListening: socialListening as never,
    loadApplication,
    isStopped: vi.fn(async () => false),
    logger: logger as never,
    ...(overrides.useSystemClock
      ? {}
      : { now: () => new Date("2026-11-08T10:05:00.000Z") }),
  });
  return {
    projector,
    store,
    logger,
    lifecycle,
    socialListening,
    loadApplication,
    cycle,
    currentApplication,
    currentPolicy,
    savedObservations: lifecycleHarness.savedObservations,
    savedOpportunities: lifecycleHarness.savedOpportunities,
    savedHypotheses: lifecycleHarness.savedHypotheses,
  };
}

describe("market scouting findings materializer", () => {
  it("projects Firepanda discovery markers while matching the exact configured query", async () => {
    const matching = setupProjector({
      query: "Firepanda search: mushroom grow journal",
    });
    await matching.projector.runPending();
    expect(matching.savedObservations.size).toBe(1);
    expect(matching.savedOpportunities.size).toBe(1);
    expect(matching.savedHypotheses.size).toBe(1);

    const mismatch = setupProjector({
      query: "Firepanda search: mushroom grow journal extra",
    });
    await mismatch.projector.runPending();
    expect(mismatch.savedObservations.size).toBe(0);
    expect(mismatch.savedOpportunities.size).toBe(0);
    expect(mismatch.savedHypotheses.size).toBe(0);
  });

  it("preserves and projects an exact maximum-length search query", async () => {
    const query = `mushroom grow journal${"x".repeat(279)}`;
    expect(query).toHaveLength(300);
    const harness = setupProjector({ query, configuredQuery: query });
    await harness.projector.runPending();
    expect(harness.savedObservations.size).toBe(1);
    expect(harness.savedOpportunities.size).toBe(1);
    expect(harness.savedHypotheses.size).toBe(1);
  });

  it("hydrates scoped evidence and persists deterministic observation, opportunity, hypothesis links", async () => {
    const harness = setup(matchingCandidate);
    const first = await harness.materializer.materialize({
      applicationId,
      expectedCompanyId: companyId,
      evidenceIds: [evidenceId],
      policy,
    });
    const replay = await harness.materializer.materialize({
      applicationId,
      expectedCompanyId: companyId,
      evidenceIds: [evidenceId],
      policy,
    });

    expect(first.findings).toHaveLength(1);
    const finding = first.findings[0]!;
    expect(finding.observation.evidenceIds).toEqual([evidenceId]);
    expect(finding.opportunity.observationIds).toEqual([
      finding.observation.id,
    ]);
    expect(finding.hypothesis.opportunityIds).toEqual([finding.opportunity.id]);
    expect(finding.observation.statement).not.toContain(
      "opaque stored source material",
    );
    expect(replay.findings[0]?.observation.id).toBe(finding.observation.id);
    expect(replay.findings[0]?.opportunity.id).toBe(finding.opportunity.id);
    expect(replay.findings[0]?.hypothesis.id).toBe(finding.hypothesis.id);
    expect(harness.savedObservations.size).toBe(1);
    expect(harness.savedOpportunities.size).toBe(1);
    expect(harness.savedHypotheses.size).toBe(1);
  });

  it("rejects unsupported claims, forbidden topics, malformed candidates, and future source dates", async () => {
    for (const candidate of [
      { ...matchingCandidate, questionText: "I like the weather." },
      {
        ...matchingCandidate,
        questionText: "How do I source illegal substances for misting?",
      },
      { ...matchingCandidate, sourceDate: "not-a-date" },
      { ...matchingCandidate, sourceDate: "2026-11-09T00:00:00.000Z" },
    ]) {
      const harness = setup(candidate);
      const result = await harness.materializer.materialize({
        applicationId,
        expectedCompanyId: companyId,
        evidenceIds: [evidenceId],
        policy,
      });
      expect(result.findings).toEqual([]);
      expect(result.rejectedEvidenceIds).toEqual([evidenceId]);
      expect(harness.savedObservations.size).toBe(0);
    }
  });

  it("refuses caller supplied evidence that cannot be hydrated for the requested application", async () => {
    const harness = setup(matchingCandidate);
    vi.mocked(harness.hydrator.getManyForModel).mockResolvedValue([]);
    const result = await harness.materializer.materialize({
      applicationId,
      expectedCompanyId: companyId,
      evidenceIds: [evidenceId],
      policy,
    });
    expect(result.rejectedEvidenceIds).toEqual([evidenceId]);
    expect(result.findings).toEqual([]);
    expect(harness.savedObservations.size).toBe(0);
  });

  it("refuses hydrated evidence from another company before normalization or writes", async () => {
    const harness = setup(matchingCandidate);
    const foreignCompanyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    vi.mocked(harness.hydrator.getManyForModel).mockResolvedValue([
      makeEvidence({ companyId: foreignCompanyId }),
    ]);

    const result = await harness.materializer.materialize({
      applicationId,
      expectedCompanyId: companyId,
      evidenceIds: [evidenceId],
      policy,
    });

    expect(result.findings).toEqual([]);
    expect(result.rejectedEvidenceIds).toEqual([evidenceId]);
    expect(harness.normalizeCandidate).not.toHaveBeenCalled();
    expect(harness.savedObservations.size).toBe(0);
    expect(harness.savedOpportunities.size).toBe(0);
    expect(harness.savedHypotheses.size).toBe(0);
    expect(harness.logger.warn).toHaveBeenCalledWith(
      {
        eventType: "market_scouting.findings_company_scope_refused",
        applicationId,
        companyId,
        reason: "evidence_company_mismatch",
      },
      "Market scouting refused hydrated evidence outside company scope",
    );
    const warningFields = harness.logger.warn.mock.calls[0]?.[0];
    expect(JSON.stringify(warningFields)).not.toContain(foreignCompanyId);
    expect(JSON.stringify(warningFields)).not.toContain(evidenceId);
  });

  it("refuses evidence with an unparseable expiration before lifecycle writes", async () => {
    const harness = setup(matchingCandidate);
    vi.mocked(harness.hydrator.getManyForModel).mockResolvedValue([
      makeEvidence({ expiresAt: "not-a-timestamp" }),
    ]);

    const result = await harness.materializer.materialize({
      applicationId,
      expectedCompanyId: companyId,
      evidenceIds: [evidenceId],
      policy,
    });

    expect(result.rejectedEvidenceIds).toEqual([evidenceId]);
    expect(harness.normalizeCandidate).not.toHaveBeenCalled();
    expect(harness.savedObservations.size).toBe(0);
    expect(harness.savedOpportunities.size).toBe(0);
    expect(harness.savedHypotheses.size).toBe(0);
  });

  it("breaks verified-claim fit ties by claim text", async () => {
    const harness = setup(matchingCandidate);
    const result = await harness.materializer.materialize({
      applicationId,
      expectedCompanyId: companyId,
      evidenceIds: [evidenceId],
      policy: {
        ...policy,
        verifiedProductClaims: [
          "automated misting controls humidity",
          "automated misting humidity system",
        ],
      },
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.opportunity.topic).toBe(
      "automated misting controls humidity",
    );
  });

  it("orders equally ranked findings by opportunity id regardless of input order", async () => {
    const secondEvidenceId = "88888888-8888-4888-8888-888888888888";
    const secondEvidence = makeEvidence({ id: secondEvidenceId });
    const results: string[][] = [];
    for (const reverse of [false, true]) {
      const harness = setup(matchingCandidate);
      const records = reverse
        ? [secondEvidence, harness.evidence]
        : [harness.evidence, secondEvidence];
      vi.mocked(harness.hydrator.getManyForModel).mockResolvedValue(records);
      const result = await harness.materializer.materialize({
        applicationId,
        expectedCompanyId: companyId,
        evidenceIds: records.map((record) => record.id),
        policy,
      });
      const ids = result.findings.map((finding) => finding.opportunity.id);
      expect(ids).toHaveLength(2);
      expect(ids).toEqual([...ids].sort());
      expect(new Set(result.findings.map((finding) => finding.rank)).size).toBe(
        1,
      );
      results.push(ids);
    }
    expect(results[0]).toEqual(results[1]);
  });

  it("continues to refuse restricted and confidential evidence", async () => {
    for (const sensitivity of ["restricted", "confidential"] as const) {
      const harness = setup(matchingCandidate);
      vi.mocked(harness.hydrator.getManyForModel).mockResolvedValue([
        makeEvidence({ sensitivity }),
      ]);

      const result = await harness.materializer.materialize({
        applicationId,
        expectedCompanyId: companyId,
        evidenceIds: [evidenceId],
        policy,
      });

      expect(result.findings).toEqual([]);
      expect(result.rejectedEvidenceIds).toEqual([evidenceId]);
      expect(harness.savedObservations.size).toBe(0);
      expect(harness.savedOpportunities.size).toBe(0);
      expect(harness.savedHypotheses.size).toBe(0);
    }
  });

  it("fails closed when the expected company scope is missing", async () => {
    const harness = setup(matchingCandidate);
    await expect(
      harness.materializer.materialize({
        applicationId,
        expectedCompanyId: "",
        evidenceIds: [evidenceId],
        policy,
      }),
    ).rejects.toThrow("Company scope is required");
    expect(harness.hydrator.getManyForModel).not.toHaveBeenCalled();
    expect(harness.savedObservations.size).toBe(0);
  });
});

describe("market scouting findings projector", () => {
  it("hydrates current public evidence, writes linked findings, and stores the checkpoint", async () => {
    const harness = setupProjector({ useSystemClock: true });

    await harness.projector.projectCycle(harness.cycle);

    const projection = vi.mocked(harness.store.markFindingsProjectionComplete)
      .mock.calls[0]![0].projection;
    expect(projection).toMatchObject({
      disposition: "projected",
      authorizingPolicyRevision: 1,
      findingCount: 1,
      rejectedCount: 0,
      findings: [
        {
          evidenceId,
          sourceUrl: "https://permies.com/t/123/misting-journal",
          claim: "automated misting controls humidity",
          sourceDateUnknown: false,
        },
      ],
    });
    expect(harness.store.markFindingsProjectionComplete).toHaveBeenCalledOnce();
    expect(harness.lifecycle.createObservation).toHaveBeenCalledOnce();
    expect(harness.lifecycle.ensureOpportunityCandidate).toHaveBeenCalledOnce();
    expect(harness.lifecycle.createHypothesis).toHaveBeenCalledOnce();
    expect(harness.logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "market_scouting.findings_projected",
        findingCount: 1,
        rejectedCount: 0,
      }),
      expect.any(String),
    );
  });

  it("checkpoints stale current-source evidence as rejected without creating lifecycle records", async () => {
    const harness = setupProjector({ currentEvidence: false });

    await harness.projector.projectCycle(harness.cycle);

    expect(harness.store.markFindingsProjectionComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        projection: expect.objectContaining({
          disposition: "projected",
          findingCount: 0,
          rejectedCount: 1,
          findings: [],
        }),
      }),
    );
    expect(
      harness.socialListening.getMentionEvidenceState,
    ).toHaveBeenCalledWith(applicationId, publicForumProvider, "c".repeat(64));
    expect(harness.lifecycle.createObservation).not.toHaveBeenCalled();
    expect(harness.lifecycle.ensureOpportunityCandidate).not.toHaveBeenCalled();
    expect(harness.lifecycle.createHypothesis).not.toHaveBeenCalled();
  });

  it("refuses a validly scoped mention when the current source pointer names another record", async () => {
    const harness = setupProjector({ currentPointer: false });

    await harness.projector.projectCycle(harness.cycle);

    expect(
      harness.socialListening.getMentionEvidenceState,
    ).toHaveBeenCalledOnce();
    expect(harness.store.markFindingsProjectionComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        projection: expect.objectContaining({
          findingCount: 0,
          rejectedCount: 1,
          findings: [],
        }),
      }),
    );
    expect(harness.lifecycle.createObservation).not.toHaveBeenCalled();
  });

  it.each(["restricted", "confidential"] as const)(
    "refuses %s public-discussion evidence even when its current pointer is active",
    async (sensitivity) => {
      const harness = setupProjector({ sensitivity });

      await harness.projector.projectCycle(harness.cycle);

      expect(harness.store.markFindingsProjectionComplete).toHaveBeenCalledWith(
        expect.objectContaining({
          projection: expect.objectContaining({
            findingCount: 0,
            rejectedCount: 1,
            findings: [],
          }),
        }),
      );
      expect(harness.lifecycle.createObservation).not.toHaveBeenCalled();
    },
  );

  it("permits internal evidence only when the current source pointer remains active", async () => {
    const harness = setupProjector({ sensitivity: "internal" });

    await harness.projector.projectCycle(harness.cycle);

    expect(harness.store.markFindingsProjectionComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        projection: expect.objectContaining({
          findingCount: 1,
          rejectedCount: 0,
        }),
      }),
    );
    expect(harness.lifecycle.createObservation).toHaveBeenCalledOnce();
  });

  it("records a superseded checkpoint when the policy digest has changed", async () => {
    const harness = setupProjector({
      currentPolicyDigest: "9".repeat(64),
      currentPolicyRevision: 2,
      useSystemClock: true,
    });

    await harness.projector.projectCycle(harness.cycle);

    expect(harness.store.markFindingsProjectionComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        projection: {
          disposition: "superseded",
          authorizingPolicyRevision: null,
          supersededByPolicyRevision: 2,
          supersededReason: "policy_changed",
          findingCount: 0,
          rejectedCount: 0,
          findings: [],
        },
      }),
    );
    expect(harness.lifecycle.createObservation).not.toHaveBeenCalled();
  });

  it("keeps pending projection work when the checkpoint compare-and-set fails", async () => {
    const harness = setupProjector();
    vi.mocked(harness.store.markFindingsProjectionComplete).mockResolvedValue(
      false,
    );

    await expect(harness.projector.projectCycle(harness.cycle)).rejects.toThrow(
      "checkpoint was not persisted",
    );
    expect(harness.lifecycle.createObservation).toHaveBeenCalledOnce();
    expect(harness.lifecycle.ensureOpportunityCandidate).toHaveBeenCalledOnce();
    expect(harness.lifecycle.createHypothesis).toHaveBeenCalledOnce();
    expect(harness.store.markFindingsProjectionComplete).toHaveBeenCalledOnce();
    expect(harness.savedObservations.size).toBe(1);
    expect(harness.savedOpportunities.size).toBe(1);
    expect(harness.savedHypotheses.size).toBe(1);
  });

  it("logs a failed pending replay and can recover it on a later poll", async () => {
    const harness = setupProjector();
    vi.mocked(harness.lifecycle.createHypothesis).mockRejectedValueOnce(
      new Error("transient lifecycle outage"),
    );

    await harness.projector.runPending(7);
    expect(harness.store.listPendingFindingsProjections).toHaveBeenCalledWith(
      undefined,
      7,
      undefined,
      true,
    );
    expect(harness.store.markFindingsProjectionComplete).not.toHaveBeenCalled();
    expect(harness.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "market_scouting.findings_projection_failed",
        applicationId,
        companyId,
        cycleId: "55555555-5555-4555-8555-555555555555",
      }),
      expect.any(String),
    );

    await harness.projector.runPending(7);
    expect(harness.lifecycle.createObservation).toHaveBeenCalledTimes(2);
    expect(harness.lifecycle.createHypothesis).toHaveBeenCalledTimes(2);
    expect(harness.store.markFindingsProjectionComplete).toHaveBeenCalledOnce();
    expect(harness.savedObservations.size).toBe(1);
    expect(harness.savedOpportunities.size).toBe(1);
    expect(harness.savedHypotheses.size).toBe(1);
  });

  it("starts a single polling interval and stops future scans", async () => {
    const harness = setupProjector();
    vi.useFakeTimers();
    vi.mocked(harness.store.listPendingFindingsProjections).mockResolvedValue(
      [],
    );

    try {
      harness.projector.start(1_000);
      harness.projector.start(1_000);
      expect(
        harness.store.listPendingFindingsProjections,
      ).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(1_000);
      expect(
        harness.store.listPendingFindingsProjections,
      ).toHaveBeenCalledTimes(2);
      harness.projector.stop();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(
        harness.store.listPendingFindingsProjections,
      ).toHaveBeenCalledTimes(2);
    } finally {
      harness.projector.stop();
      vi.useRealTimers();
    }
  });

  it("logs a failed pending scan and resumes scanning on the next call", async () => {
    const harness = setupProjector();
    vi.mocked(
      harness.store.listPendingFindingsProjections,
    ).mockRejectedValueOnce(new Error("temporary database outage"));

    await harness.projector.runPending();
    expect(harness.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "market_scouting.findings_projection_scan_failed",
      }),
      expect.any(String),
    );
    expect(harness.store.markFindingsProjectionComplete).not.toHaveBeenCalled();

    await harness.projector.runPending();
    expect(harness.store.markFindingsProjectionComplete).toHaveBeenCalledOnce();
  });

  it.each(["verifiedProductClaims", "contentPolicy"] as const)(
    "rechecks current %s before each durable lifecycle write",
    async (field) => {
      const harness = setupProjector();
      const changedClaimsApplication = {
        ...harness.currentApplication,
        configuration: {
          ...harness.currentApplication.configuration,
          ...(field === "verifiedProductClaims"
            ? { verifiedProductClaims: ["claims changed during projection"] }
            : {
                contentPolicy: {
                  allowedTopics: ["changed topic"],
                  forbiddenTopics: [],
                },
              }),
        },
      } as ApplicationExecutionState;
      harness.loadApplication
        .mockResolvedValueOnce(harness.currentApplication)
        .mockResolvedValueOnce(harness.currentApplication)
        .mockResolvedValueOnce(changedClaimsApplication);

      await expect(
        harness.projector.projectCycle(harness.cycle),
      ).rejects.toThrow("not currently authorized");
      expect(harness.lifecycle.createObservation).toHaveBeenCalledOnce();
      expect(
        harness.lifecycle.ensureOpportunityCandidate,
      ).not.toHaveBeenCalled();
      expect(harness.lifecycle.createHypothesis).not.toHaveBeenCalled();
      expect(
        harness.store.markFindingsProjectionComplete,
      ).not.toHaveBeenCalled();
    },
  );

  it("defers findings projection while the current scouting policy is paused", async () => {
    const harness = setupProjector({ active: false });

    await expect(harness.projector.projectCycle(harness.cycle)).rejects.toThrow(
      "deferred until its policy is active",
    );
    expect(harness.store.markFindingsProjectionComplete).not.toHaveBeenCalled();
    expect(harness.lifecycle.createObservation).not.toHaveBeenCalled();
  });

  it("rechecks the current policy revision before writing a finding", async () => {
    const harness = setupProjector();
    vi.mocked(harness.store.getPolicy)
      .mockResolvedValueOnce(harness.currentPolicy)
      .mockResolvedValueOnce({
        ...harness.currentPolicy,
        revision: 2,
      });

    await expect(harness.projector.projectCycle(harness.cycle)).rejects.toThrow(
      "not currently authorized",
    );
    expect(harness.lifecycle.createObservation).not.toHaveBeenCalled();
    expect(harness.store.markFindingsProjectionComplete).not.toHaveBeenCalled();
  });
});
