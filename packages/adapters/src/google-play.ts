import {
  GooglePlayAccountIdentitySchema,
  StoreReportCollectionInputSchema,
  googlePlayConsoleProvider,
  googlePlayPublisherScope,
  googlePlayReportingScope,
  parseGooglePlayAccountIdentity,
} from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import { z } from "zod";
import {
  createGoogleServiceAccountTokenProvider,
  type GoogleAccessTokenProvider,
} from "./google-auth.js";
import {
  StoreReportCollectorError,
  type StoreReportCollectorErrorKind,
  type StoreReport,
  type StoreReportPoint,
  type StoreReportRequest,
} from "./store-reports.js";

export {
  GooglePlayAccountIdentitySchema,
  googlePlayConsoleProvider,
  googlePlayPublisherScope,
  googlePlayReportingScope,
} from "@lantern/contracts";

export const googlePlayNormalizationRevision = "google-play-api-v1";
export const MAX_GOOGLE_PLAY_RAW_ARTIFACT_BYTES = 500 * 1_024;

const reportingOrigin = "https://playdeveloperreporting.googleapis.com";
const publisherOrigin = "https://androidpublisher.googleapis.com";
const DateSchema = z.iso.date();
const DecimalSchema = z.string().regex(/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/);

export class GooglePlayCollectorError extends StoreReportCollectorError {
  override readonly name = "GooglePlayCollectorError";
  constructor(
    message: string,
    kind: StoreReportCollectorErrorKind,
    retryable: boolean,
    retryAt: Date | null = null,
    statusCode?: number,
    options?: ErrorOptions,
  ) {
    super(
      message,
      googlePlayConsoleProvider,
      kind,
      retryable,
      retryAt,
      statusCode,
      options,
    );
  }
}

export type GooglePlayAccessTokenProvider = GoogleAccessTokenProvider;

export function createGooglePlayServiceAccountTokenProvider(
  secretJson: string,
): GooglePlayAccessTokenProvider {
  return createGoogleServiceAccountTokenProvider(
    secretJson,
    [googlePlayReportingScope, googlePlayPublisherScope],
    (phase, cause) =>
      new GooglePlayCollectorError(
        phase === "configuration"
          ? "Google Play service-account credentials are invalid"
          : "Google Play authentication failed",
        phase,
        false,
        null,
        undefined,
        { cause },
      ),
  );
}

const AppSearchPageSchema = z
  .object({
    apps: z
      .array(
        z
          .object({
            name: z.string(),
            packageName: z.string(),
          })
          .loose(),
      )
      .optional(),
    nextPageToken: z.string().optional(),
  })
  .loose();

const DateTimeSchema = z
  .object({
    year: z.number().int(),
    month: z.number().int(),
    day: z.number().int(),
  })
  .loose();
const MetricsPageSchema = z
  .object({
    rows: z
      .array(
        z
          .object({
            aggregationPeriod: z.string().optional(),
            startTime: DateTimeSchema,
            dimensions: z.array(z.unknown()).optional(),
            metrics: z.array(
              z
                .object({
                  metric: z.string(),
                  decimalValue: z
                    .object({ value: z.string() })
                    .loose()
                    .optional(),
                })
                .loose(),
            ),
          })
          .loose(),
      )
      .optional(),
    nextPageToken: z.string().optional(),
  })
  .loose();

const TimestampSchema = z
  .object({ seconds: z.string().regex(/^-?[0-9]+$/) })
  .loose();
const ReviewsPageSchema = z
  .object({
    reviews: z
      .array(
        z
          .object({
            reviewId: z.string(),
            comments: z.array(
              z
                .object({
                  userComment: z
                    .object({
                      starRating: z.number().int().min(1).max(5),
                      lastModified: TimestampSchema,
                    })
                    .loose()
                    .optional(),
                })
                .loose(),
            ),
          })
          .loose(),
      )
      .optional(),
    tokenPagination: z
      .object({ nextPageToken: z.string().optional() })
      .loose()
      .optional(),
  })
  .loose();

type RawPage = { source: string; body: string };

export class GooglePlayCollector {
  constructor(
    private readonly tokenProvider: GooglePlayAccessTokenProvider,
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {}

  async verifyAccount(accountIdentity: string): Promise<void> {
    const { packageName } = parseGooglePlayAccountIdentity(accountIdentity);
    const token = await this.tokenProvider.getAccessToken();
    await this.assertPackageAccessible(packageName, token, 20, []);
  }

  async collect(raw: StoreReportRequest): Promise<StoreReport> {
    const request = validateRequest(raw);
    const { packageName } = parseGooglePlayAccountIdentity(
      request.accountIdentity,
    );
    const startedAt = Date.now();
    this.logger?.info(
      {
        eventType: "adapter.google_play.started",
        packageName,
        reportKind: request.reportKind,
        startDate: request.startDate,
        endDate: request.endDate,
      },
      "Google Play collection started",
    );
    try {
      const token = await this.tokenProvider.getAccessToken();
      const pages: RawPage[] = [];
      await this.assertPackageAccessible(
        packageName,
        token,
        request.segmentLimit,
        pages,
      );
      const normalized =
        request.reportKind === "quality"
          ? await this.collectQuality(request, packageName, token, pages)
          : await this.collectRatings(request, packageName, token, pages);
      const rawBody = JSON.stringify({ pages });
      if (
        Buffer.byteLength(rawBody, "utf8") >
        Math.min(
          MAX_GOOGLE_PLAY_RAW_ARTIFACT_BYTES,
          request.decompressedByteLimit,
        )
      )
        throw cardinality("raw artifact byte");
      const report: StoreReport = {
        provider: googlePlayConsoleProvider,
        accountIdentity: request.accountIdentity,
        request,
        rawBody,
        rowCount: normalized.rowCount,
        sourceUpdatedAt: normalized.sourceUpdatedAt,
        normalizationRevision: googlePlayNormalizationRevision,
        sensitivity:
          request.reportKind === "ratings" ? "confidential" : "internal",
        points: normalized.points,
      };
      this.logger?.info(
        {
          eventType: "adapter.google_play.completed",
          packageName,
          reportKind: request.reportKind,
          durationMs: Date.now() - startedAt,
          rowCount: report.rowCount,
          pointCount: report.points.length,
          pageCount: pages.length,
        },
        "Google Play collection completed",
      );
      return report;
    } catch (error) {
      const normalized = normalizeCollectorError(error);
      this.logger?.error(
        {
          err: normalizeError(normalized),
          eventType: "adapter.google_play.failed",
          packageName,
          reportKind: request.reportKind,
          durationMs: Date.now() - startedAt,
          retryable: normalized.retryable,
          kind: normalized.kind,
        },
        "Google Play collection failed",
      );
      throw normalized;
    }
  }

  private async assertPackageAccessible(
    packageName: string,
    token: string,
    pageLimit: number,
    pages: RawPage[],
  ): Promise<void> {
    let pageToken: string | undefined;
    for (let page = 0; page < pageLimit; page += 1) {
      const url = new URL("/v1beta1/apps:search", reportingOrigin);
      url.searchParams.set("pageSize", "1000");
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const body = await this.request(url, { method: "GET" }, token);
      appendPage(pages, { source: "apps.search", body }, pageLimit);
      const parsed = parseProviderBody(AppSearchPageSchema, body);
      const found = (parsed.apps ?? []).some(
        (app) => app.packageName === packageName,
      );
      if (found) return;
      pageToken = parsed.nextPageToken;
      if (!pageToken) break;
      if (page + 1 === pageLimit) throw cardinality("page");
    }
    throw new GooglePlayCollectorError(
      "Google Play credentials cannot access the configured application",
      "account_mismatch",
      false,
    );
  }

  private async collectQuality(
    request: StoreReportRequest,
    packageName: string,
    token: string,
    pages: RawPage[],
  ): Promise<NormalizedReport> {
    const points: StoreReportPoint[] = [];
    let rowCount = 0;
    for (const set of qualityMetricSets) {
      let pageToken: string | undefined;
      for (let page = 0; page < request.segmentLimit; page += 1) {
        const body = await this.request(
          new URL(
            `/v1beta1/apps/${encodeURIComponent(packageName)}/${set.resource}:query`,
            reportingOrigin,
          ),
          {
            method: "POST",
            body: JSON.stringify({
              timelineSpec: timelineSpec(request.startDate, request.endDate),
              metrics: set.metrics,
              pageSize: request.rowLimit,
              ...(pageToken ? { pageToken } : {}),
              userCohort: "OS_PUBLIC",
            }),
          },
          token,
        );
        appendPage(pages, { source: set.resource, body }, request.segmentLimit);
        const parsed = parseProviderBody(MetricsPageSchema, body);
        const rows = parsed.rows ?? [];
        rowCount += rows.length;
        if (rowCount > request.rowLimit) throw cardinality("row");
        for (const row of rows) {
          if (row.aggregationPeriod && row.aggregationPeriod !== "DAILY")
            throw integrity("quality row is not daily");
          if ((row.dimensions?.length ?? 0) !== 0)
            throw integrity("quality row contains unexpected dimensions");
          const date = dateFromDateTime(row.startTime);
          if (date < request.startDate || date > request.endDate)
            throw integrity("quality row is outside the requested window");
          for (const metric of row.metrics) {
            if (!(set.metrics as readonly string[]).includes(metric.metric))
              throw integrity("quality row contains an unexpected metric");
            const value = metric.decimalValue?.value;
            if (value === undefined) continue;
            points.push({
              date,
              metric: `store_${snakeCase(metric.metric)}`,
              unit: metric.metric === "distinctUsers" ? "count" : "ratio",
              dimensions: {
                store: "google_play",
                quality_metric_set: set.resource,
              },
              value: exactDecimal(value),
            });
          }
        }
        pageToken = parsed.nextPageToken;
        if (!pageToken) break;
        if (page + 1 === request.segmentLimit) throw cardinality("page");
      }
    }
    return {
      rowCount,
      points,
      sourceUpdatedAt: latestPointDate(points),
    };
  }

  private async collectRatings(
    request: StoreReportRequest,
    packageName: string,
    token: string,
    pages: RawPage[],
  ): Promise<NormalizedReport> {
    const counts = new Map<string, number>();
    const seenReviews = new Map<string, string>();
    let rowCount = 0;
    let sourceUpdatedAt: string | null = null;
    let pageToken: string | undefined;
    for (let page = 0; page < request.segmentLimit; page += 1) {
      const url = new URL(
        `/androidpublisher/v3/applications/${encodeURIComponent(packageName)}/reviews`,
        publisherOrigin,
      );
      url.searchParams.set("maxResults", String(request.rowLimit));
      if (pageToken) url.searchParams.set("token", pageToken);
      const body = await this.request(url, { method: "GET" }, token);
      appendPage(pages, { source: "reviews.list", body }, request.segmentLimit);
      const parsed = parseProviderBody(ReviewsPageSchema, body);
      for (const review of parsed.reviews ?? []) {
        const canonicalReview = JSON.stringify(review);
        const previousReview = seenReviews.get(review.reviewId);
        if (previousReview) {
          if (previousReview !== canonicalReview)
            throw integrity(
              "review pagination returned conflicting duplicates",
            );
          continue;
        }
        seenReviews.set(review.reviewId, canonicalReview);
        const comment = [...review.comments]
          .reverse()
          .find((item) => item.userComment)?.userComment;
        if (!comment) continue;
        rowCount += 1;
        if (rowCount > request.rowLimit) throw cardinality("row");
        const timestamp = timestampIso(comment.lastModified.seconds);
        const date = timestamp.slice(0, 10);
        if (date < request.startDate || date > request.endDate) continue;
        const key = `${date}:${String(comment.starRating)}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        if (!sourceUpdatedAt || timestamp > sourceUpdatedAt)
          sourceUpdatedAt = timestamp;
      }
      pageToken = parsed.tokenPagination?.nextPageToken;
      if (!pageToken) break;
      if (page + 1 === request.segmentLimit) throw cardinality("page");
    }
    const points = [...counts.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]): StoreReportPoint => {
        const [date, rating] = key.split(":");
        if (!date || !rating) throw integrity("invalid rating aggregation key");
        return {
          date,
          metric: "store_reviews",
          unit: "count",
          dimensions: { store: "google_play", star_rating: rating },
          value: String(value),
        };
      });
    return { rowCount, points, sourceUpdatedAt };
  }

  private async request(
    url: URL,
    init: RequestInit,
    token: string,
  ): Promise<string> {
    const response = await this.fetchImplementation(url, {
      ...init,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${token}`,
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const body = await readBoundedBody(response);
    if (!response.ok) throw statusError(response);
    return body;
  }
}

type NormalizedReport = {
  rowCount: number;
  points: StoreReportPoint[];
  sourceUpdatedAt: string | null;
};

const qualityMetricSets = [
  {
    resource: "crashRateMetricSet",
    metrics: ["crashRate", "userPerceivedCrashRate", "distinctUsers"],
  },
  {
    resource: "anrRateMetricSet",
    metrics: ["anrRate", "userPerceivedAnrRate", "distinctUsers"],
  },
] as const;

function validateRequest(raw: StoreReportRequest): StoreReportRequest {
  GooglePlayAccountIdentitySchema.parse(raw.accountIdentity);
  DateSchema.parse(raw.startDate);
  DateSchema.parse(raw.endDate);
  if (raw.startDate > raw.endDate)
    throw new GooglePlayCollectorError(
      "Google Play startDate must not be after endDate",
      "configuration",
      false,
    );
  StoreReportCollectionInputSchema.parse({
    connectionId: "00000000-0000-4000-8000-000000000000",
    provider: googlePlayConsoleProvider,
    expectedAccountIdentity: raw.accountIdentity,
    reportKind: raw.reportKind,
    lookbackDays: 2,
    overlapDays: 1,
    reportingLagDays: 1,
    freshnessHours: 1,
    rowLimit: raw.rowLimit,
    segmentLimit: raw.segmentLimit,
    compressedByteLimit: raw.compressedByteLimit,
    decompressedByteLimit: raw.decompressedByteLimit,
    coverageConfidence: 1,
    attributionConfidence: 1,
    privacyCaveat: "validated by collector",
    coverageCaveat: "validated by collector",
  });
  return raw;
}

function timelineSpec(startDate: string, endDate: string) {
  return {
    aggregationPeriod: "DAILY",
    startTime: providerDate(startDate),
    endTime: providerDate(addDays(endDate, 1)),
  };
}

function providerDate(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  return { year, month, day, timeZone: { id: "America/Los_Angeles" } };
}

function dateFromDateTime(value: z.infer<typeof DateTimeSchema>): string {
  const date = `${String(value.year).padStart(4, "0")}-${String(value.month).padStart(2, "0")}-${String(value.day).padStart(2, "0")}`;
  if (!DateSchema.safeParse(date).success)
    throw integrity("quality row contains an invalid date");
  return date;
}

function addDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function timestampIso(seconds: string): string {
  const milliseconds = Number(BigInt(seconds) * 1_000n);
  const date = new Date(milliseconds);
  if (!Number.isFinite(milliseconds) || Number.isNaN(date.getTime()))
    throw integrity("review contains an invalid timestamp");
  return date.toISOString();
}

function latestPointDate(points: readonly StoreReportPoint[]): string | null {
  const latest = points
    .map((point) => point.date)
    .sort()
    .at(-1);
  return latest ? `${latest}T00:00:00.000Z` : null;
}

function exactDecimal(value: string): string {
  if (!DecimalSchema.safeParse(value).success)
    throw integrity("metric is not an exact decimal");
  return value;
}

function snakeCase(value: string): string {
  return value.replace(/[A-Z]/g, (match) => `_${match.toLowerCase()}`);
}

function parseProviderBody<T extends z.ZodType>(
  schema: T,
  body: string,
): z.infer<T> {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error) {
    throw integrity("provider returned invalid JSON", error);
  }
  const result = schema.safeParse(value);
  if (!result.success)
    throw integrity("provider returned an invalid response", result.error);
  return result.data;
}

function appendPage(pages: RawPage[], page: RawPage, pageLimit: number): void {
  if (pages.length >= pageLimit) throw cardinality("page");
  pages.push(page);
}

async function readBoundedBody(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (
    Number.isFinite(declared) &&
    declared > MAX_GOOGLE_PLAY_RAW_ARTIFACT_BYTES
  )
    throw cardinality("response byte");
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_GOOGLE_PLAY_RAW_ARTIFACT_BYTES) {
      await reader.cancel();
      throw cardinality("response byte");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function statusError(response: Response): GooglePlayCollectorError {
  const status = response.status;
  const retryAt = parseRetryAt(response.headers.get("retry-after"));
  if (status === 401)
    return new GooglePlayCollectorError(
      "Google Play authentication failed",
      "authentication",
      false,
      null,
      status,
    );
  if (status === 403)
    return new GooglePlayCollectorError(
      "Google Play access is under-scoped or denied",
      "authorization_scope",
      false,
      null,
      status,
    );
  if (status === 404)
    return new GooglePlayCollectorError(
      "Google Play application was not found",
      "account_mismatch",
      false,
      null,
      status,
    );
  if (status === 429)
    return new GooglePlayCollectorError(
      "Google Play rate limit reached",
      "rate_limit",
      true,
      retryAt,
      status,
    );
  return new GooglePlayCollectorError(
    `Google Play request failed with ${String(status)}`,
    status >= 500 ? "outage" : "configuration",
    status >= 500,
    retryAt,
    status,
  );
}

function parseRetryAt(value: string | null): Date | null {
  if (!value) return null;
  if (/^[0-9]+$/.test(value))
    return new Date(Date.now() + Number(value) * 1_000);
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? null : new Date(timestamp);
}

function integrity(message: string, cause?: unknown): GooglePlayCollectorError {
  return new GooglePlayCollectorError(
    `Google Play ${message}`,
    "integrity",
    false,
    null,
    undefined,
    cause === undefined ? undefined : { cause },
  );
}

function cardinality(subject: string): GooglePlayCollectorError {
  return new GooglePlayCollectorError(
    `Google Play report exceeds the configured ${subject} limit`,
    "cardinality",
    false,
  );
}

function normalizeCollectorError(error: unknown): GooglePlayCollectorError {
  if (error instanceof GooglePlayCollectorError) return error;
  return new GooglePlayCollectorError(
    "Google Play request failed",
    "outage",
    true,
    null,
    undefined,
    { cause: error },
  );
}
