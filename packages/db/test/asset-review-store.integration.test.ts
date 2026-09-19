import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import {
  ApplicationConfigurationSchema,
  AssetReviewRequestSchema,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AssetApprovalPolicyError,
  AssetReviewConflictError,
  PostgresAssetApprovalStore,
  PostgresAssetReviewStore,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("asset review PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_asset_review_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "31313131-3131-4313-8313-313131313131";
  const otherApplicationId = "32323232-3232-4323-8323-323232323232";
  const experimentId = "33333333-3333-4333-8333-333333333333";
  const hypothesisId = "44444444-4444-4444-8444-444444444444";
  const assetId = "34343434-3434-4343-8343-343434343434";
  const approvalId = "35353535-3535-4353-8353-353535353535";
  const evidenceId = "36363636-3636-4363-8363-363636363636";
  const otherEvidenceId = "37373737-3737-4373-8373-373737373737";
  const contentSha256 = "c".repeat(64);
  const configuration = ApplicationConfigurationSchema.parse({
    productSummary: "An evidence-led application.",
    contentReviewPolicy: {
      claimSensitivePhrases: ["improves"],
      requiredReviewers: { low: 1, medium: 1, high: 2 },
    },
  });
  let sql: ReturnType<typeof postgres>;
  let reviewStore: PostgresAssetReviewStore;
  let approvalStore: PostgresAssetApprovalStore;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const source = readdirSync(new URL("../migrations/", import.meta.url))
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) =>
        readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"),
      )
      .join("\n");
    await sql.unsafe(source);
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationId}, ${companyId}, 'review-app', 'Review App', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'other-review-app', 'Other Review App', 'active', 1000000)`;
    await sql`INSERT INTO application_configurations (application_id, configuration)
      VALUES (${applicationId}, ${sql.json(configuration)})`;
    await sql`INSERT INTO hypotheses (application_id, id, specification)
      VALUES (${applicationId}, ${hypothesisId}, '{}')`;
    await sql`INSERT INTO experiments
      (application_id, id, hypothesis_id, title, status, specification)
      VALUES (${applicationId}, ${experimentId}, ${hypothesisId},
              'Review experiment', 'approved', '{}')`;
    await sql`INSERT INTO assets
      (application_id, id, experiment_id, status, channel, format, title,
       content, call_to_action, risk, content_sha256, author_id)
      VALUES (${applicationId}, ${assetId}, ${experimentId}, 'pending_approval',
              'learn', 'article', 'Evidence-led guide',
              ${`The workflow improves clarity [evidence:${evidenceId}].`},
              'Learn more', 'high', ${contentSha256}, 'author-1')`;
    await sql`INSERT INTO approvals (application_id, id, asset_id)
      VALUES (${applicationId}, ${approvalId}, ${assetId})`;
    for (const [owner, id] of [
      [applicationId, evidenceId],
      [otherApplicationId, otherEvidenceId],
    ] as const) {
      await sql`INSERT INTO evidence_records
        (application_id, id, company_id, source, observed_at, content,
         content_sha256, confidence, sensitivity, trace_id,
         created_by_kind, created_by_id)
        VALUES (${owner}, ${id}, ${companyId}, 'fixture', now(), '{}',
                ${canonicalSha256({ id })}, 1, 'internal', ${id}, 'human', 'fixture')`;
    }
    reviewStore = new PostgresAssetReviewStore(sql);
    approvalStore = new PostgresAssetApprovalStore(sql);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("requires distinct independent reviewers for the exact content and policy revision", async () => {
    const context = await reviewStore.loadContext(applicationId, assetId);
    expect(context?.authorId).toBe("author-1");
    if (!context) throw new Error("fixture asset was not found");
    const citations = new Set([evidenceId, otherEvidenceId]);
    const knownEvidenceIds = await reviewStore.knownEvidenceIds(applicationId, [
      ...citations,
    ]);
    expect(knownEvidenceIds).toEqual(new Set([evidenceId]));
    await expect(
      reviewStore.modelEvidenceIds(applicationId, [
        evidenceId,
        otherEvidenceId,
      ]),
    ).resolves.toEqual(new Set([evidenceId]));
    const policy = context.configuration.contentReviewPolicy;
    const policyRevision = canonicalSha256(policy);

    const firstRequest = AssetReviewRequestSchema.parse({
      requestId: "38383838-3838-4383-8383-383838383838",
      locale: "en",
    });
    const first = await reviewStore.record({
      applicationId,
      assetId,
      request: firstRequest,
      reviewerId: "reviewer-1",
      policy,
      policyRevision,
      verdict: "passed",
      issues: [],
      requiredReviewers: 2,
      expectedContentSha256: context.asset.contentSha256,
    });
    expect(first).toMatchObject({
      verdict: "passed",
      passingReviewers: 1,
      requiredReviewers: 2,
      approvalReady: false,
      previousReviewId: null,
    });
    await expect(
      approvalStore.resolve(
        applicationId,
        approvalId,
        "approved",
        "operator-1",
        null,
      ),
    ).rejects.toBeInstanceOf(AssetApprovalPolicyError);
    await expect(
      reviewStore.record({
        applicationId,
        assetId,
        request: firstRequest,
        reviewerId: "reviewer-1",
        policy,
        policyRevision,
        verdict: "passed",
        issues: [],
        requiredReviewers: 2,
        expectedContentSha256: context.asset.contentSha256,
      }),
    ).resolves.toEqual(first);

    const modelRunId = "43434343-4343-4343-8343-434343434343";
    await sql`INSERT INTO agent_runs
      (id, company_id, application_id, role, capability, status, input,
       idempotency_key, trace_id, requested_by_kind, requested_by_id,
       completed_at)
      VALUES (${modelRunId}, ${companyId}, ${applicationId},
              'quality-compliance-editor', 'marketing.quality', 'completed', '{}',
              'model-review-integration', ${modelRunId}, 'human', 'operator-1', now())`;
    const second = await reviewStore.record({
      applicationId,
      assetId,
      request: AssetReviewRequestSchema.parse({
        requestId: "39393939-3939-4393-8393-393939393939",
        locale: "en",
      }),
      reviewerId: "agent:quality-compliance-editor",
      policy,
      policyRevision,
      verdict: "passed",
      issues: [],
      requiredReviewers: 2,
      expectedContentSha256: context.asset.contentSha256,
      provenance: {
        runId: modelRunId,
        responseId: "eve:session:turn",
        model: "gpt-5.5",
        roleRevision: "b".repeat(64),
        critique: {
          assetId,
          contentSha256: context.asset.contentSha256,
          policyRevision,
          locale: "en",
          verdict: "passed",
          summary: "The content is supported by the cited evidence.",
          confidence: 0.91,
          findings: [],
        },
      },
    });
    expect(second).toMatchObject({
      passingReviewers: 2,
      approvalReady: true,
      previousReviewId: first.id,
      reviewKind: "model",
      runId: modelRunId,
      model: "gpt-5.5",
    });
    const revoked = await reviewStore.record({
      applicationId,
      assetId,
      request: AssetReviewRequestSchema.parse({
        requestId: "41414141-4141-4141-8141-414141414141",
        locale: "en",
      }),
      reviewerId: "reviewer-1",
      policy,
      policyRevision,
      verdict: "failed",
      issues: [],
      requiredReviewers: 2,
      expectedContentSha256: context.asset.contentSha256,
    });
    expect(revoked).toMatchObject({
      passingReviewers: 1,
      approvalReady: false,
      previousReviewId: second.id,
    });
    await expect(
      approvalStore.resolve(
        applicationId,
        approvalId,
        "approved",
        "operator-1",
        null,
      ),
    ).rejects.toBeInstanceOf(AssetApprovalPolicyError);
    const restored = await reviewStore.record({
      applicationId,
      assetId,
      request: AssetReviewRequestSchema.parse({
        requestId: "42424242-4242-4242-8242-424242424242",
        locale: "en",
      }),
      reviewerId: "reviewer-1",
      policy,
      policyRevision,
      verdict: "passed",
      issues: [],
      requiredReviewers: 2,
      expectedContentSha256: context.asset.contentSha256,
    });
    expect(restored).toMatchObject({
      passingReviewers: 2,
      approvalReady: true,
      previousReviewId: revoked.id,
    });
    const timeline = await reviewStore.list(applicationId, assetId);
    expect(timeline.map(({ reviewKind }) => reviewKind)).toContain("model");
    await expect(
      approvalStore.resolve(
        applicationId,
        approvalId,
        "approved",
        "operator-1",
        null,
      ),
    ).resolves.toMatchObject({ status: "approved", assetId });
  });

  it("rejects review identity conflicts and idempotency-key input drift", async () => {
    const context = await reviewStore.loadContext(applicationId, assetId);
    if (!context) throw new Error("fixture asset was not found");
    const policy = context.configuration.contentReviewPolicy;
    const request = AssetReviewRequestSchema.parse({
      requestId: "40404040-4040-4404-8404-404040404040",
      locale: "en",
    });
    const base = {
      applicationId,
      assetId,
      request,
      policy,
      policyRevision: canonicalSha256(policy),
      verdict: "passed",
      issues: [],
      requiredReviewers: 2,
      expectedContentSha256: context.asset.contentSha256,
    } as const;
    await expect(
      reviewStore.record({
        ...base,
        policy: {
          ...policy,
          prohibitedClaims: ["tampered policy"],
        },
        reviewerId: "reviewer-3",
      }),
    ).rejects.toBeInstanceOf(AssetReviewConflictError);
    await expect(
      reviewStore.record({ ...base, reviewerId: "author-1" }),
    ).rejects.toBeInstanceOf(AssetReviewConflictError);
    await reviewStore.record({ ...base, reviewerId: "reviewer-3" });
    await expect(
      reviewStore.record({
        ...base,
        reviewerId: "reviewer-4",
      }),
    ).rejects.toBeInstanceOf(AssetReviewConflictError);
  });
}
