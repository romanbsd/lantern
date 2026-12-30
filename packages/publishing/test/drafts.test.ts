import { describe, expect, it } from "vitest";
import {
  AssetIdSchema,
  IdempotencyKeySchema,
  PayloadContentDraftSchema,
  type PayloadDraftMutationInput,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/db";
import {
  buildPayloadDraftActionRequest,
  PayloadDraftAssetNotFoundError,
  PayloadDraftService,
  PayloadDraftStateError,
  type PayloadDraftActionStore,
  type PayloadDraftRepository,
} from "../src/index.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const assetId = AssetIdSchema.parse("22222222-2222-4222-8222-222222222222");
const content = {
  locale: "en-US",
  slug: "private-tracking",
  title: "Private tracking",
  excerpt: null,
  body: "Original body",
  seo: {
    title: "Private tracking explained",
    description: "Understand private tracking while preserving user privacy.",
    canonicalPath: "/learn/private-tracking",
    noIndex: false,
  },
  media: [
    {
      providerMediaId: "media-1",
      altText: "Abstract privacy illustration",
      placement: "hero" as const,
    },
  ],
};

function currentDraft() {
  return PayloadContentDraftSchema.parse({
    id: "33333333-3333-4333-8333-333333333333",
    applicationId,
    assetId,
    locale: "en-US",
    documentKey: `${applicationId}:${assetId}:en-US`,
    providerDocumentId: "page-1",
    remoteRevision: "revision-1",
    status: "draft",
    content,
    contentSha256: canonicalSha256(content),
    requestSha256: "b".repeat(64),
    lastIdempotencyKey: "payload-draft-previous-0001",
    previewUrl:
      "http://127.0.0.1:3211/preview/learn/third-app/en-US/private-tracking",
    previewEvidenceId: "44444444-4444-4444-8444-444444444444",
    createdAt: "2026-09-06T00:00:00.000Z",
    updatedAt: "2026-09-06T00:00:00.000Z",
  });
}

function mutation(body = content.body) {
  return {
    operation: "update" as const,
    assetId: assetId as PayloadDraftMutationInput["assetId"],
    idempotencyKey:
      "payload-draft-update-0001" as PayloadDraftMutationInput["idempotencyKey"],
    expectedRemoteRevision: "revision-1",
    content: { ...content, body },
  };
}

describe("Payload draft planning", () => {
  it("produces an exact diff and a different digest for a body change", () => {
    const first = buildPayloadDraftActionRequest({
      applicationId,
      applicationSlug: "third-app",
      mutation: mutation("First replacement"),
      current: currentDraft(),
    });
    const second = buildPayloadDraftActionRequest({
      applicationId,
      applicationSlug: "third-app",
      mutation: mutation("Second replacement"),
      current: currentDraft(),
    });
    expect(first.previewDiff).toContainEqual({
      type: "CHANGE",
      path: ["content", "body"],
      oldValue: "Original body",
      value: "First replacement",
    });
    expect(canonicalSha256(first)).not.toBe(canonicalSha256(second));
  });

  it("rejects duplicate creates and stale updates before proposing an action", () => {
    const existing = currentDraft();
    expect(() =>
      buildPayloadDraftActionRequest({
        applicationId,
        applicationSlug: "third-app",
        mutation: {
          operation: "create",
          assetId,
          idempotencyKey: IdempotencyKeySchema.parse(
            "payload-draft-create-0001",
          ),
          content,
        },
        current: existing,
      }),
    ).toThrow(PayloadDraftStateError);
    expect(() =>
      buildPayloadDraftActionRequest({
        applicationId,
        applicationSlug: "third-app",
        mutation: {
          ...mutation(),
          expectedRemoteRevision: "stale-revision",
        },
        current: existing,
      }),
    ).toThrow(/stale/);
  });

  it("creates a pending approval whose digest covers the exact preview", async () => {
    const proposed: unknown[] = [];
    const repository: PayloadDraftRepository = {
      hasAsset: async () => true,
      list: async () => [],
      get: async () => currentDraft(),
      record: async () => currentDraft(),
    };
    const actions: PayloadDraftActionStore = {
      propose: async (action) => {
        proposed.push(action);
        return action;
      },
    };
    const action = await new PayloadDraftService(repository, actions).propose({
      companyId,
      applicationId,
      applicationSlug: "third-app",
      mutation: mutation("Approved replacement"),
      actorId: "operator-1",
    });
    expect(action).toMatchObject({
      companyId,
      applicationId,
      capability: "payload_content_draft",
      status: "pending_approval",
      riskClass: 1,
      approvalId: expect.any(String),
    });
    expect(action.requestSha256).toBe(canonicalSha256(action.request));
    expect(proposed).toHaveLength(1);
  });

  it("refuses an asset outside the application before creating approval work", async () => {
    let proposed = false;
    const repository: PayloadDraftRepository = {
      hasAsset: async () => false,
      list: async () => [],
      get: async () => null,
      record: async () => currentDraft(),
    };
    const actions: PayloadDraftActionStore = {
      propose: async (action) => {
        proposed = true;
        return action;
      },
    };
    await expect(
      new PayloadDraftService(repository, actions).propose({
        companyId,
        applicationId,
        applicationSlug: "third-app",
        mutation: {
          operation: "create",
          assetId,
          idempotencyKey: IdempotencyKeySchema.parse(
            "payload-draft-create-0002",
          ),
          content,
        },
        actorId: "operator-1",
      }),
    ).rejects.toBeInstanceOf(PayloadDraftAssetNotFoundError);
    expect(proposed).toBe(false);
  });
});
