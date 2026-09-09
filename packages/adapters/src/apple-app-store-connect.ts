import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { gunzipSync } from "node:zlib";
import {
  AppleAnalyticsAccountIdentitySchema,
  StoreReportCollectionInputSchema,
  appleAppStoreConnectProvider,
  parseAppleAnalyticsAccountIdentity,
  type StoreReportKind,
} from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import { parse } from "csv-parse/sync";
import { importPKCS8, SignJWT } from "jose";
import { z } from "zod";
import {
  StoreReportCollectorError,
  type StoreReport,
  type StoreReportPoint,
  type StoreReportRequest,
} from "./store-reports.js";

export {
  AppleAnalyticsAccountIdentitySchema,
  StoreReportCollectionInputSchema,
  appleAnalyticsReadScope,
  appleAppStoreConnectProvider,
} from "@lantern/contracts";

export const appleStoreNormalizationRevision = "apple-store-reports-v1";
export const MAX_APPLE_METADATA_BYTES = 64 * 1_024;
export const MAX_APPLE_RAW_ARTIFACT_BYTES = 500 * 1_024;

const apiOrigin = "https://api.appstoreconnect.apple.com";
const DateSchema = z.iso.date();

export type AppleTokenProvider = { getToken(): Promise<string> };

export class AppleStoreCollectorError extends StoreReportCollectorError {
  override readonly name = "AppleStoreCollectorError";
  constructor(
    message: string,
    kind:
      | "authentication"
      | "authorization_scope"
      | "rate_limit"
      | "configuration"
      | "account_mismatch"
      | "integrity"
      | "cardinality"
      | "outage",
    retryable: boolean,
    retryAt: Date | null = null,
    statusCode?: number,
    options?: ErrorOptions,
  ) {
    super(
      message,
      appleAppStoreConnectProvider,
      kind,
      retryable,
      retryAt,
      statusCode,
      options,
    );
  }
}

const CredentialsSchema = z
  .object({
    issuerId: z.uuid(),
    keyId: z.string().trim().min(1).max(100),
    privateKey: z.string().trim().min(1),
  })
  .strict();

export type AppleApiCredentials = z.infer<typeof CredentialsSchema>;

export function parseAppleApiCredentials(
  secretJson: string,
): AppleApiCredentials {
  try {
    return CredentialsSchema.parse(JSON.parse(secretJson));
  } catch (error) {
    throw new AppleStoreCollectorError(
      "App Store Connect API credentials are invalid",
      "configuration",
      false,
      null,
      undefined,
      { cause: error },
    );
  }
}

export function createAppleTokenProvider(
  secretJson: string,
  now: () => Date = () => new Date(),
): AppleTokenProvider {
  const credentials = parseAppleApiCredentials(secretJson);
  const privateKey = credentials.privateKey.replaceAll("\\n", "\n");
  let importedKey: ReturnType<typeof importPKCS8> | undefined;
  return {
    async getToken(): Promise<string> {
      try {
        importedKey ??= importPKCS8(privateKey, "ES256");
        const key = await importedKey;
        const issuedAt = Math.floor(now().getTime() / 1_000);
        return await new SignJWT({})
          .setProtectedHeader({
            alg: "ES256",
            kid: credentials.keyId,
            typ: "JWT",
          })
          .setIssuer(credentials.issuerId)
          .setAudience("appstoreconnect-v1")
          .setIssuedAt(issuedAt)
          .setExpirationTime(issuedAt + 10 * 60)
          .sign(key);
      } catch (error) {
        throw new AppleStoreCollectorError(
          "App Store Connect token signing failed",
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

const ResourceSchema = z
  .object({
    id: z.string(),
    type: z.string(),
    attributes: z.record(z.string(), z.unknown()).optional(),
  })
  .loose();

const PageSchema = z
  .object({
    data: z.array(ResourceSchema),
    links: z.object({ next: z.url().nullable().optional() }).loose().optional(),
  })
  .loose();

type AppleStoreReportKind = Exclude<StoreReportKind, "quality" | "ratings">;
const reportNames: Record<AppleStoreReportKind, string> = {
  downloads: "App Downloads",
  discovery: "App Store Discovery and Engagement",
  purchases: "App Store Purchases",
};

export class AppleAppStoreConnectCollector {
  constructor(
    private readonly tokenProvider: AppleTokenProvider,
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {}

  async verifyAccount(accountIdentity: string): Promise<void> {
    const identity = parseAppleAnalyticsAccountIdentity(accountIdentity);
    const token = await this.tokenProvider.getToken();
    await this.assertReportRequestBound(
      identity.appId,
      identity.reportRequestId,
      token,
    );
  }

  async collect(raw: StoreReportRequest): Promise<StoreReport> {
    const request = validateRequest(raw);
    const reportName = appleReportName(request.reportKind);
    const { appId, reportRequestId } = parseAppleAnalyticsAccountIdentity(
      request.accountIdentity,
    );
    const startedAt = Date.now();
    this.logger?.info(
      {
        eventType: "adapter.apple_store.started",
        appId,
        reportKind: request.reportKind,
        startDate: request.startDate,
        endDate: request.endDate,
      },
      "App Store Connect collection started",
    );
    try {
      const token = await this.tokenProvider.getToken();
      const metadataBodies: string[] = [];
      await this.assertReportRequestBound(
        appId,
        reportRequestId,
        token,
        metadataBodies,
      );
      const reports = await this.getAll(
        `/v1/analyticsReportRequests/${encodeURIComponent(reportRequestId)}/reports?limit=200`,
        token,
        metadataBodies,
      );
      const matching = reports.filter(
        (report) => report.attributes?.name === reportName,
      );
      const matchingReport = matching[0];
      if (matching.length !== 1 || !matchingReport) {
        throw new AppleStoreCollectorError(
          `Expected exactly one ${reportName} report`,
          "configuration",
          false,
        );
      }
      const instances = await this.getAll(
        `/v1/analyticsReports/${encodeURIComponent(matchingReport.id)}/instances?filter[granularity]=DAILY&limit=200`,
        token,
        metadataBodies,
      );
      const selected = instances.filter((instance) => {
        const day = instance.attributes?.processingDate;
        return (
          typeof day === "string" &&
          day >= request.startDate &&
          day <= request.endDate
        );
      });
      const segmentResources = [] as z.infer<typeof ResourceSchema>[];
      for (const instance of selected) {
        const segments = await this.getAll(
          `/v1/analyticsReportInstances/${encodeURIComponent(instance.id)}/segments?limit=200`,
          token,
          metadataBodies,
        );
        segmentResources.push(...segments);
        if (segmentResources.length > request.segmentLimit) {
          throw new AppleStoreCollectorError(
            "App Store Connect report exceeds the configured segment limit",
            "cardinality",
            false,
          );
        }
      }
      const rawSegments: Array<{
        id: string;
        checksum: string;
        contentBase64: string;
      }> = [];
      const points: StoreReportPoint[] = [];
      let rowCount = 0;
      let compressedBytes = 0;
      let decompressedBytes = 0;
      for (const segment of segmentResources) {
        const attributes = SegmentAttributesSchema.parse(segment.attributes);
        assertSafeSegmentUrl(attributes.url);
        const bytes = await this.downloadSegment(attributes.url);
        compressedBytes += bytes.byteLength;
        if (compressedBytes > request.compressedByteLimit) {
          throw cardinality("compressed byte");
        }
        if (attributes.sizeInBytes !== bytes.byteLength) {
          throw integrity("segment size does not match metadata");
        }
        const checksum = createHash("md5").update(bytes).digest("hex");
        if (checksum.toLowerCase() !== attributes.checksum.toLowerCase()) {
          throw integrity("segment checksum does not match metadata");
        }
        let tabular: Buffer;
        try {
          tabular = gunzipSync(bytes, {
            maxOutputLength: request.decompressedByteLimit - decompressedBytes,
          });
        } catch (error) {
          throw integrity("segment is not a valid bounded gzip report", error);
        }
        decompressedBytes += tabular.byteLength;
        const normalized = normalizeSegment(
          request,
          appId,
          tabular.toString("utf8"),
        );
        rowCount += normalized.rowCount;
        if (rowCount > request.rowLimit) throw cardinality("row");
        points.push(...normalized.points);
        rawSegments.push({
          id: segment.id,
          checksum,
          contentBase64: bytes.toString("base64"),
        });
      }
      const rawBody = JSON.stringify({ metadataBodies, segments: rawSegments });
      if (Buffer.byteLength(rawBody, "utf8") > MAX_APPLE_RAW_ARTIFACT_BYTES) {
        throw cardinality("raw artifact byte");
      }
      const processingDates = selected
        .map((item) => item.attributes?.processingDate)
        .filter((value): value is string => typeof value === "string")
        .sort();
      const lastProcessingDate = processingDates.at(-1);
      const report: StoreReport = {
        provider: appleAppStoreConnectProvider,
        accountIdentity: request.accountIdentity,
        request,
        rawBody,
        rowCount,
        sourceUpdatedAt: lastProcessingDate
          ? `${lastProcessingDate}T00:00:00.000Z`
          : null,
        normalizationRevision: appleStoreNormalizationRevision,
        sensitivity:
          request.reportKind === "purchases" ? "confidential" : "internal",
        points,
      };
      this.logger?.info(
        {
          eventType: "adapter.apple_store.completed",
          appId,
          reportKind: request.reportKind,
          durationMs: Date.now() - startedAt,
          rowCount,
          pointCount: points.length,
          segmentCount: rawSegments.length,
        },
        "App Store Connect collection completed",
      );
      return report;
    } catch (error) {
      const normalized = normalizeCollectorError(error);
      this.logger?.error(
        {
          err: normalizeError(normalized),
          eventType: "adapter.apple_store.failed",
          appId,
          reportKind: request.reportKind,
          durationMs: Date.now() - startedAt,
          kind: normalized.kind,
          retryable: normalized.retryable,
        },
        "App Store Connect collection failed",
      );
      throw normalized;
    }
  }

  private async assertReportRequestBound(
    appId: string,
    reportRequestId: string,
    token: string,
    metadataBodies: string[] = [],
  ): Promise<void> {
    const requests = await this.getAll(
      `/v1/apps/${encodeURIComponent(appId)}/analyticsReportRequests?limit=200`,
      token,
      metadataBodies,
    );
    if (!requests.some((request) => request.id === reportRequestId)) {
      throw new AppleStoreCollectorError(
        "Analytics report request is not bound to the configured Apple app",
        "account_mismatch",
        false,
      );
    }
  }

  private async getAll(
    initialPath: string,
    token: string,
    rawBodies: string[],
  ): Promise<Array<z.infer<typeof ResourceSchema>>> {
    const resources: Array<z.infer<typeof ResourceSchema>> = [];
    let next: string | null = new URL(initialPath, apiOrigin).href;
    for (let page = 0; next && page < 10; page += 1) {
      const url = new URL(next);
      if (url.origin !== apiOrigin)
        throw new AppleStoreCollectorError(
          "App Store Connect pagination left the API origin",
          "integrity",
          false,
        );
      const response = await this.fetchImplementation(url, {
        method: "GET",
        headers: apiHeaders(token),
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      const body = await readBoundedBody(response, MAX_APPLE_METADATA_BYTES);
      rawBodies.push(body);
      if (!response.ok) throw statusError(response);
      const parsed = parseJson(PageSchema, body, "resource page");
      resources.push(...parsed.data);
      next = parsed.links?.next ?? null;
    }
    if (next)
      throw new AppleStoreCollectorError(
        "App Store Connect pagination exceeds the configured page limit",
        "cardinality",
        false,
      );
    return resources;
  }

  private async downloadSegment(url: string): Promise<Buffer> {
    const response = await this.fetchImplementation(url, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const bytes = await readBoundedBytes(response, 320 * 1_024);
    if (!response.ok) throw statusError(response);
    return bytes;
  }
}

const SegmentAttributesSchema = z
  .object({
    checksum: z.string().regex(/^[a-fA-F0-9]{32}$/),
    sizeInBytes: z.number().int().min(0),
    url: z.url(),
  })
  .loose();

function validateRequest(raw: StoreReportRequest): StoreReportRequest {
  AppleAnalyticsAccountIdentitySchema.parse(raw.accountIdentity);
  DateSchema.parse(raw.startDate);
  DateSchema.parse(raw.endDate);
  if (raw.startDate > raw.endDate)
    throw new AppleStoreCollectorError(
      "App Store Connect startDate must not be after endDate",
      "configuration",
      false,
    );
  StoreReportCollectionInputSchema.parse({
    connectionId: "00000000-0000-4000-8000-000000000000",
    provider: appleAppStoreConnectProvider,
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

function appleReportName(kind: StoreReportKind): string {
  if (kind === "quality" || kind === "ratings")
    throw new AppleStoreCollectorError(
      "App Store Connect does not support this report kind",
      "configuration",
      false,
    );
  return reportNames[kind];
}

function normalizeSegment(
  request: StoreReportRequest,
  appId: string,
  body: string,
): { rowCount: number; points: StoreReportPoint[] } {
  let rows: Array<Record<string, string>>;
  try {
    rows = parse(body, {
      bom: true,
      columns: true,
      delimiter: "\t",
      relax_column_count: false,
      skip_empty_lines: true,
      trim: true,
    });
  } catch (error) {
    throw new AppleStoreCollectorError(
      "App Store Connect segment is not valid tabular data",
      "integrity",
      false,
      null,
      undefined,
      { cause: error },
    );
  }
  const points: StoreReportPoint[] = [];
  for (const row of rows) {
    if (row["App Apple Identifier"] !== appId)
      throw new AppleStoreCollectorError(
        "App Store Connect row belongs to a different app",
        "account_mismatch",
        false,
      );
    const date = row.Date;
    if (!date || !DateSchema.safeParse(date).success)
      throw integrity("row contains an invalid date");
    if (date < request.startDate || date > request.endDate)
      throw new AppleStoreCollectorError(
        "App Store Connect row is outside the requested window",
        "configuration",
        false,
      );
    if (request.reportKind === "downloads") {
      points.push(
        point(date, "store_downloads", "count", row.Counts, row, [
          "Download Type",
          "App Version",
          "Device",
          "Platform Version",
          "Source Type",
          "Page Type",
          "Territory",
        ]),
      );
    } else if (request.reportKind === "discovery") {
      points.push(
        point(date, discoveryMetric(row.Event), "count", row.Counts, row, [
          "Event",
          "Page Type",
          "Source Type",
          "Engagement Type",
          "Device",
          "Territory",
        ]),
      );
      if (row["Unique Counts"]?.trim()) {
        points.push(
          point(
            date,
            "store_unique_engagements",
            "count",
            row["Unique Counts"],
            row,
            [
              "Event",
              "Page Type",
              "Source Type",
              "Engagement Type",
              "Device",
              "Territory",
            ],
          ),
        );
      }
    } else {
      const dimensions = [
        "Purchase Type",
        "Content Name",
        "Device",
        "Territory",
      ];
      for (const [metric, unit, column] of [
        ["store_purchases", "count", "Purchases"],
        ["store_sales_usd", "usd", "Sales in USD"],
        ["store_proceeds_usd", "usd", "Proceeds in USD"],
        ["store_paying_users", "count", "Paying Users"],
      ] as const) {
        if (row[column]?.trim())
          points.push(point(date, metric, unit, row[column], row, dimensions));
      }
    }
  }
  return { rowCount: rows.length, points };
}

function point(
  date: string,
  metric: string,
  unit: "count" | "usd",
  rawValue: string | undefined,
  row: Record<string, string>,
  dimensionColumns: readonly string[],
): StoreReportPoint {
  const value = decimal(rawValue);
  const dimensions: Record<string, string> = { store: "apple_app_store" };
  for (const column of dimensionColumns) {
    const raw = row[column];
    if (raw !== undefined && raw !== "") dimensions[metricName(column)] = raw;
  }
  return { date, metric, unit, dimensions, value };
}

function discoveryMetric(event: string | undefined): string {
  if (event === "Impression") return "store_impressions";
  if (event === "Page View" || event === "Page view")
    return "store_product_page_views";
  return "store_engagements";
}

function decimal(value: string | undefined): string {
  const normalized = value?.trim().replaceAll(",", "");
  if (!normalized || !/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(normalized))
    throw integrity("row contains an invalid numeric value");
  return normalized;
}

function metricName(value: string): string {
  return value
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "_")
    .replaceAll(/^_|_$/g, "");
}

function apiHeaders(token: string): Record<string, string> {
  return { accept: "application/json", authorization: `Bearer ${token}` };
}

function assertSafeSegmentUrl(value: string): void {
  const url = new URL(value);
  const hostname = url.hostname.toLowerCase();
  const allowed = ["amazonaws.com", "apple.com", "applecdn.com"].some(
    (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`),
  );
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== "" ||
    isIP(hostname) !== 0 ||
    !allowed
  ) {
    throw new AppleStoreCollectorError(
      "App Store Connect returned an unsafe segment URL",
      "integrity",
      false,
    );
  }
}

async function readBoundedBody(
  response: Response,
  limit: number,
): Promise<string> {
  return (await readBoundedBytes(response, limit)).toString("utf8");
}

async function readBoundedBytes(
  response: Response,
  limit: number,
): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit)
    throw cardinality("response byte");
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw cardinality("response byte");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

function parseJson<T>(schema: z.ZodType<T>, body: string, subject: string): T {
  try {
    return schema.parse(JSON.parse(body));
  } catch (error) {
    throw new AppleStoreCollectorError(
      `App Store Connect returned an invalid ${subject}`,
      "integrity",
      false,
      null,
      undefined,
      { cause: error },
    );
  }
}

function statusError(response: Response): AppleStoreCollectorError {
  const status = response.status;
  const retryAt = parseRetryAt(response.headers.get("retry-after"));
  if (status === 401)
    return new AppleStoreCollectorError(
      "App Store Connect authentication failed",
      "authentication",
      false,
      null,
      status,
    );
  if (status === 403)
    return new AppleStoreCollectorError(
      "App Store Connect access is under-scoped or denied",
      "authorization_scope",
      false,
      null,
      status,
    );
  if (status === 404)
    return new AppleStoreCollectorError(
      "App Store Connect resource was not found",
      "account_mismatch",
      false,
      null,
      status,
    );
  if (status === 429)
    return new AppleStoreCollectorError(
      "App Store Connect rate limit reached",
      "rate_limit",
      true,
      retryAt,
      status,
    );
  return new AppleStoreCollectorError(
    `App Store Connect request failed with ${String(status)}`,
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

function cardinality(subject: string): AppleStoreCollectorError {
  return new AppleStoreCollectorError(
    `App Store Connect report exceeds the configured ${subject} limit`,
    "cardinality",
    false,
  );
}

function integrity(message: string, cause?: unknown): AppleStoreCollectorError {
  return new AppleStoreCollectorError(
    `App Store Connect ${message}`,
    "integrity",
    false,
    null,
    undefined,
    cause === undefined ? undefined : { cause },
  );
}

function normalizeCollectorError(error: unknown): AppleStoreCollectorError {
  return error instanceof AppleStoreCollectorError
    ? error
    : new AppleStoreCollectorError(
        "App Store Connect request failed",
        "outage",
        true,
        null,
        undefined,
        { cause: error },
      );
}
