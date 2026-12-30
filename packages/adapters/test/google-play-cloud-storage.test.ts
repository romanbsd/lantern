import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { zipSync } from "fflate";
import { earningsArchive } from "./google-play-export-fixture.js";
import {
  GooglePlayCloudStorageCollector,
  GooglePlayCloudStorageCollectorError,
} from "../src/google-play-cloud-storage.js";

const accountIdentity =
  "buckets/pubsite_prod_rev_0123456789/applications/com.example.spore";

describe("GooglePlayCloudStorageCollector", () => {
  it.each(["", "not-a-date", "Feb 30, 2026"])(
    "refuses invalid raw transaction date %s via typed integrity",
    async (date) => {
      await expect(
        collector(
          exportFetch(
            "earnings/earnings_202609.zip",
            earningsArchive([`"${date}",Charge,com.example.spore,USD,10`]),
          ),
        ).collect(request("purchases")),
      ).rejects.toMatchObject({
        name: "GooglePlayCloudStorageCollectorError",
        kind: "integrity",
        retryable: false,
      });
    },
  );
  it("maps manifest schema errors to typed integrity and rejects invalid request dates before I/O", async () => {
    await expect(
      collector(
        exportFetch(
          "earnings/earnings_202609.zip",
          earningsArchive(['"Sep 1, 2026",Charge,com.example.spore,usd,10']),
        ),
      ).collect(request("purchases")),
    ).rejects.toMatchObject({ kind: "integrity", retryable: false });
    const fetchImplementation = vi.fn<typeof fetch>();
    await expect(
      collector(fetchImplementation).collect({
        ...request("purchases"),
        endDate: "bad",
      }),
    ).rejects.toMatchObject({ kind: "configuration", retryable: false });
    expect(fetchImplementation).not.toHaveBeenCalled();
  });
  it("audits raw source sums and partition counts independently of normalized coalescing", async () => {
    const report = await collector(
      exportFetch(
        "earnings/earnings_202609.zip",
        earningsArchive([
          '"Sep 1, 2026",Charge,com.example.spore,USD,9007199254740993.000001',
          '"Sep 1, 2026",Refund,com.example.spore,USD,-2',
          '"Sep 1, 2026",Charge,com.example.spore,USD,2',
          '"Sep 1, 2026",Charge,com.example.spore,EUR,0',
          '"Sep 3, 2026",Charge,com.example.spore,USD,999',
        ]),
      ),
    ).collect(request("purchases"));
    expect(report.proceedsSnapshot?.totals).toEqual([
      {
        day: "2026-09-01",
        currency: "EUR",
        rowCount: 1,
        partitionCount: 1,
        valueMicros: "0",
      },
      {
        day: "2026-09-01",
        currency: "USD",
        rowCount: 3,
        partitionCount: 2,
        valueMicros: "9007199254740993000001",
      },
    ]);
    expect(report.points).toHaveLength(3);
  });
  it("refuses two generations of one source object instead of double-counting them", async () => {
    const body = earningsArchive([]);
    const name = "earnings/earnings_202609.zip";
    const fetchImplementation = vi.fn<typeof fetch>(async () =>
      Response.json({
        items: [
          metadata(name, body),
          { ...metadata(name, body), generation: "8" },
        ],
      }),
    );
    await expect(
      collector(fetchImplementation).collect(request("purchases")),
    ).rejects.toMatchObject({ kind: "integrity", retryable: false });
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
  });
  it.each(["US", "Other"])(
    "preserves Country / region discovery bucket %s alongside other countries",
    async (country) => {
      const report = await collector(
        exportFetch(
          "stats/store_performance/store_performance_com.example.spore_202609_country.csv",
          utf16(
            [
              "Date,Package name,Country / region,Store listing acquisitions,Store listing visitors,Store listing conversion rate",
              `2026-09-01,com.example.spore,${country},2,20,0.1`,
              "2026-09-01,com.example.spore,GB,3,15,0.2",
            ].join("\n"),
          ),
        ),
      ).collect(request("discovery"));
      expect(report.points).toHaveLength(9);
      expect(report.points).toContainEqual(
        point(
          "2026-09-01",
          "store_listing_conversion_rate",
          "ratio",
          "0.1",
          country,
        ),
      );
      expect(report.points).toContainEqual(
        point(
          "2026-09-01",
          "store_listing_conversion_rate",
          "ratio",
          "0.2",
          "GB",
        ),
      );
    },
  );
  it.each(["ZZ", "EU", "ALL", ""])(
    "refuses unknown or overlapping country label %s",
    async (country) => {
      await expect(
        collector(
          exportFetch(
            "stats/store_performance/store_performance_com.example.spore_202609_country.csv",
            utf16(
              [
                "Date,Package name,Country / region,Store listing acquisitions,Store listing visitors,Store listing conversion rate",
                `2026-09-01,com.example.spore,${country},2,20,0.1`,
              ].join("\n"),
            ),
          ),
        ).collect(request("discovery")),
      ).rejects.toMatchObject({ kind: "integrity", retryable: false });
    },
  );
  it("downloads a generation-pinned UTF-16 install report and normalizes exact-package rows", async () => {
    const csv = utf16(
      [
        "Date,Package Name,Country,Daily User Installs,Daily User Uninstalls,Installs on active devices",
        "2026-09-01,com.example.spore,US,12,2,100",
        "2026-09-02,com.example.spore,GB,5,,80",
      ].join("\n"),
    );
    const fetchImplementation = exportFetch(
      "stats/installs/installs_com.example.spore_202609_country.csv",
      csv,
    );

    const report = await collector(fetchImplementation).collect(
      request("downloads"),
    );

    expect(report).toMatchObject({
      provider: "google-play-cloud-storage",
      rowCount: 2,
      normalizationRevision: "google-play-cloud-storage-v4",
      sensitivity: "internal",
      sourceUpdatedAt: "2026-09-04T10:00:00.000Z",
    });
    expect(report.points).toEqual([
      point("2026-09-01", "store_active_device_installs", "count", "100", "US"),
      point("2026-09-01", "store_daily_user_installs", "count", "12", "US"),
      point("2026-09-01", "store_daily_user_uninstalls", "count", "2", "US"),
      point("2026-09-02", "store_active_device_installs", "count", "80", "GB"),
      point("2026-09-02", "store_daily_user_installs", "count", "5", "GB"),
    ]);
    const downloadUrl = String(fetchImplementation.mock.calls[1]?.[0]);
    expect(downloadUrl).toContain("generation=7");
    expect(downloadUrl).toContain("ifGenerationMatch=7");
    const raw = JSON.parse(report.rawBody) as {
      objects: Array<{
        generation: string;
        md5Hash: string;
        contentBase64: string;
      }>;
    };
    expect(raw.objects[0]).toMatchObject({
      generation: "7",
      md5Hash: createHash("md5").update(csv).digest("base64"),
      contentBase64: csv.toString("base64"),
    });
  });

  it("accepts documented GCS decompressive transcoding", async () => {
    const body = utf16(
      "Date,Package Name,Country,Daily User Installs\n2026-09-01,com.example.spore,US,3",
    );
    const name = "stats/installs/installs_com.example.spore_202609_country.csv";
    const fetchImplementation = vi.fn<typeof fetch>(async (input) => {
      if (!String(input).includes("/download/"))
        return Response.json({
          items: [
            {
              ...metadata(name, body),
              size: "40",
              md5Hash: "stored-compressed-md5",
              contentEncoding: "gzip",
            },
          ],
        });
      return new Response(new Uint8Array(body));
    });

    const report = await collector(fetchImplementation).collect(
      request("downloads"),
    );

    expect(report.points).toContainEqual(
      point("2026-09-01", "store_daily_user_installs", "count", "3", "US"),
    );
    expect(report.rawBody).toContain('"contentEncoding":"gzip"');
  });

  it.each([
    [
      "discovery",
      "stats/store_performance/store_performance_com.example.spore_202609_country.csv",
      "Date,Package name,Country/region,Store listing acquisitions,Store listing visitors,Store listing conversion rate\n2026-09-01,com.example.spore,US,20,100,0.2",
      [
        point("2026-09-01", "store_listing_acquisitions", "count", "20", "US"),
        point(
          "2026-09-01",
          "store_listing_conversion_rate",
          "ratio",
          "0.2",
          "US",
        ),
        point("2026-09-01", "store_listing_visitors", "count", "100", "US"),
      ],
    ],
    [
      "ratings",
      "stats/ratings/ratings_com.example.spore_202609_country.csv",
      "Date,Package Name,Country,Daily Average Rating,Total Average Rating\n2026-09-01,com.example.spore,US,4.5,4.25",
      [
        point("2026-09-01", "store_daily_average_rating", "score", "4.5", "US"),
        point(
          "2026-09-01",
          "store_total_average_rating",
          "score",
          "4.25",
          "US",
        ),
      ],
    ],
  ] as const)(
    "normalizes %s country exports",
    async (kind, name, body, expected) => {
      const report = await collector(exportFetch(name, utf16(body))).collect(
        request(kind),
      );
      expect(report.points.slice(0, expected.length)).toEqual(expected);
      if (kind === "discovery") {
        expect(
          report.points.slice(expected.length).map((p) => p.value),
        ).toEqual(["100", "20", "0.2"]);
        expect(JSON.parse(report.rawBody).normalization.method).toBe(
          "sum_disjoint_country_counts_then_divide_v1",
        );
      } else expect(report.points).toHaveLength(expected.length);
    },
  );

  it("filters account-wide earnings to the bound package and preserves payout currencies", async () => {
    // The date contains a comma and therefore must be CSV quoted.
    const correctedCsv = utf16(
      [
        "Description,Transaction Date,Transaction Type,Package ID,Merchant Currency,Amount (Merchant Currency)",
        'a,"Sep 1, 2026",User charge,com.example.spore,EUR,10.25',
        'b,"Sep 1, 2026",User charge,com.example.other,EUR,999',
        'c,"Sep 1, 2026",User charge,com.example.spore,EUR,-1.25',
      ].join("\n"),
    );
    const archive = Buffer.from(zipSync({ "earnings.csv": correctedCsv }));
    const report = await collector(
      exportFetch("earnings/earnings_202609.zip", archive),
    ).collect(request("purchases"));

    expect(report.sensitivity).toBe("confidential");
    expect(report.rowCount).toBe(3);
    expect(report.proceedsSnapshot).toEqual({
      version: 1,
      from: "2026-09-01",
      to: "2026-09-03",
      sourcePartCount: 1,
      totals: [
        {
          day: "2026-09-01",
          currency: "EUR",
          rowCount: 2,
          partitionCount: 1,
          valueMicros: "9000000",
        },
      ],
    });
    expect(report.points).toEqual([
      {
        date: "2026-09-01",
        metric: "store_proceeds",
        unit: "currency",
        dimensions: {
          store: "google_play",
          currency: "EUR",
          transaction_type: "User charge",
        },
        value: "9",
      },
    ]);
    expect(report.rawBody).toContain("contentBase64");
  });

  it.each(["", "1.0000001"])(
    "rejects missing or unrepresentable source money %s",
    async (amount) => {
      await expect(
        collector(
          exportFetch(
            "earnings/earnings_202609.zip",
            earningsArchive([
              `"Sep 1, 2026",Charge,com.example.spore,USD,${amount}`,
            ]),
          ),
        ).collect(request("purchases")),
      ).rejects.toMatchObject({ kind: "integrity", retryable: false });
    },
  );

  it("treats an absent monthly object as unknown, not zero", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async () =>
      Response.json({}),
    );
    const report = await collector(fetchImplementation).collect(
      request("downloads"),
    );
    expect(report).toMatchObject({
      rowCount: 0,
      points: [],
      sourceUpdatedAt: null,
    });
    const emptyEarnings = await collector(fetchImplementation).collect(
      request("purchases"),
    );
    expect(emptyEarnings.proceedsSnapshot).toMatchObject({
      sourcePartCount: 0,
      totals: [],
    });
  });

  it("preserves a corrected object's new generation and corrected value", async () => {
    const name = "stats/installs/installs_com.example.spore_202609_country.csv";
    const original = await collector(
      exportFetch(
        name,
        utf16(
          "Date,Package Name,Country,Daily User Installs\n2026-09-01,com.example.spore,US,1",
        ),
        200,
        undefined,
        "7",
      ),
    ).collect(request("downloads"));
    const corrected = await collector(
      exportFetch(
        name,
        utf16(
          "Date,Package Name,Country,Daily User Installs\n2026-09-01,com.example.spore,US,2",
        ),
        200,
        undefined,
        "8",
      ),
    ).collect(request("downloads"));

    expect(original.points).toContainEqual(
      point("2026-09-01", "store_daily_user_installs", "count", "1", "US"),
    );
    expect(corrected.points).toContainEqual(
      point("2026-09-01", "store_daily_user_installs", "count", "2", "US"),
    );
    expect(JSON.parse(original.rawBody).objects[0].generation).toBe("7");
    expect(JSON.parse(corrected.rawBody).objects[0].generation).toBe("8");
  });

  it("rejects an application-specific export containing another package", async () => {
    const body = utf16(
      "Date,Package Name,Country,Daily User Installs\n2026-09-01,com.example.other,US,1",
    );
    await expect(
      collector(
        exportFetch(
          "stats/installs/installs_com.example.spore_202609_country.csv",
          body,
        ),
      ).collect(request("downloads")),
    ).rejects.toMatchObject({ kind: "account_mismatch", retryable: false });
  });

  it("retries from a fresh listing when a pinned generation disappears", async () => {
    const body = utf16("Date,Package Name,Country,Daily User Installs");
    const fetchImplementation = exportFetch(
      "stats/installs/installs_com.example.spore_202609_country.csv",
      body,
      412,
    );
    const error = await collector(fetchImplementation)
      .collect(request("downloads"))
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GooglePlayCloudStorageCollectorError);
    expect(error).toMatchObject({
      kind: "integrity",
      retryable: true,
      statusCode: 412,
    });
  });

  it("rejects checksum mismatches and total-row overflows", async () => {
    const body = utf16(
      "Date,Package Name,Country,Daily User Installs\n2026-09-01,com.example.spore,US,1",
    );
    const wrongChecksum = exportFetch(
      "stats/installs/installs_com.example.spore_202609_country.csv",
      body,
      200,
      "AAAAAAAAAAAAAAAAAAAAAA==",
    );
    await expect(
      collector(wrongChecksum).collect(request("downloads")),
    ).rejects.toMatchObject({ kind: "integrity", retryable: false });

    await expect(
      collector(
        exportFetch(
          "stats/installs/installs_com.example.spore_202609_country.csv",
          body,
        ),
      ).collect({ ...request("downloads"), rowLimit: 0 }),
    ).rejects.toMatchObject({ kind: "configuration", retryable: false });
  });

  it.each([
    [401, "authentication", false],
    [403, "authorization_scope", false],
    [404, "configuration", false],
    [429, "rate_limit", true],
    [500, "outage", true],
    [400, "configuration", false],
  ] as const)(
    "classifies listing HTTP %i as %s",
    async (status, kind, retryable) => {
      const error = await collector(
        async () =>
          new Response("provider failure", {
            status,
            headers: status === 429 ? { "retry-after": "2" } : {},
          }),
      )
        .collect(request("downloads"))
        .catch((caught: unknown) => caught);
      expect(error).toMatchObject({ kind, retryable, statusCode: status });
      if (status === 429)
        expect(
          (error as GooglePlayCloudStorageCollectorError).retryAt,
        ).not.toBeNull();
    },
  );

  it.each([
    ["invalid listing JSON", () => new Response("{"), "integrity"],
    [
      "invalid listing schema",
      () => Response.json({ items: "bad" }),
      "integrity",
    ],
    [
      "object outside requested prefix",
      () =>
        Response.json({
          items: [
            metadata(
              "stats/installs/installs_com.example.other_202609_country.csv",
              Buffer.from("x"),
            ),
          ],
        }),
      "integrity",
    ],
  ] as const)("rejects %s", async (_label, response, kind) => {
    await expect(
      collector(async () => response()).collect(request("downloads")),
    ).rejects.toMatchObject({ kind, retryable: false });
  });

  it("bounds listing pagination before following a continuation token", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async () =>
      Response.json({ nextPageToken: "next" }),
    );
    await expect(
      collector(fetchImplementation).collect({
        ...request("downloads"),
        segmentLimit: 1,
      }),
    ).rejects.toMatchObject({ kind: "cardinality", retryable: false });
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
  });

  it("follows bounded listing pagination and treats an empty continuation as no data", async () => {
    let page = 0;
    const fetchImplementation = vi.fn<typeof fetch>(async (input) => {
      page += 1;
      if (page === 1) return Response.json({ nextPageToken: "next" });
      expect(String(input)).toContain("pageToken=next");
      return Response.json({});
    });
    await expect(
      collector(fetchImplementation).collect(request("downloads")),
    ).resolves.toMatchObject({ rowCount: 0, points: [] });
  });

  it.each([
    [
      "duplicate headers",
      "Date,Package Name,Package Name,Daily User Installs\n2026-09-01,com.example.spore,com.example.spore,1",
    ],
    [
      "missing metric columns",
      "Date,Package Name,Country\n2026-09-01,com.example.spore,US",
    ],
    [
      "invalid date",
      "Date,Package Name,Daily User Installs\nnot-a-date,com.example.spore,1",
    ],
    [
      "invalid decimal",
      "Date,Package Name,Daily User Installs\n2026-09-01,com.example.spore,NaN",
    ],
  ] as const)("rejects CSV with %s", async (_label, csv) => {
    await expect(
      collector(
        exportFetch(
          "stats/installs/installs_com.example.spore_202609_country.csv",
          utf16(csv),
        ),
      ).collect(request("downloads")),
    ).rejects.toMatchObject({ kind: "integrity", retryable: false });
  });

  it("accepts BOM-less little-endian and big-endian UTF-16 exports", async () => {
    const text =
      "Date,Package Name,Country,Daily User Installs\n2026-09-01,com.example.spore,US,3";
    const littleEndian = Buffer.from(text, "utf16le");
    const bigEndian = Buffer.concat([
      Buffer.from([0xfe, 0xff]),
      swapPairs(Buffer.from(text, "utf16le")),
    ]);
    for (const body of [littleEndian, bigEndian]) {
      const report = await collector(
        exportFetch(
          "stats/installs/installs_com.example.spore_202609_country.csv",
          body,
        ),
      ).collect(request("downloads"));
      expect(report.points).toContainEqual(
        point("2026-09-01", "store_daily_user_installs", "count", "3", "US"),
      );
    }
  });

  it.each([
    ["non-UTF-16 CSV", Buffer.from("Date,Package Name")],
    ["invalid ZIP", Buffer.from("not-a-zip")],
  ])("rejects %s", async (_label, body) => {
    const name =
      _label === "invalid ZIP"
        ? "earnings/earnings_202609.zip"
        : "stats/installs/installs_com.example.spore_202609_country.csv";
    const kind = _label === "invalid ZIP" ? "purchases" : "downloads";
    await expect(
      collector(exportFetch(name, body)).collect(request(kind)),
    ).rejects.toMatchObject({ kind: "integrity", retryable: false });
  });

  it("rejects an earnings ZIP without CSVs and bounds declared expansion", async () => {
    const noCsv = Buffer.from(zipSync({ "readme.txt": Buffer.from("none") }));
    await expect(
      collector(exportFetch("earnings/earnings_202609.zip", noCsv)).collect(
        request("purchases"),
      ),
    ).rejects.toMatchObject({ kind: "integrity" });

    const largeCsv = utf16("x".repeat(4_000));
    const archive = Buffer.from(zipSync({ "earnings.csv": largeCsv }));
    await expect(
      collector(exportFetch("earnings/earnings_202609.zip", archive)).collect({
        ...request("purchases"),
        decompressedByteLimit: 1_024,
      }),
    ).rejects.toMatchObject({ kind: "cardinality", retryable: false });
  });

  it("rejects compressed byte and CRC32C mismatches before parsing", async () => {
    const body = utf16(
      "Date,Package Name,Daily User Installs\n2026-09-01,com.example.spore,1",
    );
    await expect(
      collector(
        exportFetch(
          "stats/installs/installs_com.example.spore_202609_country.csv",
          body,
        ),
      ).collect({ ...request("downloads"), compressedByteLimit: 1 }),
    ).rejects.toMatchObject({ kind: "cardinality" });

    const fetchImplementation = vi.fn<typeof fetch>(async (input) => {
      if (!String(input).includes("/download/"))
        return Response.json({
          items: [
            {
              ...metadata(
                "stats/installs/installs_com.example.spore_202609_country.csv",
                body,
              ),
              crc32c: "AAAAAA==",
            },
          ],
        });
      return new Response(new Uint8Array(body));
    });
    await expect(
      collector(fetchImplementation).collect(request("downloads")),
    ).rejects.toMatchObject({ kind: "integrity", retryable: false });
  });

  it("rejects unsupported kinds and reversed dates before storage access", async () => {
    const fetchImplementation = vi.fn<typeof fetch>();
    await expect(
      collector(fetchImplementation).collect({
        ...request("downloads"),
        reportKind: "quality",
      }),
    ).rejects.toMatchObject({ kind: "configuration" });
    await expect(
      collector(fetchImplementation).collect({
        ...request("downloads"),
        startDate: "2026-09-03",
      }),
    ).rejects.toMatchObject({ kind: "configuration" });
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("classifies transport failures as retryable outages", async () => {
    await expect(
      collector(async () => {
        throw new Error("network unavailable");
      }).collect(request("downloads")),
    ).rejects.toMatchObject({ kind: "outage", retryable: true });
  });

  it("rejects a download whose declared or actual size differs from the listing", async () => {
    const body = utf16(
      "Date,Package Name,Daily User Installs\n2026-09-01,com.example.spore,1",
    );
    const name = "stats/installs/installs_com.example.spore_202609_country.csv";
    for (const responseBody of [body.subarray(0, -2), body]) {
      const fetchImplementation = vi.fn<typeof fetch>(async (input) => {
        if (!String(input).includes("/download/"))
          return Response.json({ items: [metadata(name, body)] });
        return new Response(new Uint8Array(responseBody), {
          headers:
            responseBody === body
              ? { "content-length": String(body.byteLength + 1) }
              : {},
        });
      });
      await expect(
        collector(fetchImplementation).collect(request("downloads")),
      ).rejects.toMatchObject({ kind: "integrity", retryable: false });
    }
  });

  it("rejects conflicting duplicate aggregate rows instead of choosing one", async () => {
    const body = utf16(
      [
        "Date,Package Name,Country,Daily User Installs",
        "2026-09-01,com.example.spore,US,1",
        "2026-09-01,com.example.spore,US,2",
      ].join("\n"),
    );
    await expect(
      collector(
        exportFetch(
          "stats/installs/installs_com.example.spore_202609_country.csv",
          body,
        ),
      ).collect(request("downloads")),
    ).rejects.toMatchObject({ kind: "integrity", retryable: false });
  });

  it("omits out-of-window rows and absent optional metrics without inventing zero", async () => {
    const body = utf16(
      [
        "Date,Package Name,Country,Daily User Installs,Daily User Uninstalls",
        "2026-08-31,com.example.spore,US,100,10",
        "2026-09-01,com.example.spore,,3,",
      ].join("\n"),
    );
    const report = await collector(
      exportFetch(
        "stats/installs/installs_com.example.spore_202609_country.csv",
        body,
      ),
    ).collect(request("downloads"));
    expect(report.points).toEqual([
      {
        date: "2026-09-01",
        metric: "store_daily_user_installs",
        unit: "count",
        dimensions: { store: "google_play" },
        value: "3",
      },
    ]);
  });
});

function collector(fetchImplementation: typeof fetch) {
  return new GooglePlayCloudStorageCollector(
    { getAccessToken: async () => "access-token" },
    1_000,
    fetchImplementation,
  );
}

function request(
  reportKind: "downloads" | "discovery" | "purchases" | "ratings",
) {
  return {
    accountIdentity,
    reportKind,
    startDate: "2026-09-01",
    endDate: "2026-09-02",
    rowLimit: 100,
    segmentLimit: 10,
    compressedByteLimit: 320 * 1_024,
    decompressedByteLimit: 2 * 1_024 * 1_024,
  };
}

function utf16(text: string): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(text, "utf16le"),
  ]);
}

function swapPairs(bytes: Buffer): Buffer {
  const result = Buffer.from(bytes);
  for (let index = 0; index < result.length; index += 2) {
    const first = result[index];
    result[index] = result[index + 1] ?? 0;
    result[index + 1] = first ?? 0;
  }
  return result;
}

function metadata(name: string, body: Buffer) {
  return {
    name,
    generation: "7",
    size: String(body.byteLength),
    updated: "2026-09-04T10:00:00.000Z",
    md5Hash: createHash("md5").update(body).digest("base64"),
  };
}

function exportFetch(
  name: string,
  body: Buffer,
  downloadStatus = 200,
  md5Hash = createHash("md5").update(body).digest("base64"),
  generation = "7",
) {
  return vi.fn<typeof fetch>(async (input, init) => {
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer access-token",
    );
    expect(new Headers(init?.headers).get("accept-encoding")).toBe("identity");
    const url = String(input);
    if (!url.includes("/download/") && url.includes("/storage/v1/"))
      return Response.json({
        items: [
          {
            name,
            generation,
            size: String(body.byteLength),
            updated: "2026-09-04T10:00:00.000Z",
            md5Hash,
            etag: "etag-7",
          },
        ],
      });
    return new Response(
      downloadStatus === 200 ? new Uint8Array(body) : "changed",
      {
        status: downloadStatus,
        headers:
          downloadStatus === 200
            ? { "content-length": String(body.byteLength) }
            : {},
      },
    );
  });
}

function point(
  date: string,
  metric: string,
  unit: "count" | "ratio" | "score",
  value: string,
  country: string,
) {
  return {
    date,
    metric,
    unit,
    dimensions: { store: "google_play", country },
    value,
  };
}
