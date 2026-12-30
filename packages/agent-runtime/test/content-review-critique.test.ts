import { ExperimentIdSchema } from "@lantern/contracts";
import {
  ApplicationIdSchema,
  AssetIdSchema,
  ApplicationConfigurationSchema,
  AssetReviewSchema,
  type ContentReviewCritique,
} from "@lantern/contracts";
import { canonicalSha256, type AssetReviewStore } from "@lantern/db";
import type { AgentResult, JsonValue, Run } from "@lantern/company-model";
import { describe, expect, it, vi } from "vitest";
import { ContentReviewCritiqueProcessor } from "../src/content-review-critique.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const companyId = "22222222-2222-4222-8222-222222222222";
const assetId = AssetIdSchema.parse("33333333-3333-4333-8333-333333333333");
const runId = "44444444-4444-4444-8444-444444444444";
const requestId = "55555555-5555-4555-8555-555555555555";
const evidenceId = "66666666-6666-4666-8666-666666666666";
const contentSha256 = "a".repeat(64);
const roleRevision = "b".repeat(64);
const configuration = ApplicationConfigurationSchema.parse({
  productSummary: "A bounded test app.",
  contentReviewPolicy: { modelReviewRequiredFor: ["high"] },
});
const policyRevision = canonicalSha256(configuration.contentReviewPolicy);
const asset = {
  id: assetId,
  applicationId,
  experimentId: ExperimentIdSchema.parse(
    "77777777-7777-4777-8777-777777777777",
  ),
  status: "pending_approval" as const,
  channel: "store",
  format: "description",
  title: "Evidence-led description",
  content: `A factual claim [evidence:${evidenceId}].`,
  callToAction: "Learn more",
  risk: "high" as const,
  contentSha256,
  createdAt: "2026-09-06T00:00:00.000Z",
  updatedAt: "2026-09-06T00:00:00.000Z",
};

function harness() {
  const loadContext = vi.fn(async () => ({
    asset,
    authorId: "author-1",
    configuration,
  }));
  const knownEvidenceIds = vi.fn(async () => new Set([evidenceId]));
  const modelEvidenceIds = vi.fn(async () => new Set([evidenceId]));
  const record = vi.fn(async (input) =>
    AssetReviewSchema.parse({
      id: "88888888-8888-4888-8888-888888888888",
      applicationId,
      assetId,
      requestId,
      contentSha256,
      policyRevision,
      locale: "en",
      assetRisk: "high",
      verdict: input.verdict,
      issues: input.issues,
      reviewKind: "model",
      runId,
      responseId: input.provenance?.responseId,
      model: input.provenance?.model,
      roleRevision,
      critique: input.provenance?.critique,
      reviewerId: input.reviewerId,
      previousReviewId: null,
      requiredReviewers: 2,
      passingReviewers: input.verdict === "passed" ? 1 : 0,
      approvalReady: false,
      createdAt: "2026-09-06T00:01:00.000Z",
    }),
  );
  const store: AssetReviewStore = {
    loadContext,
    knownEvidenceIds,
    modelEvidenceIds,
    record,
    list: vi.fn(async () => []),
  };
  return {
    processor: new ContentReviewCritiqueProcessor(store),
    record,
    store,
    loadContext,
    knownEvidenceIds,
    modelEvidenceIds,
  };
}

describe("ContentReviewCritiqueProcessor", () => {
  it("materializes a passing critique with immutable run and model provenance", async () => {
    const { processor, record } = harness();
    const review = await processor.process(run(), result(), {
      responseId: "eve:session:turn",
      model: "gpt-5.5",
    });

    expect(review?.reviewKind).toBe("model");
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        assetId,
        reviewerId: "agent:quality-compliance-editor",
        verdict: "passed",
        provenance: expect.objectContaining({
          runId,
          responseId: "eve:session:turn",
          model: "gpt-5.5",
          roleRevision,
        }),
      }),
    );
  });

  it("turns escalation into a failed review and never grants approval", async () => {
    const { processor, record } = harness();
    const critique = { ...baseCritique(), verdict: "escalated" as const };
    await processor.process(run(), result(critique), {
      responseId: "eve:session:turn",
      model: "gpt-5.5",
    });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ verdict: "failed" }),
    );
  });

  it("rejects stale content before writing review history", async () => {
    const { processor, record, loadContext } = harness();
    loadContext.mockResolvedValue({
      asset: { ...asset, contentSha256: "c".repeat(64) },
      authorId: "author-1",
      configuration,
    });
    await expect(
      processor.process(run(), result(), {
        responseId: "eve:session:turn",
        model: "gpt-5.5",
      }),
    ).rejects.toThrow("changed while the model review was running");
    expect(record).not.toHaveBeenCalled();
  });

  it("rejects out-of-scope evidence and side-effect proposals", async () => {
    const { processor, record } = harness();
    const invented = "99999999-9999-4999-8999-999999999999";
    await expect(
      processor.process(
        run(),
        result({
          ...baseCritique(),
          findings: [
            {
              category: "evidence",
              severity: "warning",
              field: "content",
              message: "Unverified",
              evidenceIds: [invented],
            },
          ],
        }),
        { responseId: "eve:session:turn", model: "gpt-5.5" },
      ),
    ).rejects.toThrow("outside the queued review scope");
    await expect(
      processor.process(
        run(),
        {
          ...result(),
          proposedActions: [
            { capability: "publish", riskClass: 0, request: {} },
          ],
        },
        { responseId: "eve:session:turn", model: "gpt-5.5" },
      ),
    ).rejects.toThrow("side-effect free");
    expect(record).not.toHaveBeenCalled();
  });

  it("accepts a null critique only for capabilities outside quality review", async () => {
    const { processor } = harness();
    await expect(
      processor.process(
        { ...run(), capability: "marketing.research", role: "researcher" },
        { ...result(), contentReviewCritique: null },
        { responseId: "eve:session:turn", model: "gpt-5-mini" },
      ),
    ).resolves.toBeNull();
    await expect(
      processor.process(
        { ...run(), capability: "marketing.research", role: "researcher" },
        result(),
        { responseId: "eve:session:turn", model: "gpt-5-mini" },
      ),
    ).rejects.toThrow("Only marketing.quality");
  });

  it("rejects missing role revisions and output binding drift", async () => {
    const { processor, record } = harness();
    await expect(
      processor.process({ ...run(), roleRevision: null }, result(), {
        responseId: "eve:session:turn",
        model: "gpt-5.5",
      }),
    ).rejects.toThrow("no role revision");
    await expect(
      processor.process(run(), result({ ...baseCritique(), locale: "fr" }), {
        responseId: "eve:session:turn",
        model: "gpt-5.5",
      }),
    ).rejects.toThrow("not bound to the queued asset revision");
    expect(record).not.toHaveBeenCalled();
  });

  it("rejects contradictory passing findings and a changed deterministic result", async () => {
    const { processor, record, knownEvidenceIds } = harness();
    await expect(
      processor.process(
        run(),
        result({
          ...baseCritique(),
          findings: [
            {
              category: "compliance",
              severity: "error",
              field: "content",
              message: "Blocking issue",
              evidenceIds: [],
            },
          ],
        }),
        { responseId: "eve:session:turn", model: "gpt-5.5" },
      ),
    ).rejects.toThrow("cannot contain error findings");

    knownEvidenceIds.mockResolvedValue(new Set());
    await expect(
      processor.process(run(), result(), {
        responseId: "eve:session:turn",
        model: "gpt-5.5",
      }),
    ).rejects.toThrow("Deterministic review no longer matches");
    expect(record).not.toHaveBeenCalled();
  });

  it("rejects an absent typed quality critique", async () => {
    const { processor, record } = harness();
    await expect(
      processor.process(
        run(),
        { ...result(), contentReviewCritique: null },
        { responseId: "eve:session:turn", model: "gpt-5.5" },
      ),
    ).rejects.toThrow("typed contracts");
    expect(record).not.toHaveBeenCalled();
  });

  it("rejects evidence that the application knows but the model may not read", async () => {
    const { processor, record, modelEvidenceIds } = harness();
    modelEvidenceIds.mockResolvedValue(new Set());
    await expect(
      processor.process(run(), result(), {
        responseId: "eve:session:turn",
        model: "gpt-5.5",
      }),
    ).rejects.toThrow("unavailable to the model");
    expect(record).not.toHaveBeenCalled();
  });
});

function run(): Run {
  return {
    id: runId,
    type: "run",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-06T00:00:00.000Z",
    createdBy: { kind: "human", id: "operator-1" },
    traceId: runId,
    causationId: null,
    correlationId: runId,
    provenance: [],
    role: "quality-compliance-editor",
    roleRevision,
    capability: "marketing.quality",
    status: "running",
    input: {
      requestId,
      assetId,
      contentSha256,
      policyRevision,
      locale: "en",
      policy: configuration.contentReviewPolicy,
      asset: {
        channel: asset.channel,
        title: asset.title,
        content: asset.content,
        callToAction: asset.callToAction,
        risk: asset.risk,
      },
      deterministicIssues: [],
      evidenceIds: [evidenceId],
    } as JsonValue,
    parentRunId: null,
    startedAt: "2026-09-06T00:00:01.000Z",
    completedAt: null,
  };
}

function baseCritique(): ContentReviewCritique {
  return {
    assetId,
    contentSha256,
    policyRevision,
    locale: "en",
    verdict: "passed",
    summary: "The copy is supported and consistent with the supplied policy.",
    confidence: 0.9,
    findings: [],
  };
}

function result(critique = baseCritique()): AgentResult {
  return {
    summary: "Independent content review completed.",
    artifacts: [],
    proposedActions: [],
    delegationCandidates: [],
    memoryCitations: [],
    memoryCandidates: [],
    lifecycleCandidates: {
      observations: [],
      opportunities: [],
      hypotheses: [],
    },
    contentReviewCritique: critique,
  };
}
