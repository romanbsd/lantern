import type { ExternalAction } from "@lantern/company-model";
import {
  PayloadDraftActionRequestSchema,
  PayloadDraftProviderResultSchema,
  type PayloadDraftActionRequest,
  type PayloadDraftContent,
  type PayloadDraftProviderResult,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/db";
import { z } from "zod";
import {
  buildPayloadDraftActionRequest,
  PayloadDraftStateError,
} from "./drafts.js";
import type { PayloadDraftRepository } from "./payload-draft-repository.js";

export const payloadDraftCapability = "payload_content_draft";

const RemoteDocumentSchema = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  updatedAt: z.string().min(1),
  applicationSlug: z.string(),
  sourceApplicationId: z.string(),
  sourceAssetId: z.string(),
  locale: z.string(),
  slug: z.string(),
  lanternDocumentKey: z.string(),
  lanternContentSha256: z.string(),
  lanternLastActionKey: z.string(),
  archivedAt: z.string().nullable().optional(),
});
type RemoteDocument = z.infer<typeof RemoteDocumentSchema>;

const RemoteDocumentResponseSchema = z.object({ doc: RemoteDocumentSchema });
const RemoteDocumentFindSchema = z.object({
  docs: RemoteDocumentSchema.array().max(2),
});
const RemoteMediaFindSchema = z.object({
  docs: z
    .object({
      id: z.union([z.string(), z.number()]).transform(String),
      applicationId: z.string(),
    })
    .array()
    .max(50),
});

export class PayloadDraftAdapterError extends Error {
  override readonly name = "PayloadDraftAdapterError";

  constructor(
    message: string,
    readonly code: string,
    readonly retryable: boolean,
    readonly outcomeUnknown = false,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export type PayloadDraftExecutionContext = {
  action: ExternalAction;
  idempotencyKey: string;
  signal: AbortSignal;
};

export class PayloadDraftAdapter {
  private readonly baseUrl: URL;

  constructor(
    baseUrl: string,
    private readonly apiToken: string,
    private readonly repository: PayloadDraftRepository,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly reconciliationTimeoutMs = 5_000,
  ) {
    this.baseUrl = new URL(baseUrl);
    if (
      !["127.0.0.1", "localhost", "::1", "[::1]"].includes(
        this.baseUrl.hostname,
      )
    ) {
      throw new Error("Payload draft endpoint must be loopback-only");
    }
    if (!apiToken.trim()) throw new Error("Payload API token is required");
  }

  async execute(
    context: PayloadDraftExecutionContext,
  ): Promise<PayloadDraftProviderResult> {
    const { action } = context;
    if (action.capability !== payloadDraftCapability) {
      throw new PayloadDraftAdapterError(
        "Unsupported Payload draft capability",
        "unsupported_capability",
        false,
      );
    }
    const request = PayloadDraftActionRequestSchema.parse(action.request);
    if (
      request.applicationId !== action.applicationId ||
      request.mutation.idempotencyKey !== context.idempotencyKey ||
      canonicalSha256(request) !== action.requestSha256
    ) {
      throw new PayloadDraftAdapterError(
        "Payload draft action identity or digest does not match",
        "action_digest_mismatch",
        false,
      );
    }
    const locale = mutationLocale(request);
    const current = await this.repository.get(
      action.applicationId,
      request.mutation.assetId,
      locale,
    );
    if (
      current?.lastIdempotencyKey === context.idempotencyKey &&
      current.requestSha256 === action.requestSha256
    ) {
      return PayloadDraftProviderResultSchema.parse({
        provider: "payload",
        providerDocumentId: current.providerDocumentId,
        remoteRevision: current.remoteRevision,
        status: current.status,
        contentSha256: current.contentSha256,
        previewUrl: current.previewUrl,
        previewEvidenceId: current.previewEvidenceId,
        reconciled: true,
      });
    }

    let rebuilt: PayloadDraftActionRequest;
    try {
      rebuilt = buildPayloadDraftActionRequest({
        applicationId: action.applicationId,
        applicationSlug: request.applicationSlug,
        mutation: request.mutation,
        current,
      });
    } catch (error) {
      throw new PayloadDraftAdapterError(
        error instanceof Error ? error.message : "Invalid Payload draft state",
        "invalid_draft_state",
        false,
        false,
        { cause: error },
      );
    }
    if (canonicalSha256(rebuilt) !== action.requestSha256) {
      throw new PayloadDraftAdapterError(
        "Stored Payload draft diff no longer matches current state",
        "stale_preview_diff",
        false,
      );
    }

    if (request.mutation.operation !== "archive") {
      await this.assertMediaScope(
        request.applicationId,
        request.mutation.content.media.map((item) => item.providerMediaId),
        context.signal,
      );
    }

    const existing = await this.find(request, context.signal);
    const reconciled = existing
      ? this.reconciledDocument(existing, request, context.idempotencyKey)
      : null;
    if (reconciled) {
      return this.record(action, request, current?.content, reconciled, true);
    }

    if (request.mutation.operation === "create") {
      if (existing) {
        throw new PayloadDraftAdapterError(
          "A different Payload document already owns this application draft key",
          "remote_document_conflict",
          false,
        );
      }
    } else {
      if (!existing) {
        throw new PayloadDraftAdapterError(
          "Payload draft no longer exists",
          "remote_document_missing",
          false,
        );
      }
      assertRemoteIdentity(existing, request);
      if (existing.updatedAt !== request.mutation.expectedRemoteRevision) {
        throw new PayloadDraftAdapterError(
          "Payload draft changed after the preview was approved",
          "stale_remote_revision",
          false,
        );
      }
    }

    try {
      const remote = await this.mutate(request, existing, context.signal);
      let applied: RemoteDocument | null;
      try {
        applied = this.reconciledDocument(
          remote,
          request,
          context.idempotencyKey,
        );
      } catch (error) {
        throw new PayloadDraftAdapterError(
          "Payload returned a document with ambiguous identity",
          "ambiguous_provider_identity",
          false,
          true,
          { cause: error },
        );
      }
      if (!applied) {
        throw new PayloadDraftAdapterError(
          "Payload returned a document that does not match the requested draft",
          "ambiguous_provider_response",
          false,
          true,
        );
      }
      return await this.record(
        action,
        request,
        current?.content,
        applied,
        false,
      );
    } catch (error) {
      if (error instanceof PayloadDraftAdapterError && !error.outcomeUnknown) {
        throw error;
      }
      try {
        const afterFailure = await this.find(
          request,
          AbortSignal.timeout(this.reconciliationTimeoutMs),
        );
        const applied = afterFailure
          ? this.reconciledDocument(
              afterFailure,
              request,
              context.idempotencyKey,
            )
          : null;
        if (applied) {
          return await this.record(
            action,
            request,
            current?.content,
            applied,
            true,
          );
        }
      } catch (reconciliationError) {
        throw new PayloadDraftAdapterError(
          "Payload draft outcome is unknown and reconciliation failed",
          "payload_reconciliation_failed",
          false,
          true,
          { cause: new AggregateError([error, reconciliationError]) },
        );
      }
      throw new PayloadDraftAdapterError(
        "Payload draft outcome is unknown after the provider request failed",
        "payload_outcome_unknown",
        false,
        true,
        { cause: error },
      );
    }
  }

  private async find(
    request: PayloadDraftActionRequest,
    signal: AbortSignal,
  ): Promise<RemoteDocument | null> {
    const url = new URL("/payload-api/learn-pages", this.baseUrl);
    url.searchParams.set(
      "where[lanternDocumentKey][equals]",
      request.documentKey,
    );
    url.searchParams.set("depth", "0");
    url.searchParams.set("limit", "2");
    const value = RemoteDocumentFindSchema.parse(
      await this.requestJson(url, { method: "GET", signal }),
    );
    if (value.docs.length > 1) {
      throw new PayloadDraftAdapterError(
        "Payload returned duplicate documents for one Lantern draft key",
        "remote_document_duplicate",
        false,
      );
    }
    return value.docs[0] ?? null;
  }

  private async assertMediaScope(
    applicationId: string,
    mediaIds: readonly string[],
    signal: AbortSignal,
  ): Promise<void> {
    if (mediaIds.length === 0) return;
    const url = new URL("/payload-api/media", this.baseUrl);
    url.searchParams.set("where[id][in]", mediaIds.join(","));
    url.searchParams.set("depth", "0");
    url.searchParams.set("limit", String(mediaIds.length));
    const response = RemoteMediaFindSchema.parse(
      await this.requestJson(url, { method: "GET", signal }),
    );
    const requested = new Set(mediaIds);
    const scoped = new Set(
      response.docs
        .filter((item) => item.applicationId === applicationId)
        .map((item) => item.id),
    );
    if (
      response.docs.some((item) => !requested.has(item.id)) ||
      scoped.size !== requested.size ||
      [...requested].some((id) => !scoped.has(id))
    ) {
      throw new PayloadDraftAdapterError(
        "Payload media references must exist in the requested application",
        "media_scope_mismatch",
        false,
      );
    }
  }

  private async mutate(
    request: PayloadDraftActionRequest,
    existing: RemoteDocument | null,
    signal: AbortSignal,
  ): Promise<RemoteDocument> {
    const url =
      request.mutation.operation === "create"
        ? new URL("/payload-api/learn-pages", this.baseUrl)
        : new URL(
            `/payload-api/learn-pages/${encodeURIComponent(requireRemote(existing).id)}`,
            this.baseUrl,
          );
    url.searchParams.set("draft", "true");
    const body = remoteMutationBody(request);
    const value = RemoteDocumentResponseSchema.parse(
      await this.requestJson(url, {
        method: request.mutation.operation === "create" ? "POST" : "PATCH",
        signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    return value.doc;
  }

  private reconciledDocument(
    remote: RemoteDocument,
    request: PayloadDraftActionRequest,
    idempotencyKey: string,
  ): RemoteDocument | null {
    assertRemoteIdentity(remote, request);
    const expectedStatus =
      request.mutation.operation === "archive" ? "archived" : "draft";
    const status = remote.archivedAt ? "archived" : "draft";
    return remote.lanternLastActionKey === idempotencyKey &&
      remote.lanternContentSha256 === request.targetContentSha256 &&
      status === expectedStatus
      ? remote
      : null;
  }

  private async record(
    action: ExternalAction,
    request: PayloadDraftActionRequest,
    currentContent: PayloadDraftContent | undefined,
    remote: RemoteDocument,
    reconciled: boolean,
  ): Promise<PayloadDraftProviderResult> {
    const content =
      request.mutation.operation === "archive"
        ? currentContent
        : request.mutation.content;
    if (!content) {
      throw new PayloadDraftAdapterError(
        "Archived Payload draft content is unavailable",
        "draft_content_missing",
        false,
      );
    }
    const status = remote.archivedAt ? "archived" : "draft";
    const previewUrl = previewUrlFor(this.baseUrl, request, content.slug);
    const observedAt = new Date().toISOString();
    const stored = await this.repository.record({
      actionId: action.id,
      companyId: action.companyId,
      applicationId: action.applicationId,
      request,
      requestSha256: action.requestSha256,
      traceId: action.traceId,
      causationId: action.runId,
      correlationId: action.correlationId,
      providerDocumentId: remote.id,
      remoteRevision: remote.updatedAt,
      status,
      content,
      previewUrl,
      observedAt,
    });
    return PayloadDraftProviderResultSchema.parse({
      provider: "payload",
      providerDocumentId: stored.providerDocumentId,
      remoteRevision: stored.remoteRevision,
      status: stored.status,
      contentSha256: stored.contentSha256,
      previewUrl: stored.previewUrl,
      previewEvidenceId: stored.previewEvidenceId,
      reconciled,
    });
  }

  private async requestJson(url: URL, init: RequestInit): Promise<unknown> {
    const headers = new Headers(init.headers);
    headers.set("authorization", `users API-Key ${this.apiToken}`);
    const response = await this.fetchImplementation(url, {
      ...init,
      headers,
      redirect: "error",
    });
    if (!response.ok) {
      throw new PayloadDraftAdapterError(
        `Payload draft request failed with status ${String(response.status)}`,
        `payload_http_${String(response.status)}`,
        response.status === 429 || response.status >= 500,
      );
    }
    const text = await response.text();
    if (Buffer.byteLength(text) > 1_048_576) {
      throw new PayloadDraftAdapterError(
        "Payload draft response exceeded 1 MiB",
        "payload_response_too_large",
        false,
        true,
      );
    }
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      throw new PayloadDraftAdapterError(
        "Payload draft response was not valid JSON",
        "payload_invalid_json",
        false,
        true,
        { cause: error },
      );
    }
  }
}

function mutationLocale(request: PayloadDraftActionRequest): string {
  return request.mutation.operation === "archive"
    ? request.mutation.locale
    : request.mutation.content.locale;
}

function assertRemoteIdentity(
  remote: RemoteDocument,
  request: PayloadDraftActionRequest,
): void {
  if (
    remote.applicationSlug !== request.applicationSlug ||
    remote.sourceApplicationId !== request.applicationId ||
    remote.sourceAssetId !== request.mutation.assetId ||
    remote.locale !== mutationLocale(request) ||
    remote.lanternDocumentKey !== request.documentKey
  ) {
    throw new PayloadDraftAdapterError(
      "Payload document identity does not match the Lantern application draft",
      "remote_identity_mismatch",
      false,
    );
  }
}

function requireRemote(value: RemoteDocument | null): RemoteDocument {
  if (!value) throw new PayloadDraftStateError("Remote draft is required");
  return value;
}

function remoteMutationBody(request: PayloadDraftActionRequest): unknown {
  const mutation = request.mutation;
  if (mutation.operation === "archive") {
    return {
      _status: "draft",
      archivedAt: new Date().toISOString(),
      archiveReason: mutation.reason,
      lanternContentSha256: request.targetContentSha256,
      lanternLastActionKey: mutation.idempotencyKey,
    };
  }
  const content = mutation.content;
  return {
    _status: "draft",
    applicationSlug: request.applicationSlug,
    sourceApplicationId: request.applicationId,
    sourceAssetId: mutation.assetId,
    locale: content.locale,
    slug: content.slug,
    title: content.title,
    excerpt: content.excerpt,
    content: content.body,
    seo: content.seo,
    media: content.media.map((item) => ({
      mediaId: item.providerMediaId,
      altText: item.altText,
      placement: item.placement,
    })),
    lanternDocumentKey: request.documentKey,
    lanternContentSha256: request.targetContentSha256,
    lanternLastActionKey: mutation.idempotencyKey,
    archivedAt: null,
    archiveReason: null,
  };
}

function previewUrlFor(
  baseUrl: URL,
  request: PayloadDraftActionRequest,
  slug: string,
): string {
  return new URL(
    `/preview/learn/${encodeURIComponent(request.applicationSlug)}/${encodeURIComponent(mutationLocale(request))}/${encodeURIComponent(slug)}`,
    baseUrl,
  ).toString();
}
