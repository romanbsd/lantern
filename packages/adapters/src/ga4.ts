import { GoogleAuth } from "google-auth-library";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import {
  Ga4CollectionInputObjectSchema,
  ga4ReadOnlyScope,
  type Ga4Dimension,
  type Ga4Metric,
} from "@lantern/contracts";
import { z } from "zod";

export {
  Ga4CollectionInputSchema,
  Ga4DimensionSchema,
  Ga4MetricSchema,
  ga4Provider,
  ga4ReadOnlyScope,
} from "@lantern/contracts";

export const ga4NormalizationRevision = "ga4-data-v1";
export const MAX_GA4_RESPONSE_BYTES = 512 * 1_024;

const endpoint = "https://analyticsdata.googleapis.com/v1beta/";
const DecimalSchema = z.string().regex(/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/);
const PropertySchema = z.string().regex(/^properties\/[1-9][0-9]*$/);
export type Ga4ReportRequest = {
  property: string;
  startDate: string;
  endDate: string;
  metrics: readonly Ga4Metric[];
  dimensions: readonly Ga4Dimension[];
  dataStreamIds: readonly string[];
  conversionEvents: readonly string[];
  rowLimit: number;
};

export type Ga4NormalizedPoint = {
  date: string;
  metric: string;
  unit: "count" | "ratio" | "seconds";
  dimensions: Readonly<Record<string, string>>;
  value: string;
};

export type Ga4Report = {
  property: string;
  request: Ga4ReportRequest;
  rawBody: string;
  rowCount: number;
  points: readonly Ga4NormalizedPoint[];
};

export class Ga4CollectorError extends Error {
  override readonly name = "Ga4CollectorError";
  constructor(
    message: string,
    readonly kind:
      | "authentication"
      | "authorization_scope"
      | "rate_limit"
      | "configuration"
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

export type Ga4AccessTokenProvider = {
  getAccessToken(): Promise<string>;
};

const ServiceAccountSchema = z
  .object({
    client_email: z.email(),
    private_key: z.string().min(1),
    private_key_id: z.string().min(1).optional(),
  })
  .loose();

export function createGa4ServiceAccountTokenProvider(
  secretJson: string,
): Ga4AccessTokenProvider {
  let credentials: z.infer<typeof ServiceAccountSchema>;
  try {
    credentials = ServiceAccountSchema.parse(JSON.parse(secretJson));
  } catch (error) {
    throw new Ga4CollectorError(
      "GA4 service-account credentials are invalid",
      "configuration",
      false,
      null,
      undefined,
      { cause: error },
    );
  }
  const auth = new GoogleAuth({
    credentials: {
      client_email: credentials.client_email,
      private_key: credentials.private_key,
      ...(credentials.private_key_id
        ? { private_key_id: credentials.private_key_id }
        : {}),
    },
    scopes: [ga4ReadOnlyScope],
  });
  return {
    async getAccessToken() {
      try {
        const client = await auth.getClient();
        const token = await client.getAccessToken();
        const value = typeof token === "string" ? token : token.token;
        if (!value)
          throw new Ga4CollectorError(
            "Google authentication returned no access token",
            "authentication",
            false,
          );
        return value;
      } catch (error) {
        if (error instanceof Ga4CollectorError) throw error;
        throw new Ga4CollectorError(
          "Google authentication failed",
          "authentication",
          false,
          null,
          undefined,
          { cause: error },
        );
      }
    },
  };
}

const ReportResponseSchema = z
  .object({
    dimensionHeaders: z.array(z.object({ name: z.string() }).loose()),
    metricHeaders: z.array(
      z.object({ name: z.string(), type: z.string().optional() }).loose(),
    ),
    rows: z
      .array(
        z
          .object({
            dimensionValues: z.array(
              z.object({ value: z.string().optional() }).loose(),
            ),
            metricValues: z.array(
              z.object({ value: z.string().optional() }).loose(),
            ),
          })
          .loose(),
      )
      .optional(),
    rowCount: z.number().int().min(0).optional(),
  })
  .loose();

export class Ga4DataApiCollector {
  constructor(
    private readonly tokenProvider: Ga4AccessTokenProvider,
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {}

  async collect(rawRequest: Ga4ReportRequest): Promise<Ga4Report> {
    const request = validateRequest(rawRequest);
    const requestUrl = new URL(`${request.property}:runReport`, endpoint);
    const body = buildRequestBody(request);
    const startedAt = Date.now();
    this.logger?.info(
      {
        eventType: "adapter.ga4.started",
        property: request.property,
        startDate: request.startDate,
        endDate: request.endDate,
        rowLimit: request.rowLimit,
      },
      "GA4 collection started",
    );
    try {
      const accessToken = await this.tokenProvider.getAccessToken();
      const response = await this.fetchImplementation(requestUrl, {
        method: "POST",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      const rawBody = await readBoundedBody(response);
      if (!response.ok) {
        throw statusError(response);
      }
      const result = normalizeGa4Report(request, rawBody);
      this.logger?.info(
        {
          eventType: "adapter.ga4.completed",
          property: request.property,
          durationMs: Date.now() - startedAt,
          rowCount: result.rowCount,
          pointCount: result.points.length,
        },
        "GA4 collection completed",
      );
      return result;
    } catch (error) {
      const normalized =
        error instanceof Ga4CollectorError
          ? error
          : new Ga4CollectorError(
              "GA4 request failed",
              "outage",
              true,
              null,
              undefined,
              {
                cause: error,
              },
            );
      this.logger?.error(
        {
          err: normalizeError(normalized),
          eventType: "adapter.ga4.failed",
          property: request.property,
          durationMs: Date.now() - startedAt,
          retryable: normalized.retryable,
          kind: normalized.kind,
        },
        "GA4 collection failed",
      );
      throw normalized;
    }
  }
}

export function normalizeGa4Report(
  rawRequest: Ga4ReportRequest,
  rawBody: string,
): Ga4Report {
  const request = validateRequest(rawRequest);
  let raw: unknown;
  try {
    raw = JSON.parse(rawBody);
  } catch (error) {
    throw new Ga4CollectorError(
      "GA4 returned invalid JSON",
      "configuration",
      false,
      null,
      undefined,
      { cause: error },
    );
  }
  const parsed = ReportResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Ga4CollectorError(
      "GA4 returned an invalid report",
      "configuration",
      false,
      null,
      undefined,
      { cause: parsed.error },
    );
  }
  const response = parsed.data;
  const expectedDimensions = ["date", ...request.dimensions];
  if (
    response.dimensionHeaders.map((item) => item.name).join("\0") !==
      expectedDimensions.join("\0") ||
    response.metricHeaders.map((item) => item.name).join("\0") !==
      request.metrics.join("\0")
  ) {
    throw new Ga4CollectorError(
      "GA4 report headers do not match the requested schema",
      "configuration",
      false,
    );
  }
  const rows = response.rows ?? [];
  const rowCount = response.rowCount ?? rows.length;
  if (rowCount > request.rowLimit || rows.length > request.rowLimit) {
    throw new Ga4CollectorError(
      `GA4 report exceeds the configured row limit of ${String(request.rowLimit)}`,
      "cardinality",
      false,
    );
  }
  const points: Ga4NormalizedPoint[] = [];
  for (const row of rows) {
    if (
      row.dimensionValues.length !== expectedDimensions.length ||
      row.metricValues.length !== request.metrics.length
    ) {
      throw new Ga4CollectorError(
        "GA4 report row does not match its headers",
        "configuration",
        false,
      );
    }
    const rawDate = row.dimensionValues[0]?.value;
    if (!rawDate || !/^\d{8}$/.test(rawDate) || !isCalendarDate(rawDate)) {
      throw new Ga4CollectorError(
        "GA4 report contains an invalid date",
        "configuration",
        false,
      );
    }
    const dimensions: Record<string, string> = {
      ga4_property: request.property,
    };
    request.dimensions.forEach((name, index) => {
      dimensions[toMetricName(name)] =
        row.dimensionValues[index + 1]?.value ?? "";
    });
    request.metrics.forEach((name, index) => {
      const value = row.metricValues[index]?.value;
      if (value === undefined || value === "") return;
      if (!DecimalSchema.safeParse(value).success) {
        throw new Ga4CollectorError(
          `GA4 metric ${name} is not an exact decimal`,
          "configuration",
          false,
        );
      }
      points.push({
        date: `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`,
        metric: toMetricName(name),
        unit: metricUnit(name),
        dimensions: { ...dimensions },
        value,
      });
    });
  }
  return { property: request.property, request, rawBody, rowCount, points };
}

function validateRequest(request: Ga4ReportRequest): Ga4ReportRequest {
  PropertySchema.parse(request.property);
  z.iso.date().parse(request.startDate);
  z.iso.date().parse(request.endDate);
  if (request.startDate > request.endDate)
    throw new Ga4CollectorError(
      "GA4 report startDate must not be after endDate",
      "configuration",
      false,
    );
  Ga4CollectionInputObjectSchema.omit({
    connectionId: true,
    stream: true,
    lookbackDays: true,
    overlapDays: true,
    freshnessHours: true,
    identityCoverage: true,
    attributionConfidence: true,
    consentCaveat: true,
    coverageCaveat: true,
  }).parse({
    metrics: request.metrics,
    dimensions: request.dimensions,
    dataStreamIds: request.dataStreamIds,
    conversionEvents: request.conversionEvents,
    rowLimit: request.rowLimit,
  });
  return request;
}

function buildRequestBody(request: Ga4ReportRequest): Record<string, unknown> {
  const filters: Array<Record<string, unknown>> = [];
  if (request.dataStreamIds.length > 0) {
    filters.push({
      filter: {
        fieldName: "streamId",
        inListFilter: { values: request.dataStreamIds, caseSensitive: true },
      },
    });
  }
  if (request.conversionEvents.length > 0) {
    filters.push({
      filter: {
        fieldName: "eventName",
        inListFilter: { values: request.conversionEvents, caseSensitive: true },
      },
    });
  }
  return {
    dateRanges: [{ startDate: request.startDate, endDate: request.endDate }],
    dimensions: ["date", ...request.dimensions].map((name) => ({ name })),
    metrics: request.metrics.map((name) => ({ name })),
    ...(filters.length === 0
      ? {}
      : {
          dimensionFilter:
            filters.length === 1
              ? filters[0]
              : { andGroup: { expressions: filters } },
        }),
    orderBys: [
      { dimension: { dimensionName: "date" } },
      ...request.dimensions.map((name) => ({
        dimension: { dimensionName: name },
      })),
    ],
    limit: request.rowLimit,
    keepEmptyRows: false,
    returnPropertyQuota: true,
  };
}

async function readBoundedBody(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_GA4_RESPONSE_BYTES) {
    throw new Ga4CollectorError(
      "GA4 response exceeds the raw-artifact limit",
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
    if (size > MAX_GA4_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Ga4CollectorError(
        "GA4 response exceeds the raw-artifact limit",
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

function statusError(response: Response): Ga4CollectorError {
  const status = response.status;
  const retryAt = parseRetryAt(response.headers.get("retry-after"));
  if (status === 401)
    return new Ga4CollectorError(
      "GA4 authentication failed",
      "authentication",
      false,
      null,
      status,
    );
  if (status === 403)
    return new Ga4CollectorError(
      "GA4 access is under-scoped or denied",
      "authorization_scope",
      false,
      null,
      status,
    );
  if (status === 429)
    return new Ga4CollectorError(
      "GA4 rate limit reached",
      "rate_limit",
      true,
      retryAt,
      status,
    );
  return new Ga4CollectorError(
    `GA4 request failed with ${String(status)}`,
    status >= 500 ? "outage" : "configuration",
    status >= 500,
    retryAt,
    status,
  );
}

function parseRetryAt(value: string | null): Date | null {
  if (!value) return null;
  if (/^\d+$/.test(value)) return new Date(Date.now() + Number(value) * 1_000);
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? null : new Date(timestamp);
}

function metricUnit(metric: Ga4Metric): "count" | "ratio" | "seconds" {
  if (metric === "engagementRate") return "ratio";
  if (
    metric === "userEngagementDuration" ||
    metric === "averageSessionDuration"
  )
    return "seconds";
  return "count";
}

function toMetricName(value: string): string {
  return value.replace(/[A-Z]/g, (match) => `_${match.toLowerCase()}`);
}

function isCalendarDate(value: string): boolean {
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}
