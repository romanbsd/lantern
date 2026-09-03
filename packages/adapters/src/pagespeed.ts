import { normalizeError, type LanternLogger } from "@lantern/observability";
import { z } from "zod";

const endpoint = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed";

const ResponseSchema = z
  .object({
    analysisUTCTimestamp: z.string().optional(),
    lighthouseResult: z
      .object({
        fetchTime: z.string().optional(),
        categories: z
          .object({
            performance: z
              .object({ score: z.number().nullable().optional() })
              .optional(),
          })
          .optional(),
        audits: z
          .record(
            z.string(),
            z.object({ numericValue: z.number().optional() }).loose(),
          )
          .optional(),
      })
      .optional(),
    loadingExperience: z
      .object({
        metrics: z
          .record(
            z.string(),
            z.object({ percentile: z.number().optional() }).loose(),
          )
          .optional(),
      })
      .optional(),
  })
  .loose();

export type PageSpeedStrategy = "mobile" | "desktop";

export type PageSpeedEvidence = {
  provider: "google-pagespeed-insights";
  url: string;
  strategy: PageSpeedStrategy;
  analyzedAt: string;
  performanceScore: number | null;
  metrics: {
    largestContentfulPaintMs: number | null;
    cumulativeLayoutShift: number | null;
    interactionToNextPaintMs: number | null;
    firstContentfulPaintMs: number | null;
    timeToFirstByteMs: number | null;
  };
};

export class PageSpeedCollectorError extends Error {
  override readonly name = "PageSpeedCollectorError";

  constructor(
    message: string,
    readonly retryable: boolean,
    options?: ErrorOptions,
    readonly statusCode: number | null = null,
  ) {
    super(message, options);
  }
}

export class PageSpeedCollector {
  constructor(
    private readonly apiKey: string,
    private readonly timeoutMs = 30_000,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {
    if (apiKey.trim().length === 0)
      throw new Error("PageSpeed API key is required");
  }

  async collect(
    targetUrl: string,
    strategy: PageSpeedStrategy,
  ): Promise<PageSpeedEvidence> {
    const target = new URL(targetUrl);
    if (target.protocol !== "https:" && target.protocol !== "http:") {
      throw new PageSpeedCollectorError(
        "PageSpeed target must use HTTP or HTTPS",
        false,
      );
    }
    const requestUrl = new URL(endpoint);
    requestUrl.searchParams.set("url", target.href);
    requestUrl.searchParams.set("strategy", strategy);
    requestUrl.searchParams.set("category", "performance");
    requestUrl.searchParams.set("key", this.apiKey);
    const startedAt = Date.now();
    this.logger?.info(
      {
        eventType: "adapter.pagespeed.started",
        targetUrl: target.href,
        strategy,
      },
      "PageSpeed collection started",
    );
    try {
      const response = await this.fetchImplementation(requestUrl, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500;
        throw new PageSpeedCollectorError(
          `PageSpeed request failed with ${String(response.status)}: ${(await response.text()).slice(0, 1_000)}`,
          retryable,
          undefined,
          response.status,
        );
      }
      const result = normalizePageSpeedResponse(
        target.href,
        strategy,
        await response.json(),
      );
      this.logger?.info(
        {
          eventType: "adapter.pagespeed.completed",
          targetUrl: target.href,
          strategy,
          durationMs: Date.now() - startedAt,
          performanceScore: result.performanceScore,
        },
        "PageSpeed collection completed",
      );
      return result;
    } catch (error) {
      const normalized =
        error instanceof PageSpeedCollectorError
          ? error
          : new PageSpeedCollectorError("PageSpeed request failed", true, {
              cause: error,
            });
      this.logger?.error(
        {
          err: normalizeError(normalized),
          eventType: "adapter.pagespeed.failed",
          targetUrl: target.href,
          strategy,
          durationMs: Date.now() - startedAt,
          retryable: normalized.retryable,
        },
        "PageSpeed collection failed",
      );
      throw normalized;
    }
  }
}

export function normalizePageSpeedResponse(
  url: string,
  strategy: PageSpeedStrategy,
  raw: unknown,
): PageSpeedEvidence {
  const parsed = ResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new PageSpeedCollectorError(
      "PageSpeed returned an invalid response",
      false,
      {
        cause: parsed.error,
      },
    );
  }
  const response = parsed.data;
  const lighthouse = response.lighthouseResult;
  const analyzedAt = response.analysisUTCTimestamp ?? lighthouse?.fetchTime;
  if (!analyzedAt) {
    throw new PageSpeedCollectorError(
      "PageSpeed response is missing an analysis timestamp",
      false,
    );
  }
  const audit = (name: string) =>
    lighthouse?.audits?.[name]?.numericValue ?? null;
  return {
    provider: "google-pagespeed-insights",
    url,
    strategy,
    analyzedAt,
    performanceScore: lighthouse?.categories?.performance?.score ?? null,
    metrics: {
      largestContentfulPaintMs: audit("largest-contentful-paint"),
      cumulativeLayoutShift: audit("cumulative-layout-shift"),
      interactionToNextPaintMs:
        response.loadingExperience?.metrics?.INTERACTION_TO_NEXT_PAINT
          ?.percentile ?? audit("interaction-to-next-paint"),
      firstContentfulPaintMs: audit("first-contentful-paint"),
      timeToFirstByteMs: audit("server-response-time"),
    },
  };
}
