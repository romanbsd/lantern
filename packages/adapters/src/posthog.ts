import { z } from "zod";
import {
  posthogMaxLookbackDays,
  posthogRetentionIntervalDays,
  posthogMaxRetentionIntervalDays,
  posthogRetentionDescriptor,
  posthogFunnelRevision,
} from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";

export const POSTHOG_MAX_RESPONSE_BYTES = 512 * 1_024;
// One daily trend bucket or retention cohort per requested lookback day.
export const POSTHOG_MAX_QUERY_BUCKETS = posthogMaxLookbackDays;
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

export type PosthogRetentionRequest = PosthogTrendsRequest & {
  returningEvent: string;
  retentionDays?: number;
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

export type PosthogFunnelRequest = {
  projectId: string;
  events: readonly string[];
  startDate: string;
  endDate: string;
};
export type PosthogFunnelReport = {
  steps: readonly { event: string; count: string }[];
  /** Person identifiers and all provider metadata are deliberately discarded. */
  aggregateBody: string;
};

const FunnelResponseSchema = z.looseObject({
  results: z.array(
    z.looseObject({
      action_id: z.string(),
      order: z.number().int().nonnegative(),
      count: z.number().int().nonnegative(),
      type: z.literal("events"),
      breakdown: z.never().optional(),
      breakdown_value: z.never().optional(),
      compare_label: z.never().optional(),
    }),
  ),
  query_status: z.looseObject({ complete: z.boolean().optional() }).optional(),
});

export type PosthogEventCoverage = {
  status: "complete" | "incomplete";
  observedEvents: string[];
  unseenEvents: string[];
  pagesRead: number;
};

const EventDefinitionsPageSchema = z
  .object({
    next: z.string().nullable(),
    results: z.array(z.object({ name: z.string() }).loose()),
  })
  .loose();
const MAX_EVENT_DEFINITION_PAGES = 20;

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

  /** Catalog presence is evidence of an event name, not proof that it fired in the query window. */
  async auditEventDefinitions(
    projectId: string,
    declaredEvents: readonly string[],
  ): Promise<PosthogEventCoverage> {
    if (
      !/^[1-9][0-9]*$/.test(projectId) ||
      declaredEvents.length > 100 ||
      declaredEvents.some((event) => !event || event.length > 120)
    ) {
      throw new PosthogCollectorError(
        "PostHog event audit input is invalid",
        "configuration",
        false,
      );
    }
    const base = this.credential.baseUrl.endsWith("/")
      ? this.credential.baseUrl
      : `${this.credential.baseUrl}/`;
    const origin = new URL(base).origin;
    const prefix = `/api/projects/${projectId}/event_definitions/`;
    const catalogUrl = new URL(prefix.slice(1), base);
    let next: string | null = catalogUrl.toString();
    const declared = new Set(declaredEvents);
    const observed = new Set<string>();
    const visited = new Set<string>();
    let pagesRead = 0;
    while (next && pagesRead < MAX_EVENT_DEFINITION_PAGES) {
      const url = new URL(next, base);
      if (
        url.origin !== origin ||
        url.pathname !== catalogUrl.pathname ||
        visited.has(url.toString())
      ) {
        throw new PosthogCollectorError(
          "PostHog event audit pagination is invalid",
          "invalid_response",
          false,
        );
      }
      visited.add(url.toString());
      const response = await this.fetchResponse(url, "event definitions read", {
        method: "GET",
      });
      const body = await parseJsonBody(
        response,
        POSTHOG_MAX_RESPONSE_BYTES,
        "event definitions read",
      );
      const page = EventDefinitionsPageSchema.safeParse(body);
      if (!page.success) {
        throw new PosthogCollectorError(
          "PostHog event definitions response is invalid",
          "invalid_response",
          false,
          { cause: page.error },
        );
      }
      for (const item of page.data.results)
        if (declared.has(item.name)) observed.add(item.name);
      next = page.data.next;
      pagesRead += 1;
    }
    return {
      status: next ? "incomplete" : "complete",
      observedEvents: declaredEvents.filter((event) => observed.has(event)),
      unseenEvents: next
        ? []
        : declaredEvents.filter((event) => !observed.has(event)),
      pagesRead,
    };
  }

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
    const response = await this.fetchResponse(url, "query", {
      method: "POST",
      body: JSON.stringify({
        query: {
          kind: "TrendsQuery",
          series: [{ kind: "EventsNode", event: request.event, math: "total" }],
          interval: "day",
          dateRange: {
            date_from: request.startDate,
            date_to: request.endDate,
            explicitDate: true,
          },
        },
        refresh: "force_blocking",
      }),
    });
    const parsed = await parseJsonBody(
      response,
      POSTHOG_MAX_RESPONSE_BYTES,
      "query",
    );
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
    if (
      series.days.length !== series.data.length ||
      series.days.length > POSTHOG_MAX_QUERY_BUCKETS
    ) {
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
    const retentionDays = request.retentionDays ?? posthogRetentionIntervalDays;
    const descriptor = posthogRetentionDescriptor(retentionDays);
    if (
      !Number.isInteger(retentionDays) ||
      retentionDays < 1 ||
      retentionDays > posthogMaxRetentionIntervalDays
    )
      throw new PosthogCollectorError(
        "PostHog retention interval is invalid",
        "configuration",
        false,
      );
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
    const startedAt = Date.now();
    this.logger?.info(
      {
        eventType: "adapter.posthog.retention.started",
        projectId: request.projectId,
        retentionDays,
        startDate: request.startDate,
        endDate: request.endDate,
      },
      "PostHog retention collection started",
    );
    await this.assertUtcProject(
      new URL(`api/projects/${request.projectId}/`, base),
      request.projectId,
    );
    const response = await this.fetchResponse(
      new URL(`api/projects/${request.projectId}/query/`, base),
      "retention query",
      {
        method: "POST",
        body: JSON.stringify({
          query: {
            kind: "RetentionQuery",
            retentionFilter: {
              period: "Day",
              totalIntervals: descriptor.totalIntervals,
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
      },
    );
    const parsed = await parseJsonBody(
      response,
      POSTHOG_MAX_RESPONSE_BYTES,
      "retention query",
    );
    const result = RetentionResponseSchema.safeParse(parsed);
    if (
      !result.success ||
      result.data.query_status?.complete === false ||
      result.data.results.length > POSTHOG_MAX_QUERY_BUCKETS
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
      const initial = cohort.values[0];
      const returned = cohort.values[retentionDays];
      if (
        !validDay(day) ||
        !/^\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.\d+)?(?:Z|\+00:00))?$/.test(
          cohort.date,
        ) ||
        day < request.startDate ||
        day > request.endDate ||
        seen.has(day) ||
        cohort.values.length !== descriptor.totalIntervals ||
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
      // Exclude cohorts whose return interval has not closed.
      // An empty cohort has no retention denominator, not a measured zero.
      if (
        Date.parse(`${day}T00:00:00.000Z`) >
          Date.parse(`${request.endDate}T00:00:00.000Z`) -
            retentionDays * 86_400_000 ||
        initial.count === 0
      )
        continue;
      points.push({
        day,
        cohortSize: String(initial.count),
        retained: String(returned.count),
      });
    }
    points.sort((a, b) => a.day.localeCompare(b.day));
    const aggregateBody = JSON.stringify({
      kind: `posthog_${descriptor.interval}_retention_aggregate`,
      revision: descriptor.revision,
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
        durationMs: Date.now() - startedAt,
      },
      "PostHog D1 retention collection completed",
    );
    return { points, aggregateBody };
  }

  async collectFunnel(
    request: PosthogFunnelRequest,
  ): Promise<PosthogFunnelReport> {
    if (
      !/^[1-9][0-9]*$/.test(request.projectId) ||
      !validDay(request.startDate) ||
      !validDay(request.endDate) ||
      request.startDate > request.endDate ||
      request.events.length < 2 ||
      request.events.length > 5 ||
      new Set(request.events).size !== request.events.length ||
      request.events.some((event) => !event.trim() || event.length > 120)
    ) {
      throw new PosthogCollectorError(
        "PostHog funnel request is invalid",
        "configuration",
        false,
      );
    }
    const base = this.credential.baseUrl.endsWith("/")
      ? this.credential.baseUrl
      : `${this.credential.baseUrl}/`;
    const startedAt = Date.now();
    this.logger?.info(
      {
        eventType: "adapter.posthog.funnel.started",
        projectId: request.projectId,
        startDate: request.startDate,
        endDate: request.endDate,
        stepCount: request.events.length,
      },
      "PostHog ordered funnel collection started",
    );
    await this.assertUtcProject(
      new URL(`api/projects/${request.projectId}/`, base),
      request.projectId,
    );
    const response = await this.fetchResponse(
      new URL(`api/projects/${request.projectId}/query/`, base),
      "funnel query",
      {
        method: "POST",
        body: JSON.stringify({
          query: {
            kind: "FunnelsQuery",
            series: request.events.map((event) => ({
              kind: "EventsNode",
              event,
            })),
            dateRange: {
              date_from: request.startDate,
              date_to: request.endDate,
              explicitDate: true,
            },
            funnelsFilter: {
              funnelVizType: "steps",
              funnelOrderType: "ordered",
              funnelWindowInterval: 1,
              funnelWindowIntervalUnit: "day",
            },
          },
          refresh: "force_blocking",
        }),
      },
    );
    const raw = await parseJsonBody(
      response,
      POSTHOG_MAX_RESPONSE_BYTES,
      "funnel query",
    );
    const parsed = FunnelResponseSchema.safeParse(raw);
    if (!parsed.success || parsed.data.query_status?.complete === false) {
      throw new PosthogCollectorError(
        "PostHog funnel returned an incomplete or ambiguous aggregate",
        "invalid_response",
        false,
      );
    }
    const results = parsed.data.results;
    if (results.length !== 0 && results.length !== request.events.length) {
      throw new PosthogCollectorError(
        "PostHog funnel step count does not match request",
        "invalid_response",
        false,
      );
    }
    const steps = results.map((result, index) => {
      const event = request.events[index];
      if (result.order !== index || result.action_id !== event) {
        throw new PosthogCollectorError(
          "PostHog funnel step identity does not match request",
          "invalid_response",
          false,
        );
      }
      const previous = results[index - 1];
      if (previous && result.count > previous.count) {
        throw new PosthogCollectorError(
          "PostHog funnel step counts are not monotonic",
          "invalid_response",
          false,
        );
      }
      return { event, count: String(result.count) };
    });
    const aggregateBody = JSON.stringify({
      kind: "posthog_ordered_funnel_aggregate",
      revision: posthogFunnelRevision,
      projectId: request.projectId,
      events: request.events,
      startDate: request.startDate,
      endDate: request.endDate,
      steps,
    });
    this.logger?.info(
      {
        eventType: "adapter.posthog.funnel.completed",
        projectId: request.projectId,
        stepCount: steps.length,
        durationMs: Date.now() - startedAt,
      },
      "PostHog ordered funnel collection completed",
    );
    return { steps, aggregateBody };
  }

  private async fetchResponse(
    url: URL,
    operation: string,
    options: RequestInit,
  ): Promise<Response> {
    const headers = new Headers(options.headers);
    headers.set("accept", "application/json");
    headers.set("authorization", `Bearer ${this.credential.apiKey}`);
    if (options.body) headers.set("content-type", "application/json");
    let response: Response;
    try {
      response = await this.fetchImplementation(url, {
        ...options,
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const timeout =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      throw new PosthogCollectorError(
        timeout
          ? `PostHog ${operation} timed out`
          : `PostHog ${operation} failed`,
        timeout ? "timeout" : "network",
        true,
        { cause: error },
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      const { kind, retryable } = classifyHttpFailure(response.status);
      throw new PosthogCollectorError(
        `PostHog ${operation} returned HTTP ${String(response.status)}`,
        kind,
        retryable,
      );
    }
    return response;
  }

  private async assertUtcProject(url: URL, projectId: string): Promise<void> {
    const response = await this.fetchResponse(url, "project read", {
      method: "GET",
    });
    const parsed = await parseJsonBody(response, 16 * 1_024, "project read");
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

function classifyHttpFailure(status: number): {
  kind: PosthogCollectorError["kind"];
  retryable: boolean;
} {
  if (status === 401 || status === 403)
    return { kind: "unauthorized", retryable: false };
  if (status === 429) return { kind: "rate_limited", retryable: true };
  if (status >= 500) return { kind: "server_error", retryable: true };
  return { kind: "configuration", retryable: false };
}

async function parseJsonBody(
  response: Response,
  limit: number,
  operation: string,
): Promise<unknown> {
  const body = await readBoundedBody(response, limit);
  try {
    return JSON.parse(body) as unknown;
  } catch (error) {
    throw new PosthogCollectorError(
      `PostHog ${operation} returned invalid JSON`,
      "invalid_response",
      false,
      { cause: error },
    );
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
