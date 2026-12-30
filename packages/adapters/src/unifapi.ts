import { normalizeError, type LanternLogger } from "@lantern/observability";
import { z } from "zod";

const UNIFAPI_ENDPOINT = "https://api.unifapi.com/seo/serp";
const UNIFAPI_VERSION = "2026-07-01";
const MAX_RESPONSE_BYTES = 256 * 1_024;

export const UnifapiSeoSerpRequestSchema = z
  .object({
    query: z.string().trim().min(1).max(700),
    target: z.string().trim().min(1).max(2_048).optional(),
    location: z
      .union([z.string().trim().min(2).max(120), z.int().positive()])
      .default("us"),
    language: z.string().trim().min(2).max(80).default("en"),
    device: z.enum(["desktop", "mobile"]).default("mobile"),
    page: z.int().min(1).max(20).default(1),
    limit: z.int().min(1).max(20).default(10),
  })
  .strict();

export type UnifapiSeoSerpRequest = z.infer<typeof UnifapiSeoSerpRequestSchema>;

const ProviderResultSchema = z
  .object({
    rank: z.int().optional(),
    type: z.string().min(1).max(100),
    title: z.string().max(1_000).optional(),
    url: z.string().max(4_096).optional(),
    domain: z.string().max(500).optional(),
    snippet: z.string().max(8_000).optional(),
    text: z.string().max(8_000).optional(),
    is_paid: z.boolean().optional(),
  })
  .loose();

const ProviderResponseSchema = z
  .object({
    request_id: z.string().min(1).max(500),
    data: z
      .object({
        query: z.string().min(1).max(700),
        location: z.string().max(500),
        language: z.string().max(80),
        device: z.enum(["desktop", "mobile"]),
        observed_at: z.string().optional(),
        search_url: z.string().max(4_096).optional(),
        total_results: z.int().nonnegative().optional(),
        serp_features: z.array(z.string().max(200)).max(100),
        questions: z
          .array(
            z
              .object({
                question: z.string().min(1).max(1_000),
                rank: z.int().optional(),
                source: z.literal("people_also_ask"),
              })
              .loose(),
          )
          .max(100),
        results: z.array(ProviderResultSchema).max(200),
      })
      .loose(),
    billing: z
      .object({
        credits_charged: z.int().nonnegative(),
        records_charged: z.int().nonnegative(),
        balance_remaining: z.int().nonnegative(),
        truncated_due_to_balance: z.boolean(),
      })
      .strict(),
  })
  .strict();

const ProviderErrorSchema = z
  .object({
    error: z
      .object({
        type: z.string().min(1).max(100),
        message: z.string().min(1).max(1_000),
        request_id: z.string().min(1).max(500).optional(),
        billing: z
          .object({ credits_charged: z.int().nonnegative() })
          .loose()
          .optional(),
      })
      .loose(),
  })
  .strict();

export const UnifapiSeoSerpResultSchema = z
  .object({
    provider: z.literal("unifapi"),
    operation: z.literal("seo.serp"),
    providerRequestId: z.string().min(1).max(500),
    query: z.string().min(1).max(700),
    location: z.string().max(500),
    language: z.string().max(80),
    device: z.enum(["desktop", "mobile"]),
    observedAt: z.iso.datetime(),
    totalResults: z.int().nonnegative().nullable(),
    serpFeatures: z.array(z.string().max(200)).max(100),
    questions: z
      .array(
        z.object({
          question: z.string().min(1).max(1_000),
          rank: z.int().nullable(),
        }),
      )
      .max(20),
    results: z
      .array(
        z.object({
          rank: z.int().nullable(),
          type: z.string().min(1).max(100),
          title: z.string().max(500).nullable(),
          url: z.string().max(4_096).nullable(),
          domain: z.string().max(500).nullable(),
          snippet: z.string().max(1_000).nullable(),
          paid: z.boolean(),
        }),
      )
      .max(20),
    creditsCharged: z.int().nonnegative(),
    recordsCharged: z.int().nonnegative(),
    truncatedDueToBalance: z.boolean(),
  })
  .strict();

export type UnifapiSeoSerpResult = z.infer<typeof UnifapiSeoSerpResultSchema>;

export class UnifapiError extends Error {
  override readonly name = "UnifapiError";

  constructor(
    message: string,
    readonly retryable: boolean,
    readonly definitive: boolean,
    readonly providerRequestId: string | null = null,
    readonly actualCostMicros = "0",
    readonly code = "unifapi_request_failed",
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export class UnifapiSeoSerpClient {
  constructor(
    private readonly apiKey: string,
    private readonly timeoutMs = 30_000,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {
    if (apiKey.trim().length === 0)
      throw new Error("UnifAPI API key is required");
  }

  async search(
    rawRequest: z.input<typeof UnifapiSeoSerpRequestSchema>,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<UnifapiSeoSerpResult> {
    const request = UnifapiSeoSerpRequestSchema.parse(rawRequest);
    const startedAt = Date.now();
    this.logger?.info(
      {
        eventType: "adapter.unifapi.serp.started",
        idempotencyKey,
        resultLimit: request.limit,
        page: request.page,
      },
      "UnifAPI SERP collection started",
    );
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combinedSignal = signal
      ? AbortSignal.any([signal, timeout])
      : timeout;
    try {
      const response = await this.fetchImplementation(UNIFAPI_ENDPOINT, {
        method: "POST",
        redirect: "error",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
          "unifapi-version": UNIFAPI_VERSION,
        },
        body: JSON.stringify(request),
        signal: combinedSignal,
      });
      const text = await readBoundedBody(response);
      const body = parseJson(text);
      if (!response.ok) throw providerError(response.status, body);
      const parsed = ProviderResponseSchema.safeParse(body);
      if (!parsed.success) {
        throw new UnifapiError(
          "UnifAPI returned an invalid SERP response",
          false,
          true,
          null,
          "0",
          "invalid_provider_response",
          { cause: parsed.error },
        );
      }
      const result = normalizeResult(parsed.data);
      this.logger?.info(
        {
          eventType: "adapter.unifapi.serp.completed",
          providerRequestId: result.providerRequestId,
          resultCount: result.results.length,
          creditsCharged: result.creditsCharged,
          durationMs: Date.now() - startedAt,
        },
        "UnifAPI SERP collection completed",
      );
      return result;
    } catch (error) {
      const normalized =
        error instanceof UnifapiError
          ? error
          : new UnifapiError(
              "UnifAPI transport outcome is uncertain",
              true,
              false,
              null,
              "0",
              "ambiguous_transport",
              { cause: error },
            );
      this.logger?.error(
        {
          err: normalizeError(normalized),
          eventType: "adapter.unifapi.serp.failed",
          retryable: normalized.retryable,
          definitive: normalized.definitive,
          providerRequestId: normalized.providerRequestId,
          durationMs: Date.now() - startedAt,
        },
        "UnifAPI SERP collection failed",
      );
      throw normalized;
    }
  }
}

export function estimateUnifapiSeoSerpCostMicros(): string {
  // The bounded operation disables optional source-cost features and reserves
  // for its maximum of 20 billable records. UnifAPI credits are USD 0.001.
  return "20000";
}

async function readBoundedBody(response: Response): Promise<string> {
  const text = await response.text();
  if (new TextEncoder().encode(text).length > MAX_RESPONSE_BYTES) {
    throw new UnifapiError(
      "UnifAPI response exceeded 256 KiB",
      false,
      true,
      response.headers.get("x-request-id"),
      "0",
      "response_too_large",
    );
  }
  return text;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new UnifapiError(
      "UnifAPI returned non-JSON content",
      false,
      true,
      null,
      "0",
      "invalid_provider_response",
      { cause: error },
    );
  }
}

function providerError(status: number, raw: unknown): UnifapiError {
  const parsed = ProviderErrorSchema.safeParse(raw);
  const requestId = parsed.success
    ? (parsed.data.error.request_id ?? null)
    : null;
  const credits = parsed.success
    ? (parsed.data.error.billing?.credits_charged ?? 0)
    : 0;
  const type = parsed.success
    ? parsed.data.error.type
    : `http_${String(status)}`;
  const message = parsed.success
    ? parsed.data.error.message
    : `UnifAPI request failed with ${String(status)}`;
  return new UnifapiError(
    message,
    status === 429 || status >= 500,
    true,
    requestId,
    String(credits * 1_000),
    type,
  );
}

function normalizeResult(
  response: z.infer<typeof ProviderResponseSchema>,
): UnifapiSeoSerpResult {
  const observedAt = response.data.observed_at
    ? new Date(response.data.observed_at)
    : new Date();
  if (Number.isNaN(observedAt.getTime())) {
    throw new UnifapiError(
      "UnifAPI returned an invalid observation timestamp",
      false,
      true,
      response.request_id,
      String(response.billing.credits_charged * 1_000),
      "invalid_provider_response",
    );
  }
  return UnifapiSeoSerpResultSchema.parse({
    provider: "unifapi",
    operation: "seo.serp",
    providerRequestId: response.request_id,
    query: response.data.query,
    location: response.data.location,
    language: response.data.language,
    device: response.data.device,
    observedAt: observedAt.toISOString(),
    totalResults: response.data.total_results ?? null,
    serpFeatures: response.data.serp_features,
    questions: response.data.questions.slice(0, 20).map((question) => ({
      question: question.question,
      rank: question.rank ?? null,
    })),
    results: response.data.results.slice(0, 20).map((result) => ({
      rank: result.rank ?? null,
      type: result.type,
      title: result.title?.slice(0, 500) ?? null,
      url: result.url ?? null,
      domain: result.domain ?? null,
      snippet: (result.snippet ?? result.text)?.slice(0, 1_000) ?? null,
      paid: result.is_paid ?? false,
    })),
    creditsCharged: response.billing.credits_charged,
    recordsCharged: response.billing.records_charged,
    truncatedDueToBalance: response.billing.truncated_due_to_balance,
  });
}
