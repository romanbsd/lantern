import { describe, expect, it } from "vitest";
import type { ExternalAction } from "@lantern/company-model";
import {
  AssetIdSchema,
  IdempotencyKeySchema,
  PayloadContentDraftSchema,
  type PayloadPublicationMutationInput,
} from "@lantern/contracts";
import {
  PayloadPublicationService,
  type PayloadPublicationActionStore,
  type PayloadPublicationRepository,
} from "../src/index.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const assetId = AssetIdSchema.parse("22222222-2222-4222-8222-222222222222");
const draft = PayloadContentDraftSchema.parse({
  id: "33333333-3333-4333-8333-333333333333",
  applicationId,
  assetId,
  locale: "en",
  documentKey: `${applicationId}:${assetId}:en`,
  providerDocumentId: "page-1",
  remoteRevision: "revision-1",
  status: "draft",
  content: {
    locale: "en",
    slug: "safe-growing",
    title: "Safe growing",
    excerpt: null,
    body: "Body",
    seo: {
      title: "Safe growing",
      description: "A practical guide to growing mushrooms safely at home.",
      canonicalPath: "/learn/safe-growing",
      noIndex: false,
    },
    media: [],
  },
  contentSha256: "a".repeat(64),
  requestSha256: "b".repeat(64),
  lastIdempotencyKey: "payload-draft-create-1",
  previewUrl: "http://localhost:3211/preview/learn/app/en/safe-growing",
  previewEvidenceId: "44444444-4444-4444-8444-444444444444",
  createdAt: "2026-09-06T00:00:00.000Z",
  updatedAt: "2026-09-06T00:00:00.000Z",
});

function repository(
  overrides: Partial<
    Awaited<ReturnType<PayloadPublicationRepository["context"]>>
  > = {},
): PayloadPublicationRepository {
  return {
    getMutationReceipt: async () => null,
    recordMutationReceipt: async () => {
      throw new Error("not used");
    },
    context: async () => ({
      draft,
      currentStatus: "draft",
      publishingEnabled: true,
      assetStatus: "approved",
      variant: null,
      ...overrides,
    }),
    getByAction: async () => null,
    validateCompensation: async () => true,
    record: async () => {
      throw new Error("not used");
    },
    list: async () => [],
  };
}

describe("PayloadPublicationService", () => {
  it("binds schedule, remote revision, public diff, and compensation to approval", async () => {
    let proposed: ExternalAction | undefined;
    let notBefore: string | null | undefined;
    const actions: PayloadPublicationActionStore = {
      propose: async (action, scheduledFor) => {
        proposed = action;
        notBefore = scheduledFor;
        return action;
      },
    };
    const service = new PayloadPublicationService(
      repository(),
      actions,
      "https://content.example.test",
    );
    const result = await service.propose({
      companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      applicationId,
      applicationSlug: "mycologist",
      actorId: "operator-1",
      mutation: {
        operation: "restore",
        assetId,
        locale: "en",
        expectedRemoteRevision: "revision-1",
        idempotencyKey: IdempotencyKeySchema.parse(
          "payload-publication-restore-0001",
        ),
        scheduledFor: "2026-09-07T09:00:00.000Z",
        compensatesActionId: "55555555-5555-4555-8555-555555555555",
        reason: "Restore after correction",
      },
    });

    expect(result).toBe(proposed);
    expect(notBefore).toBe("2026-09-07T09:00:00.000Z");
    expect(result.riskClass).toBe(2);
    expect(result.causationId).toBe("55555555-5555-4555-8555-555555555555");
    expect(result.request).toMatchObject({
      targetStatus: "published",
      canonicalUrl: "https://content.example.test/learn/safe-growing",
      targetContentSha256: "a".repeat(64),
      mutation: { expectedRemoteRevision: "revision-1" },
    });
    expect(
      (result.request as { previewDiff: unknown[] }).previewDiff,
    ).not.toHaveLength(0);
  });

  it("fails closed when publishing is disabled or an unapproved asset is targeted", async () => {
    const actions: PayloadPublicationActionStore = {
      propose: async (action) => action,
    };
    const mutation = {
      operation: "publish" as const,
      assetId,
      locale: "en",
      expectedRemoteRevision: "revision-1",
      idempotencyKey: IdempotencyKeySchema.parse(
        "payload-publication-publish-0001",
      ),
      scheduledFor: null,
      compensatesActionId: null,
    };
    await expect(
      new PayloadPublicationService(
        repository({ publishingEnabled: false }),
        actions,
        "https://content.example.test",
      ).propose({
        companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        applicationId,
        applicationSlug: "mycologist",
        actorId: "operator-1",
        mutation,
      }),
    ).rejects.toThrow(/disabled/);
    await expect(
      new PayloadPublicationService(
        repository({ assetStatus: "draft" }),
        actions,
        "https://content.example.test",
      ).propose({
        companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        applicationId,
        applicationSlug: "mycologist",
        actorId: "operator-1",
        mutation,
      }),
    ).rejects.toThrow(/approved asset/);
  });

  it("rejects stale, duplicate-state, and cross-application compensation intents", async () => {
    const actions: PayloadPublicationActionStore = {
      propose: async (action) => action,
    };
    const base: PayloadPublicationMutationInput = {
      operation: "publish" as const,
      assetId,
      locale: "en",
      expectedRemoteRevision: "revision-1",
      idempotencyKey: IdempotencyKeySchema.parse(
        "payload-publication-publish-0002",
      ),
      scheduledFor: null,
      compensatesActionId: null,
    };
    const propose = (
      source: PayloadPublicationRepository,
      mutation: PayloadPublicationMutationInput = base,
    ) =>
      new PayloadPublicationService(
        source,
        actions,
        "https://content.example.test",
      ).propose({
        companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        applicationId,
        applicationSlug: "mycologist",
        actorId: "operator-1",
        mutation,
      });

    await expect(
      propose(repository({ currentStatus: "published" })),
    ).rejects.toThrow(/already published/);
    await expect(
      propose(
        repository({
          draft: PayloadContentDraftSchema.parse({
            ...draft,
            remoteRevision: "revision-2",
          }),
        }),
      ),
    ).rejects.toThrow(/revision is stale/);
    await expect(
      propose(
        {
          ...repository(),
          validateCompensation: async () => false,
        },
        {
          ...base,
          compensatesActionId: "55555555-5555-4555-8555-555555555555",
        },
      ),
    ).rejects.toThrow(/not found in this application/);
  });

  it("publishes only reviewed localized content bound to the current source and draft", async () => {
    const actions: PayloadPublicationActionStore = {
      propose: async (action) => action,
    };
    const mutation: PayloadPublicationMutationInput = {
      operation: "publish",
      assetId,
      locale: "en",
      expectedRemoteRevision: "revision-1",
      idempotencyKey: IdempotencyKeySchema.parse(
        "payload-publication-localized-0001",
      ),
      scheduledFor: null,
      compensatesActionId: null,
    };
    const propose = (
      variant: NonNullable<
        Awaited<ReturnType<PayloadPublicationRepository["context"]>>
      >["variant"],
    ) =>
      new PayloadPublicationService(
        repository({ variant }),
        actions,
        "https://content.example.test",
      ).propose({
        companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        applicationId,
        applicationSlug: "mycologist",
        actorId: "operator-1",
        mutation,
      });
    const current = {
      id: "66666666-6666-4666-8666-666666666666",
      status: "reviewed" as const,
      sourceContentSha256: "b".repeat(64),
      currentSourceContentSha256: "b".repeat(64),
      payloadContentSha256: draft.contentSha256,
    };

    await expect(propose({ ...current, status: "draft" })).rejects.toThrow(
      /reviewed against the current source/,
    );
    await expect(
      propose({ ...current, currentSourceContentSha256: "c".repeat(64) }),
    ).rejects.toThrow(/current source/);
    await expect(
      propose({ ...current, payloadContentSha256: "d".repeat(64) }),
    ).rejects.toThrow(/does not match/);
    await expect(propose(current)).resolves.toMatchObject({
      request: { variantId: current.id },
    });
  });
});
