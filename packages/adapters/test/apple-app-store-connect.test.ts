import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import {
  decodeJwt,
  decodeProtectedHeader,
  exportPKCS8,
  generateKeyPair,
} from "jose";
import { describe, expect, it, vi } from "vitest";
import {
  AppleAppStoreConnectCollector,
  AppleStoreCollectorError,
  createAppleTokenProvider,
} from "../src/apple-app-store-connect.js";

const accountIdentity =
  "apps/1234567890/analyticsReportRequests/01234567-89ab-cdef-0123-456789abcdef";

describe("createAppleTokenProvider", () => {
  it("creates a short-lived ES256 App Store Connect token", async () => {
    const { privateKey } = await generateKeyPair("ES256", {
      extractable: true,
    });
    const provider = createAppleTokenProvider(
      JSON.stringify({
        issuerId: "10000000-0000-4000-8000-000000000001",
        keyId: "ABC123",
        privateKey: await exportPKCS8(privateKey),
      }),
      () => new Date("2026-09-04T12:00:00.000Z"),
    );
    const token = await provider.getToken();

    expect(decodeProtectedHeader(token)).toMatchObject({
      alg: "ES256",
      kid: "ABC123",
      typ: "JWT",
    });
    expect(decodeJwt(token)).toMatchObject({
      iss: "10000000-0000-4000-8000-000000000001",
      aud: "appstoreconnect-v1",
      iat: 1_788_523_200,
      exp: 1_788_523_800,
    });
  });

  it("rejects malformed secret JSON without exposing it", () => {
    expect(() => createAppleTokenProvider('{"privateKey":"secret"}')).toThrow(
      "credentials are invalid",
    );
  });
});

describe("AppleAppStoreConnectCollector", () => {
  it("verifies app binding, preserves exact segments, and normalizes by column name", async () => {
    const first = segment(
      [
        "Territory\tCounts\tDate\tApp Apple Identifier\tDownload Type\tDevice",
        "US\t2\t2026-09-01\t1234567890\tFirst-time download\tiPhone",
      ].join("\n"),
      "segment-1",
    );
    const second = segment(
      [
        "Date\tApp Apple Identifier\tCounts\tDownload Type\tTerritory",
        "2026-09-02\t1234567890\t3\tRedownload\tGB",
      ].join("\n"),
      "segment-2",
    );
    const requests: Array<{ url: string; authorization: string | null }> = [];
    const fetchMock = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        requests.push({ url, authorization: headers.get("authorization") });
        if (url.includes("/v1/apps/1234567890/analyticsReportRequests"))
          return jsonPage([
            { id: reportRequestId(), type: "analyticsReportRequests" },
          ]);
        if (url.includes(`/${reportRequestId()}/reports`))
          return jsonPage([
            {
              id: "report-downloads",
              type: "analyticsReports",
              attributes: { name: "App Downloads" },
            },
          ]);
        if (url.includes("/analyticsReports/report-downloads/instances"))
          return jsonPage([
            {
              id: "instance-1",
              type: "analyticsReportInstances",
              attributes: { processingDate: "2026-09-03" },
            },
          ]);
        if (url.includes("/analyticsReportInstances/instance-1/segments"))
          return jsonPage([first.resource, second.resource]);
        if (url === first.url) return new Response(first.bytes);
        if (url === second.url) return new Response(second.bytes);
        throw new Error(`Unexpected request ${url}`);
      },
    );
    const collector = new AppleAppStoreConnectCollector(
      { getToken: async () => "signed-token" },
      1_000,
      fetchMock as unknown as typeof fetch,
    );

    const report = await collector.collect(request());

    expect(report.rowCount).toBe(2);
    expect(report.sourceUpdatedAt).toBe("2026-09-03T00:00:00.000Z");
    expect(report.points).toEqual([
      {
        date: "2026-09-01",
        metric: "store_downloads",
        unit: "count",
        value: "2",
        dimensions: {
          store: "apple_app_store",
          download_type: "First-time download",
          device: "iPhone",
          territory: "US",
        },
      },
      {
        date: "2026-09-02",
        metric: "store_downloads",
        unit: "count",
        value: "3",
        dimensions: {
          store: "apple_app_store",
          download_type: "Redownload",
          territory: "GB",
        },
      },
    ]);
    const raw = JSON.parse(report.rawBody) as {
      metadataBodies: string[];
      segments: Array<{ contentBase64: string }>;
    };
    expect(raw.metadataBodies).toHaveLength(4);
    expect(Buffer.from(raw.segments[0]!.contentBase64, "base64")).toEqual(
      first.bytes,
    );
    expect(
      requests
        .filter((item) => item.url.startsWith("https://api."))
        .every((item) => item.authorization === "Bearer signed-token"),
    ).toBe(true);
    expect(
      requests
        .filter((item) => item.url.includes("amazonaws.com"))
        .every((item) => item.authorization === null),
    ).toBe(true);
  });

  it("rejects a report request that is not bound to the configured app", async () => {
    const collector = new AppleAppStoreConnectCollector(
      { getToken: async () => "token" },
      1_000,
      (async () =>
        jsonPage([
          { id: "different-request", type: "analyticsReportRequests" },
        ])) as typeof fetch,
    );

    await expect(collector.collect(request())).rejects.toMatchObject({
      kind: "account_mismatch",
      retryable: false,
    });
  });

  it("rejects private or unexpected segment download hosts before fetching", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/v1/apps/"))
        return jsonPage([
          { id: reportRequestId(), type: "analyticsReportRequests" },
        ]);
      if (url.includes("/reports"))
        return jsonPage([
          {
            id: "report-downloads",
            type: "analyticsReports",
            attributes: { name: "App Downloads" },
          },
        ]);
      if (url.includes("/instances"))
        return jsonPage([
          {
            id: "instance-1",
            type: "analyticsReportInstances",
            attributes: { processingDate: "2026-09-03" },
          },
        ]);
      return jsonPage([
        {
          id: "segment-1",
          type: "analyticsReportSegments",
          attributes: {
            checksum: "0".repeat(32),
            sizeInBytes: 1,
            url: "https://127.0.0.1/internal",
          },
        },
      ]);
    });
    const collector = new AppleAppStoreConnectCollector(
      { getToken: async () => "token" },
      1_000,
      fetchMock as unknown as typeof fetch,
    );

    await expect(collector.collect(request())).rejects.toMatchObject({
      kind: "integrity",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("rejects checksum mismatches and cross-app rows", async () => {
    const wrong = segment(
      "Date\tApp Apple Identifier\tCounts\n2026-09-01\t999\t1",
      "segment-wrong",
    );
    const fetchMock = fixtureFetch(wrong);
    const collector = new AppleAppStoreConnectCollector(
      { getToken: async () => "token" },
      1_000,
      fetchMock,
    );
    await expect(collector.collect(request())).rejects.toBeInstanceOf(
      AppleStoreCollectorError,
    );
    await expect(collector.collect(request())).rejects.toMatchObject({
      kind: "account_mismatch",
    });
  });

  it("normalizes discovery events and optional unique counts", async () => {
    const item = segment(
      [
        "Date\tApp Apple Identifier\tEvent\tCounts\tUnique Counts\tTerritory",
        "2026-09-01\t1234567890\tImpression\t10\t8\tUS",
        "2026-09-02\t1234567890\tPage View\t4\t\tGB",
        "2026-09-03\t1234567890\tTap\t2\t1\tCA",
      ].join("\n"),
      "discovery",
    );
    const report = await collectorForFixture("discovery", item).collect({
      ...request(),
      reportKind: "discovery",
    });
    expect(report.points.map((point) => point.metric)).toEqual([
      "store_impressions",
      "store_unique_engagements",
      "store_product_page_views",
      "store_engagements",
      "store_unique_engagements",
    ]);
  });

  it("normalizes only present purchase metrics without inventing zeroes", async () => {
    const item = segment(
      [
        "Date\tApp Apple Identifier\tPurchases\tSales in USD\tProceeds in USD\tPaying Users\tTerritory",
        "2026-09-01\t1234567890\t2\t3.50\t2.10\t\tUS",
      ].join("\n"),
      "purchases",
    );
    const report = await collectorForFixture("purchases", item).collect({
      ...request(),
      reportKind: "purchases",
    });
    expect(
      report.points.map(({ metric, unit, value }) => ({ metric, unit, value })),
    ).toEqual([
      { metric: "store_purchases", unit: "count", value: "2" },
      { metric: "store_sales_usd", unit: "usd", value: "3.50" },
      { metric: "store_proceeds_usd", unit: "usd", value: "2.10" },
    ]);
  });

  it.each([
    [401, "authentication", false],
    [403, "authorization_scope", false],
    [404, "account_mismatch", false],
    [429, "rate_limit", true],
    [500, "outage", true],
    [400, "configuration", false],
  ] as const)("classifies HTTP %i as %s", async (status, kind, retryable) => {
    const collector = new AppleAppStoreConnectCollector(
      { getToken: async () => "token" },
      1_000,
      (async () =>
        new Response("failure", {
          status,
          headers: status === 429 ? { "retry-after": "2" } : undefined,
        })) as typeof fetch,
    );
    const error = await collector
      .collect(request())
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind, retryable, statusCode: status });
    if (status === 429)
      expect((error as AppleStoreCollectorError).retryAt).toBeInstanceOf(Date);
  });

  it("rejects pagination that leaves Apple's API origin", async () => {
    const collector = new AppleAppStoreConnectCollector(
      { getToken: async () => "token" },
      1_000,
      (async () =>
        Response.json({
          data: [],
          links: { next: "https://evil.example/steal" },
        })) as typeof fetch,
    );
    await expect(collector.collect(request())).rejects.toMatchObject({
      kind: "integrity",
    });
  });

  it.each([
    ["declared size", { sizeInBytes: 999 }],
    ["checksum", { checksum: "0".repeat(32) }],
  ])("rejects a segment with a bad %s", async (_label, override) => {
    const item = segment(
      "Date\tApp Apple Identifier\tCounts\n2026-09-01\t1234567890\t1",
      "bad-metadata",
    );
    Object.assign(item.resource.attributes, override);
    await expect(
      collectorForFixture("downloads", item).collect(request()),
    ).rejects.toMatchObject({ kind: "integrity", retryable: false });
  });

  it("supports a health-only binding verification", async () => {
    const fetchMock = vi.fn(async () =>
      jsonPage([{ id: reportRequestId(), type: "analyticsReportRequests" }]),
    );
    const collector = new AppleAppStoreConnectCollector(
      { getToken: async () => "token" },
      1_000,
      fetchMock as unknown as typeof fetch,
    );
    await expect(
      collector.verifyAccount(accountIdentity),
    ).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("records an empty finalized window as no data", async () => {
    const fetchImplementation = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/v1/apps/"))
        return jsonPage([
          { id: reportRequestId(), type: "analyticsReportRequests" },
        ]);
      if (url.includes("/reports"))
        return jsonPage([
          {
            id: "report-downloads",
            type: "analyticsReports",
            attributes: { name: "App Downloads" },
          },
        ]);
      return jsonPage([]);
    }) as typeof fetch;
    const report = await new AppleAppStoreConnectCollector(
      { getToken: async () => "token" },
      1_000,
      fetchImplementation,
    ).collect(request());
    expect(report).toMatchObject({
      rowCount: 0,
      sourceUpdatedAt: null,
      points: [],
    });
  });

  it.each([
    [
      "invalid date",
      "Date\tApp Apple Identifier\tCounts\nnot-a-date\t1234567890\t1",
      "integrity",
    ],
    [
      "out-of-window date",
      "Date\tApp Apple Identifier\tCounts\n2026-08-01\t1234567890\t1",
      "configuration",
    ],
    [
      "invalid number",
      "Date\tApp Apple Identifier\tCounts\n2026-09-01\t1234567890\tunknown",
      "integrity",
    ],
  ])("rejects a row with %s", async (_label, body, kind) => {
    const item = segment(body, "bad-row");
    await expect(
      collectorForFixture("downloads", item).collect(request()),
    ).rejects.toMatchObject({ kind, retryable: false });
  });

  it("rejects invalid gzip content even when its metadata is consistent", async () => {
    const item = segment("ignored", "not-gzip");
    item.bytes = Buffer.from("not gzip");
    item.resource.attributes.sizeInBytes = item.bytes.byteLength;
    item.resource.attributes.checksum = createHash("md5")
      .update(item.bytes)
      .digest("hex");
    await expect(
      collectorForFixture("downloads", item).collect(request()),
    ).rejects.toMatchObject({ kind: "integrity" });
  });

  it("rejects more rows than the request permits", async () => {
    const item = segment(
      [
        "Date\tApp Apple Identifier\tCounts",
        "2026-09-01\t1234567890\t1",
        "2026-09-02\t1234567890\t1",
      ].join("\n"),
      "too-many-rows",
    );
    await expect(
      collectorForFixture("downloads", item).collect({
        ...request(),
        rowLimit: 1,
      }),
    ).rejects.toMatchObject({ kind: "cardinality" });
  });

  it("rejects a missing named report instead of guessing", async () => {
    const fetchImplementation = (async (input: string | URL | Request) => {
      const url = String(input);
      return url.includes("/v1/apps/")
        ? jsonPage([{ id: reportRequestId(), type: "analyticsReportRequests" }])
        : jsonPage([]);
    }) as typeof fetch;
    await expect(
      new AppleAppStoreConnectCollector(
        { getToken: async () => "token" },
        1_000,
        fetchImplementation,
      ).collect(request()),
    ).rejects.toMatchObject({ kind: "configuration" });
  });
});

function request() {
  return {
    accountIdentity,
    reportKind: "downloads" as const,
    startDate: "2026-09-01",
    endDate: "2026-09-03",
    rowLimit: 100,
    segmentLimit: 10,
    compressedByteLimit: 100_000,
    decompressedByteLimit: 100_000,
  };
}

function reportRequestId(): string {
  return accountIdentity.split("/").at(-1)!;
}

function segment(body: string, id: string) {
  const bytes = gzipSync(body);
  const url = `https://lantern-fixtures.s3.amazonaws.com/${id}.tsv.gz`;
  return {
    bytes,
    url,
    resource: {
      id,
      type: "analyticsReportSegments",
      attributes: {
        checksum: createHash("md5").update(bytes).digest("hex"),
        sizeInBytes: bytes.byteLength,
        url,
      },
    },
  };
}

function jsonPage(data: unknown[]): Response {
  return Response.json({ data, links: { next: null } });
}

function fixtureFetch(item: ReturnType<typeof segment>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/v1/apps/"))
      return jsonPage([
        { id: reportRequestId(), type: "analyticsReportRequests" },
      ]);
    if (url.includes(`/${reportRequestId()}/reports`))
      return jsonPage([
        {
          id: "report-downloads",
          type: "analyticsReports",
          attributes: { name: "App Downloads" },
        },
      ]);
    if (url.includes("/instances"))
      return jsonPage([
        {
          id: "instance-1",
          type: "analyticsReportInstances",
          attributes: { processingDate: "2026-09-03" },
        },
      ]);
    if (url.includes("/segments")) return jsonPage([item.resource]);
    if (url === item.url) return new Response(item.bytes);
    throw new Error(`Unexpected request ${url}`);
  }) as typeof fetch;
}

function collectorForFixture(
  kind: "downloads" | "discovery" | "purchases",
  item: ReturnType<typeof segment>,
): AppleAppStoreConnectCollector {
  const names = {
    downloads: "App Downloads",
    discovery: "App Store Discovery and Engagement",
    purchases: "App Store Purchases",
  };
  const fetchImplementation = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/v1/apps/"))
      return jsonPage([
        { id: reportRequestId(), type: "analyticsReportRequests" },
      ]);
    if (url.includes(`/${reportRequestId()}/reports`))
      return jsonPage([
        {
          id: `report-${kind}`,
          type: "analyticsReports",
          attributes: { name: names[kind] },
        },
      ]);
    if (url.includes("/instances"))
      return jsonPage([
        {
          id: "instance-1",
          type: "analyticsReportInstances",
          attributes: { processingDate: "2026-09-03" },
        },
      ]);
    if (url.includes("/segments")) return jsonPage([item.resource]);
    if (url === item.url) return new Response(item.bytes);
    throw new Error(`Unexpected request ${url}`);
  }) as typeof fetch;
  return new AppleAppStoreConnectCollector(
    { getToken: async () => "token" },
    1_000,
    fetchImplementation,
  );
}
