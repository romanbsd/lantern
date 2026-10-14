import { createHash } from "node:crypto";
import type { ExternalAction, JsonValue } from "@lantern/company-model";
import {
  PayloadDeliveryObservationSchema,
  PayloadPublicationActionRequestSchema,
  PayloadPublicationProviderResultSchema,
  type PayloadDeliveryObservation,
  type PayloadPublicationActionRequest,
  type PayloadPublicationProviderResult,
  type PayloadPublicationRecord,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/db";
import { load } from "cheerio";
import { z } from "zod";
import {
  buildPayloadPublicationActionRequest,
  payloadPublicationCapability,
  type PayloadPublicationRepository,
} from "./publications.js";

const RemotePublicationSchema = z.object({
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
  _status: z.enum(["draft", "published"]),
});
type RemotePublication = z.infer<typeof RemotePublicationSchema>;

const FindSchema = z.object({ docs: RemotePublicationSchema.array().max(2) });
const MutationResponseSchema = z.object({ doc: RemotePublicationSchema });

export type PageSpeedObservationCollector = {
  collect(url: string, strategy: "mobile"): Promise<JsonValue>;
};

export class PayloadPublicationAdapterError extends Error {
  override readonly name = "PayloadPublicationAdapterError";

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

export class PayloadPublicationAdapter {
  private readonly baseUrl: URL;
  private readonly publicBaseUrl: URL;

  constructor(
    baseUrl: string,
    publicBaseUrl: string,
    private readonly apiToken: string,
    private readonly repository: PayloadPublicationRepository,
    private readonly pageSpeed?: PageSpeedObservationCollector,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly reconciliationTimeoutMs = 5_000,
  ) {
    this.baseUrl = new URL(baseUrl);
    this.publicBaseUrl = new URL(publicBaseUrl);
    if (
      !["127.0.0.1", "localhost", "::1", "[::1]"].includes(
        this.baseUrl.hostname,
      )
    ) {
      throw new Error("Payload publication API endpoint must be loopback-only");
    }
    if (!["http:", "https:"].includes(this.publicBaseUrl.protocol)) {
      throw new Error("Payload public URL must use HTTP or HTTPS");
    }
    if (!apiToken.trim()) throw new Error("Payload API token is required");
    if (this.publicBaseUrl.username || this.publicBaseUrl.password)
      throw new Error("Payload public URL must not contain credentials");
  }

  async execute(context: {
    action: ExternalAction;
    idempotencyKey: string;
    signal: AbortSignal;
  }): Promise<PayloadPublicationProviderResult> {
    const { action } = context;
    if (action.capability !== payloadPublicationCapability) {
      throw new PayloadPublicationAdapterError(
        "Unsupported Payload publication capability",
        "unsupported_capability",
        false,
      );
    }
    const request = PayloadPublicationActionRequestSchema.parse(action.request);
    if (
      request.applicationId !== action.applicationId ||
      request.mutation.idempotencyKey !== context.idempotencyKey ||
      canonicalSha256(request) !== action.requestSha256
    ) {
      throw new PayloadPublicationAdapterError(
        "Payload publication action identity or digest does not match",
        "action_digest_mismatch",
        false,
      );
    }
    const recorded = await this.repository.getByAction(
      action.applicationId,
      action.id,
    );
    if (recorded) return this.resultFromRecord(recorded, true);

    const current = await this.repository.context(
      action.applicationId,
      request.mutation.assetId,
      request.mutation.locale,
    );
    if (!current) {
      throw new PayloadPublicationAdapterError(
        "Payload publication draft no longer exists",
        "publication_draft_missing",
        false,
      );
    }
    let rebuilt: PayloadPublicationActionRequest;
    try {
      rebuilt = buildPayloadPublicationActionRequest({
        applicationId: action.applicationId,
        applicationSlug: request.applicationSlug,
        mutation: request.mutation,
        context: current,
        publicBaseUrl: this.publicBaseUrl.toString(),
      });
    } catch (error) {
      throw new PayloadPublicationAdapterError(
        error instanceof Error ? error.message : "Invalid publication state",
        "invalid_publication_state",
        false,
        false,
        { cause: error },
      );
    }
    if (canonicalSha256(rebuilt) !== action.requestSha256) {
      throw new PayloadPublicationAdapterError(
        "Approved publication diff no longer matches current state",
        "stale_publication_diff",
        false,
      );
    }

    const existing = await this.find(request, context.signal);
    if (!existing) {
      throw new PayloadPublicationAdapterError(
        "Payload document no longer exists",
        "remote_document_missing",
        false,
      );
    }
    assertIdentity(existing, request);
    const reconciled = isApplied(existing, request, context.idempotencyKey);
    if (
      !reconciled &&
      existing.updatedAt !== request.mutation.expectedRemoteRevision
    ) {
      throw new PayloadPublicationAdapterError(
        "Payload document changed after publication approval",
        "stale_remote_revision",
        false,
      );
    }

    let applied = existing;
    let wasReconciled = reconciled;
    if (!reconciled) {
      try {
        applied = await this.mutate(request, existing.id, context.signal);
        assertIdentity(applied, request);
        if (!isApplied(applied, request, context.idempotencyKey)) {
          throw new PayloadPublicationAdapterError(
            "Payload returned a publication state that does not match the request",
            "ambiguous_provider_response",
            false,
            true,
          );
        }
      } catch (error) {
        if (
          error instanceof PayloadPublicationAdapterError &&
          !error.outcomeUnknown
        ) {
          throw error;
        }
        try {
          const afterFailure = await this.find(
            request,
            AbortSignal.timeout(this.reconciliationTimeoutMs),
          );
          if (
            !afterFailure ||
            !isApplied(afterFailure, request, context.idempotencyKey)
          ) {
            throw new Error("Publication mutation was not observable", {
              cause: error,
            });
          }
          applied = afterFailure;
          wasReconciled = true;
        } catch (reconciliationError) {
          throw new PayloadPublicationAdapterError(
            "Payload publication outcome is unknown and reconciliation failed",
            "payload_publication_reconciliation_failed",
            false,
            true,
            { cause: new AggregateError([error, reconciliationError]) },
          );
        }
      }
    }

    try {
      await this.repository.recordMutationReceipt({
        action,
        request,
        providerDocumentId: applied.id,
        remoteRevision: applied.updatedAt,
        status: request.targetStatus,
        observedAt: new Date().toISOString(),
      });
    } catch (error) {
      // A confirmed external effect must not be replayed because its audit failed.
      throw new PayloadPublicationAdapterError(
        "Confirmed mutation receipt persistence failed",
        "mutation_receipt_persistence_failed",
        false,
        true,
        { cause: error },
      );
    }
    const observation = await this.observe(request, context.signal);
    const occurredAt = new Date().toISOString();
    const stored = await this.repository.record({
      action,
      request,
      providerDocumentId: applied.id,
      remoteRevision: applied.updatedAt,
      status: request.targetStatus,
      observedAt: occurredAt,
      delivery: observation.delivery,
      pageSpeed: observation.pageSpeed,
      pageSpeedStatus: observation.pageSpeedStatus,
    });
    return PayloadPublicationProviderResultSchema.parse({
      provider: "payload",
      providerDocumentId: stored.providerDocumentId,
      remoteRevision: stored.remoteRevision,
      status: stored.status,
      canonicalUrl: stored.canonicalUrl,
      publicationEvidenceId: stored.evidenceId,
      delivery: observation.delivery,
      pageSpeed: observation.pageSpeed,
      pageSpeedStatus: observation.pageSpeedStatus,
      reconciled: wasReconciled,
    });
  }

  private async find(
    request: PayloadPublicationActionRequest,
    signal: AbortSignal,
  ): Promise<RemotePublication | null> {
    const url = new URL("/payload-api/learn-pages", this.baseUrl);
    url.searchParams.set(
      "where[lanternDocumentKey][equals]",
      request.documentKey,
    );
    url.searchParams.set("depth", "0");
    url.searchParams.set("limit", "2");
    url.searchParams.set("draft", "true");
    const result = FindSchema.parse(
      await this.requestJson(url, { method: "GET", signal }),
    );
    if (result.docs.length > 1) {
      throw new PayloadPublicationAdapterError(
        "Payload returned duplicate documents for one Lantern publication key",
        "remote_document_duplicate",
        false,
      );
    }
    return result.docs[0] ?? null;
  }

  private async mutate(
    request: PayloadPublicationActionRequest,
    documentId: string,
    signal: AbortSignal,
  ): Promise<RemotePublication> {
    const url = new URL(
      `/payload-api/learn-pages/${encodeURIComponent(documentId)}`,
      this.baseUrl,
    );
    url.searchParams.set("draft", "true");
    const result = MutationResponseSchema.parse(
      await this.requestJson(url, {
        method: "PATCH",
        signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          _status: request.targetStatus,
          lanternContentSha256: request.targetContentSha256,
          lanternLastActionKey: request.mutation.idempotencyKey,
        }),
      }),
    );
    return result.doc;
  }

  private async observe(
    request: PayloadPublicationActionRequest,
    signal: AbortSignal,
  ): Promise<{
    delivery: PayloadDeliveryObservation | null;
    pageSpeed: JsonValue | null;
    pageSpeedStatus: "recorded" | "not_configured" | "not_applicable";
  }> {
    const delivery = await observeDelivery(
      request.canonicalUrl,
      request.targetStatus,
      signal,
      this.fetchImplementation,
    );
    if (request.targetStatus === "draft") {
      return { delivery, pageSpeed: null, pageSpeedStatus: "not_applicable" };
    }
    if (!this.pageSpeed) {
      return { delivery, pageSpeed: null, pageSpeedStatus: "not_configured" };
    }
    try {
      return {
        delivery,
        pageSpeed: await this.pageSpeed.collect(request.canonicalUrl, "mobile"),
        pageSpeedStatus: "recorded",
      };
    } catch (error) {
      throw new PayloadPublicationAdapterError(
        "PageSpeed observation failed after Payload publication",
        "pagespeed_observation_failed",
        true,
        false,
        { cause: error },
      );
    }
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
      throw new PayloadPublicationAdapterError(
        `Payload publication request failed with status ${String(response.status)}`,
        `payload_http_${String(response.status)}`,
        response.status === 429 || response.status >= 500,
        init.method === "PATCH",
      );
    }
    const text = await response.text();
    if (Buffer.byteLength(text) > 1_048_576) {
      throw new PayloadPublicationAdapterError(
        "Payload publication response exceeded 1 MiB",
        "payload_response_too_large",
        false,
        init.method === "PATCH",
      );
    }
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      throw new PayloadPublicationAdapterError(
        "Payload publication response was not valid JSON",
        "payload_invalid_json",
        false,
        init.method === "PATCH",
        { cause: error },
      );
    }
  }

  private resultFromRecord(
    record: PayloadPublicationRecord,
    reconciled: boolean,
  ): PayloadPublicationProviderResult {
    return PayloadPublicationProviderResultSchema.parse({
      provider: "payload",
      providerDocumentId: record.providerDocumentId,
      remoteRevision: record.remoteRevision,
      status: record.status,
      canonicalUrl: record.canonicalUrl,
      publicationEvidenceId: record.evidenceId,
      delivery: null,
      pageSpeed: null,
      pageSpeedStatus:
        record.status === "published" ? "not_configured" : "not_applicable",
      reconciled,
    });
  }
}

async function observeDelivery(
  canonicalUrl: string,
  targetStatus: "draft" | "published",
  signal: AbortSignal,
  fetchImplementation: typeof fetch,
): Promise<PayloadDeliveryObservation | null> {
  let response: Response;
  try {
    response = await fetchImplementation(canonicalUrl, {
      method: "GET",
      headers: { accept: "text/html" },
      redirect: "error",
      signal,
    });
  } catch (error) {
    throw new PayloadPublicationAdapterError(
      "Published page delivery check failed",
      "delivery_check_failed",
      true,
      false,
      { cause: error },
    );
  }
  const body = await response.text();
  if (Buffer.byteLength(body) > 2_097_152) {
    throw new PayloadPublicationAdapterError(
      "Published page response exceeded 2 MiB",
      "delivery_response_too_large",
      false,
    );
  }
  if (targetStatus === "draft") {
    // Native fetch blocks redirects above; returned statuses must positively
    // confirm removal, never merely indicate an outage or access denial.
    if (![404, 410].includes(response.status)) {
      throw new PayloadPublicationAdapterError(
        `Public removal is not confirmed (HTTP ${String(response.status)})`,
        "unpublish_not_delivered",
        true,
      );
    }
  }
  if (targetStatus === "published" && !response.ok) {
    throw new PayloadPublicationAdapterError(
      `Published page returned ${String(response.status)}`,
      "publication_not_delivered",
      true,
    );
  }
  const $ = load(body);
  const observedCanonical = $("link[rel='canonical']").attr("href") ?? null;
  const robots = $("meta[name='robots']").attr("content") ?? null;
  const contentType = response.headers.get("content-type");
  const noIndex =
    robots?.toLowerCase().split(/[ ,]+/).includes("noindex") ?? false;
  const canonicalMatches =
    observedCanonical === null ||
    new URL(observedCanonical, canonicalUrl).toString() === canonicalUrl;
  return PayloadDeliveryObservationSchema.parse({
    observedAt: new Date().toISOString(),
    httpStatus: response.status,
    contentType,
    bodySha256: createHash("sha256").update(body).digest("hex"),
    canonicalUrl: observedCanonical
      ? new URL(observedCanonical, canonicalUrl).toString()
      : null,
    robots,
    indexable:
      targetStatus === "published" &&
      response.ok &&
      contentType?.toLowerCase().includes("text/html") === true &&
      !noIndex &&
      canonicalMatches,
  });
}

function assertIdentity(
  remote: RemotePublication,
  request: PayloadPublicationActionRequest,
): void {
  if (
    remote.applicationSlug !== request.applicationSlug ||
    remote.sourceApplicationId !== request.applicationId ||
    remote.sourceAssetId !== request.mutation.assetId ||
    remote.locale !== request.mutation.locale ||
    remote.lanternDocumentKey !== request.documentKey ||
    remote.lanternContentSha256 !== request.targetContentSha256 ||
    remote.archivedAt
  ) {
    throw new PayloadPublicationAdapterError(
      "Payload publication document identity does not match the approved draft",
      "remote_identity_mismatch",
      false,
    );
  }
}

function isApplied(
  remote: RemotePublication,
  request: PayloadPublicationActionRequest,
  idempotencyKey: string,
): boolean {
  return (
    remote.lanternLastActionKey === idempotencyKey &&
    remote._status === request.targetStatus
  );
}
