import {
  AppTweakKeywordMetricsResultSchema,
  estimateAppTweakKeywordMetricsCredits,
  type AppTweakKeywordMetric,
  type AppTweakKeywordMetricsCollectionInput,
  type AppTweakKeywordMetricsResult,
} from "@lantern/contracts";
import { type LanternLogger, normalizeError } from "@lantern/observability";
import { z } from "zod";

const API_ORIGIN = "https://public-api.apptweak.com";
const KEYWORD_METRICS_PATH = "/api/public/store/keywords/metrics/current.json";
const CREDIT_BALANCE_PATH = "/api/public/apptweak/usage/credits";
const MAX_RESPONSE_BYTES = 256 * 1_024;

const ProviderMetricSchema = z.looseObject({
  value: z.number().nullable(),
  date: z.iso.date().nullable().optional(),
});

const ProviderCreditCostSchema = z.number().int().nonnegative();
const ProviderMetadataSchema = z.looseObject({
  request: z.looseObject({
    cost: ProviderCreditCostSchema,
    max_credit_cost: z.number().int().nonnegative(),
    status: z.number().int(),
  }),
});

const KeywordMetricsResponseSchema = z.looseObject({
  result: z.record(z.string(), z.record(z.string(), z.unknown())),
  metadata: ProviderMetadataSchema,
});

const HealthResponseSchema = z.looseObject({
  result: z.unknown(),
  metadata: ProviderMetadataSchema,
});

export class AppTweakError extends Error {
  override readonly name = "AppTweakError";

  constructor(
    message: string,
    readonly kind:
      | "authentication"
      | "authorization"
      | "credits"
      | "rate_limit"
      | "configuration"
      | "provider"
      | "transport"
      | "invalid_response",
    readonly retryable: boolean,
    readonly definitive: boolean,
    readonly creditsCharged: number | null = null,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export class AppTweakKeywordMetricsClient {
  private readonly apiKey: string;

  constructor(
    apiKey: string,
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {
    this.apiKey = apiKey.trim();
    if (!this.apiKey) {
      throw new AppTweakError(
        "AppTweak API key is empty",
        "configuration",
        false,
        true,
        0,
      );
    }
  }

  async verify(): Promise<void> {
    const response = await this.request(CREDIT_BALANCE_PATH);
    const parsed = HealthResponseSchema.safeParse(response.body);
    if (!parsed.success) {
      throw new AppTweakError(
        "AppTweak returned an invalid credit-balance response",
        "invalid_response",
        false,
        true,
        response.creditsCharged,
        { cause: parsed.error },
      );
    }
  }

  async collect(
    input: AppTweakKeywordMetricsCollectionInput,
  ): Promise<AppTweakKeywordMetricsResult> {
    const maximumEstimatedCredits =
      estimateAppTweakKeywordMetricsCredits(input);
    if (maximumEstimatedCredits > input.maxCreditCost) {
      throw new AppTweakError(
        `AppTweak request maximum ${String(maximumEstimatedCredits)} credits exceeds configured ceiling ${String(input.maxCreditCost)}`,
        "credits",
        false,
        true,
        0,
      );
    }

    const metrics =
      input.device === "android"
        ? ["volume", "difficulty", "results"]
        : ["volume", "search_popularity", "difficulty", "results"];
    const parameters = new URLSearchParams({
      keywords: input.keywords.join(","),
      metrics: metrics.join(","),
      country: input.country,
      language: input.language,
      device: input.device,
    });
    const startedAt = Date.now();

    this.logger?.info(
      {
        eventType: "adapter.apptweak.keyword_metrics.started",
        keywordCount: input.keywords.length,
        metricCount: metrics.length,
        device: input.device,
        country: input.country,
        maximumEstimatedCredits,
      },
      "AppTweak keyword metrics collection started",
    );

    let observedCredits: number | null = null;
    try {
      const response = await this.request(
        `${KEYWORD_METRICS_PATH}?${parameters.toString()}`,
      );
      observedCredits = response.creditsCharged;
      const parsed = KeywordMetricsResponseSchema.safeParse(response.body);
      if (!parsed.success) {
        throw new AppTweakError(
          "AppTweak returned an invalid keyword-metrics response",
          "invalid_response",
          false,
          true,
          response.creditsCharged,
          { cause: parsed.error },
        );
      }

      const creditsCharged = parsed.data.metadata.request.cost;
      const maximumCredits = parsed.data.metadata.request.max_credit_cost;
      if (
        creditsCharged > input.maxCreditCost ||
        maximumCredits > input.maxCreditCost
      ) {
        throw new AppTweakError(
          "AppTweak reported a credit cost above the configured ceiling",
          "credits",
          false,
          true,
          creditsCharged,
        );
      }

      const result = AppTweakKeywordMetricsResultSchema.parse({
        provider: "apptweak",
        observedAt: new Date().toISOString(),
        country: input.country,
        language: input.language,
        device: input.device,
        metrics: input.keywords.map((keyword) =>
          normalizeKeyword(keyword, parsed.data.result[keyword]),
        ),
        creditsCharged,
        maximumCredits,
      });

      this.logger?.info(
        {
          eventType: "adapter.apptweak.keyword_metrics.completed",
          keywordCount: result.metrics.length,
          creditsCharged,
          maximumCredits,
          durationMs: Date.now() - startedAt,
        },
        "AppTweak keyword metrics collection completed",
      );
      return result;
    } catch (error) {
      const normalized =
        error instanceof AppTweakError
          ? error
          : new AppTweakError(
              "AppTweak transport outcome is uncertain",
              "transport",
              true,
              false,
              observedCredits,
              { cause: error },
            );
      this.logger?.error(
        {
          eventType: "adapter.apptweak.keyword_metrics.failed",
          error: normalizeError(normalized),
          retryable: normalized.retryable,
          definitive: normalized.definitive,
          creditsCharged: normalized.creditsCharged,
          durationMs: Date.now() - startedAt,
        },
        "AppTweak keyword metrics collection failed",
      );
      throw normalized;
    }
  }

  private async request(path: string): Promise<{
    body: unknown;
    creditsCharged: number | null;
  }> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImplementation(new URL(path, API_ORIGIN), {
        method: "GET",
        redirect: "error",
        headers: {
          accept: "application/json",
          "x-apptweak-key": this.apiKey,
        },
        signal,
      });
    } catch (error) {
      throw new AppTweakError(
        "AppTweak transport outcome is uncertain",
        "transport",
        true,
        false,
        null,
        { cause: error },
      );
    }

    const body = await readBoundedJson(response, !response.ok);
    const creditsCharged = providerCredits(body);
    if (!response.ok) {
      throw statusError(response.status, creditsCharged);
    }
    return { body, creditsCharged };
  }
}

function normalizeKeyword(
  keyword: string,
  raw: Record<string, unknown> | undefined,
): AppTweakKeywordMetric {
  return {
    keyword,
    volume: metricPoint(raw?.volume),
    searchPopularity: metricPoint(raw?.search_popularity),
    difficulty: metricPoint(raw?.difficulty),
    results: metricPoint(raw?.results),
  };
}

function metricPoint(raw: unknown): AppTweakKeywordMetric["volume"] {
  const parsed = ProviderMetricSchema.safeParse(raw);
  if (!parsed.success) return null;
  return {
    value: parsed.data.value,
    date: parsed.data.date ?? null,
  };
}

async function readBoundedJson(
  response: Response,
  allowInvalidJson = false,
): Promise<unknown> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new AppTweakError(
      "AppTweak response exceeds 256 KiB",
      "invalid_response",
      false,
      true,
    );
  }

  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.value === undefined) break;
    bytes += chunk.value.byteLength;
    if (bytes > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new AppTweakError(
        "AppTweak response exceeds 256 KiB",
        "invalid_response",
        false,
        true,
      );
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
  text += decoder.decode();
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (allowInvalidJson) return null;
    throw new AppTweakError(
      "AppTweak returned non-JSON content",
      "invalid_response",
      false,
      true,
      null,
      { cause: error },
    );
  }
}

function providerCredits(body: unknown): number | null {
  const parsed = z
    .looseObject({
      metadata: z.looseObject({
        request: z.looseObject({ cost: ProviderCreditCostSchema }),
      }),
    })
    .safeParse(body);
  return parsed.success ? parsed.data.metadata.request.cost : null;
}

function statusError(
  status: number,
  creditsCharged: number | null,
): AppTweakError {
  if (status === 401) {
    return new AppTweakError(
      "AppTweak rejected the API credential",
      "authentication",
      false,
      true,
      creditsCharged,
    );
  }
  if (status === 403) {
    return new AppTweakError(
      "AppTweak denied the request or has insufficient credits",
      creditsCharged === 0 ? "credits" : "authorization",
      false,
      true,
      creditsCharged,
    );
  }
  if (status === 429) {
    return new AppTweakError(
      "AppTweak rate limit exceeded",
      "rate_limit",
      true,
      true,
      creditsCharged,
    );
  }
  if (status >= 500) {
    return new AppTweakError(
      "AppTweak service is unavailable",
      "provider",
      true,
      true,
      creditsCharged,
    );
  }
  return new AppTweakError(
    `AppTweak request failed with status ${String(status)}`,
    "configuration",
    false,
    true,
    creditsCharged,
  );
}
