import { describe, expect, it } from "vitest";
import { EconomicsQuerySchema } from "@lantern/contracts";
import {
  buildApplicationEconomicsReport,
  decimalToSignedMicros,
  formatEconomicsMicros,
  type EconomicsObservation,
  type EconomicsCost,
} from "../src/application-economics.js";

const id = "11111111-1111-4111-8111-111111111111";
const query = EconomicsQuerySchema.parse({
  from: "2026-10-01",
  to: "2026-10-02",
  provider: "apple-app-store-connect",
  currency: "USD",
});
function observation(
  overrides: Partial<EconomicsObservation> = {},
): EconomicsObservation {
  return {
    id,
    seriesId: id,
    rawArtifactId: id,
    windowStart: "2026-10-01T00:00:00.000Z",
    windowEnd: "2026-10-02T00:00:00.000Z",
    value: "12.345678",
    unit: "usd",
    dimensions: { store: "apple_app_store" },
    wholeUtcDay: true,
    normalizedAt: "2026-10-03T00:00:00.000Z",
    freshUntil: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}
function cost(overrides: Partial<EconomicsCost> = {}): EconomicsCost {
  return {
    id,
    status: "settled",
    estimatedMicros: "1000000",
    actualMicros: "100000",
    ...overrides,
  };
}
function report(
  overrides: Partial<
    Parameters<typeof buildApplicationEconomicsReport>[0]
  > = {},
) {
  return buildApplicationEconomicsReport({
    applicationId: id,
    applicationName: "App",
    query,
    now: new Date("2026-10-04T00:00:00Z"),
    observations: [observation()],
    costs: [cost()],
    observationsTruncated: false,
    costsTruncated: false,
    ...overrides,
  });
}

describe("exact application economics", () => {
  it("blocks malformed dimensions and sub-millisecond window boundaries", () => {
    expect(
      report({
        observations: [
          observation({
            dimensions: { store: "apple_app_store", territory: 42 },
          }),
        ],
      }).revenue.issues,
    ).toContain("invalid_dimensions");
    expect(
      report({ observations: [observation({ wholeUtcDay: false })] }).revenue
        .issues,
    ).toContain("non_daily_or_overlapping_window");
  });
  it("blocks same-key aggregate rollups and stale equivalent latest evidence", () => {
    const total = observation({
      dimensions: { store: "apple_app_store", territory: "All" },
    });
    const detail = observation({
      seriesId: "22222222-2222-4222-8222-222222222222",
      dimensions: { store: "apple_app_store", territory: "US" },
    });
    expect(report({ observations: [total, detail] }).revenue.issues).toContain(
      "aggregate_dimension_overlap",
    );
    expect(
      report({
        observations: [
          observation(),
          observation({ freshUntil: "2026-10-03T00:00:00.000Z" }),
        ],
      }).revenue.issues,
    ).toContain("stale_observations");
  });
  it.each([
    ["0", 0n],
    ["-0", 0n],
    ["-3.002001", -3002001n],
    ["2.12345600", 2123456n],
    ["9007199254740993.000001", 9007199254740993000001n],
  ])("represents %s without floating point", (value, expected) =>
    expect(decimalToSignedMicros(value)).toBe(expected),
  );
  it.each(["NaN", "Infinity", "1e3", "1.0000001", "--1", "", "1.", " 1"])(
    "refuses unrepresentable money %s",
    (value) => expect(() => decimalToSignedMicros(value)).toThrow(),
  );
  it("formats negative and huge micros exactly", () => {
    expect(formatEconomicsMicros("-9007199254740993000001", "USD")).toBe(
      "-USD 9007199254740993.000001",
    );
    expect(formatEconomicsMicros("0", "EUR")).toBe("EUR 0.000000");
    expect(formatEconomicsMicros(null, "USD")).toBe("Unavailable");
  });
  it("subtracts settled costs but does not call the result profit", () => {
    const result = report();
    expect(result.revenue.observedMicros).toBe("12345678");
    expect(result.observedContributionMicros).toBe("12245678");
    expect(result.caveats.join(" ")).toContain("not profit");
  });
  it("preserves refunds, including a negative comparison", () =>
    expect(
      report({ observations: [observation({ value: "-2.01" })] })
        .observedContributionMicros,
    ).toBe("-2110000"));
  it("distinguishes missing proceeds from an observed zero", () => {
    expect(report({ observations: [] }).revenue).toMatchObject({
      status: "missing",
      observedMicros: null,
      missingDays: ["2026-10-01"],
    });
    expect(
      report({ observations: [observation({ value: "0" })] }).revenue,
    ).toMatchObject({
      status: "covered",
      observedMicros: "0",
      missingDays: [],
    });
  });
  it("shows partial observed totals without inventing zero days", () => {
    const result = report({ query: { ...query, to: "2026-10-03" } });
    expect(result.revenue).toMatchObject({
      status: "partial",
      observedMicros: "12345678",
      missingDays: ["2026-10-02"],
    });
    expect(result.observedContributionMicros).toBeNull();
  });
  it("uses the latest immutable recollection independent of input order", () => {
    const earlier = observation({
      normalizedAt: "2026-10-02T00:00:00.000Z",
      value: "99",
    });
    for (const rows of [
      [earlier, observation()],
      [observation(), earlier],
    ]) {
      expect(report({ observations: rows }).revenue).toMatchObject({
        observedMicros: "12345678",
        supersededCount: 1,
      });
    }
  });
  it("collapses equivalent tied revisions without double counting", () =>
    expect(
      report({
        observations: [observation(), observation({ value: "12.3456780" })],
      }).revenue,
    ).toMatchObject({ status: "covered", observedMicros: "12345678" }));
  it.each([
    [
      "conflicting_latest_revision",
      [observation(), observation({ value: "2" })],
    ],
    ["unrepresentable_proceeds", [observation({ value: "2.0000001" })]],
    ["unexpected_unit", [observation({ unit: "count" })]],
    [
      "stale_observations",
      [observation({ freshUntil: "2026-10-04T00:00:00.000Z" })],
    ],
    [
      "source_currency_or_store_mismatch",
      [observation({ dimensions: { store: "wrong" } })],
    ],
    [
      "non_daily_or_overlapping_window",
      [observation({ windowStart: "2026-09-30T00:00:00.000Z" })],
    ],
    [
      "mixed_dimension_rollups",
      [
        observation(),
        observation({
          seriesId: "22222222-2222-4222-8222-222222222222",
          dimensions: { store: "apple_app_store", territory: "US" },
        }),
      ],
    ],
    [
      "duplicate_dimension_series",
      [
        observation(),
        observation({ seriesId: "22222222-2222-4222-8222-222222222222" }),
      ],
    ],
  ] as const)("withholds totals for %s", (issue, observations) => {
    const result = report({ observations });
    expect(result.revenue.issues).toContain(issue);
    expect(result.revenue.status).toBe("blocked");
    expect(result.revenue.observedMicros).toBeNull();
    expect(result.observedContributionMicros).toBeNull();
  });
  it("sums distinct disjoint dimension values", () => {
    const rows = [
      observation({
        dimensions: { store: "apple_app_store", territory: "US" },
      }),
      observation({
        seriesId: "22222222-2222-4222-8222-222222222222",
        dimensions: { store: "apple_app_store", territory: "GB" },
        value: "2",
      }),
    ];
    expect(report({ observations: rows }).revenue.observedMicros).toBe(
      "14345678",
    );
  });
  it("excludes released, exposes held and unpriced settled reservations", () => {
    const result = report({
      costs: [
        cost(),
        cost({ status: "released", actualMicros: "900000" }),
        cost({ status: "reserved" }),
        cost({ actualMicros: null }),
      ],
    });
    expect(result.costs).toMatchObject({
      settledMicros: "100000",
      reservedMicros: "1000000",
      unresolvedCount: 2,
      releasedCount: 1,
    });
    expect(result.observedContributionMicros).toBeNull();
  });
  it("breaks automation ledger totals into canonical provenance without guessing", () => {
    const result = report({
      costs: [
        cost({ source: "eve_model", actualMicros: "9007199254740993000001" }),
        cost({
          source: "billed_tool",
          status: "reserved",
          estimatedMicros: "7",
        }),
        cost({
          source: "unattributed",
          status: "released",
          actualMicros: null,
        }),
        cost({
          source: "unattributed",
          actualMicros: null,
          attributionConflict: true,
        }),
      ],
    });
    expect(result.costs).toMatchObject({
      settledMicros: "9007199254740993000001",
      reservedMicros: "7",
      unresolvedCount: 2,
      releasedCount: 1,
      provenance: {
        eve_model: {
          reservationCount: 1,
          settledMicros: "9007199254740993000001",
          reservedMicros: "0",
          unresolvedCount: 0,
          releasedCount: 0,
        },
        billed_tool: {
          reservationCount: 1,
          settledMicros: "0",
          reservedMicros: "7",
          unresolvedCount: 1,
          releasedCount: 0,
        },
        unattributed: {
          reservationCount: 2,
          settledMicros: "0",
          reservedMicros: "0",
          unresolvedCount: 1,
          releasedCount: 1,
        },
        attributionConflictCount: 1,
      },
    });
  });
  it("defaults omitted legacy cost source to unattributed and fails closed on invalid values", () => {
    expect(report().costs.provenance.unattributed.reservationCount).toBe(1);
    const reservationId = "a2f7c389-6b35-4d13-9c8e-0c7f5acbd8f1";
    let validIdRefusal = "";
    try {
      report({
        costs: [cost({ id: reservationId, source: "guessed" } as never)],
      });
    } catch (error) {
      validIdRefusal = error instanceof Error ? error.message : String(error);
    }
    expect(validIdRefusal).toBe(
      `Unknown economics cost source for reservation ${reservationId}`,
    );
    const hostileSource = "guess:api-key=top-secret";
    const hostileId = "id=secret; source=another-secret";
    let refusal = "";
    try {
      report({
        costs: [cost({ id: hostileId, source: hostileSource } as never)],
      });
    } catch (error) {
      refusal = error instanceof Error ? error.message : String(error);
    }
    expect(refusal).toBe("Unknown economics cost source");
    expect(refusal).not.toContain(hostileSource);
    expect(refusal).not.toContain(hostileId);
    expect(() =>
      report({ costs: [cost({ status: "pending" } as never)] }),
    ).toThrow(`Unknown economics cost status for reservation ${id}`);
    expect(() =>
      report({
        costs: [cost({ attributionConflict: "flag-secret" } as never)],
      }),
    ).toThrow(
      `Invalid economics attribution conflict flag for reservation ${id}`,
    );
    expect(() =>
      report({
        costs: [cost({ source: "eve_model", attributionConflict: true })],
      }),
    ).toThrow(
      `Conflicting economics attribution must be unattributed for reservation ${id}`,
    );

    const hostileStatus = "settled; status=secret";
    const hostileFlag = "flag=secret";
    const hostileConflictId = "id=secret; attribution=private";
    let statusRefusal = "";
    let flagRefusal = "";
    let conflictRefusal = "";
    try {
      report({
        costs: [
          cost({
            id: hostileId,
            status: hostileStatus,
          } as never),
        ],
      });
    } catch (error) {
      statusRefusal = error instanceof Error ? error.message : String(error);
    }
    try {
      report({
        costs: [
          cost({
            id: hostileId,
            attributionConflict: hostileFlag,
          } as never),
        ],
      });
    } catch (error) {
      flagRefusal = error instanceof Error ? error.message : String(error);
    }
    try {
      report({
        costs: [
          cost({
            id: hostileConflictId,
            source: "eve_model",
            attributionConflict: true,
          }),
        ],
      });
    } catch (error) {
      conflictRefusal = error instanceof Error ? error.message : String(error);
    }
    expect(statusRefusal).toBe("Unknown economics cost status");
    expect(statusRefusal).not.toContain(hostileId);
    expect(statusRefusal).not.toContain(hostileStatus);
    expect(flagRefusal).toBe("Invalid economics attribution conflict flag");
    expect(flagRefusal).not.toContain(hostileId);
    expect(flagRefusal).not.toContain(hostileFlag);
    expect(conflictRefusal).toBe(
      "Conflicting economics attribution must be unattributed",
    );
    expect(conflictRefusal).not.toContain(hostileConflictId);
  });
  it("does not invent spend when the ledger is empty", () =>
    expect(report({ costs: [] }).costs.settledMicros).toBe("0"));
  it("refuses a truncated observation or cost prefix", () => {
    expect(
      report({ observationsTruncated: true }).revenue.observedMicros,
    ).toBeNull();
    const result = report({ costsTruncated: true });
    expect(result.costs.settledMicros).toBeNull();
    expect(result.costs.reservedMicros).toBeNull();
    expect(result.costs.provenance.eve_model.settledMicros).toBeNull();
    expect(result.costs.provenance.billed_tool.reservedMicros).toBeNull();
    expect(result.costs.provenance.unattributed.settledMicros).toBeNull();
    expect(result.observedContributionMicros).toBeNull();
  });
  it("handles Google currency proceeds without mixing USD ledger costs", () => {
    const result = report({
      query: {
        ...query,
        provider: "google-play-cloud-storage",
        currency: "EUR",
      },
      observations: [
        observation({
          unit: "currency",
          dimensions: {
            store: "google_play",
            currency: "EUR",
            transaction_type: "Charge",
          },
        }),
      ],
    });
    expect(result.revenue.status).toBe("covered");
    expect(result.observedContributionMicros).toBeNull();
    expect(result.caveats.join(" ")).toContain("no FX");
  });
  it.each([
    { from: "2026-10-02" },
    { to: "2026-10-01" },
    { to: "2027-02-01" },
    { from: "2026-02-30" },
    { currency: "EUR" },
    { currency: "usd" },
    { provider: "unknown" },
    { extra: true },
  ])("rejects invalid query %j", (change) =>
    expect(
      EconomicsQuerySchema.safeParse({ ...query, ...change }).success,
    ).toBe(false),
  );
  it("accepts precisely 93 days and rejects missing scope", () => {
    expect(
      EconomicsQuerySchema.safeParse({
        ...query,
        from: "2026-01-01",
        to: "2026-04-04",
      }).success,
    ).toBe(true);
    expect(() => report({ applicationId: "" })).toThrow();
  });
});
