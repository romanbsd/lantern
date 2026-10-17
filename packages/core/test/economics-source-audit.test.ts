import { describe, expect, it } from "vitest";
import {
  EconomicsQuerySchema,
  StoreProceedsSnapshotSchema,
} from "@lantern/contracts";
import {
  buildApplicationEconomicsReport,
  type EconomicsObservation,
} from "../src/application-economics.js";
import {
  reconcileEconomicsSource,
  type EconomicsSourceSnapshot,
} from "../src/economics-source-audit.js";

const id = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const stream = `store.purchases.${id}`;
const query = EconomicsQuerySchema.parse({
  from: "2026-10-01",
  to: "2026-10-02",
  provider: "google-play-cloud-storage",
  currency: "USD",
});
const manifest = () => ({
  version: 1 as const,
  from: query.from,
  to: query.to,
  sourcePartCount: 1,
  totals: [
    {
      day: query.from,
      currency: "USD",
      rowCount: 2,
      partitionCount: 1,
      valueMicros: "9007199254740993000001",
    },
  ],
});
const snapshot = (
  overrides: Partial<EconomicsSourceSnapshot> = {},
): EconomicsSourceSnapshot => ({
  rawArtifactId: id,
  stream,
  contentSha256: "a".repeat(64),
  collectedAt: "2026-10-04T00:00:00.000001Z",
  manifest: manifest(),
  digestValid: true,
  ...overrides,
});
const ledger = () => [
  {
    id,
    rawArtifactId: id,
    day: query.from,
    valueMicros: "9007199254740993000001",
  },
];
function audit(
  overrides: Partial<Parameters<typeof reconcileEconomicsSource>[0]> = {},
) {
  return reconcileEconomicsSource({
    query,
    snapshots: [snapshot()],
    truncated: false,
    ledger: ledger(),
    streams: new Map([[id, stream]]),
    ...overrides,
  });
}
describe("collected earnings source audit", () => {
  it("never diagnoses a bounded query prefix as a source inconsistency", () => {
    expect(audit({ ledger: [], ledgerTruncated: true })).toEqual({
      status: "blocked",
      issues: ["source_ledger_limit_exceeded"],
      days: [],
    });
    expect(audit({ truncated: true })).toEqual({
      status: "blocked",
      issues: ["source_snapshot_limit_exceeded"],
      days: [],
    });
    expect(
      audit({ ledger: [], snapshots: [] }).days[0]?.sourceRowCount,
    ).toBeNull();
    const conflict = audit({
      snapshots: [snapshot(), snapshot({ contentSha256: "b".repeat(64) })],
    });
    expect(conflict.days[0]).toMatchObject({
      status: "conflict",
      sourceMicros: null,
      sourceRowCount: null,
    });
  });
  it("matches exact totals beyond safe Number range with retained evidence", () => {
    expect(audit()).toEqual({
      status: "matched",
      issues: [],
      days: [
        {
          day: query.from,
          status: "matched",
          sourceMicros: "9007199254740993000001",
          ledgerMicros: "9007199254740993000001",
          sourceRowCount: 2,
          artifactIds: [id],
        },
      ],
    });
  });
  it("never treats absent manifests, currencies or source rows as zero", () => {
    expect(audit({ snapshots: [] }).status).toBe("unverified");
    expect(
      audit({
        ledger: [],
        snapshots: [
          snapshot({
            manifest: { ...manifest(), totals: [], sourcePartCount: 0 },
          }),
        ],
      }),
    ).toMatchObject({
      status: "partial",
      days: [{ status: "missing", sourceMicros: null, ledgerMicros: null }],
    });
    expect(
      audit({
        snapshots: [snapshot({ manifest: { ...manifest(), totals: [] } })],
      }).issues,
    ).toContain("source_ledger_mismatch");
    expect(
      audit({ query: { ...query, currency: "EUR" }, ledger: [] }).status,
    ).toBe("partial");
    expect(
      audit({ query: { ...query, provider: "apple-app-store-connect" } })
        .status,
    ).toBe("unsupported");
  });
  it("retains explicit zero and refunds, without inventing days", () => {
    for (const value of ["0", "-1234567"]) {
      expect(
        audit({
          snapshots: [
            snapshot({
              manifest: {
                ...manifest(),
                totals: [{ ...manifest().totals[0], valueMicros: value }],
              },
            }),
          ],
          ledger: [{ ...ledger()[0]!, valueMicros: value }],
        }).status,
      ).toBe("matched");
    }
    expect(audit({ query: { ...query, to: "2026-10-03" } })).toMatchObject({
      status: "partial",
      days: [{ status: "matched" }, { status: "missing" }],
    });
  });
  it("detects omitted offsetting partitions even when total is unchanged", () => {
    expect(
      audit({
        snapshots: [
          snapshot({
            manifest: {
              ...manifest(),
              totals: [{ ...manifest().totals[0], partitionCount: 2 }],
            },
          }),
        ],
      }).issues,
    ).toContain("source_ledger_mismatch");
  });
  it("refuses matching money attributed to an obsolete artifact", () => {
    expect(
      audit({ ledger: [{ ...ledger()[0]!, rawArtifactId: other }] }).status,
    ).toBe("blocked");
    expect(audit({ ledger: [] }).status).toBe("blocked");
  });
  it("selects exact microsecond latest revisions including empty corrections", () => {
    expect(
      audit({
        snapshots: [
          snapshot(),
          snapshot({
            rawArtifactId: other,
            collectedAt: "2026-10-04T00:00:00.000002Z",
            manifest: { ...manifest(), totals: [] },
          }),
        ],
      }),
    ).toMatchObject({
      status: "blocked",
      days: [{ status: "mismatch", artifactIds: [other] }],
    });
  });
  it("refuses conflicting ties but permits identical complete snapshot ties", () => {
    expect(
      audit({
        snapshots: [
          snapshot(),
          snapshot({ rawArtifactId: other, contentSha256: "b".repeat(64) }),
        ],
      }).issues,
    ).toContain("conflicting_source_snapshots");
    expect(
      audit({ snapshots: [snapshot(), snapshot({ rawArtifactId: other })] })
        .status,
    ).toBe("matched");
  });
  it.each([
    { truncated: true },
    { snapshots: [snapshot({ digestValid: false })] },
    { snapshots: [snapshot({ manifest: {} })] },
    { snapshots: [snapshot({ stream: "store.downloads.other" })] },
    { snapshots: [snapshot(), snapshot({ stream: "store.purchases.other" })] },
    { streams: new Map([[id, "store.purchases.other"]]) },
  ])(
    "fails closed on incomplete or conflicting source input %j",
    (overrides) => {
      expect(audit(overrides).status).toBe("blocked");
    },
  );
  it.each([
    { to: query.from },
    { from: "2026-06-01" },
    { sourcePartCount: 0 },
    { totals: [manifest().totals[0], manifest().totals[0]] },
    { totals: [{ ...manifest().totals[0], day: "2026-09-30" }] },
    { totals: [{ ...manifest().totals[0], partitionCount: 3 }] },
    { totals: [{ ...manifest().totals[0], currency: "usd" }] },
  ])("rejects invalid canonical manifest %j", (overrides) => {
    expect(
      StoreProceedsSnapshotSchema.safeParse({ ...manifest(), ...overrides })
        .success,
    ).toBe(false);
  });
  it("withholds economics comparisons on source mismatch via the production builder", () => {
    const observation: EconomicsObservation = {
      id,
      seriesId: id,
      rawArtifactId: id,
      stream,
      windowStart: "2026-10-01T00:00:00.000Z",
      windowEnd: "2026-10-02T00:00:00.000Z",
      wholeUtcDay: true,
      value: "3",
      unit: "currency",
      dimensions: { store: "google_play", currency: "USD" },
      normalizedAt: "2026-10-04T00:00:00Z",
      freshUntil: "2099-01-01T00:00:00Z",
    };
    const report = buildApplicationEconomicsReport({
      applicationId: id,
      applicationName: "App",
      query,
      now: new Date("2026-10-05T00:00:00Z"),
      observations: [observation],
      costs: [],
      observationsTruncated: false,
      costsTruncated: false,
      sourceSnapshots: [snapshot()],
    });
    expect(report.revenue.status).toBe("blocked");
    expect(report.revenue.observedMicros).toBeNull();
    expect(report.observedContributionMicros).toBeNull();
    expect(report.observedAfterAdvertisingMicros).toBeNull();
    const truncated = buildApplicationEconomicsReport({
      applicationId: id,
      applicationName: "App",
      query,
      now: new Date("2026-10-05T00:00:00Z"),
      observations: [],
      costs: [],
      observationsTruncated: true,
      costsTruncated: false,
      sourceSnapshots: [snapshot()],
    });
    expect(truncated.revenue.sourceAudit).toEqual({
      status: "blocked",
      issues: ["source_ledger_limit_exceeded"],
      days: [],
    });
  });
});
