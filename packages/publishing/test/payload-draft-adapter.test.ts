import { describe, expect, it } from "vitest";
import type { ExternalAction } from "@lantern/company-model";
import {
  AssetIdSchema,
  IdempotencyKeySchema,
  PayloadContentDraftSchema,
  type PayloadContentDraft,
  type PayloadDraftMutationInput,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/db";
import {
  PayloadDraftAdapter,
  PayloadDraftService,
  type PayloadDraftAdapterError,
  type PayloadDraftActionStore,
  type PayloadDraftRepository,
  type RecordPayloadDraftInput,
} from "../src/index.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const assetId = AssetIdSchema.parse("22222222-2222-4222-8222-222222222222");
const content = {
  locale: "en-US",
  slug: "private-tracking",
  title: "Private tracking",
  excerpt: "A safe introduction",
  body: "Exact body",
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

type Remote = {
  id: string;
  updatedAt: string;
  applicationSlug: string;
  sourceApplicationId: string;
  sourceAssetId: string;
  locale: string;
  slug: string;
  lanternDocumentKey: string;
  lanternContentSha256: string;
  lanternLastActionKey: string;
  archivedAt: string | null;
};

class MemoryDraftRepository implements PayloadDraftRepository {
  current: PayloadContentDraft | null = null;
  records: RecordPayloadDraftInput[] = [];

  hasAsset = async () => true;
  list = async () => (this.current ? [this.current] : []);
  get = async () => this.current;

  record = async (input: RecordPayloadDraftInput) => {
    this.records.push(input);
    this.current = PayloadContentDraftSchema.parse({
      id: this.current?.id ?? "33333333-3333-4333-8333-333333333333",
      applicationId: input.applicationId,
      assetId: input.request.mutation.assetId,
      locale:
        input.request.mutation.operation === "archive"
          ? input.request.mutation.locale
          : input.request.mutation.content.locale,
      documentKey: input.request.documentKey,
      providerDocumentId: input.providerDocumentId,
      remoteRevision: input.remoteRevision,
      status: input.status,
      content: input.content,
      contentSha256: input.request.targetContentSha256,
      requestSha256: input.requestSha256,
      lastIdempotencyKey: input.request.mutation.idempotencyKey,
      previewUrl: input.previewUrl,
      previewEvidenceId: input.actionId,
      createdAt: "2026-09-06T00:00:00.000Z",
      updatedAt: input.observedAt,
    });
    return this.current;
  };
}

async function actionFor(
  repository: PayloadDraftRepository,
  mutation: PayloadDraftMutationInput,
): Promise<ExternalAction> {
  let proposed: ExternalAction | undefined;
  const actions: PayloadDraftActionStore = {
    propose: async (action) => {
      proposed = action;
      return action;
    },
  };
  await new PayloadDraftService(repository, actions).propose({
    companyId,
    applicationId,
    applicationSlug: "third-app",
    mutation,
    actorId: "operator-1",
  });
  if (!proposed) throw new Error("Action was not proposed");
  return proposed;
}

function createMutation(): PayloadDraftMutationInput {
  return {
    operation: "create",
    assetId: assetId as PayloadDraftMutationInput["assetId"],
    idempotencyKey:
      "payload-draft-create-0001" as PayloadDraftMutationInput["idempotencyKey"],
    content,
  };
}

function remoteFrom(body: Record<string, unknown>, revision: string): Remote {
  return {
    id: "page-1",
    updatedAt: revision,
    applicationSlug: String(body.applicationSlug),
    sourceApplicationId: String(body.sourceApplicationId),
    sourceAssetId: String(body.sourceAssetId),
    locale: String(body.locale),
    slug: String(body.slug),
    lanternDocumentKey: String(body.lanternDocumentKey),
    lanternContentSha256: String(body.lanternContentSha256),
    lanternLastActionKey: String(body.lanternLastActionKey),
    archivedAt: typeof body.archivedAt === "string" ? body.archivedAt : null,
  };
}

function scopedMediaResponse(input: RequestInfo | URL): Response | null {
  const url = new URL(String(input));
  return url.pathname === "/payload-api/media"
    ? Response.json({ docs: [{ id: "media-1", applicationId }] })
    : null;
}

describe("PayloadDraftAdapter", () => {
  it("reconciles a timeout after remote acceptance without a duplicate POST", async () => {
    const repository = new MemoryDraftRepository();
    const action = await actionFor(repository, createMutation());
    let remote: Remote | null = null;
    const methods: string[] = [];
    const bodies: Record<string, unknown>[] = [];
    const adapter = new PayloadDraftAdapter(
      "http://127.0.0.1:3211",
      "private-key",
      repository,
      async (input, init) => {
        const mediaResponse = scopedMediaResponse(input);
        if (mediaResponse) return mediaResponse;
        const method = init?.method ?? "GET";
        methods.push(method);
        if (method === "GET")
          return Response.json({ docs: remote ? [remote] : [] });
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        bodies.push(body);
        remote = remoteFrom(body, "revision-1");
        throw new DOMException("timed out", "TimeoutError");
      },
    );

    const result = await adapter.execute({
      action,
      idempotencyKey: action.idempotencyKey,
      signal: AbortSignal.timeout(10_000),
    });
    expect(result).toMatchObject({
      providerDocumentId: "page-1",
      remoteRevision: "revision-1",
      status: "draft",
      reconciled: true,
    });
    expect(methods).toEqual(["GET", "POST", "GET"]);
    expect(bodies[0]).toMatchObject({
      _status: "draft",
      applicationSlug: "third-app",
      sourceApplicationId: applicationId,
      sourceAssetId: assetId,
      locale: "en-US",
      seo: content.seo,
      media: [
        {
          mediaId: "media-1",
          altText: "Abstract privacy illustration",
          placement: "hero",
        },
      ],
    });
    expect(result.previewUrl).toBe(
      "http://127.0.0.1:3211/preview/learn/third-app/en-US/private-tracking",
    );
    expect(repository.records).toHaveLength(1);

    await adapter.execute({
      action,
      idempotencyKey: action.idempotencyKey,
      signal: AbortSignal.timeout(10_000),
    });
    expect(methods).toEqual(["GET", "POST", "GET"]);
    expect(repository.records).toHaveLength(1);
  });

  it("rejects a manual remote edit before PATCH", async () => {
    const repository = new MemoryDraftRepository();
    repository.current = PayloadContentDraftSchema.parse({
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
      lastIdempotencyKey: "payload-draft-create-0001",
      previewUrl:
        "http://127.0.0.1:3211/preview/learn/third-app/en-US/private-tracking",
      previewEvidenceId: "44444444-4444-4444-8444-444444444444",
      createdAt: "2026-09-06T00:00:00.000Z",
      updatedAt: "2026-09-06T00:00:00.000Z",
    });
    const action = await actionFor(repository, {
      operation: "update",
      assetId,
      idempotencyKey: IdempotencyKeySchema.parse("payload-draft-update-0001"),
      expectedRemoteRevision: "revision-1",
      content: { ...content, body: "Updated body" },
    });
    const methods: string[] = [];
    const remote = remoteFrom(
      {
        applicationSlug: "third-app",
        sourceApplicationId: applicationId,
        sourceAssetId: assetId,
        locale: "en-US",
        slug: content.slug,
        lanternDocumentKey: `${applicationId}:${assetId}:en-US`,
        lanternContentSha256: canonicalSha256(content),
        lanternLastActionKey: "manual-edit",
      },
      "manual-revision",
    );
    const adapter = new PayloadDraftAdapter(
      "http://localhost:3211",
      "key",
      repository,
      async (input, init) => {
        const mediaResponse = scopedMediaResponse(input);
        if (mediaResponse) return mediaResponse;
        methods.push(init?.method ?? "GET");
        return Response.json({ docs: [remote] });
      },
    );
    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      }),
    ).rejects.toMatchObject<Partial<PayloadDraftAdapterError>>({
      code: "stale_remote_revision",
      outcomeUnknown: false,
    });
    expect(methods).toEqual(["GET"]);
    expect(repository.records).toHaveLength(0);
  });

  it("archives without losing the last reviewed content", async () => {
    const repository = new MemoryDraftRepository();
    const createAction = await actionFor(repository, createMutation());
    let remote: Remote | null = null;
    const adapter = new PayloadDraftAdapter(
      "http://[::1]:3211",
      "key",
      repository,
      async (input, init) => {
        const mediaResponse = scopedMediaResponse(input);
        if (mediaResponse) return mediaResponse;
        const method = init?.method ?? "GET";
        if (method === "GET")
          return Response.json({ docs: remote ? [remote] : [] });
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (method === "POST") {
          remote = remoteFrom(body, "revision-1");
        } else {
          if (!remote)
            throw new Error("Expected a remote document before archive");
          remote = {
            ...remote,
            updatedAt: "revision-2",
            lanternLastActionKey: String(body.lanternLastActionKey),
            archivedAt: String(body.archivedAt),
          };
        }
        return Response.json({ doc: remote });
      },
    );
    await adapter.execute({
      action: createAction,
      idempotencyKey: createAction.idempotencyKey,
      signal: AbortSignal.timeout(10_000),
    });
    const archiveAction = await actionFor(repository, {
      operation: "archive",
      assetId,
      locale: "en-US",
      idempotencyKey: IdempotencyKeySchema.parse("payload-draft-archive-0001"),
      expectedRemoteRevision: "revision-1",
      reason: "Superseded",
    });
    const result = await adapter.execute({
      action: archiveAction,
      idempotencyKey: archiveAction.idempotencyKey,
      signal: AbortSignal.timeout(10_000),
    });
    expect(result.status).toBe("archived");
    expect(repository.current?.content).toEqual(content);
    expect(repository.current?.remoteRevision).toBe("revision-2");
  });

  it("fails closed for non-loopback endpoints and response identity drift", async () => {
    const repository = new MemoryDraftRepository();
    expect(
      () =>
        new PayloadDraftAdapter("https://cms.example.test", "key", repository),
    ).toThrow(/loopback-only/);

    const action = await actionFor(repository, createMutation());
    const adapter = new PayloadDraftAdapter(
      "http://localhost:3211",
      "key",
      repository,
      async (input, init) => {
        const mediaResponse = scopedMediaResponse(input);
        if (mediaResponse) return mediaResponse;
        if ((init?.method ?? "GET") === "GET")
          return Response.json({ docs: [] });
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Response.json({
          doc: {
            ...remoteFrom(body, "revision-1"),
            sourceApplicationId: "other",
          },
        });
      },
    );
    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      }),
    ).rejects.toMatchObject({ outcomeUnknown: true });
  });

  it("rejects media owned by another application before content mutation", async () => {
    const repository = new MemoryDraftRepository();
    const action = await actionFor(repository, createMutation());
    const methods: string[] = [];
    const adapter = new PayloadDraftAdapter(
      "http://localhost:3211",
      "key",
      repository,
      async (input, init) => {
        methods.push(init?.method ?? "GET");
        const url = new URL(String(input));
        if (url.pathname === "/payload-api/media") {
          return Response.json({
            docs: [{ id: "media-1", applicationId: "other-application" }],
          });
        }
        throw new Error("Content mutation must not be attempted");
      },
    );

    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      }),
    ).rejects.toMatchObject({
      code: "media_scope_mismatch",
      retryable: false,
    });
    expect(methods).toEqual(["GET"]);
  });
});
