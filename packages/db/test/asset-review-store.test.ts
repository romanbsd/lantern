import { ApplicationConfigurationSchema } from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";
import {
  AssetReviewConflictError,
  AssetReviewNotFoundError,
  PostgresAssetReviewStore,
} from "../src/asset-review-store.js";

const applicationId = "a1111111-1111-4111-8111-111111111111";
const assetId = "b1111111-1111-4111-8111-111111111111";
const experimentId = "c1111111-1111-4111-8111-111111111111";
const requestId = "d1111111-1111-4111-8111-111111111111";
const reviewId = "e1111111-1111-4111-8111-111111111111";
const revisionId = "f1111111-1111-4111-8111-111111111111";
const contentSha256 = "a".repeat(64);
const configuration = ApplicationConfigurationSchema.parse({
  productSummary: "A test application.",
  contentReviewPolicy: {
    requiredReviewers: { low: 1, medium: 2, high: 3 },
  },
});
const policy = configuration.contentReviewPolicy;
const policyRevision = canonicalSha256(policy);

function contextRow(overrides: Record<string, unknown> = {}) {
  return {
    id: assetId,
    application_id: applicationId,
    experiment_id: experimentId,
    status: "pending_approval",
    channel: "learn",
    format: "article",
    title: "Evidence-led guide",
    content: "A bounded explanation.",
    call_to_action: "Learn more",
    risk: "medium",
    content_sha256: contentSha256,
    author_id: "author-1",
    created_at: new Date("2026-09-05T00:00:00.000Z"),
    updated_at: new Date("2026-09-05T00:00:00.000Z"),
    configuration,
    ...overrides,
  };
}

function reviewRow(overrides: Record<string, unknown> = {}) {
  return {
    id: reviewId,
    application_id: applicationId,
    asset_id: assetId,
    request_id: requestId,
    request_sha256: "request-digest",
    content_sha256: contentSha256,
    policy_revision_sha256: policyRevision,
    locale: "en",
    asset_risk: "medium",
    verdict: "passed",
    issues: [],
    review_kind: "deterministic",
    run_id: null,
    response_id: null,
    model: null,
    role_revision: null,
    critique: null,
    reviewer_id: "reviewer-1",
    previous_review_id: null,
    created_at: new Date("2026-09-05T00:01:00.000Z"),
    ...overrides,
  };
}

function database(options: {
  context?: ReturnType<typeof contextRow> | null;
  knownEvidence?: readonly string[];
  existing?: ReturnType<typeof reviewRow> | null;
  listedReviews?: ReturnType<typeof reviewRow>[];
  inserted?: ReturnType<typeof reviewRow> | null;
  previousReviewId?: string | null;
  passingReviewers?: number;
}): Sql {
  const dispatch = async (strings: TemplateStringsArray) => {
    const statement = strings.join("?");
    if (statement.includes("FROM assets a")) {
      return options.context === null ? [] : [options.context ?? contextRow()];
    }
    if (statement.includes("FROM evidence_records")) {
      return (options.knownEvidence ?? []).map((id) => ({ id }));
    }
    if (
      statement.includes("FROM asset_reviews r") &&
      statement.includes("request_id")
    ) {
      if (statement.includes("ORDER BY r.created_at DESC")) {
        return options.listedReviews ?? [];
      }
      return options.existing ? [options.existing] : [];
    }
    if (statement.includes("INSERT INTO asset_revisions")) {
      return [{ id: revisionId }];
    }
    if (statement.includes("SELECT id::text FROM asset_reviews")) {
      return options.previousReviewId ? [{ id: options.previousReviewId }] : [];
    }
    if (statement.includes("INSERT INTO asset_reviews")) {
      return options.inserted === null
        ? []
        : [
            options.inserted ??
              reviewRow({
                previous_review_id: options.previousReviewId ?? null,
              }),
          ];
    }
    if (statement.includes("AS passing_reviewers")) {
      return [
        {
          passing_reviewers: String(options.passingReviewers ?? 1),
          passing_model_review: false,
        },
      ];
    }
    return [];
  };
  const sql = (async (strings: TemplateStringsArray) =>
    dispatch(strings)) as unknown as Sql;
  sql.begin = async (callback) => {
    const transaction = (async (strings: TemplateStringsArray) =>
      dispatch(strings)) as unknown as Sql;
    transaction.json = (value: unknown) => value as never;
    // postgres.js exposes a highly generic callback result at this fake boundary.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return callback(transaction);
  };
  return sql;
}

function recordInput(overrides: Record<string, unknown> = {}) {
  return {
    applicationId,
    assetId,
    request: { requestId, locale: "en" },
    reviewerId: "reviewer-1",
    policy,
    policyRevision,
    verdict: "passed" as const,
    issues: [],
    requiredReviewers: 2,
    expectedContentSha256: contentSha256,
    ...overrides,
  };
}

describe("PostgresAssetReviewStore", () => {
  it("loads scoped review context and filters evidence to known ids", async () => {
    const evidenceId = "11111111-1111-4111-8111-111111111111";
    const store = new PostgresAssetReviewStore(
      database({ knownEvidence: [evidenceId] }),
    );

    await expect(
      store.loadContext(applicationId, assetId),
    ).resolves.toMatchObject({
      authorId: "author-1",
      asset: { id: assetId, applicationId, contentSha256 },
      configuration,
    });
    await expect(store.knownEvidenceIds(applicationId, [])).resolves.toEqual(
      new Set(),
    );
    await expect(
      store.knownEvidenceIds(applicationId, [evidenceId]),
    ).resolves.toEqual(new Set([evidenceId]));
    await expect(store.modelEvidenceIds(applicationId, [])).resolves.toEqual(
      new Set(),
    );
    await expect(
      store.modelEvidenceIds(applicationId, [evidenceId]),
    ).resolves.toEqual(new Set([evidenceId]));
  });

  it("records immutable review lineage and calculates threshold readiness", async () => {
    const previousReviewId = "12121212-1212-4121-8121-121212121212";
    const store = new PostgresAssetReviewStore(
      database({ previousReviewId, passingReviewers: 2 }),
    );

    await expect(store.record(recordInput())).resolves.toMatchObject({
      id: reviewId,
      previousReviewId,
      passingReviewers: 2,
      requiredReviewers: 2,
      approvalReady: true,
    });
  });

  it("replays an identical request and rejects request-id drift", async () => {
    const matching = reviewRow({
      request_sha256: canonicalSha256({
        assetId,
        contentSha256,
        locale: "en",
        policyRevision,
        reviewerId: "reviewer-1",
      }),
    });
    const store = new PostgresAssetReviewStore(
      database({ existing: matching, passingReviewers: 1 }),
    );
    await expect(store.record(recordInput())).resolves.toMatchObject({
      id: reviewId,
      approvalReady: false,
    });

    const conflict = new PostgresAssetReviewStore(
      database({ existing: reviewRow() }),
    );
    await expect(conflict.record(recordInput())).rejects.toBeInstanceOf(
      AssetReviewConflictError,
    );
  });

  it("fails closed for missing assets, self-review, and changed policy or content", async () => {
    await expect(
      new PostgresAssetReviewStore(database({ context: null })).record(
        recordInput(),
      ),
    ).rejects.toBeInstanceOf(AssetReviewNotFoundError);
    await expect(
      new PostgresAssetReviewStore(database({})).record(
        recordInput({ reviewerId: "author-1" }),
      ),
    ).rejects.toBeInstanceOf(AssetReviewConflictError);
    await expect(
      new PostgresAssetReviewStore(database({})).record(
        recordInput({ policyRevision: "b".repeat(64) }),
      ),
    ).rejects.toBeInstanceOf(AssetReviewConflictError);
    await expect(
      new PostgresAssetReviewStore(database({})).record(
        recordInput({ expectedContentSha256: "b".repeat(64) }),
      ),
    ).rejects.toBeInstanceOf(AssetReviewConflictError);
  });

  it("reports impossible persistence outcomes instead of swallowing them", async () => {
    const store = new PostgresAssetReviewStore(database({ inserted: null }));
    await expect(store.record(recordInput())).rejects.toThrow(
      "Asset review returned no record",
    );
  });

  it("lists bounded review history and returns none for a missing scoped asset", async () => {
    await expect(
      new PostgresAssetReviewStore(database({ context: null })).list(
        applicationId,
        assetId,
      ),
    ).resolves.toEqual([]);

    const store = new PostgresAssetReviewStore(
      database({
        context: contextRow({ risk: "prohibited" }),
        listedReviews: [reviewRow({ asset_risk: "prohibited" })],
        passingReviewers: 1,
      }),
    );
    await expect(store.list(applicationId, assetId)).resolves.toEqual([
      expect.objectContaining({
        id: reviewId,
        assetRisk: "prohibited",
        requiredReviewers: 5,
        approvalReady: false,
      }),
    ]);
  });
});
