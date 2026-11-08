import type { Evidence } from "@lantern/company-model";
import type { Hypothesis, Observation, Opportunity } from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import { describe, expect, it, vi } from "vitest";
import {
  createMarketScoutingFindingsMaterializer,
  type MarketScoutingEvidenceHydrator,
  type MarketScoutingFindingLifecycle,
} from "../src/market-scouting-findings.js";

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
  const lifecycle: MarketScoutingFindingLifecycle = {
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
  };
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

describe("market scouting findings materializer", () => {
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
