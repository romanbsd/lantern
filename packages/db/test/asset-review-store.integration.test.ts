import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import {
  AssetIdSchema,
  ApplicationConfigurationSchema,
  AssetReviewRequestSchema,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AssetApprovalPolicyError,
  AssetReviewConflictError,
  PostgresEvidenceStore,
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
  const assetId = AssetIdSchema.parse("34343434-3434-4343-8343-343434343434");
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

  it("exposes only unexpired evidence at the active current model-source pointer", async () => {
    const voiceConnectionId = randomUUID();
    const otherVoiceConnectionId = randomUUID();
    const socialConnectionId = randomUUID();
    const otherSocialConnectionId = randomUUID();
    await sql`
      INSERT INTO integration_connections (
        id, company_id, application_id, scope, provider, display_name,
        capabilities, granted_scopes, account_identity, manifest_revision,
        created_by
      ) VALUES
        (${voiceConnectionId}, ${companyId}, ${applicationId}, 'application',
          'fixture-voice', 'Review voice fixture', ${sql.json(["fixture.voice"])},
          '[]', 'review-voice', 'v1', 'test'),
        (${otherVoiceConnectionId}, ${companyId}, ${otherApplicationId}, 'application',
          'fixture-voice', 'Other review voice fixture', ${sql.json(["fixture.voice"])},
          '[]', 'other-review-voice', 'v1', 'test'),
        (${socialConnectionId}, ${companyId}, ${applicationId}, 'application',
          'mastodon', 'Review social fixture',
          ${sql.json(["evidence.collect.social_listening.mastodon_mentions"])},
          '[]', 'review-social', 'v1', 'test'),
        (${otherSocialConnectionId}, ${companyId}, ${otherApplicationId}, 'application',
          'mastodon', 'Other review social fixture',
          ${sql.json(["evidence.collect.social_listening.mastodon_mentions"])},
          '[]', 'other-review-social', 'v1', 'test')
    `;

    const ids = {
      ordinaryPublic: randomUUID(),
      restricted: randomUUID(),
      expiredInternal: randomUUID(),
      expiredPublic: randomUUID(),
      voiceCurrent: randomUUID(),
      voiceOld: randomUUID(),
      voiceReplacement: randomUUID(),
      voiceDeleted: randomUUID(),
      voiceForeign: randomUUID(),
      socialActive: randomUUID(),
      socialOld: randomUUID(),
      socialReplacement: randomUUID(),
      socialDeleted: randomUUID(),
      socialForeign: randomUUID(),
    };
    const observedAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const expiredAt = new Date(Date.now() - 60 * 60 * 1000);
    const evidenceRows = [
      {
        id: ids.ordinaryPublic,
        app: applicationId,
        source: "fixture",
        sensitivity: "public",
        expiresAt: null,
      },
      {
        id: ids.restricted,
        app: applicationId,
        source: "fixture",
        sensitivity: "restricted",
        expiresAt: null,
      },
      {
        id: ids.expiredInternal,
        app: applicationId,
        source: "fixture",
        sensitivity: "internal",
        expiresAt: expiredAt,
      },
      {
        id: ids.expiredPublic,
        app: applicationId,
        source: "fixture",
        sensitivity: "public",
        expiresAt: expiredAt,
      },
      ...[
        ids.voiceCurrent,
        ids.voiceOld,
        ids.voiceReplacement,
        ids.voiceDeleted,
      ].map((id) => ({
        id,
        app: applicationId,
        source: "customer_voice:fixture",
        sensitivity: "internal",
        expiresAt: null,
      })),
      {
        id: ids.voiceForeign,
        app: otherApplicationId,
        source: "customer_voice:fixture",
        sensitivity: "internal",
        expiresAt: null,
      },
      ...[
        ids.socialActive,
        ids.socialOld,
        ids.socialReplacement,
        ids.socialDeleted,
      ].map((id) => ({
        id,
        app: applicationId,
        source: "social_listening:mastodon_mention",
        sensitivity: "internal",
        expiresAt: null,
      })),
      {
        id: ids.socialForeign,
        app: otherApplicationId,
        source: "social_listening:mastodon_mention",
        sensitivity: "internal",
        expiresAt: null,
      },
    ] as const;
    for (const row of evidenceRows) {
      await sql`
        INSERT INTO evidence_records (
          application_id, id, company_id, source, observed_at, content,
          content_sha256, confidence, sensitivity, expires_at, trace_id,
          created_by_kind, created_by_id
        ) VALUES (
          ${row.app}, ${row.id}, ${companyId}, ${row.source}, ${observedAt},
          ${sql.json({ evidenceId: row.id })}, ${canonicalSha256({ id: row.id })},
          1, ${row.sensitivity}, ${row.expiresAt}, ${row.id}, 'service', 'test'
        )
      `;
    }

    const voiceItem = async (input: {
      app: string;
      connection: string;
      evidence: string;
      key: string;
      lifecycle: "active" | "deleted";
    }) => {
      await sql`
        INSERT INTO customer_voice_items (
          application_id, company_id, provider, stream, connection_id,
          external_key_sha256, current_evidence_id, lifecycle,
          source_updated_at, first_seen_at, last_seen_at
        ) VALUES (
          ${input.app}, ${companyId}, 'fixture-voice', 'asset-review-test',
          ${input.connection}, ${canonicalSha256({ key: input.key })},
          ${input.evidence}, ${input.lifecycle}, ${observedAt}, ${observedAt}, ${observedAt}
        )
      `;
    };
    await voiceItem({
      app: applicationId,
      connection: voiceConnectionId,
      evidence: ids.voiceCurrent,
      key: "voice-current",
      lifecycle: "active",
    });
    await voiceItem({
      app: applicationId,
      connection: voiceConnectionId,
      evidence: ids.voiceOld,
      key: "voice-corrected",
      lifecycle: "active",
    });
    await sql`
      UPDATE customer_voice_items
      SET current_evidence_id = ${ids.voiceReplacement}
      WHERE application_id = ${applicationId}
        AND provider = 'fixture-voice'
        AND stream = 'asset-review-test'
        AND external_key_sha256 = ${canonicalSha256({ key: "voice-corrected" })}
    `;
    await sql`
      INSERT INTO customer_voice_items (
        application_id, company_id, provider, stream, connection_id,
        external_key_sha256, current_evidence_id, lifecycle,
        source_updated_at, first_seen_at, last_seen_at
      ) VALUES (
        ${applicationId}, ${companyId}, 'fixture-voice', 'asset-review-test',
        ${voiceConnectionId}, ${canonicalSha256({ key: "voice-deleted" })},
        ${ids.voiceDeleted}, 'deleted', ${observedAt}, ${observedAt}, ${observedAt}
      )
    `;
    await voiceItem({
      app: otherApplicationId,
      connection: otherVoiceConnectionId,
      evidence: ids.voiceForeign,
      key: "voice-foreign",
      lifecycle: "active",
    });

    const socialItem = async (input: {
      app: string;
      connection: string;
      evidence: string;
      key: string;
      lifecycle: "active" | "deleted";
    }) => {
      await sql`
        INSERT INTO social_listening_mentions (
          application_id, company_id, provider, connection_id,
          external_key_sha256, current_evidence_id, lifecycle,
          source_updated_at, first_seen_at, last_seen_at
        ) VALUES (
          ${input.app}, ${companyId}, 'mastodon', ${input.connection},
          ${canonicalSha256({ key: input.key })}, ${input.evidence},
          ${input.lifecycle}, ${observedAt}, ${observedAt}, ${observedAt}
        )
      `;
    };
    await socialItem({
      app: applicationId,
      connection: socialConnectionId,
      evidence: ids.socialActive,
      key: "social-active",
      lifecycle: "active",
    });
    await socialItem({
      app: applicationId,
      connection: socialConnectionId,
      evidence: ids.socialOld,
      key: "social-corrected",
      lifecycle: "active",
    });
    await sql`
      UPDATE social_listening_mentions
      SET current_evidence_id = ${ids.socialReplacement}
      WHERE application_id = ${applicationId}
        AND provider = 'mastodon'
        AND external_key_sha256 = ${canonicalSha256({ key: "social-corrected" })}
    `;
    await sql`
      INSERT INTO social_listening_mentions (
        application_id, company_id, provider, connection_id,
        external_key_sha256, current_evidence_id, lifecycle,
        source_updated_at, first_seen_at, last_seen_at
      ) VALUES (
        ${applicationId}, ${companyId}, 'mastodon', ${socialConnectionId},
        ${canonicalSha256({ key: "social-deleted" })}, ${ids.socialDeleted},
        'deleted', ${observedAt}, ${observedAt}, ${observedAt}
      )
    `;
    await socialItem({
      app: otherApplicationId,
      connection: otherSocialConnectionId,
      evidence: ids.socialForeign,
      key: "social-foreign",
      lifecycle: "active",
    });

    const requestedIds = [evidenceId, otherEvidenceId, ...Object.values(ids)];
    await expect(
      reviewStore.modelEvidenceIds(applicationId, requestedIds),
    ).resolves.toEqual(
      new Set([
        evidenceId,
        ids.ordinaryPublic,
        ids.voiceCurrent,
        ids.voiceReplacement,
        ids.socialActive,
        ids.socialReplacement,
      ]),
    );
    await expect(
      reviewStore.modelEvidenceIds(applicationId, []),
    ).resolves.toEqual(new Set());
  });

  it("uses literal source prefixes and filters sensitivity before the model limit", async () => {
    const evidenceStore = new PostgresEvidenceStore(sql);
    const insertEvidence = async (input: {
      source: string;
      sensitivity: "public" | "internal" | "confidential" | "restricted";
      observedAt: Date;
    }) => {
      const id = randomUUID();
      await sql`
        INSERT INTO evidence_records (
          application_id, id, company_id, source, observed_at, content,
          content_sha256, confidence, sensitivity, trace_id,
          created_by_kind, created_by_id
        ) VALUES (
          ${applicationId}, ${id}, ${companyId}, ${input.source},
          ${input.observedAt}, ${sql.json({ id })}, ${canonicalSha256({ id })},
          1, ${input.sensitivity}, ${id}, 'service', 'test'
        )
      `;
      return id;
    };
    const oldObservedAt = new Date(Date.now() - 60_000);
    const recentObservedAt = new Date();
    const publicId = await insertEvidence({
      source: "fixture:model-public",
      sensitivity: "public",
      observedAt: oldObservedAt,
    });
    const internalId = await insertEvidence({
      source: "fixture:model-internal",
      sensitivity: "internal",
      observedAt: oldObservedAt,
    });
    const nearMissVoiceId = await insertEvidence({
      source: "customerXvoice:unowned",
      sensitivity: "public",
      observedAt: recentObservedAt,
    });
    const nearMissSocialId = await insertEvidence({
      source: "socialXlistening:unowned",
      sensitivity: "internal",
      observedAt: recentObservedAt,
    });
    // These public/internal rows isolate the literal-prefix currentness gate;
    // privacy exclusion is exercised independently by the confidential rows.
    const chatwootWebhookId = await insertEvidence({
      source: "customer_voice:chatwoot_webhook",
      sensitivity: "public",
      observedAt: recentObservedAt,
    });
    const chatwootInvestigationId = await insertEvidence({
      source: "customer_voice:chatwoot_investigation_read",
      sensitivity: "internal",
      observedAt: recentObservedAt,
    });
    const confidentialIds: string[] = [];
    for (let index = 0; index < 55; index++) {
      confidentialIds.push(
        await insertEvidence({
          source: "fixture:model-confidential",
          sensitivity: "confidential",
          observedAt: recentObservedAt,
        }),
      );
    }

    const modelEvidence = await evidenceStore.listForModel(applicationId, 50);
    const ids = new Set(modelEvidence.map((evidence) => evidence.id));
    expect(ids.has(publicId)).toBe(true);
    expect(ids.has(internalId)).toBe(true);
    expect(ids.has(nearMissVoiceId)).toBe(true);
    expect(ids.has(nearMissSocialId)).toBe(true);
    expect(ids.has(chatwootWebhookId)).toBe(false);
    expect(ids.has(chatwootInvestigationId)).toBe(false);
    expect(confidentialIds.some((id) => ids.has(id))).toBe(false);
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
