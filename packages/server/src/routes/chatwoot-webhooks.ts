import { createHash, randomUUID } from "node:crypto";
import express, {
  Router,
  type ErrorRequestHandler,
  type RequestHandler,
} from "express";
import {
  MAX_CHATWOOT_WEBHOOK_BYTES,
  assertChatwootWebhookBinding,
  authenticateChatwootWebhook,
  normalizeChatwootWebhookEvent,
  parseChatwootWebhook,
  ChatwootWebhookAuthenticationError,
  ChatwootWebhookBindingMismatchError,
  type ChatwootWebhookEnvelope,
} from "@lantern/adapters";
import type { LanternLogger } from "@lantern/observability";
import type {
  ResolvedSupportEndpoint,
  SupportEventReceiptInput,
  SupportEventStore,
} from "@lantern/db";
import { z } from "zod";

const endpointIdSchema = z.uuid();

export type ChatwootWebhookRateLimit = {
  windowMs: number;
  maxRequests: number;
};

export type ChatwootWebhookRouterDependencies = {
  store: SupportEventStore;
  logger: LanternLogger;
  resolveSecret: (secretRef: string) => string | undefined;
  now?: () => Date;
  rateLimit?: ChatwootWebhookRateLimit;
};

const defaultRateLimit: ChatwootWebhookRateLimit = {
  windowMs: 60_000,
  maxRequests: 120,
};

/**
 * Small bounded fixed-window limiter. It throttles unauthenticated probes
 * before any database lookup; the key map is capped so a flood of distinct
 * sources cannot grow it without bound.
 */
class FixedWindowRateLimiter {
  private readonly buckets = new Map<
    string,
    { count: number; resetAt: number }
  >();

  constructor(
    private readonly windowMs: number,
    private readonly maxRequests: number,
    private readonly maxKeys = 10_000,
  ) {}

  check(
    key: string,
    nowMs: number,
  ): { allowed: boolean; retryAfterSeconds: number } {
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= nowMs) {
      if (this.buckets.size >= this.maxKeys) this.evict(nowMs);
      this.buckets.set(key, { count: 1, resetAt: nowMs + this.windowMs });
      return { allowed: true, retryAfterSeconds: 0 };
    }
    if (bucket.count >= this.maxRequests) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((bucket.resetAt - nowMs) / 1_000),
        ),
      };
    }
    bucket.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private evict(nowMs: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= nowMs) this.buckets.delete(key);
    }
    while (this.buckets.size >= this.maxKeys) {
      const oldest = this.buckets.keys().next().value;
      if (oldest === undefined) break;
      this.buckets.delete(oldest);
    }
  }
}

/**
 * Bounded, unauthenticated-at-session-level webhook receiver. Provider
 * authentication is mandatory; the route never trusts payload identity.
 */
export function createChatwootWebhookRouter(
  dependencies: ChatwootWebhookRouterDependencies,
): Router {
  const router = Router();
  const now = dependencies.now ?? (() => new Date());
  const rateLimit = dependencies.rateLimit ?? defaultRateLimit;
  const limiter = new FixedWindowRateLimiter(
    rateLimit.windowMs,
    rateLimit.maxRequests,
  );
  const rawBodyParser = express.raw({
    type: () => true,
    limit: MAX_CHATWOOT_WEBHOOK_BYTES,
    inflate: false,
  });

  router.post(
    "/:endpointId",
    rejectCompressedBody,
    rawBodyParser,
    async (request, response) => {
      const startedAt = Date.now();
      const traceId = randomUUID();
      const rawEndpointId = String(request.params.endpointId ?? "");
      const endpointHash = createHash("sha256")
        .update(rawEndpointId)
        .digest("hex")
        .slice(0, 16);
      const log = dependencies.logger.child({
        component: "chatwoot-webhooks",
        traceId,
        endpointHash,
      });
      const rawBody = Buffer.isBuffer(request.body)
        ? request.body
        : Buffer.alloc(0);

      const rateDecision = limiter.check(request.ip ?? "unknown", startedAt);
      if (!rateDecision.allowed) {
        log.warn(
          {
            eventType: "chatwoot.webhook.rate_limited",
            retryAfterSeconds: rateDecision.retryAfterSeconds,
          },
          "Chatwoot webhook rate limited",
        );
        response.setHeader(
          "Retry-After",
          String(rateDecision.retryAfterSeconds),
        );
        response.status(429).json({ error: "rate_limited" });
        return;
      }

      const endpointId = endpointIdSchema.safeParse(rawEndpointId);
      if (!endpointId.success) {
        rejectUnauthorized(log, response, "unknown_endpoint");
        return;
      }

      let endpoint: ResolvedSupportEndpoint | null;
      try {
        endpoint = await dependencies.store.resolveEndpoint(endpointId.data);
      } catch (error) {
        log.error(
          {
            err: error,
            eventType: "chatwoot.webhook.resolve_failed",
            retry: true,
          },
          "Chatwoot webhook endpoint resolution failed",
        );
        response.status(503).json({ error: "temporarily_unavailable" });
        return;
      }
      if (!endpoint?.enabled) {
        rejectUnauthorized(
          log,
          response,
          endpoint ? "endpoint_disabled" : "unknown_endpoint",
        );
        return;
      }

      const secret = resolveEndpointSecret(dependencies, endpoint, log);
      if (secret === undefined) {
        rejectUnauthorized(log, response, "secret_unavailable");
        return;
      }

      try {
        authenticateChatwootWebhook({
          rawBody,
          signatureHeader: request.header("x-chatwoot-signature"),
          timestampHeader: request.header("x-chatwoot-timestamp"),
          secret,
          now: now(),
        });
      } catch (error) {
        rejectUnauthorized(
          log,
          response,
          error instanceof ChatwootWebhookAuthenticationError
            ? error.reasonCode
            : "signature_mismatch",
        );
        return;
      }

      const rawProviderDeliveryId = request.header("x-chatwoot-delivery");
      if (rawProviderDeliveryId && rawProviderDeliveryId.trim().length > 200) {
        response.status(400).json({ error: "invalid_delivery_id" });
        return;
      }
      const providerDeliveryId = normalizeDeliveryId(rawProviderDeliveryId);
      let payload: ChatwootWebhookEnvelope;
      try {
        payload = parseChatwootWebhook(rawBody);
      } catch {
        await respondToQuarantine(dependencies, log, response, endpoint, {
          traceId,
          rawBody,
          providerDeliveryId,
          providerEventType: "unknown",
          reasonCode: "malformed_payload",
          receivedAt: now(),
          startedAt,
        });
        return;
      }

      try {
        assertChatwootWebhookBinding(payload, {
          externalAccountId: endpoint.externalAccountId,
          externalEndpointId: endpoint.externalEndpointId,
        });
      } catch (error) {
        await respondToQuarantine(dependencies, log, response, endpoint, {
          traceId,
          rawBody,
          providerDeliveryId,
          providerEventType: payload.event,
          reasonCode:
            error instanceof ChatwootWebhookBindingMismatchError
              ? error.reasonCode
              : "account_mismatch",
          receivedAt: now(),
          startedAt,
        });
        return;
      }

      const normalization = normalizeChatwootWebhookEvent(
        rawBody,
        payload,
        providerDeliveryId,
      );
      // Chatwoot does not sign X-Chatwoot-Delivery. Replay identity must be
      // derived exclusively from authenticated bytes and the locked endpoint.
      const replayFingerprintSha256 = createHash("sha256")
        .update(
          `event:${endpoint.id}:${String(endpoint.revision)}:${normalization.rawBodySha256}`,
        )
        .digest("hex");
      const input: SupportEventReceiptInput = {
        endpoint,
        traceId,
        providerDeliveryId,
        replayFingerprintSha256,
        rawBodySha256: normalization.rawBodySha256,
        providerEventType: normalization.providerEventType,
        normalizedKind: normalization.kind,
        providerConversationId: normalization.providerConversationId,
        providerMessageId: normalization.providerMessageId,
        occurredAt: normalization.occurredAt,
        providerUpdatedAt: normalization.providerUpdatedAt,
        receivedAt: now().toISOString(),
        lifecycle: normalization.supported ? "recorded" : "ignored",
        contentState: normalization.normalized?.contentState ?? "content_free",
        reasonCode: normalization.reasonCode,
        normalized: normalization.normalized,
        normalizedContentSha256: normalization.normalizedContentSha256,
      };
      await persist(dependencies, log, response, input, startedAt);
    },
  );

  router.use(payloadTooLargeHandler);
  return router;
}

const rejectCompressedBody: RequestHandler = (request, response, next) => {
  const encoding = request.header("content-encoding")?.trim().toLowerCase();
  if (encoding && encoding !== "identity") {
    response.status(415).json({ error: "unsupported_content_encoding" });
    return;
  }
  next();
};

const payloadTooLargeHandler: ErrorRequestHandler = (
  error,
  _request,
  response,
  next,
) => {
  if (isPayloadTooLarge(error)) {
    response.status(413).json({ error: "payload_too_large" });
    return;
  }
  next(error);
};

function isPayloadTooLarge(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "type" in error &&
    error.type === "entity.too.large"
  );
}

async function persist(
  dependencies: ChatwootWebhookRouterDependencies,
  log: LanternLogger,
  response: express.Response,
  input: SupportEventReceiptInput,
  startedAt: number,
): Promise<void> {
  try {
    const result = await dependencies.store.recordReceipt(input);
    log.info(
      {
        eventType: "chatwoot.webhook.recorded",
        applicationId: input.endpoint.applicationId,
        connectionId: input.endpoint.connectionId,
        endpointId: input.endpoint.id,
        endpointRevision: input.endpoint.revision,
        inboxRef: createHash("sha256")
          .update(input.endpoint.externalEndpointId)
          .digest("hex")
          .slice(0, 12),
        providerEventType: input.providerEventType,
        fingerprintPrefix: input.replayFingerprintSha256.slice(0, 12),
        receiptId: result.receiptId,
        evidenceId: result.evidenceId,
        disposition: result.disposition,
        durationMs: Date.now() - startedAt,
      },
      "Chatwoot webhook persisted",
    );
    response.status(202).json({ status: result.disposition });
  } catch (error) {
    log.error(
      {
        err: error,
        eventType: "chatwoot.webhook.persistence_failed",
        applicationId: input.endpoint.applicationId,
        connectionId: input.endpoint.connectionId,
        endpointId: input.endpoint.id,
        providerEventType: input.providerEventType,
        fingerprintPrefix: input.replayFingerprintSha256.slice(0, 12),
        durationMs: Date.now() - startedAt,
        retry: true,
      },
      "Chatwoot webhook persistence failed",
    );
    response.status(503).json({ error: "temporarily_unavailable" });
  }
}

async function respondToQuarantine(
  dependencies: ChatwootWebhookRouterDependencies,
  log: LanternLogger,
  response: express.Response,
  endpoint: ResolvedSupportEndpoint,
  input: {
    traceId: string;
    rawBody: Buffer;
    providerDeliveryId: string | null;
    providerEventType: string;
    reasonCode: string;
    receivedAt: Date;
    startedAt: number;
  },
): Promise<void> {
  const rawBodySha256 = createHash("sha256")
    .update(input.rawBody)
    .digest("hex");
  const replayFingerprintSha256 = createHash("sha256")
    .update(
      `quarantine:${endpoint.id}:${String(endpoint.revision)}:${rawBodySha256}`,
    )
    .digest("hex");
  try {
    const result = await dependencies.store.recordReceipt({
      endpoint,
      traceId: input.traceId,
      providerDeliveryId: input.providerDeliveryId,
      replayFingerprintSha256,
      rawBodySha256,
      providerEventType: input.providerEventType,
      normalizedKind: "unsupported",
      providerConversationId: null,
      providerMessageId: null,
      occurredAt: null,
      providerUpdatedAt: null,
      receivedAt: input.receivedAt.toISOString(),
      lifecycle: "quarantined",
      contentState: "not_applicable",
      reasonCode: input.reasonCode,
      normalized: null,
      normalizedContentSha256: null,
    });
    log.warn(
      {
        eventType: "chatwoot.webhook.quarantined",
        applicationId: endpoint.applicationId,
        connectionId: endpoint.connectionId,
        endpointId: endpoint.id,
        providerEventType: input.providerEventType,
        reasonCode: input.reasonCode,
        receiptId: result.receiptId,
        disposition: result.disposition,
        durationMs: Date.now() - input.startedAt,
      },
      "Chatwoot webhook quarantined",
    );
    response.status(202).json({ status: result.disposition });
  } catch (error) {
    log.error(
      {
        err: error,
        eventType: "chatwoot.webhook.quarantine_failed",
        applicationId: endpoint.applicationId,
        connectionId: endpoint.connectionId,
        reasonCode: input.reasonCode,
        durationMs: Date.now() - input.startedAt,
        retry: true,
      },
      "Chatwoot webhook quarantine persistence failed",
    );
    response.status(503).json({ error: "temporarily_unavailable" });
  }
}

function rejectUnauthorized(
  log: LanternLogger,
  response: express.Response,
  reasonCode: string,
): void {
  log.warn(
    { eventType: "chatwoot.webhook.rejected", reasonCode },
    "Chatwoot webhook rejected",
  );
  response.status(401).json({ error: "unauthorized" });
}

function resolveEndpointSecret(
  dependencies: ChatwootWebhookRouterDependencies,
  endpoint: ResolvedSupportEndpoint,
  log: LanternLogger,
): string | undefined {
  try {
    const secret = dependencies.resolveSecret(endpoint.authenticationSecretRef);
    if (!secret) throw new Error("secret is empty");
    return secret;
  } catch (error) {
    log.error(
      {
        err: error,
        eventType: "chatwoot.webhook.secret_unavailable",
        applicationId: endpoint.applicationId,
        connectionId: endpoint.connectionId,
      },
      "Chatwoot webhook signing secret is unavailable",
    );
    return undefined;
  }
}

function normalizeDeliveryId(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  return value;
}
