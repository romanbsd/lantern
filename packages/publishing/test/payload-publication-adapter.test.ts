import { describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { ExternalAction } from "@lantern/company-model";
import {
  ApplicationIdSchema,
  AssetIdSchema,
  IdempotencyKeySchema,
  PayloadContentDraftSchema,
  PayloadPublicationRecordSchema,
  type PayloadPublicationRecord,
  type PayloadMutationReceipt,
} from "@lantern/contracts";
import {
  PayloadPublicationAdapter,
  PayloadPublicationService,
  type PayloadPublicationAdapterError,
  type PayloadPublicationRepository,
  type RecordPayloadPublicationInput,
  type RecordPayloadMutationInput,
} from "../src/index.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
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

class MemoryRepository implements PayloadPublicationRepository {
  status: "draft" | "published" = "draft";
  recordValue: PayloadPublicationRecord | null = null;
  records: RecordPayloadPublicationInput[] = [];
  receipt: PayloadMutationReceipt | null = null;
  getMutationReceipt = async () => this.receipt;
  recordMutationReceipt = async (input: RecordPayloadMutationInput) => {
    this.receipt ??= {
      evidenceId: "55555555-5555-4555-8555-555555555555",
      applicationId,
      companyId: input.action.companyId,
      actionId: input.action.id,
      requestSha256: input.action.requestSha256,
      operation: input.request.mutation.operation,
      canonicalUrl: input.request.canonicalUrl,
      providerDocumentId: input.providerDocumentId,
      remoteRevision: input.remoteRevision,
      status: input.status,
      observedAt: input.observedAt,
    };
    return this.receipt;
  };
  context = async () => ({
    draft,
    currentStatus: this.status,
    publishingEnabled: true,
    assetStatus: "approved",
    variant: null,
  });
  getByAction = async () => this.recordValue;
  validateCompensation = async () => true;
  list = async () => (this.recordValue ? [this.recordValue] : []);
  record = async (input: RecordPayloadPublicationInput) => {
    this.records.push(input);
    this.status = input.status;
    this.recordValue = PayloadPublicationRecordSchema.parse({
      id: input.action.id,
      applicationId,
      actionId: input.action.id,
      draftId: draft.id,
      operation: input.request.mutation.operation,
      status: input.status,
      providerDocumentId: input.providerDocumentId,
      remoteRevision: input.remoteRevision,
      canonicalUrl: input.request.canonicalUrl,
      evidenceId: input.action.id,
      compensatesActionId: input.request.mutation.compensatesActionId,
      occurredAt: input.observedAt,
    });
    return this.recordValue;
  };
}

async function publicationAction(
  repository: PayloadPublicationRepository,
  operation: "publish" | "unpublish" = "publish",
  publicBaseUrl = "http://localhost:3211",
): Promise<ExternalAction> {
  let action: ExternalAction | undefined;
  await new PayloadPublicationService(
    repository,
    { propose: async (candidate) => ((action = candidate), candidate) },
    publicBaseUrl,
  ).propose({
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId,
    applicationSlug: "mycologist",
    actorId: "operator-1",
    mutation:
      operation === "publish"
        ? {
            operation,
            assetId,
            locale: "en",
            expectedRemoteRevision: "revision-1",
            idempotencyKey: IdempotencyKeySchema.parse(
              "payload-publication-publish-0001",
            ),
            scheduledFor: null,
            compensatesActionId: null,
          }
        : {
            operation,
            assetId,
            locale: "en",
            expectedRemoteRevision: "revision-1",
            idempotencyKey: IdempotencyKeySchema.parse(
              "payload-publication-unpublish-0001",
            ),
            scheduledFor: null,
            compensatesActionId: "77777777-7777-4777-8777-777777777777",
            reason: "Withdraw inaccurate copy",
          },
  });
  if (!action) throw new Error("Publication action was not proposed");
  return action;
}

describe("PayloadPublicationAdapter", () => {
  it("does not claim a receipt when a lost mutation response cannot be reconciled", async () => {
    const repository = new MemoryRepository();
    const action = await publicationAction(repository);
    let reads = 0;
    const adapter = new PayloadPublicationAdapter(
      "http://localhost:3211",
      "http://localhost:3211",
      "key",
      repository,
      undefined,
      async (_input, init) => {
        if (init?.method === "PATCH") throw new Error("response lost");
        reads += 1;
        return Response.json({
          docs:
            reads === 1
              ? [remoteDocument("draft", "revision-1", "old-action")]
              : [],
        });
      },
    );
    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      }),
    ).rejects.toMatchObject({
      code: "payload_publication_reconciliation_failed",
      outcomeUnknown: true,
    });
    expect(repository.receipt).toBeNull();
    expect(repository.records).toHaveLength(0);
  });
  it("requires reconciliation when receipt persistence fails after a confirmed mutation", async () => {
    const repository = new MemoryRepository();
    const action = await publicationAction(repository);
    const receipt = vi
      .spyOn(repository, "recordMutationReceipt")
      .mockRejectedValue(new Error("database unavailable"));
    let calls = 0;
    const adapter = new PayloadPublicationAdapter(
      "http://localhost:3211",
      "http://localhost:3211",
      "key",
      repository,
      undefined,
      async (_input, init) => {
        calls += 1;
        return (init?.method ?? "GET") === "GET"
          ? Response.json({
              docs: [remoteDocument("draft", "revision-1", "old-action")],
            })
          : Response.json({
              doc: remoteDocument(
                "published",
                "revision-2",
                action.idempotencyKey,
              ),
            });
      },
    );
    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      }),
    ).rejects.toMatchObject({
      code: "mutation_receipt_persistence_failed",
      retryable: false,
      outcomeUnknown: true,
    });
    expect(calls).toBe(2); // No public GET after the failed durable receipt.
    expect(receipt).toHaveBeenCalledOnce();
    expect(repository.records).toHaveLength(0);
  });
  it("blocks a real public redirect without forwarding credentials or repeating the mutation", async () => {
    const repository = new MemoryRepository();
    repository.status = "published";
    let remote = remoteDocument("published", "revision-1", "old-publish");
    let patches = 0,
      redirectedRequests = 0,
      publicStatus = 302;
    const publicCredentials: (string | undefined)[] = [];
    const server = createServer((req, res) => {
      if (req.url === "/learn/safe-growing") {
        publicCredentials.push(req.headers.authorization);
        res.statusCode = publicStatus;
        if (publicStatus === 302) res.setHeader("location", "/redirect-target");
        res.end("Unavailable");
      } else if (req.url === "/redirect-target") {
        redirectedRequests += 1;
        res.end("Unexpected follow");
      } else {
        res.setHeader("content-type", "application/json");
        if (req.method === "PATCH") {
          patches += 1;
          remote = remoteDocument(
            "draft",
            "revision-2",
            "payload-publication-unpublish-0001",
          );
          res.end(JSON.stringify({ doc: remote }));
        } else res.end(JSON.stringify({ docs: [remote] }));
      }
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
      const action = await publicationAction(repository, "unpublish", baseUrl);
      const adapter = new PayloadPublicationAdapter(
        baseUrl,
        baseUrl,
        "fixture-key",
        repository,
      );
      const context = {
        action,
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      };
      await expect(adapter.execute(context)).rejects.toMatchObject({
        code: "delivery_check_failed",
      });
      expect(patches).toBe(1);
      expect(redirectedRequests).toBe(0);
      expect(repository.records).toHaveLength(0);
      publicStatus = 404;
      await expect(adapter.execute(context)).resolves.toMatchObject({
        status: "draft",
        reconciled: true,
      });
      expect(patches).toBe(1);
      expect(repository.records).toHaveLength(1);
      expect(publicCredentials).toEqual([undefined, undefined]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });
  it.each([
    200,
    204,
    301,
    302,
    304,
    307,
    308,
    401,
    403,
    429,
    500,
    503,
    "network",
  ])(
    "refuses public result %s as removal and reconciles without another PATCH",
    async (status) => {
      const repository = new MemoryRepository();
      repository.status = "published";
      const action = await publicationAction(repository, "unpublish");
      let remote = remoteDocument("published", "revision-1", "publish-action");
      let publicStatus = status;
      let patches = 0;
      const fetcher = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(String(input));
          if (url.pathname === "/learn/safe-growing") {
            expect(init?.headers).toEqual({ accept: "text/html" });
            expect(init?.redirect).toBe("error");
            if (publicStatus === "network")
              throw new Error("Public delivery unavailable");
            return new Response(
              [204, 304].includes(Number(publicStatus)) ? null : "Unavailable",
              {
                status: Number(publicStatus),
              },
            );
          }
          if ((init?.method ?? "GET") === "GET")
            return Response.json({ docs: [remote] });
          patches += 1;
          remote = remoteDocument("draft", "revision-2", action.idempotencyKey);
          return Response.json({ doc: remote });
        },
      );
      const adapter = new PayloadPublicationAdapter(
        "http://localhost:3211",
        "http://localhost:3211",
        "key",
        repository,
        undefined,
        fetcher,
      );
      const context = {
        action,
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      };
      await expect(adapter.execute(context)).rejects.toMatchObject({
        code:
          status === "network"
            ? "delivery_check_failed"
            : "unpublish_not_delivered",
        retryable: true,
      });
      expect(patches).toBe(1);
      expect(remote._status).toBe("draft");
      expect(repository.records).toHaveLength(0);
      expect(repository.status).toBe("published");
      expect(repository.receipt).toMatchObject({
        actionId: action.id,
        status: "draft",
        remoteRevision: "revision-2",
      });
      const firstReceipt = repository.receipt;
      publicStatus = 410;
      const result = await adapter.execute(context);
      expect(result).toMatchObject({
        status: "draft",
        reconciled: true,
        delivery: { httpStatus: 410, indexable: false },
      });
      expect(patches).toBe(1);
      expect(repository.records).toHaveLength(1);
      expect(repository.receipt).toBe(firstReceipt);
      expect(repository.records[0]?.request.mutation.compensatesActionId).toBe(
        "77777777-7777-4777-8777-777777777777",
      );
      await adapter.execute(context);
      expect(repository.records).toHaveLength(1);
      expect(patches).toBe(1);
      expect(fetcher).toHaveBeenCalledTimes(5);
    },
  );
  it("fails closed for unsafe configuration and approval identity drift", async () => {
    const repository = new MemoryRepository();
    expect(
      () =>
        new PayloadPublicationAdapter(
          "http://localhost:3211",
          "https://user:password@content.example.test",
          "key",
          repository,
        ),
    ).toThrow(/must not contain credentials/);
    expect(
      () =>
        new PayloadPublicationAdapter(
          "https://cms.example.test",
          "https://content.example.test",
          "key",
          repository,
        ),
    ).toThrow(/loopback-only/);
    expect(
      () =>
        new PayloadPublicationAdapter(
          "http://localhost:3211",
          "ftp://content.example.test",
          "key",
          repository,
        ),
    ).toThrow(/HTTP or HTTPS/);
    expect(
      () =>
        new PayloadPublicationAdapter(
          "http://localhost:3211",
          "https://content.example.test",
          " ",
          repository,
        ),
    ).toThrow(/token is required/);

    const action = await publicationAction(repository);
    const adapter = new PayloadPublicationAdapter(
      "http://localhost:3211",
      "http://localhost:3211",
      "key",
      repository,
      undefined,
      async () => {
        throw new Error("Provider must not be called");
      },
    );
    await expect(
      adapter.execute({
        action: { ...action, requestSha256: "f".repeat(64) },
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      }),
    ).rejects.toMatchObject({ code: "action_digest_mismatch" });
  });

  it("rejects unsupported, missing, stale, and provider-mismatched state", async () => {
    const repository = new MemoryRepository();
    const action = await publicationAction(repository);
    const neverFetch = async () => {
      throw new Error("Provider must not be called");
    };
    const adapter = new PayloadPublicationAdapter(
      "http://localhost:3211",
      "http://localhost:3211",
      "key",
      repository,
      undefined,
      neverFetch,
    );
    await expect(
      adapter.execute({
        action: { ...action, capability: "other_capability" },
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      }),
    ).rejects.toMatchObject({ code: "unsupported_capability" });

    const missingRepository = {
      recordMutationReceipt: repository.recordMutationReceipt,
      getMutationReceipt: repository.getMutationReceipt,
      context: async () => null,
      getByAction: repository.getByAction,
      validateCompensation: repository.validateCompensation,
      list: repository.list,
      record: repository.record,
    } satisfies PayloadPublicationRepository;
    await expect(
      new PayloadPublicationAdapter(
        "http://localhost:3211",
        "http://localhost:3211",
        "key",
        missingRepository,
        undefined,
        neverFetch,
      ).execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      }),
    ).rejects.toMatchObject({ code: "publication_draft_missing" });

    const staleRepository = {
      recordMutationReceipt: repository.recordMutationReceipt,
      getMutationReceipt: repository.getMutationReceipt,
      context: async () => ({
        draft: {
          ...draft,
          contentSha256: "c".repeat(64),
          content: { ...draft.content, title: "Edited after approval" },
        },
        currentStatus: "draft" as const,
        publishingEnabled: true,
        assetStatus: "approved" as const,
        variant: null,
      }),
      getByAction: repository.getByAction,
      validateCompensation: repository.validateCompensation,
      list: repository.list,
      record: repository.record,
    } satisfies PayloadPublicationRepository;
    await expect(
      new PayloadPublicationAdapter(
        "http://localhost:3211",
        "http://localhost:3211",
        "key",
        staleRepository,
        undefined,
        neverFetch,
      ).execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      }),
    ).rejects.toMatchObject({ code: "stale_publication_diff" });

    await expect(
      new PayloadPublicationAdapter(
        "http://localhost:3211",
        "http://localhost:3211",
        "key",
        repository,
        undefined,
        async () =>
          Response.json({
            docs: [
              {
                ...remoteDocument("draft", "revision-1", "old"),
                archivedAt: "2026-09-06",
              },
            ],
          }),
      ).execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      }),
    ).rejects.toMatchObject({ code: "remote_identity_mismatch" });
  });

  it("rejects missing and duplicate remote publication documents", async () => {
    const repository = new MemoryRepository();
    const action = await publicationAction(repository);
    for (const docs of [
      [],
      [
        remoteDocument("draft", "revision-1", "a"),
        remoteDocument("draft", "revision-1", "b"),
      ],
    ]) {
      const adapter = new PayloadPublicationAdapter(
        "http://localhost:3211",
        "http://localhost:3211",
        "key",
        repository,
        undefined,
        async () => Response.json({ docs }),
      );
      await expect(
        adapter.execute({
          action,
          idempotencyKey: action.idempotencyKey,
          signal: AbortSignal.timeout(10_000),
        }),
      ).rejects.toMatchObject({
        code:
          docs.length === 0
            ? "remote_document_missing"
            : "remote_document_duplicate",
      });
    }
  });

  it("reconciles accepted publication and records delivery, indexability, and PageSpeed", async () => {
    const repository = new MemoryRepository();
    const action = await publicationAction(repository);
    let remote = remoteDocument("draft", "revision-1", "old-action");
    const methods: string[] = [];
    const pageSpeed = { collect: vi.fn(async () => ({ score: 0.91 })) };
    const adapter = new PayloadPublicationAdapter(
      "http://localhost:3211",
      "http://localhost:3211",
      "key",
      repository,
      pageSpeed,
      async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === "/learn/safe-growing") {
          return new Response(
            '<html><head><link rel="canonical" href="http://localhost:3211/learn/safe-growing"><meta name="robots" content="index,follow"></head></html>',
            { status: 200, headers: { "content-type": "text/html" } },
          );
        }
        const method = init?.method ?? "GET";
        methods.push(method);
        if (method === "GET") return Response.json({ docs: [remote] });
        remote = remoteDocument(
          "published",
          "revision-2",
          action.idempotencyKey,
        );
        throw new DOMException("timed out", "TimeoutError");
      },
    );

    const result = await adapter.execute({
      action,
      idempotencyKey: action.idempotencyKey,
      signal: AbortSignal.timeout(10_000),
    });
    expect(methods).toEqual(["GET", "PATCH", "GET"]);
    expect(result).toMatchObject({
      status: "published",
      reconciled: true,
      pageSpeedStatus: "recorded",
      pageSpeed: { score: 0.91 },
      delivery: { httpStatus: 200, indexable: true },
    });
    expect(repository.records).toHaveLength(1);
    expect(pageSpeed.collect).toHaveBeenCalledOnce();

    await adapter.execute({
      action,
      idempotencyKey: action.idempotencyKey,
      signal: AbortSignal.timeout(10_000),
    });
    expect(methods).toEqual(["GET", "PATCH", "GET"]);
    expect(repository.records).toHaveLength(1);
  });

  it("rejects a manual remote edit before a public mutation", async () => {
    const repository = new MemoryRepository();
    const action = await publicationAction(repository);
    const methods: string[] = [];
    const adapter = new PayloadPublicationAdapter(
      "http://localhost:3211",
      "http://localhost:3211",
      "key",
      repository,
      undefined,
      async (_input, init) => {
        methods.push(init?.method ?? "GET");
        return Response.json({
          docs: [remoteDocument("draft", "manual-revision", "manual-edit")],
        });
      },
    );
    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      }),
    ).rejects.toMatchObject<Partial<PayloadPublicationAdapterError>>({
      code: "stale_remote_revision",
      outcomeUnknown: false,
    });
    expect(methods).toEqual(["GET"]);
    expect(repository.records).toHaveLength(0);
  });

  it("records an unconfigured PageSpeed state without inventing a score", async () => {
    const repository = new MemoryRepository();
    const action = await publicationAction(repository);
    let remote = remoteDocument("draft", "revision-1", "old-action");
    const adapter = new PayloadPublicationAdapter(
      "http://localhost:3211",
      "http://localhost:3211",
      "key",
      repository,
      undefined,
      async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === "/learn/safe-growing") {
          return new Response(
            "<html><head></head><body>Delivered</body></html>",
            {
              status: 200,
              headers: { "content-type": "text/html; charset=utf-8" },
            },
          );
        }
        if ((init?.method ?? "GET") === "GET") {
          return Response.json({ docs: [remote] });
        }
        remote = remoteDocument(
          "published",
          "revision-2",
          action.idempotencyKey,
        );
        return Response.json({ doc: remote });
      },
    );

    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      }),
    ).resolves.toMatchObject({
      pageSpeed: null,
      pageSpeedStatus: "not_configured",
      delivery: { canonicalUrl: null, robots: null, indexable: true },
      reconciled: false,
    });
  });

  it("fails closed when post-publication measurement cannot be recorded", async () => {
    const repository = new MemoryRepository();
    const action = await publicationAction(repository);
    let remote = remoteDocument("draft", "revision-1", "old-action");
    const adapter = new PayloadPublicationAdapter(
      "http://localhost:3211",
      "http://localhost:3211",
      "key",
      repository,
      {
        collect: async () => {
          throw new Error("measurement unavailable");
        },
      },
      async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === "/learn/safe-growing") {
          return new Response(
            '<html><head><link rel="canonical" href="/wrong"><meta name="robots" content="noindex,follow"></head></html>',
            { status: 200, headers: { "content-type": "text/html" } },
          );
        }
        if ((init?.method ?? "GET") === "GET") {
          return Response.json({ docs: [remote] });
        }
        remote = remoteDocument(
          "published",
          "revision-2",
          action.idempotencyKey,
        );
        return Response.json({ doc: remote });
      },
    );

    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      }),
    ).rejects.toMatchObject({
      code: "pagespeed_observation_failed",
      retryable: true,
      outcomeUnknown: false,
    });
    expect(repository.records).toHaveLength(0);
  });

  it("verifies that an explicit compensating unpublish is no longer public", async () => {
    const repository = new MemoryRepository();
    repository.status = "published";
    let action: ExternalAction | undefined;
    await new PayloadPublicationService(
      repository,
      { propose: async (candidate) => ((action = candidate), candidate) },
      "http://localhost:3211",
    ).propose({
      companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      applicationId,
      applicationSlug: "mycologist",
      actorId: "operator-1",
      mutation: {
        operation: "unpublish",
        assetId,
        locale: "en",
        expectedRemoteRevision: "revision-1",
        idempotencyKey: IdempotencyKeySchema.parse(
          "payload-publication-unpublish-0001",
        ),
        scheduledFor: null,
        compensatesActionId: "77777777-7777-4777-8777-777777777777",
        reason: "Withdraw inaccurate copy",
      },
    });
    if (!action) throw new Error("Unpublish action was not proposed");
    let remote = remoteDocument("published", "revision-1", "publish-action");
    const adapter = new PayloadPublicationAdapter(
      "http://localhost:3211",
      "http://localhost:3211",
      "key",
      repository,
      undefined,
      async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === "/learn/safe-growing") {
          return new Response("Not found", {
            status: 404,
            headers: { "content-type": "text/plain" },
          });
        }
        if ((init?.method ?? "GET") === "GET") {
          return Response.json({ docs: [remote] });
        }
        remote = remoteDocument("draft", "revision-2", action!.idempotencyKey);
        return Response.json({ doc: remote });
      },
    );

    await expect(
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      }),
    ).resolves.toMatchObject({
      status: "draft",
      pageSpeedStatus: "not_applicable",
      delivery: { httpStatus: 404, indexable: false },
    });
    expect(repository.records[0]?.request.mutation.compensatesActionId).toBe(
      "77777777-7777-4777-8777-777777777777",
    );
  });
});

function remoteDocument(
  status: "draft" | "published",
  updatedAt: string,
  actionKey: string,
) {
  return {
    id: "page-1",
    updatedAt,
    applicationSlug: "mycologist",
    sourceApplicationId: applicationId,
    sourceAssetId: assetId,
    locale: "en",
    slug: "safe-growing",
    lanternDocumentKey: draft.documentKey,
    lanternContentSha256: draft.contentSha256,
    lanternLastActionKey: actionKey,
    archivedAt: null,
    _status: status,
  };
}
