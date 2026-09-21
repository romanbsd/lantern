import { z } from "zod";
import type { LanternLogger } from "@lantern/observability";

export const POSTHOG_MAX_RESPONSE_BYTES = 512 * 1_024;
export const posthogNormalizationRevision = "posthog-trends-v1";

const CredentialSchema = z
  .object({
    baseUrl: z.url().refine((value) => {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      );
    }),
    apiKey: z.string().trim().min(8).max(500),
  })
  .strict();

export type PosthogCredential = z.infer<typeof CredentialSchema>;

export function parsePosthogCredential(raw: string): PosthogCredential {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new PosthogCollectorError(
      "PostHog credential is not valid JSON",
      "configuration",
      false,
      { cause: error },
    );
  }
  const parsed = CredentialSchema.safeParse(value);
  if (!parsed.success) {
    throw new PosthogCollectorError(
      "PostHog credential is invalid",
      "configuration",
      false,
      { cause: parsed.error },
    );
  }
  return parsed.data;
}

export class PosthogCollectorError extends Error {
  override readonly name = "PosthogCollectorError";
  constructor(
    message: string,
    readonly kind:
      | "configuration"
      | "unauthorized"
      | "rate_limited"
      | "server_error"
      | "invalid_response"
      | "network"
      | "timeout",
    readonly retryable: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export type PosthogDailyPoint = { day: string; value: string };
export type PosthogTrendsRequest = {
  projectId: string;
  event: string;
  startDate: string;
  endDate: string;
};
export type PosthogTrendsReport = {
  points: readonly PosthogDailyPoint[];
  /** Only this aggregate projection is retained, never PostHog's full query response. */
  aggregateBody: string;
};

export const posthogRetentionNormalizationRevision = "posthog-retention-d1-v1";
export type PosthogRetentionRequest = PosthogTrendsRequest & {
  returningEvent: string;
};
export type PosthogRetentionPoint = {
  day: string;
  cohortSize: string;
  retained: string;
};
export type PosthogRetentionReport = {
  points: readonly PosthogRetentionPoint[];
  aggregateBody: string;
};

const RetentionResponseSchema = z.looseObject({
  results: z.array(
    z.looseObject({
      date: z.string(),
      values: z.array(z.looseObject({ count: z.number().int().nonnegative() })),
      breakdown_value: z.never().optional(),
    }),
  ),
  query_status: z.looseObject({ complete: z.boolean().optional() }).optional(),
});

const ResponseSchema = z.looseObject({
  results: z.array(
    z.looseObject({
      days: z.array(z.string()),
      data: z.array(z.number().int().nonnegative()),
    }),
  ),
  query_status: z.looseObject({ complete: z.boolean().optional() }).optional(),
});
const ProjectSchema = z.looseObject({
  id: z.number().int().positive(),
  timezone: z.string(),
});

export class PosthogTrendsCollector {
  constructor(
    private readonly credential: PosthogCredential,
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {}

  async collect(request: PosthogTrendsRequest): Promise<PosthogTrendsReport> {
    if (
      !/^[1-9][0-9]*$/.test(request.projectId) ||
      !validDay(request.startDate) ||
      !validDay(request.endDate) ||
      request.startDate > request.endDate
    ) {
      throw new PosthogCollectorError(
        "PostHog query identity or window is invalid",
        "configuration",
        false,
      );
    }
    if (!request.event.trim() || request.event.length > 120) {
      throw new PosthogCollectorError(
        "PostHog event name is invalid",
        "configuration",
        false,
      );
    }
    const base = this.credential.baseUrl.endsWith("/")
      ? this.credential.baseUrl
      : `${this.credential.baseUrl}/`;
    const url = new URL(`api/projects/${request.projectId}/query/`, base);
    const startedAt = Date.now();
    this.logger?.info(
      {
        eventType: "adapter.posthog.started",
        projectId: request.projectId,
        startDate: request.startDate,
        endDate: request.endDate,
      },
      "PostHog aggregate collection started",
    );
    // Trends buckets use the project's reporting timezone; UTC timestamps
    // must not be assigned to buckets from another timezone.
    await this.assertUtcProject(
      new URL(`api/projects/${request.projectId}/`, base),
      request.projectId,
    );
    let response: Response;
    try {
      response = await this.fetchImplementation(url, {
        method: "POST",
        redirect: "error",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${this.credential.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          query: {
            kind: "TrendsQuery",
            series: [
              { kind: "EventsNode", event: request.event, math: "total" },
            ],
            interval: "day",
            dateRange: {
              date_from: request.startDate,
              date_to: request.endDate,
              explicitDate: true,
            },
          },
          refresh: "force_blocking",
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const timeout =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      throw new PosthogCollectorError(
        timeout ? "PostHog query timed out" : "PostHog query failed",
        timeout ? "timeout" : "network",
        true,
        { cause: error },
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      const kind =
        response.status === 401 || response.status === 403
          ? "unauthorized"
          : response.status === 429
            ? "rate_limited"
            : response.status >= 500
              ? "server_error"
              : "configuration";
      throw new PosthogCollectorError(
        `PostHog query returned HTTP ${String(response.status)}`,
        kind,
        kind === "rate_limited" || kind === "server_error",
      );
    }
    const body = await readBoundedBody(response, POSTHOG_MAX_RESPONSE_BYTES);
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch (error) {
      throw new PosthogCollectorError(
        "PostHog query returned invalid JSON",
        "invalid_response",
        false,
        { cause: error },
      );
    }
    const result = ResponseSchema.safeParse(parsed);
    if (
      !result.success ||
      result.data.query_status?.complete === false ||
      result.data.results.length !== 1
    ) {
      throw new PosthogCollectorError(
        "PostHog query returned an incomplete or ambiguous aggregate",
        "invalid_response",
        false,
      );
    }
    const series = result.data.results[0];
    if (!series)
      throw new PosthogCollectorError(
        "PostHog query returned no aggregate series",
        "invalid_response",
        false,
      );
    if (series.days.length !== series.data.length || series.days.length > 90) {
      throw new PosthogCollectorError(
        "PostHog query returned invalid daily buckets",
        "invalid_response",
        false,
      );
    }
    const seen = new Set<string>();
    const points = series.days
      .map((day, index) => {
        if (
          !validDay(day) ||
          day < request.startDate ||
          day > request.endDate ||
          seen.has(day)
        ) {
          throw new PosthogCollectorError(
            "PostHog query returned a duplicate or out-of-window day",
            "invalid_response",
            false,
          );
        }
        seen.add(day);
        const count = series.data[index];
        if (count === undefined)
          throw new PosthogCollectorError(
            "PostHog query returned a missing daily count",
            "invalid_response",
            false,
          );
        return { day, value: String(count) };
      })
      .sort((a, b) => a.day.localeCompare(b.day));
    const aggregateBody = JSON.stringify({
      kind: "posthog_daily_event_aggregate",
      revision: posthogNormalizationRevision,
      projectId: request.projectId,
      event: request.event,
      startDate: request.startDate,
      endDate: request.endDate,
      points,
    });
    this.logger?.info(
      {
        eventType: "adapter.posthog.completed",
        projectId: request.projectId,
        bucketCount: points.length,
        durationMs: Date.now() - startedAt,
      },
      "PostHog aggregate collection completed",
    );
    return { points, aggregateBody };
  }

  async collectRetention(
    request: PosthogRetentionRequest,
  ): Promise<PosthogRetentionReport> {
    if (
      !/^[1-9][0-9]*$/.test(request.projectId) ||
      !validDay(request.startDate) ||
      !validDay(request.endDate) ||
      request.startDate >= request.endDate ||
      !request.event.trim() ||
      request.event.length > 120 ||
      !request.returningEvent.trim() ||
      request.returningEvent.length > 120
    ) {
      throw new PosthogCollectorError(
        "PostHog retention query identity or window is invalid",
        "configuration",
        false,
      );
    }
    const base = this.credential.baseUrl.endsWith("/")
      ? this.credential.baseUrl
      : `${this.credential.baseUrl}/`;
    await this.assertUtcProject(
      new URL(`api/projects/${request.projectId}/`, base),
      request.projectId,
    );
    let response: Response;
    try {
      response = await this.fetchImplementation(
        new URL(`api/projects/${request.projectId}/query/`, base),
        {
          method: "POST",
          redirect: "error",
          headers: {
            accept: "application/json",
            authorization: `Bearer ${this.credential.apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            query: {
              kind: "RetentionQuery",
              retentionFilter: {
                period: "Day",
                totalIntervals: 2,
                targetEntity: {
                  id: request.event,
                  name: request.event,
                  type: "events",
                },
                returningEntity: {
                  id: request.returningEvent,
                  name: request.returningEvent,
                  type: "events",
                },
                retentionType: "retention_first_time",
                retentionReference: "total",
                cumulative: false,
              },
              dateRange: {
                date_from: request.startDate,
                date_to: request.endDate,
                explicitDate: true,
              },
              filterTestAccounts: true,
            },
            refresh: "force_blocking",
          }),
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
    } catch (error) {
      const timeout =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      throw new PosthogCollectorError(
        timeout
          ? "PostHog retention query timed out"
          : "PostHog retention query failed",
        timeout ? "timeout" : "network",
        true,
        { cause: error },
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      const kind =
        response.status === 401 || response.status === 403
          ? "unauthorized"
          : response.status === 429
            ? "rate_limited"
            : response.status >= 500
              ? "server_error"
              : "configuration";
      throw new PosthogCollectorError(
        `PostHog retention query returned HTTP ${String(response.status)}`,
        kind,
        kind === "rate_limited" || kind === "server_error",
      );
    }
    const body = await readBoundedBody(response, POSTHOG_MAX_RESPONSE_BYTES);
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch (error) {
      throw new PosthogCollectorError(
        "PostHog retention query returned invalid JSON",
        "invalid_response",
        false,
        { cause: error },
      );
    }
    const result = RetentionResponseSchema.safeParse(parsed);
    if (
      !result.success ||
      result.data.query_status?.complete === false ||
      result.data.results.length > 90
    ) {
      throw new PosthogCollectorError(
        "PostHog retention query returned incomplete or ambiguous results",
        "invalid_response",
        false,
      );
    }
    const seen = new Set<string>();
    const points: PosthogRetentionPoint[] = [];
    for (const cohort of result.data.results) {
      const day = cohort.date.slice(0, 10);
      const [initial, returned] = cohort.values;
      if (
        !validDay(day) ||
        !/^\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.\d+)?(?:Z|\+00:00))?$/.test(
          cohort.date,
        ) ||
        day < request.startDate ||
        day > request.endDate ||
        seen.has(day) ||
        cohort.values.length !== 2 ||
        !initial ||
        !returned ||
        returned.count > initial.count
      ) {
        throw new PosthogCollectorError(
          "PostHog retention query returned an invalid cohort",
          "invalid_response",
          false,
        );
      }
      seen.add(day);
      // The final cohort has no complete D1 return window yet.
      // An empty cohort has no retention denominator, not a measured zero.
      if (day === request.endDate || initial.count === 0) continue;
      points.push({
        day,
        cohortSize: String(initial.count),
        retained: String(returned.count),
      });
    }
    points.sort((a, b) => a.day.localeCompare(b.day));
    const aggregateBody = JSON.stringify({
      kind: "posthog_d1_retention_aggregate",
      revision: posthogRetentionNormalizationRevision,
      projectId: request.projectId,
      event: request.event,
      returningEvent: request.returningEvent,
      startDate: request.startDate,
      endDate: request.endDate,
      points,
    });
    this.logger?.info(
      {
        eventType: "adapter.posthog.retention.completed",
        projectId: request.projectId,
        cohortCount: points.length,
      },
      "PostHog D1 retention collection completed",
    );
    return { points, aggregateBody };
  }

  private async assertUtcProject(url: URL, projectId: string): Promise<void> {
    let response: Response;
    try {
      response = await this.fetchImplementation(url, {
        method: "GET",
        redirect: "error",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${this.credential.apiKey}`,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const timeout =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      throw new PosthogCollectorError(
        timeout
          ? "PostHog project read timed out"
          : "PostHog project read failed",
        timeout ? "timeout" : "network",
        true,
        { cause: error },
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      const kind =
        response.status === 401 || response.status === 403
          ? "unauthorized"
          : response.status === 429
            ? "rate_limited"
            : response.status >= 500
              ? "server_error"
              : "configuration";
      throw new PosthogCollectorError(
        `PostHog project read returned HTTP ${String(response.status)}`,
        kind,
        kind === "rate_limited" || kind === "server_error",
      );
    }
    const body = await readBoundedBody(response, 16 * 1_024);
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch (error) {
      throw new PosthogCollectorError(
        "PostHog project read returned invalid JSON",
        "invalid_response",
        false,
        { cause: error },
      );
    }
    const project = ProjectSchema.safeParse(parsed);
    if (
      !project.success ||
      String(project.data.id) !== projectId ||
      !["UTC", "Etc/UTC"].includes(project.data.timezone)
    ) {
      throw new PosthogCollectorError(
        "PostHog project identity or timezone does not match UTC measurement windows",
        "configuration",
        false,
      );
    }
  }
}

function validDay(day: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    !Number.isNaN(Date.parse(`${day}T00:00:00.000Z`)) &&
    new Date(`${day}T00:00:00.000Z`).toISOString().slice(0, 10) === day
  );
}

async function readBoundedBody(
  response: Response,
  limit: number,
): Promise<string> {
  const declared = response.headers.get("content-length");
  if (declared && Number(declared) > limit) {
    await response.body?.cancel();
    throw new PosthogCollectorError(
      "PostHog response exceeded the size limit",
      "invalid_response",
      false,
    );
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit)
        throw new PosthogCollectorError(
          "PostHog response exceeded the size limit",
          "invalid_response",
          false,
        );
      chunks.push(part.value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof PosthogCollectorError) throw error;
    throw new PosthogCollectorError(
      "PostHog response could not be read",
      "network",
      true,
      { cause: error },
    );
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString(
    "utf8",
  );
}
