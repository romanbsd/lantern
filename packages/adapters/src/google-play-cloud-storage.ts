import { createHash } from "node:crypto";
import {
  googlePlayCloudStorageProvider,
  googlePlayCloudStorageReadScope,
  parseGooglePlayCloudStorageAccountIdentity,
  StoreProceedsSnapshotSchema,
  storeProceedsDayMilliseconds,
  type StoreProceedsSnapshot,
  type StoreReportKind,
} from "@lantern/contracts";
import { decimalToSignedMicros } from "@lantern/core";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import { parse } from "csv-parse/sync";
import { unzipSync } from "fflate";
import { z } from "zod";
import { parseRetryAt } from "./http-retry-after.js";
import { observedCountryConversion } from "./play-observed-conversion.js";
import { isPlayCountryBucket } from "./play-country-bucket.js";
import { createGoogleServiceAccountTokenProvider } from "./google-auth.js";
import {
  StoreReportCollectorError,
  type StoreReport,
  type StoreReportPoint,
  type StoreReportRequest,
} from "./store-reports.js";

export {
  GooglePlayCloudStorageAccountIdentitySchema,
  googlePlayCloudStorageProvider,
  googlePlayCloudStorageReadScope,
} from "@lantern/contracts";

export const googlePlayExportNormalizationRevision =
  "google-play-cloud-storage-v4";
export const MAX_GOOGLE_PLAY_EXPORT_RAW_ARTIFACT_BYTES = 500 * 1_024;

const storageOrigin = "https://storage.googleapis.com";
const DateSchema = z.iso.date();
const ObjectSchema = z
  .object({
    name: z.string().min(1),
    generation: z.string().regex(/^[0-9]+$/),
    size: z.string().regex(/^[0-9]+$/),
    updated: z.iso.datetime({ offset: true }),
    md5Hash: z.string().min(1).optional(),
    crc32c: z.string().min(1).optional(),
    etag: z.string().min(1).optional(),
    contentEncoding: z.string().min(1).optional(),
  })
  .loose();
const ListSchema = z
  .object({
    items: z.array(ObjectSchema).optional(),
    nextPageToken: z.string().min(1).optional(),
  })
  .loose();

type ListedObject = z.infer<typeof ObjectSchema>;
type RawObject = ListedObject & { contentBase64: string };

export type GooglePlayCloudStorageAccessTokenProvider = {
  getAccessToken(): Promise<string>;
};

export class GooglePlayCloudStorageCollectorError extends StoreReportCollectorError {
  override readonly name = "GooglePlayCloudStorageCollectorError";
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
      googlePlayCloudStorageProvider,
      kind,
      retryable,
      retryAt,
      statusCode,
      options,
    );
  }
}

export function createGooglePlayCloudStorageTokenProvider(
  secretJson: string,
): GooglePlayCloudStorageAccessTokenProvider {
  return createGoogleServiceAccountTokenProvider(
    secretJson,
    [googlePlayCloudStorageReadScope],
    (phase, cause) =>
      new GooglePlayCloudStorageCollectorError(
        `Google Play export ${phase} failed`,
        phase,
        false,
        null,
        undefined,
        { cause },
      ),
  );
}

export class GooglePlayCloudStorageCollector {
  constructor(
    private readonly tokenProvider: GooglePlayCloudStorageAccessTokenProvider,
    private readonly timeoutMs = 30_000,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {}

  async verifyAccount(accountIdentity: string): Promise<void> {
    const { bucket, packageName } =
      parseGooglePlayCloudStorageAccountIdentity(accountIdentity);
    const token = await this.tokenProvider.getAccessToken();
    await this.listPage(
      bucket,
      `stats/installs/installs_${packageName}_`,
      token,
      null,
      1,
    );
  }

  async collect(raw: StoreReportRequest): Promise<StoreReport> {
    const request = validateRequest(raw);
    const { bucket, packageName } = parseGooglePlayCloudStorageAccountIdentity(
      request.accountIdentity,
    );
    const startedAt = Date.now();
    this.logger?.info(
      {
        eventType: "adapter.google_play_export.started",
        bucket,
        packageName,
        reportKind: request.reportKind,
        startDate: request.startDate,
        endDate: request.endDate,
      },
      "Google Play export collection started",
    );
    try {
      const token = await this.tokenProvider.getAccessToken();
      const listPages: unknown[] = [];
      const listed = new Map<string, ListedObject>();
      const generationByName = new Map<string, string>();
      let listingSegments = 0;
      for (const month of monthsBetween(request.startDate, request.endDate)) {
        const prefix = objectPrefix(request.reportKind, packageName, month);
        let pageToken: string | null = null;
        do {
          if (++listingSegments > request.segmentLimit)
            throw cardinality("listing page");
          const page = await this.listPage(
            bucket,
            prefix,
            token,
            pageToken,
            Math.min(100, request.segmentLimit),
          );
          listPages.push(page.raw);
          for (const item of page.value.items ?? []) {
            if (
              !allowedObjectName(
                request.reportKind,
                packageName,
                month,
                item.name,
              )
            )
              throw integrity(
                "Storage listing returned an object outside the requested prefix",
              );
            const key = `${item.name}#${item.generation}`;
            const previousGeneration = generationByName.get(item.name);
            if (
              previousGeneration !== undefined &&
              previousGeneration !== item.generation
            )
              throw integrity(
                "Storage listing contains conflicting object generations",
              );
            listed.set(key, item);
            generationByName.set(item.name, item.generation);
            if (listed.size > request.segmentLimit)
              throw cardinality("report object");
          }
          pageToken = page.value.nextPageToken ?? null;
        } while (pageToken);
      }

      let compressedBytes = 0;
      let decompressedBytes = 0;
      let rowCount = 0;
      const rawObjects: RawObject[] = [];
      const points: StoreReportPoint[] = [];
      const sourceTotals = new Map<
        string,
        StoreProceedsSnapshot["totals"][number]
      >();
      const sourcePartitions = new Map<string, Set<string>>();
      let sourceUpdatedAt: string | null = null;
      const objects = [...listed.values()].sort((left, right) => {
        const byName = left.name.localeCompare(right.name);
        if (byName !== 0) return byName;
        return BigInt(left.generation) < BigInt(right.generation) ? -1 : 1;
      });
      for (const item of objects) {
        const size = boundedInteger(item.size, "object size");
        if (compressedBytes + size > request.compressedByteLimit)
          throw cardinality("compressed byte");
        const { bytes, transcoded } = await this.download(bucket, item, token);
        compressedBytes += size;
        verifyObject(bytes, item, transcoded);
        rawObjects.push({ ...item, contentBase64: bytes.toString("base64") });
        sourceUpdatedAt = latestIso(sourceUpdatedAt, item.updated);

        const csvFiles = extractCsvFiles(
          item.name,
          bytes,
          request.decompressedByteLimit - decompressedBytes,
        );
        for (const csv of csvFiles) {
          decompressedBytes += csv.byteLength;
          if (decompressedBytes > request.decompressedByteLimit)
            throw cardinality("decompressed byte");
          const parsed = parseCsv(csv);
          validateHeaders(request.reportKind, parsed.headers);
          rowCount += parsed.rows.length;
          if (rowCount > request.rowLimit) throw cardinality("row");
          if (request.reportKind === "purchases") {
            for (const row of parsed.rows) {
              if (field(row, "Package ID") !== packageName) continue;
              const day = earningsDate(field(row, "Transaction Date"));
              if (day < request.startDate || day > request.endDate) continue;
              const currency = required(
                field(row, "Merchant Currency"),
                "Merchant Currency",
              );
              const amount = decimal(
                required(
                  field(row, "Amount (Merchant Currency)"),
                  "Amount (Merchant Currency)",
                ),
                "source proceeds",
              );
              let micros: bigint;
              try {
                micros = decimalToSignedMicros(amount);
              } catch (error) {
                throw integrity(
                  "Source proceeds cannot be represented as integer micros",
                  error,
                );
              }
              const key = `${day}:${currency}`;
              const partitions = sourcePartitions.get(key) ?? new Set<string>();
              partitions.add(
                required(field(row, "Transaction Type"), "Transaction Type"),
              );
              sourcePartitions.set(key, partitions);
              const previous = sourceTotals.get(key);
              sourceTotals.set(key, {
                day,
                currency,
                rowCount: (previous?.rowCount ?? 0) + 1,
                partitionCount: partitions.size,
                valueMicros: (
                  BigInt(previous?.valueMicros ?? "0") + micros
                ).toString(),
              });
            }
          }
          points.push(
            ...normalizeRows(
              request.reportKind,
              parsed.rows,
              packageName,
              request.startDate,
              request.endDate,
            ),
          );
        }
      }
      const normalizedPoints = coalescePoints(
        points,
        request.reportKind === "purchases",
      );
      const derived =
        request.reportKind === "discovery"
          ? observedCountryConversion(
              normalizedPoints,
              new Date().toISOString().slice(0, 10),
            )
          : [];
      const rawBody = JSON.stringify({
        listPages,
        objects: rawObjects,
        ...(derived.length
          ? {
              normalization: {
                revision: googlePlayExportNormalizationRevision,
                method: "sum_disjoint_country_counts_then_divide_v1",
                coverage:
                  "Observed exported countries only; omitted or privacy-suppressed populations remain unknown.",
                derivedDays: [...new Set(derived.map((p) => p.date))],
              },
            }
          : {}),
      });
      if (
        Buffer.byteLength(rawBody, "utf8") >
        MAX_GOOGLE_PLAY_EXPORT_RAW_ARTIFACT_BYTES
      )
        throw cardinality("raw artifact byte");
      const report: StoreReport = {
        provider: googlePlayCloudStorageProvider,
        accountIdentity: request.accountIdentity,
        request,
        rawBody,
        rowCount,
        sourceUpdatedAt,
        normalizationRevision: googlePlayExportNormalizationRevision,
        sensitivity:
          request.reportKind === "purchases" ? "confidential" : "internal",
        points: [...normalizedPoints, ...derived],
        ...(request.reportKind === "purchases"
          ? {
              proceedsSnapshot: StoreProceedsSnapshotSchema.parse({
                version: 1,
                from: request.startDate,
                to: new Date(
                  Date.parse(request.endDate) + storeProceedsDayMilliseconds,
                )
                  .toISOString()
                  .slice(0, 10),
                sourcePartCount: objects.length,
                totals: [...sourceTotals.values()].sort((a, b) =>
                  `${a.day}:${a.currency}`.localeCompare(
                    `${b.day}:${b.currency}`,
                  ),
                ),
              }),
            }
          : {}),
      };
      this.logger?.info(
        {
          eventType: "adapter.google_play_export.completed",
          bucket,
          packageName,
          reportKind: request.reportKind,
          durationMs: Date.now() - startedAt,
          objectCount: objects.length,
          rowCount,
          pointCount: report.points.length,
        },
        "Google Play export collection completed",
      );
      return report;
    } catch (error) {
      const normalized = normalizeCollectorError(error);
      this.logger?.error(
        {
          err: normalizeError(normalized),
          eventType: "adapter.google_play_export.failed",
          bucket,
          packageName,
          reportKind: request.reportKind,
          durationMs: Date.now() - startedAt,
          kind: normalized.kind,
          retryable: normalized.retryable,
        },
        "Google Play export collection failed",
      );
      throw normalized;
    }
  }

  private async listPage(
    bucket: string,
    prefix: string,
    token: string,
    pageToken: string | null,
    maxResults: number,
  ): Promise<{ value: z.infer<typeof ListSchema>; raw: unknown }> {
    const url = new URL(
      `/storage/v1/b/${encodeURIComponent(bucket)}/o`,
      storageOrigin,
    );
    url.searchParams.set("prefix", prefix);
    url.searchParams.set("maxResults", String(maxResults));
    url.searchParams.set(
      "fields",
      "items(name,generation,size,updated,md5Hash,crc32c,etag,contentEncoding),nextPageToken",
    );
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const response = await this.request(url, token);
    const raw = await readBoundedJson(response, 256 * 1_024);
    const parsed = ListSchema.safeParse(raw.value);
    if (!parsed.success)
      throw integrity(
        "Google Cloud Storage returned an invalid object listing",
        parsed.error,
      );
    return { value: parsed.data, raw: raw.body };
  }

  private async download(
    bucket: string,
    item: ListedObject,
    token: string,
  ): Promise<{ bytes: Buffer; transcoded: boolean }> {
    const object = encodeURIComponent(item.name);
    const url = new URL(
      `/download/storage/v1/b/${encodeURIComponent(bucket)}/o/${object}`,
      storageOrigin,
    );
    url.searchParams.set("alt", "media");
    url.searchParams.set("generation", item.generation);
    url.searchParams.set("ifGenerationMatch", item.generation);
    const response = await this.request(url, token, true);
    const transcoded =
      item.contentEncoding === "gzip" &&
      response.headers.get("content-encoding") === null;
    const declared = response.headers.get("content-length");
    if (
      declared &&
      !transcoded &&
      boundedInteger(declared, "content length") > Number(item.size)
    )
      throw integrity("Downloaded object is larger than its listed size");
    return {
      bytes: Buffer.from(await response.arrayBuffer()),
      transcoded,
    };
  }

  private async request(
    url: URL,
    token: string,
    generationPinned = false,
  ): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchImplementation(url, {
        headers: {
          authorization: `Bearer ${token}`,
          "accept-encoding": "identity",
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new GooglePlayCloudStorageCollectorError(
        "Google Cloud Storage request failed",
        "outage",
        true,
        null,
        undefined,
        { cause: error },
      );
    }
    if (!response.ok) throw statusError(response, generationPinned);
    return response;
  }
}

function validateRequest(request: StoreReportRequest): StoreReportRequest {
  parseGooglePlayCloudStorageAccountIdentity(request.accountIdentity);
  try {
    DateSchema.parse(request.startDate);
    DateSchema.parse(request.endDate);
  } catch (error) {
    throw new GooglePlayCloudStorageCollectorError(
      "Export request requires valid ISO dates",
      "configuration",
      false,
      null,
      undefined,
      { cause: error },
    );
  }
  if (request.startDate > request.endDate)
    throw new GooglePlayCloudStorageCollectorError(
      "Collection startDate must not exceed endDate",
      "configuration",
      false,
    );
  if (
    !["downloads", "discovery", "purchases", "ratings"].includes(
      request.reportKind,
    )
  )
    throw new GooglePlayCloudStorageCollectorError(
      "Unsupported Google Play export report kind",
      "configuration",
      false,
    );
  for (const [name, value] of Object.entries({
    rowLimit: request.rowLimit,
    segmentLimit: request.segmentLimit,
    compressedByteLimit: request.compressedByteLimit,
    decompressedByteLimit: request.decompressedByteLimit,
  }))
    if (!Number.isSafeInteger(value) || value < 1)
      throw new GooglePlayCloudStorageCollectorError(
        `${name} must be a positive safe integer`,
        "configuration",
        false,
      );
  return request;
}

function objectPrefix(
  kind: StoreReportKind,
  packageName: string,
  month: string,
): string {
  if (kind === "downloads")
    return `stats/installs/installs_${packageName}_${month}_country`;
  if (kind === "discovery")
    return `stats/store_performance/store_performance_${packageName}_${month}_country`;
  if (kind === "ratings")
    return `stats/ratings/ratings_${packageName}_${month}_country`;
  return `earnings/earnings_${month}`;
}

function allowedObjectName(
  kind: StoreReportKind,
  packageName: string,
  month: string,
  name: string,
): boolean {
  const prefix = objectPrefix(kind, packageName, month);
  if (kind !== "purchases") return name === `${prefix}.csv`;
  return (
    name === `${prefix}.zip` ||
    (name.startsWith(`${prefix}_`) && name.endsWith(".zip"))
  );
}

function monthsBetween(startDate: string, endDate: string): string[] {
  const [startYear, startMonth] = startDate.split("-").map(Number);
  const [endYear, endMonth] = endDate.split("-").map(Number);
  const result: string[] = [];
  let year = startYear ?? 0;
  let month = startMonth ?? 0;
  while (
    year < (endYear ?? 0) ||
    (year === endYear && month <= (endMonth ?? 0))
  ) {
    result.push(
      `${year.toString().padStart(4, "0")}${month.toString().padStart(2, "0")}`,
    );
    month += 1;
    if (month === 13) {
      year += 1;
      month = 1;
    }
  }
  return result;
}

function extractCsvFiles(
  name: string,
  bytes: Buffer,
  remainingByteLimit: number,
): Buffer[] {
  if (!name.endsWith(".zip")) return [bytes];
  let files: Record<string, Uint8Array>;
  try {
    let selectedBytes = 0;
    files = unzipSync(bytes, {
      filter: (file) => {
        if (!file.name.toLowerCase().endsWith(".csv")) return false;
        selectedBytes += file.originalSize;
        if (selectedBytes > remainingByteLimit)
          throw cardinality("decompressed byte");
        return true;
      },
    });
  } catch (error) {
    if (error instanceof GooglePlayCloudStorageCollectorError) throw error;
    throw integrity("Google Play earnings archive is invalid", error);
  }
  const csv = Object.entries(files)
    .filter(([entry]) => entry.toLowerCase().endsWith(".csv"))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, content]) => Buffer.from(content));
  if (csv.length === 0)
    throw integrity("Google Play earnings archive contains no CSV file");
  return csv;
}

function parseCsv(bytes: Buffer): {
  headers: string[];
  rows: Record<string, string>[];
} {
  const text = decodeUtf16(bytes);
  try {
    let headers: string[] = [];
    const rows: Record<string, string>[] = parse(text, {
      bom: true,
      columns: (rawHeaders: string[]) => {
        headers = rawHeaders.map((header) => header.trim());
        if (new Set(headers).size !== headers.length)
          throw new Error("duplicate CSV header");
        return headers;
      },
      relax_column_count: false,
      skip_empty_lines: true,
      trim: true,
    });
    return { headers, rows };
  } catch (error) {
    throw integrity("Google Play export CSV is invalid", error);
  }
}

function validateHeaders(kind: StoreReportKind, headers: string[]): void {
  const includes = (...names: string[]) =>
    names.some((name) => headers.includes(name));
  const requiredGroups: string[][] =
    kind === "purchases"
      ? [
          ["Transaction Date"],
          ["Transaction Type"],
          ["Package ID"],
          ["Merchant Currency"],
          ["Amount (Merchant Currency)"],
        ]
      : [
          ["Date"],
          ["Package Name", "Package name"],
          kind === "downloads"
            ? [
                "Daily User Installs",
                "Daily User Uninstalls",
                "Installs on active devices",
              ]
            : kind === "discovery"
              ? [
                  "Store listing acquisitions",
                  "Store Listing Acquisitions",
                  "Store listing visitors",
                  "Store Listing Visitors",
                  "Store listing conversion rate",
                  "Store Listing Conversion Rate",
                ]
              : ["Daily Average Rating", "Total Average Rating"],
        ];
  if (requiredGroups.some((group) => !includes(...group)))
    throw integrity("Google Play export CSV lacks required named columns");
}

function decodeUtf16(bytes: Buffer): string {
  if (bytes.length < 2) throw integrity("Google Play export CSV is empty");
  let encoding: "utf-16le" | "utf-16be";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = "utf-16le";
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = "utf-16be";
  else {
    let zeroOdd = 0;
    const sample = Math.min(bytes.length, 200);
    for (let index = 1; index < sample; index += 2)
      if (bytes[index] === 0) zeroOdd += 1;
    if (zeroOdd < Math.floor(sample / 8))
      throw integrity("Google Play export CSV is not UTF-16");
    encoding = "utf-16le";
  }
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch (error) {
    throw integrity("Google Play export CSV has invalid UTF-16", error);
  }
}

function normalizeRows(
  kind: StoreReportKind,
  rows: Record<string, string>[],
  packageName: string,
  startDate: string,
  endDate: string,
): StoreReportPoint[] {
  if (kind === "purchases")
    return normalizeEarnings(rows, packageName, startDate, endDate);
  const points: StoreReportPoint[] = [];
  for (const row of rows) {
    const rowPackage = field(row, "Package Name", "Package name");
    if (rowPackage !== packageName)
      throw new GooglePlayCloudStorageCollectorError(
        "Application-specific export contains another package",
        "account_mismatch",
        false,
      );
    const date = requiredDate(field(row, "Date"));
    if (date < startDate || date > endDate) continue;
    const country = field(row, "Country", "Country/region", "Country / region");
    if (kind === "discovery" && (!country || !isPlayCountryBucket(country)))
      throw integrity(
        "Discovery export requires disjoint country rows, not mixed totals or unknown population labels",
      );
    const dimensions = {
      store: "google_play",
      ...(country ? { country } : {}),
    };
    if (kind === "downloads") {
      addPoint(
        points,
        date,
        "store_daily_user_installs",
        "count",
        dimensions,
        field(row, "Daily User Installs"),
      );
      addPoint(
        points,
        date,
        "store_daily_user_uninstalls",
        "count",
        dimensions,
        field(row, "Daily User Uninstalls"),
      );
      addPoint(
        points,
        date,
        "store_active_device_installs",
        "count",
        dimensions,
        field(row, "Installs on active devices"),
      );
    } else if (kind === "discovery") {
      addPoint(
        points,
        date,
        "store_listing_acquisitions",
        "count",
        dimensions,
        field(row, "Store listing acquisitions", "Store Listing Acquisitions"),
      );
      addPoint(
        points,
        date,
        "store_listing_visitors",
        "count",
        dimensions,
        field(row, "Store listing visitors", "Store Listing Visitors"),
      );
      addPoint(
        points,
        date,
        "store_listing_conversion_rate",
        "ratio",
        dimensions,
        field(
          row,
          "Store listing conversion rate",
          "Store Listing Conversion Rate",
        ),
      );
    } else {
      addPoint(
        points,
        date,
        "store_daily_average_rating",
        "score",
        dimensions,
        field(row, "Daily Average Rating"),
      );
      addPoint(
        points,
        date,
        "store_total_average_rating",
        "score",
        dimensions,
        field(row, "Total Average Rating"),
      );
    }
  }
  return points;
}

function normalizeEarnings(
  rows: Record<string, string>[],
  packageName: string,
  startDate: string,
  endDate: string,
): StoreReportPoint[] {
  const points: StoreReportPoint[] = [];
  for (const row of rows) {
    if (field(row, "Package ID") !== packageName) continue;
    const date = earningsDate(field(row, "Transaction Date"));
    if (date < startDate || date > endDate) continue;
    const currency = required(
      field(row, "Merchant Currency"),
      "Merchant Currency",
    );
    const transactionType = required(
      field(row, "Transaction Type"),
      "Transaction Type",
    );
    addPoint(
      points,
      date,
      "store_proceeds",
      "currency",
      { store: "google_play", currency, transaction_type: transactionType },
      field(row, "Amount (Merchant Currency)"),
    );
  }
  return points;
}

function addPoint(
  points: StoreReportPoint[],
  date: string,
  metric: string,
  unit: StoreReportPoint["unit"],
  dimensions: Record<string, string>,
  rawValue: string | undefined,
): void {
  if (rawValue === undefined || rawValue === "") return;
  const value = decimal(rawValue, metric);
  points.push({ date, metric, unit, dimensions, value });
}

function coalescePoints(
  points: StoreReportPoint[],
  additive: boolean,
): StoreReportPoint[] {
  const values = new Map<string, StoreReportPoint>();
  for (const point of points) {
    const key = `${point.date}\0${point.metric}\0${point.unit}\0${JSON.stringify(point.dimensions)}`;
    const prior = values.get(key);
    if (!prior) values.set(key, point);
    else if (additive)
      values.set(key, {
        ...prior,
        value: addDecimals(prior.value, point.value),
      });
    else if (prior.value !== point.value)
      throw integrity("Google Play export contains conflicting aggregate rows");
  }
  return [...values.values()].sort((left, right) =>
    `${left.date}:${left.metric}:${JSON.stringify(left.dimensions)}`.localeCompare(
      `${right.date}:${right.metric}:${JSON.stringify(right.dimensions)}`,
    ),
  );
}

function field(
  row: Record<string, string>,
  ...names: string[]
): string | undefined {
  for (const name of names) if (row[name] !== undefined) return row[name];
  return undefined;
}

function required(value: string | undefined, name: string): string {
  if (!value) throw integrity(`Google Play export row lacks ${name}`);
  return value;
}

function requiredDate(value: string | undefined): string {
  const parsed = DateSchema.safeParse(value);
  if (!parsed.success)
    throw integrity("Google Play export row has an invalid Date", parsed.error);
  return parsed.data;
}

function earningsDate(value: string | undefined): string {
  const match =
    /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ([0-9]{1,2}), ([0-9]{4})$/.exec(
      value ?? "",
    );
  if (!match)
    throw integrity("Google Play earnings row has an invalid Transaction Date");
  const day = match[2];
  const year = match[3];
  if (!day || !year)
    throw integrity("Google Play earnings row has an invalid Transaction Date");
  const month =
    [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ].indexOf(match[1] ?? "") + 1;
  return requiredDate(
    `${year}-${String(month).padStart(2, "0")}-${String(Number(day)).padStart(2, "0")}`,
  );
}

function decimal(value: string, label: string): string {
  const normalized = value.replaceAll(",", "").trim();
  if (!/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(normalized))
    throw integrity(`Google Play export ${label} is not a decimal`);
  const negative = normalized.startsWith("-");
  const unsigned = negative ? normalized.slice(1) : normalized;
  const [whole = "0", fraction = ""] = unsigned.split(".");
  const canonicalWhole = whole.replace(/^0+(?=[0-9])/, "");
  const canonicalFraction = fraction.replace(/0+$/, "");
  const canonical = canonicalFraction
    ? `${canonicalWhole}.${canonicalFraction}`
    : canonicalWhole;
  return negative && canonical !== "0" ? `-${canonical}` : canonical;
}

function addDecimals(left: string, right: string): string {
  const scale = Math.max(
    left.split(".")[1]?.length ?? 0,
    right.split(".")[1]?.length ?? 0,
  );
  const integer = (value: string) => {
    const negative = value.startsWith("-");
    const unsigned = negative ? value.slice(1) : value;
    const [whole = "0", fraction = ""] = unsigned.split(".");
    const result = BigInt(`${whole}${fraction.padEnd(scale, "0")}`);
    return negative ? -result : result;
  };
  const total = integer(left) + integer(right);
  const negative = total < 0n;
  const digits = (negative ? -total : total)
    .toString()
    .padStart(scale + 1, "0");
  const raw =
    scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  return decimal(`${negative ? "-" : ""}${raw}`, "sum");
}

function verifyObject(
  bytes: Buffer,
  item: ListedObject,
  transcoded: boolean,
): void {
  // GCS explicitly removes Content-Encoding and Content-Length when it
  // decompressively transcodes a gzip-encoded object. Stored size/checksums
  // describe the compressed representation and cannot validate these bytes.
  if (transcoded) return;
  if (bytes.byteLength !== boundedInteger(item.size, "object size"))
    throw integrity("Downloaded object size does not match its listing");
  if (item.md5Hash) {
    const digest = createHash("md5").update(bytes).digest("base64");
    if (digest !== item.md5Hash)
      throw integrity("Downloaded object MD5 does not match its listing");
  }
  if (item.crc32c && crc32cBase64(bytes) !== item.crc32c)
    throw integrity("Downloaded object CRC32C does not match its listing");
}

const crc32cTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1)
    value = value & 1 ? 0x82f63b78 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32cBase64(bytes: Buffer): string {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    const tableValue = crc32cTable[(crc ^ byte) & 0xff];
    if (tableValue === undefined) throw new Error("CRC32C table lookup failed");
    crc = tableValue ^ (crc >>> 8);
  }
  const output = Buffer.allocUnsafe(4);
  output.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return output.toString("base64");
}

function boundedInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0)
    throw integrity(`Google Cloud Storage ${label} is invalid`);
  return parsed;
}

async function readBoundedJson(
  response: Response,
  limit: number,
): Promise<{ body: string; value: unknown }> {
  const declared = response.headers.get("content-length");
  if (declared && boundedInteger(declared, "content length") > limit)
    throw cardinality("listing byte");
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > limit)
    throw cardinality("listing byte");
  try {
    return { body: text, value: JSON.parse(text) as unknown };
  } catch (error) {
    throw integrity("Google Cloud Storage returned invalid JSON", error);
  }
}

function statusError(
  response: Response,
  generationPinned: boolean,
): GooglePlayCloudStorageCollectorError {
  const status = response.status;
  const retryAt =
    status === 429 ? parseRetryAt(response.headers.get("retry-after")) : null;
  if (generationPinned && (status === 404 || status === 412))
    return new GooglePlayCloudStorageCollectorError(
      "Google Play export changed after listing; retry from a fresh listing",
      "integrity",
      true,
      null,
      status,
    );
  const [kind, retryable] =
    status === 401
      ? (["authentication", false] as const)
      : status === 403
        ? (["authorization_scope", false] as const)
        : status === 404
          ? (["configuration", false] as const)
          : status === 429
            ? (["rate_limit", true] as const)
            : status >= 500
              ? (["outage", true] as const)
              : (["configuration", false] as const);
  return new GooglePlayCloudStorageCollectorError(
    `Google Cloud Storage returned HTTP ${String(status)}`,
    kind,
    retryable,
    retryAt,
    status,
  );
}

function latestIso(left: string | null, right: string): string {
  return left === null || right > left ? right : left;
}

function integrity(
  message: string,
  cause?: unknown,
): GooglePlayCloudStorageCollectorError {
  return new GooglePlayCloudStorageCollectorError(
    message,
    "integrity",
    false,
    null,
    undefined,
    cause === undefined ? undefined : { cause },
  );
}

function cardinality(label: string): GooglePlayCloudStorageCollectorError {
  return new GooglePlayCloudStorageCollectorError(
    `Google Play export ${label} limit exceeded`,
    "cardinality",
    false,
  );
}

function normalizeCollectorError(
  error: unknown,
): GooglePlayCloudStorageCollectorError {
  if (error instanceof GooglePlayCloudStorageCollectorError) return error;
  return new GooglePlayCloudStorageCollectorError(
    "Google Play export response failed validation",
    "integrity",
    false,
    null,
    undefined,
    { cause: error },
  );
}
