import { describe, expect, it } from "vitest";
import {
  EconomicsQuerySchema,
  type EconomicsAdvertisingBinding,
  type EconomicsAdvertisingRevision,
} from "@lantern/contracts";
import { buildApplicationEconomicsReport } from "../src/application-economics.js";
import {
  reconcileEconomicsAdvertising,
  type EconomicsAdvertisingInput,
} from "../src/economics-advertising.js";

const id = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const query = EconomicsQuerySchema.parse({
  from: "2026-10-01",
  to: "2026-10-02",
  provider: "apple-app-store-connect",
  currency: "USD",
  paidMediaBindingId: id,
});
const binding: EconomicsAdvertisingBinding = {
  id,
  provider: "google",
  currency: "USD",
  reportingTimezone: "UTC",
  enabled: true,
};
function revision(
  overrides: Partial<EconomicsAdvertisingRevision> = {},
): EconomicsAdvertisingRevision {
  return {
    id,
    rawArtifactId: id,
    reportDate: query.from,
    contentSha256: "a".repeat(64),
    collectedAt: "2026-10-04T00:00:00.000001Z",
    reportState: "closed",
    currency: "USD",
    reportingTimezone: "UTC",
    rowCount: 1,
    noData: false,
    spendMicros: "2000000",
    hasUnboundCampaigns: false,
    sourceProvider: "adport",
    ...overrides,
  };
}
function input(
  overrides: Partial<EconomicsAdvertisingInput> = {},
): EconomicsAdvertisingInput {
  return {
    bindings: [binding],
    reports: [revision()],
    catalogTruncated: false,
    reportsTruncated: false,
    ...overrides,
  };
}
function full(
  advertising = input(),
  extra: Partial<Parameters<typeof buildApplicationEconomicsReport>[0]> = {},
) {
  return buildApplicationEconomicsReport({
    applicationId: id,
    applicationName: "App",
    query,
    now: new Date("2026-10-05T00:00:00Z"),
    observations: [
      {
        id,
        seriesId: id,
        rawArtifactId: id,
        value: "10",
        unit: "usd",
        dimensions: { store: "apple_app_store" },
        windowStart: "2026-10-01T00:00:00.000Z",
        windowEnd: "2026-10-02T00:00:00.000Z",
        normalizedAt: "2026-10-04T00:00:00.000Z",
        freshUntil: "2099-01-01T00:00:00.000Z",
        wholeUtcDay: true,
      },
    ],
    costs: [
      {
        id,
        status: "settled",
        estimatedMicros: "1000000",
        actualMicros: "1000000",
      },
    ],
    observationsTruncated: false,
    costsTruncated: false,
    advertising,
    ...extra,
  });
}
describe("selected advertising economics", () => {
  it("keeps automation-only and selected-advertising comparisons distinct", () => {
    const result = full();
    expect(result.observedContributionMicros).toBe("9000000");
    expect(result.observedAfterAdvertisingMicros).toBe("7000000");
    expect(result.advertising).toMatchObject({
      selectedBindingId: id,
      status: "covered",
      spendMicros: "2000000",
    });
    expect(result.advertising.reports[0]?.rawArtifactId).toBe(id);
    expect(result.caveats.join(" ")).toContain("not an invoice");
  });
  it("does not select a binding implicitly, including when no-data is present", () => {
    const withoutSelection = { ...query };
    delete withoutSelection.paidMediaBindingId;
    expect(
      reconcileEconomicsAdvertising(withoutSelection, input()).status,
    ).toBe("not_selected");
    expect(
      full(input(), { query: withoutSelection }).observedAfterAdvertisingMicros,
    ).toBeNull();
    expect(
      EconomicsQuerySchema.parse({ ...query, paidMediaBindingId: "" })
        .paidMediaBindingId,
    ).toBeUndefined();
  });
  it("refuses missing scope rather than treating it as an empty source", () => {
    expect(() =>
      reconcileEconomicsAdvertising(query, input({ bindings: [] })),
    ).toThrow("outside");
    expect(
      EconomicsQuerySchema.safeParse({ ...query, paidMediaBindingId: "bad" })
        .success,
    ).toBe(false);
  });
  it("does not invent advertising zero for missing days", () => {
    const missing = full(input({ reports: [] }));
    expect(missing.advertising).toMatchObject({
      status: "missing",
      spendMicros: null,
      missingDays: [query.from],
    });
    expect(missing.observedAfterAdvertisingMicros).toBeNull();
    const zero = full(input({ reports: [revision({ spendMicros: "0" })] }));
    expect(zero.advertising.spendMicros).toBe("0");
    expect(zero.observedAfterAdvertisingMicros).toBe("9000000");
  });
  it("keeps arithmetic exact beyond Number limits, including negative comparison", () => {
    const result = full(
      input({ reports: [revision({ spendMicros: "9007199254740993000001" })] }),
    );
    expect(result.advertising.spendMicros).toBe("9007199254740993000001");
    expect(result.observedAfterAdvertisingMicros).toBe(
      "-9007199254740984000001",
    );
  });
  it("chooses precise latest revisions regardless of row order", () => {
    const latest = revision({
      id: otherId,
      collectedAt: "2026-10-04T00:00:00.000002Z",
      spendMicros: "3",
    });
    for (const reports of [
      [revision(), latest],
      [latest, revision()],
    ]) {
      expect(full(input({ reports })).advertising).toMatchObject({
        spendMicros: "3",
        supersededCount: 1,
      });
    }
  });
  it("does not resurrect a closed report after newer no-data or partial correction", () => {
    for (const change of [
      { noData: true, spendMicros: null, rowCount: 0 },
      { reportState: "partial" as const },
    ]) {
      const result = full(
        input({
          reports: [
            revision(),
            revision({
              ...change,
              id: otherId,
              collectedAt: "2026-10-04T00:00:00.000002Z",
            }),
          ],
        }),
      );
      expect(result.advertising.status).toBe("blocked");
      expect(result.observedAfterAdvertisingMicros).toBeNull();
    }
  });
  it("collapses equivalent latest evidence but refuses differing semantics or hashes", () => {
    expect(
      full(
        input({
          reports: [
            revision(),
            revision({ id: otherId, rawArtifactId: otherId }),
          ],
        }),
      ).advertising.spendMicros,
    ).toBe("2000000");
    for (const change of [
      { contentSha256: "b".repeat(64) },
      { spendMicros: "3" },
      { reportState: "partial" as const },
    ]) {
      const result = full(
        input({ reports: [revision(), revision({ ...change, id: otherId })] }),
      );
      expect(result.advertising.issues).toContain(
        "advertising_conflicting_latest_revision",
      );
      expect(result.observedAfterAdvertisingMicros).toBeNull();
    }
  });
  it.each([
    ["advertising_partial_report", { reportState: "partial" }],
    [
      "advertising_unknown_spend",
      { noData: true, rowCount: 0, spendMicros: null },
    ],
    ["advertising_unknown_spend", { rowCount: 0 }],
    ["advertising_unknown_spend", { spendMicros: null }],
    ["advertising_currency_drift", { currency: "EUR" }],
    ["advertising_non_utc_window", { reportingTimezone: "Europe/London" }],
    ["advertising_non_utc_window", { reportingTimezone: "Unknown/Zone" }],
    ["advertising_unbound_campaigns", { hasUnboundCampaigns: true }],
    ["advertising_source_mismatch", { sourceProvider: "other" }],
    ["advertising_invalid_spend", { spendMicros: "NaN" }],
    ["advertising_invalid_spend", { spendMicros: "-1" }],
    ["advertising_window_mismatch", { reportDate: query.to }],
  ] as const)(
    "blocks %s without losing automation-only visibility",
    (issue, change) => {
      const result = full(input({ reports: [revision(change)] }));
      expect(result.advertising.issues).toContain(issue);
      expect(result.advertising.spendMicros).toBeNull();
      expect(result.observedAfterAdvertisingMicros).toBeNull();
      expect(result.observedContributionMicros).toBe("9000000");
    },
  );
  it("shows partial valid sums but withholds a comparison until all dates are observed", () => {
    const result = reconcileEconomicsAdvertising(
      { ...query, to: "2026-10-03" },
      input(),
    );
    expect(result).toMatchObject({
      status: "partial",
      spendMicros: "2000000",
      missingDays: ["2026-10-02"],
    });
  });
  it("refuses truncated prefixes while catalog truncation is explicit but independent", () => {
    expect(
      full(input({ reportsTruncated: true })).observedAfterAdvertisingMicros,
    ).toBeNull();
    expect(full(input({ catalogTruncated: true })).advertising).toMatchObject({
      status: "covered",
      catalogTruncated: true,
    });
  });
  it("supports historical disabled bindings, refuses non-UTC binding windows and mismatched currencies", () => {
    expect(
      full(input({ bindings: [{ ...binding, enabled: false }] }))
        .observedAfterAdvertisingMicros,
    ).toBe("7000000");
    expect(
      full(
        input({ bindings: [{ ...binding, reportingTimezone: "Etc/GMT+1" }] }),
      ).advertising.status,
    ).toBe("blocked");
    const result = full(
      input({
        bindings: [{ ...binding, currency: "EUR" }],
        reports: [revision({ currency: "EUR" })],
      }),
    );
    expect(result.advertising).toMatchObject({
      status: "covered",
      currency: "EUR",
    });
    expect(result.observedAfterAdvertisingMicros).toBeNull();
  });
  it("never subtracts ads when proceeds or automation costs are unresolved", () => {
    expect(
      full(input(), { observations: [] }).observedAfterAdvertisingMicros,
    ).toBeNull();
    expect(
      full(input(), { costsTruncated: true }).observedAfterAdvertisingMicros,
    ).toBeNull();
    expect(
      full(input(), {
        costs: [
          { id, status: "reserved", actualMicros: null, estimatedMicros: "1" },
        ],
      }).observedAfterAdvertisingMicros,
    ).toBeNull();
  });
});
