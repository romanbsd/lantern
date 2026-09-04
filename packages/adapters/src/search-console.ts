import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import {
  SearchConsoleReportDefinitionSchema,
  searchConsoleReadOnlyScope,
  type SearchConsoleAggregationType,
  type SearchConsoleDimension,
  type SearchConsoleMetric,
  type SearchConsoleSearchType,
} from "@lantern/contracts";
import { z } from "zod";
import {
  createGoogleServiceAccountTokenProvider,
  type GoogleAccessTokenProvider,
} from "./google-auth.js";

export {
  SearchConsoleAggregationTypeSchema,
  SearchConsoleCollectionInputSchema,
  SearchConsoleDimensionSchema,
  SearchConsoleMetricSchema,
  SearchConsoleSearchTypeSchema,
  searchConsoleProvider,
  searchConsoleReadOnlyScope,
} from "@lantern/contracts";

export const searchConsoleNormalizationRevision = "search-console-v1";
export const MAX_SEARCH_CONSOLE_RESPONSE_BYTES = 512 * 1_024;

const endpoint = "https://www.googleapis.com/webmasters/v3/sites/";
const DateSchema = z.iso.date();

export type SearchConsoleAccessTokenProvider = GoogleAccessTokenProvider;

export type SearchConsoleReportRequest = {
  siteUrl: string;
  startDate: string;
  endDate: string;
  metrics: readonly SearchConsoleMetric[];
  dimensions: readonly SearchConsoleDimension[];
  searchType: SearchConsoleSearchType;
  aggregationType: SearchConsoleAggregationType;
  rowLimit: number;
};

export type SearchConsoleNormalizedPoint = {
  date: string;
  metric: string;
  unit: "count" | "ratio" | "average_position";
  dimensions: Readonly<Record<string, string>>;
  value: string;
};

export type SearchConsoleReport = {
  siteUrl: string;
  request: SearchConsoleReportRequest;
  rawBody: string;
  rowCount: number;
  rowLimitReached: boolean;
  responseAggregationType: string | null;
  points: readonly SearchConsoleNormalizedPoint[];
};

export class SearchConsoleCollectorError extends Error {
  override readonly name = "SearchConsoleCollectorError";
  constructor(
    message: string,
    readonly kind:
      | "authentication"
      | "authorization_scope"
      | "rate_limit"
      | "configuration"
      | "property_mismatch"
      | "cardinality"
      | "outage",
    readonly retryable: boolean,
    readonly retryAt: Date | null = null,
    readonly statusCode?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export function createSearchConsoleServiceAccountTokenProvider(
  secretJson: string,
): SearchConsoleAccessTokenProvider {
  return createGoogleServiceAccountTokenProvider(
    secretJson,
    [searchConsoleReadOnlyScope],
    (phase, cause) =>
      new SearchConsoleCollectorError(
        phase === "configuration"
          ? "Search Console service-account credentials are invalid"
          : "Google authentication failed",
        phase,
        false,
        null,
        undefined,
        { cause },
      ),
  );
}

const SiteResponseSchema = z
  .object({
    siteUrl: z.string(),
    permissionLevel: z.enum([
      "siteFullUser",
      "siteOwner",
      "siteRestrictedUser",
      "siteUnverifiedUser",
    ]),
  })
  .loose();

const SearchAnalyticsResponseSchema = z
  .object({
    rows: z
      .array(
        z
          .object({
            keys: z.array(z.string()),
            clicks: z.number().min(0),
            impressions: z.number().min(0),
            ctr: z.number().min(0).max(1),
            position: z.number().min(0),
          })
          .loose(),
      )
      .optional(),
    responseAggregationType: z.string().optional(),
  })
  .loose();

export class SearchConsoleApiCollector {
  constructor(
    private readonly tokenProvider: SearchConsoleAccessTokenProvider,
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {}

  async verifySite(siteUrl: string): Promise<void> {
    const token = await this.accessToken();
    await this.verifySiteWithToken(siteUrl, token);
  }

  async collect(
    rawRequest: SearchConsoleReportRequest,
  ): Promise<SearchConsoleReport> {
    const request = validateRequest(rawRequest);
    const startedAt = Date.now();
    this.logger?.info(
      {
        eventType: "adapter.search_console.started",
        siteUrl: request.siteUrl,
        startDate: request.startDate,
        endDate: request.endDate,
        rowLimit: request.rowLimit,
      },
      "Search Console collection started",
    );
    try {
      const token = await this.accessToken();
      await this.verifySiteWithToken(request.siteUrl, token);
      const response = await this.fetchImplementation(
        `${siteResourceUrl(request.siteUrl)}/searchAnalytics/query`,
        {
          method: "POST",
          headers: requestHeaders(token),
          body: JSON.stringify(buildRequestBody(request)),
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
      const rawBody = await readBoundedBody(response);
      if (!response.ok) throw statusError(response);
      const report = normalizeSearchConsoleReport(request, rawBody);
      this.logger?.info(
        {
          eventType: "adapter.search_console.completed",
          siteUrl: request.siteUrl,
          durationMs: Date.now() - startedAt,
          rowCount: report.rowCount,
          pointCount: report.points.length,
          rowLimitReached: report.rowLimitReached,
        },
        "Search Console collection completed",
      );
      return report;
    } catch (error) {
      const normalized = normalizeCollectorError(error);
      this.logger?.error(
        {
          err: normalizeError(normalized),
          eventType: "adapter.search_console.failed",
          siteUrl: request.siteUrl,
          durationMs: Date.now() - startedAt,
          retryable: normalized.retryable,
          kind: normalized.kind,
        },
        "Search Console collection failed",
      );
      throw normalized;
    }
  }

  private async accessToken(): Promise<string> {
    try {
      return await this.tokenProvider.getAccessToken();
    } catch (error) {
      if (error instanceof SearchConsoleCollectorError) throw error;
      throw new SearchConsoleCollectorError(
        "Google authentication failed",
        "authentication",
        false,
        null,
        undefined,
        { cause: error },
      );
    }
  }

  private async verifySiteWithToken(
    expectedSiteUrl: string,
    token: string,
  ): Promise<void> {
    const response = await this.fetchImplementation(
      siteResourceUrl(expectedSiteUrl),
      {
        method: "GET",
        headers: requestHeaders(token),
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    const body = await readBoundedBody(response);
    if (!response.ok) throw statusError(response);
    const parsed = parseJson(SiteResponseSchema, body, "site verification");
    if (parsed.siteUrl !== expectedSiteUrl) {
      throw new SearchConsoleCollectorError(
        "Search Console returned a different property",
        "property_mismatch",
        false,
      );
    }
    if (parsed.permissionLevel === "siteUnverifiedUser") {
      throw new SearchConsoleCollectorError(
        "Search Console property is not verified for this principal",
        "authorization_scope",
        false,
      );
    }
  }
}

export function normalizeSearchConsoleReport(
  rawRequest: SearchConsoleReportRequest,
  rawBody: string,
): SearchConsoleReport {
  const request = validateRequest(rawRequest);
  const response = parseJson(
    SearchAnalyticsResponseSchema,
    rawBody,
    "analytics report",
  );
  const rows = response.rows ?? [];
  if (rows.length > request.rowLimit) {
    throw new SearchConsoleCollectorError(
      `Search Console report exceeds the configured row limit of ${String(request.rowLimit)}`,
      "cardinality",
      false,
    );
  }
  const expectedDimensions = ["date", ...request.dimensions];
  const points: SearchConsoleNormalizedPoint[] = [];
  for (const row of rows) {
    if (row.keys.length !== expectedDimensions.length) {
      throw new SearchConsoleCollectorError(
        "Search Console row does not match the requested dimensions",
        "configuration",
        false,
      );
    }
    const date = row.keys[0];
    if (
      typeof date !== "string" ||
      !DateSchema.safeParse(date).success ||
      !isCalendarDate(date)
    ) {
      throw new SearchConsoleCollectorError(
        "Search Console report contains an invalid date",
        "configuration",
        false,
      );
    }
    if (date < request.startDate || date > request.endDate) {
      throw new SearchConsoleCollectorError(
        "Search Console report contains a date outside the requested window",
        "configuration",
        false,
      );
    }
    const dimensions: Record<string, string> = {
      search_console_property: request.siteUrl,
      search_type: request.searchType,
      aggregation_type: request.aggregationType,
    };
    request.dimensions.forEach((name, index) => {
      dimensions[toMetricName(name)] = row.keys[index + 1] ?? "";
    });
    const values: Record<SearchConsoleMetric, number> = {
      clicks: row.clicks,
      impressions: row.impressions,
      ctr: row.ctr,
      position: row.position,
    };
    for (const metric of request.metrics) {
      points.push({
        date,
        metric: toMetricName(metric),
        unit: metricUnit(metric),
        dimensions: { ...dimensions },
        value: decimalString(values[metric]),
      });
    }
  }
  return {
    siteUrl: request.siteUrl,
    request,
    rawBody,
    rowCount: rows.length,
    rowLimitReached: rows.length === request.rowLimit,
    responseAggregationType: response.responseAggregationType ?? null,
    points,
  };
}

function validateRequest(
  request: SearchConsoleReportRequest,
): SearchConsoleReportRequest {
  DateSchema.parse(request.startDate);
  DateSchema.parse(request.endDate);
  if (request.startDate > request.endDate) {
    throw new SearchConsoleCollectorError(
      "Search Console startDate must not be after endDate",
      "configuration",
      false,
    );
  }
  SearchConsoleReportDefinitionSchema.parse({
    expectedSiteUrl: request.siteUrl,
    metrics: request.metrics,
    dimensions: request.dimensions,
    searchType: request.searchType,
    aggregationType: request.aggregationType,
    rowLimit: request.rowLimit,
  });
  return request;
}

function buildRequestBody(
  request: SearchConsoleReportRequest,
): Record<string, unknown> {
  return {
    startDate: request.startDate,
    endDate: request.endDate,
    dimensions: ["date", ...request.dimensions],
    type: request.searchType,
    aggregationType: request.aggregationType,
    dataState: "final",
    rowLimit: request.rowLimit,
    startRow: 0,
  };
}

function siteResourceUrl(siteUrl: string): string {
  return `${endpoint}${encodeURIComponent(siteUrl)}`;
}

function requestHeaders(token: string): Record<string, string> {
  return {
    accept: "application/json",
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };
}

function parseJson<T>(schema: z.ZodType<T>, body: string, subject: string): T {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    throw new SearchConsoleCollectorError(
      `Search Console returned invalid JSON for ${subject}`,
      "configuration",
      false,
      null,
      undefined,
      { cause: error },
    );
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new SearchConsoleCollectorError(
      `Search Console returned an invalid ${subject}`,
      "configuration",
      false,
      null,
      undefined,
      { cause: parsed.error },
    );
  }
  return parsed.data;
}

async function readBoundedBody(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (
    Number.isFinite(declared) &&
    declared > MAX_SEARCH_CONSOLE_RESPONSE_BYTES
  ) {
    throw new SearchConsoleCollectorError(
      "Search Console response exceeds the raw-artifact limit",
      "cardinality",
      false,
      null,
      response.status,
    );
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_SEARCH_CONSOLE_RESPONSE_BYTES) {
      await reader.cancel();
      throw new SearchConsoleCollectorError(
        "Search Console response exceeds the raw-artifact limit",
        "cardinality",
        false,
        null,
        response.status,
      );
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function statusError(response: Response): SearchConsoleCollectorError {
  const status = response.status;
  const retryAt = parseRetryAt(response.headers.get("retry-after"));
  if (status === 401)
    return new SearchConsoleCollectorError(
      "Search Console authentication failed",
      "authentication",
      false,
      null,
      status,
    );
  if (status === 403)
    return new SearchConsoleCollectorError(
      "Search Console access is under-scoped or denied",
      "authorization_scope",
      false,
      null,
      status,
    );
  if (status === 404)
    return new SearchConsoleCollectorError(
      "Search Console property was not found",
      "property_mismatch",
      false,
      null,
      status,
    );
  if (status === 429)
    return new SearchConsoleCollectorError(
      "Search Console rate limit reached",
      "rate_limit",
      true,
      retryAt,
      status,
    );
  return new SearchConsoleCollectorError(
    `Search Console request failed with ${String(status)}`,
    status >= 500 ? "outage" : "configuration",
    status >= 500,
    retryAt,
    status,
  );
}

function normalizeCollectorError(error: unknown): SearchConsoleCollectorError {
  return error instanceof SearchConsoleCollectorError
    ? error
    : new SearchConsoleCollectorError(
        "Search Console request failed",
        "outage",
        true,
        null,
        undefined,
        { cause: error },
      );
}

function parseRetryAt(value: string | null): Date | null {
  if (!value) return null;
  if (/^\d+$/.test(value)) return new Date(Date.now() + Number(value) * 1_000);
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? null : new Date(timestamp);
}

function metricUnit(
  metric: SearchConsoleMetric,
): "count" | "ratio" | "average_position" {
  if (metric === "ctr") return "ratio";
  if (metric === "position") return "average_position";
  return "count";
}

function decimalString(value: number): string {
  return Object.is(value, -0) ? "0" : String(value);
}

function toMetricName(value: string): string {
  return value.replace(/[A-Z]/g, (match) => `_${match.toLowerCase()}`);
}

function isCalendarDate(value: string): boolean {
  const [year, month, day] = value.split("-").map(Number);
  if (year === undefined || month === undefined || day === undefined)
    return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}
