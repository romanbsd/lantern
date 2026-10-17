import { describe, expect, it } from "vitest";
import { EconomicsQuerySchema, storeProceedsStream } from "@lantern/contracts";
import {
  buildApplicationEconomicsReport,
  type EconomicsObservation,
} from "../src/application-economics.js";
import type { EconomicsSourceSnapshot } from "../src/economics-source-audit.js";

const connection = "11111111-1111-4111-8111-111111111111";
const oldId = "22222222-2222-4222-8222-222222222222";
const currentId = "33333333-3333-4333-8333-333333333333";
const refundId = "44444444-4444-4444-8444-444444444444";
const query = EconomicsQuerySchema.parse({
  from: "2026-10-01",
  to: "2026-10-02",
  provider: "google-play-cloud-storage",
  currency: "USD",
  earningsConnectionId: connection,
});
const stream = `store.purchases.${connection}`;
function source(
  id: string,
  valueMicros = "10000001",
  overrides: Partial<EconomicsSourceSnapshot> = {},
): EconomicsSourceSnapshot {
  return {
    rawArtifactId: id,
    stream,
    contentSha256: id.replaceAll("-", "").repeat(2),
    digestValid: true,
    collectedAt:
      id === oldId
        ? "2026-10-04T00:00:00.000001Z"
        : "2026-10-04T00:00:00.000002Z",
    manifest: {
      version: 1,
      from: query.from,
      to: query.to,
      sourcePartCount: 1,
      totals: [
        {
          day: query.from,
          currency: "USD",
          rowCount: 1,
          partitionCount: 1,
          valueMicros,
        },
      ],
    },
    ...overrides,
  };
}
function observation(
  id: string,
  artifact = id,
  value = "10.000001",
): EconomicsObservation {
  return {
    id,
    seriesId: connection,
    rawArtifactId: artifact,
    stream,
    windowStart: `${query.from}T00:00:00.000Z`,
    windowEnd: `${query.to}T00:00:00.000Z`,
    wholeUtcDay: true,
    value,
    unit: "currency",
    dimensions: {
      store: "google_play",
      currency: "USD",
      transaction_type: "Charge",
    },
    normalizedAt: "2026-10-04T00:00:00.000002Z",
    freshUntil: "2099-01-01T00:00:00.000Z",
  };
}
function report(
  overrides: Partial<
    Parameters<typeof buildApplicationEconomicsReport>[0]
  > = {},
) {
  return buildApplicationEconomicsReport({
    applicationId: connection,
    applicationName: "App",
    query,
    now: new Date("2026-10-05"),
    observations: [observation(currentId)],
    costs: [],
    observationsTruncated: false,
    costsTruncated: false,
    sourceSnapshots: [source(currentId)],
    ...overrides,
  });
}
describe("current collected earnings projection", () => {
  it.each([
    { observationsTruncated: true },
    { sourceSnapshotsTruncated: true },
  ])("withholds exclusion claims when history is truncated %j", (overrides) => {
    const result = report({
      ...overrides,
      observations: [observation(oldId), observation(currentId)],
      sourceSnapshots: [source(oldId), source(currentId)],
    });
    expect(result.revenue.sourceSelection).toMatchObject({
      historyTruncated: true,
      excludedObservationIds: [],
      excludedArtifactIds: [],
    });
    expect(result.revenue.observedMicros).toBeNull();
  });
  it("canonicalizes and validates source stream identifiers", () => {
    expect(storeProceedsStream("AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA")).toBe(
      "store.purchases.aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    );
    expect(() => storeProceedsStream("foreign")).toThrow();
  });
  it("retains legacy observation artifact identities even without source manifests", () => {
    const result = report({
      observations: [observation(oldId)],
      sourceSnapshots: [],
    });
    expect(result.revenue.status).toBe("blocked");
    expect(result.revenue.sourceSelection.excludedObservationIds).toEqual([
      oldId,
    ]);
    expect(result.revenue.sourceSelection.excludedArtifactIds).toEqual([oldId]);
  });
  it("replaces removed partitions and exposes excluded immutable identities", () => {
    const result = report({
      observations: [
        observation(oldId),
        {
          ...observation(refundId, oldId, "-2"),
          seriesId: refundId,
          dimensions: {
            store: "google_play",
            currency: "USD",
            transaction_type: "Refund",
          },
        },
        observation(currentId),
      ],
      sourceSnapshots: [source(oldId, "8000001"), source(currentId)],
    });
    expect(result.revenue).toMatchObject({
      status: "covered",
      observedMicros: "10000001",
      supersededCount: 2,
      sourceAudit: { status: "matched" },
      sourceSelection: {
        mode: "current_snapshot",
        selectedConnectionId: connection,
        excludedObservationIds: [oldId, refundId],
        excludedArtifactIds: [oldId],
      },
    });
    expect(result.revenue.observations.map((row) => row.id)).toEqual([
      currentId,
    ]);
  });
  it.each(["0", "-2000000"])("preserves explicit signed source %s", (value) => {
    const result = report({
      observations: [
        observation(currentId, currentId, value === "0" ? "0" : "-2"),
      ],
      sourceSnapshots: [source(currentId, value)],
    });
    expect(result.revenue.observedMicros).toBe(value);
    expect(result.revenue.sourceAudit.status).toBe("matched");
  });
  it.each([
    { totals: [] },
    {
      totals: [
        {
          day: query.from,
          currency: "EUR",
          rowCount: 1,
          partitionCount: 1,
          valueMicros: "10000001",
        },
      ],
    },
  ])(
    "never falls back when a current batch lacks currency rows %j",
    ({ totals }) => {
      const latest = source(currentId);
      const result = report({
        observations: [observation(oldId)],
        sourceSnapshots: [
          source(oldId),
          { ...latest, manifest: { ...(latest.manifest as object), totals } },
        ],
      });
      expect(result.revenue).toMatchObject({
        status: "missing",
        observedMicros: null,
        missingDays: [query.from],
        sourceAudit: { status: "partial" },
      });
      expect(result.revenue.observations).toEqual([]);
      expect(result.observedContributionMicros).toBeNull();
    },
  );
  it("selects each day independently with exact microseconds and exclusive boundaries", () => {
    const second = source(oldId, "10000001", {
      manifest: {
        version: 1,
        from: "2026-10-01",
        to: "2026-10-03",
        sourcePartCount: 1,
        totals: [
          {
            day: "2026-10-02",
            currency: "USD",
            rowCount: 1,
            partitionCount: 1,
            valueMicros: "3000000",
          },
        ],
      },
    });
    const result = report({
      query: { ...query, to: "2026-10-03" },
      sourceSnapshots: [second, source(currentId)],
      observations: [
        observation(currentId),
        {
          ...observation(oldId, oldId, "3"),
          windowStart: "2026-10-02T00:00:00.000Z",
          windowEnd: "2026-10-03T00:00:00.000Z",
        },
      ],
    });
    expect(result.revenue.observedMicros).toBe("13000001");
    expect(result.revenue.sourceAudit.status).toBe("matched");
  });
  it("does not double count equivalent ties, independent of input order", () => {
    const sources = [
      source(currentId),
      { ...source(currentId), rawArtifactId: oldId },
    ];
    for (const snapshots of [sources, [...sources].reverse()]) {
      const result = report({
        sourceSnapshots: snapshots,
        observations: [observation(oldId), observation(currentId)],
      });
      expect(result.revenue.observedMicros).toBe("10000001");
      expect(result.revenue.observations.map((row) => row.id)).toEqual([oldId]);
      expect(result.revenue.sourceAudit.days[0]?.artifactIds).toEqual([
        oldId,
        currentId,
      ]);
    }
  });
  it("retains conflicting current candidates in the source audit, not as superseded history", () => {
    const result = report({
      sourceSnapshots: [
        source(currentId),
        source(oldId, "9000000", {
          collectedAt: "2026-10-04T00:00:00.000002Z",
        }),
      ],
    });
    expect(result.revenue.status).toBe("blocked");
    expect(result.revenue.sourceAudit.days[0]?.artifactIds).toEqual([
      oldId,
      currentId,
    ]);
    expect(result.revenue.sourceSelection.excludedArtifactIds).toEqual([]);
  });
  it.each([
    { sourceSnapshots: [] },
    {
      sourceSnapshots: [source(currentId, "10000001", { digestValid: false })],
    },
    {
      sourceSnapshots: [
        source(currentId),
        source(oldId, "9000000", {
          collectedAt: "2026-10-04T00:00:00.000002Z",
        }),
      ],
    },
    { sourceSnapshotsTruncated: true },
    { observationsTruncated: true },
    {
      observations: [
        { ...observation(currentId), freshUntil: "2026-10-05T00:00:00.000Z" },
      ],
    },
    { observations: [{ ...observation(currentId), wholeUtcDay: false }] },
    {
      observations: [
        { ...observation(currentId), stream: "store.purchases.foreign" },
      ],
    },
  ])(
    "withholds comparisons for unsupported or ambiguous current evidence %j",
    (overrides) => {
      const result = report(overrides);
      expect(result.revenue.status).toBe("blocked");
      expect(result.revenue.observedMicros).toBeNull();
      expect(result.observedContributionMicros).toBeNull();
    },
  );
  it("normalizes selector IDs and refuses unsupported provider combinations", () => {
    const uppercase = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
    expect(
      EconomicsQuerySchema.parse({ ...query, earningsConnectionId: uppercase })
        .earningsConnectionId,
    ).toBe(uppercase.toLowerCase());
    expect(
      EconomicsQuerySchema.parse({ ...query, earningsConnectionId: "" })
        .earningsConnectionId,
    ).toBeUndefined();
    expect(
      EconomicsQuerySchema.safeParse({
        ...query,
        provider: "apple-app-store-connect",
      }).success,
    ).toBe(false);
    expect(
      EconomicsQuerySchema.safeParse({
        ...query,
        earningsConnectionId: [connection],
      }).success,
    ).toBe(false);
  });
});
