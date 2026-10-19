import {
  ApplicationIdSchema,
  ApplicationEconomicsReportSchema,
  EconomicsQuerySchema,
  appleAppStoreConnectProvider,
  googlePlayCloudStorageProvider,
  storeProceedsStream,
  type ApplicationEconomicsReport,
  type EconomicsQuery,
  type EconomicsEarningsConnection,
} from "@lantern/contracts";
import {
  reconcileEconomicsAdvertising,
  type EconomicsAdvertisingInput,
} from "./economics-advertising.js";
import {
  reconcileEconomicsSource,
  selectEconomicsSourceDays,
  type EconomicsSourceSnapshot,
} from "./economics-source-audit.js";

export type EconomicsObservation = {
  id: string;
  seriesId: string;
  rawArtifactId: string;
  windowStart: string;
  windowEnd: string;
  value: string;
  unit: string;
  dimensions: Record<string, unknown>;
  wholeUtcDay: boolean;
  normalizedAt: string;
  freshUntil: string;
  stream?: string;
};
export type EconomicsCost = {
  id: string;
  status: EconomicsCostStatus;
  estimatedMicros: string;
  actualMicros: string | null;
  source?: EconomicsCostSource;
  attributionConflict?: boolean;
};

type EconomicsCostBucket = {
  reservationCount: number;
  settled: bigint;
  reserved: bigint;
  unresolvedCount: number;
  releasedCount: number;
};
type EconomicsCostSource = "eve_model" | "billed_tool" | "unattributed";
type EconomicsCostStatus = "settled" | "reserved" | "released";
const economicsReservationIdSchema =
  ApplicationEconomicsReportSchema.shape.costs.shape.reservationIds.element;

function emptyEconomicsCostBucket(): EconomicsCostBucket {
  return {
    reservationCount: 0,
    settled: 0n,
    reserved: 0n,
    unresolvedCount: 0,
    releasedCount: 0,
  };
}

function isEconomicsCostSource(value: unknown): value is EconomicsCostSource {
  return (
    value === "eve_model" || value === "billed_tool" || value === "unattributed"
  );
}

function isEconomicsCostStatus(value: unknown): value is EconomicsCostStatus {
  return value === "settled" || value === "reserved" || value === "released";
}

function economicsCostRefusal(reason: string, reservationId: unknown): Error {
  const parsedId = economicsReservationIdSchema.safeParse(reservationId);
  return new Error(
    parsedId.success ? `${reason} for reservation ${parsedId.data}` : reason,
  );
}

function economicsCostProvenanceBucket(
  bucket: EconomicsCostBucket,
  truncated: boolean,
) {
  return {
    reservationCount: bucket.reservationCount,
    settledMicros: truncated ? null : bucket.settled.toString(),
    reservedMicros: truncated ? null : bucket.reserved.toString(),
    unresolvedCount: bucket.unresolvedCount,
    releasedCount: bucket.releasedCount,
  };
}

/** Money is exact; sub-micro fractions may only be trailing zeroes. */
export function decimalToSignedMicros(value: string): bigint {
  const match = /^(-?)(\d{1,100})(?:\.(\d{1,100}))?$/.exec(value);
  const whole = match?.[2];
  if (
    !match ||
    whole === undefined ||
    /[1-9]/.test((match[3] ?? "").slice(6))
  ) {
    throw new Error("Proceeds cannot be represented as integer micros");
  }
  return (
    (match[1] === "-" ? -1n : 1n) *
    (BigInt(whole) * 1_000_000n +
      BigInt((match[3] ?? "").slice(0, 6).padEnd(6, "0")))
  );
}

/** Formatting also avoids Number, including for totals larger than MAX_SAFE_INTEGER. */
export function formatEconomicsMicros(
  value: string | null,
  currency: string,
): string {
  if (value === null) return "Unavailable";
  const micros = BigInt(value);
  const absolute = micros < 0n ? -micros : micros;
  return `${micros < 0n ? "-" : ""}${currency} ${(absolute / 1_000_000n).toString()}.${(absolute % 1_000_000n).toString().padStart(6, "0")}`;
}

export function buildApplicationEconomicsReport(input: {
  applicationId: string;
  applicationName: string;
  query: EconomicsQuery;
  now: Date;
  observations: readonly EconomicsObservation[];
  costs: readonly EconomicsCost[];
  observationsTruncated: boolean;
  costsTruncated: boolean;
  advertising?: EconomicsAdvertisingInput;
  sourceSnapshots?: readonly EconomicsSourceSnapshot[];
  sourceSnapshotsTruncated?: boolean;
  earningsConnections?: readonly EconomicsEarningsConnection[];
  earningsCatalogTruncated?: boolean;
}): ApplicationEconomicsReport {
  const applicationId = ApplicationIdSchema.parse(input.applicationId);
  const query = EconomicsQuerySchema.parse(input.query);
  const issues = new Set<string>();
  if (input.observationsTruncated) issues.add("observation_limit_exceeded");
  let candidates = input.observations;
  const currentSourceArtifactIds = new Set<string>();
  if (query.earningsConnectionId) {
    const selectedStream = storeProceedsStream(query.earningsConnectionId);
    const selection = selectEconomicsSourceDays(
      query,
      input.sourceSnapshots ?? [],
    );
    for (const issue of selection.issues) issues.add(issue);
    const artifacts = new Map<string, string>();
    for (const { day, latest, conflict } of selection.days) {
      for (const row of latest) currentSourceArtifactIds.add(row.rawArtifactId);
      if (conflict) issues.add("conflicting_source_snapshots");
      // There is no authoritative single batch for a conflicting day.
      else if (latest[0]) artifacts.set(day, latest[0].rawArtifactId);
    }
    if (selection.days.some((day) => !day.latest.length))
      issues.add("current_source_snapshot_unavailable");
    candidates = input.observations.filter(
      (row) =>
        row.rawArtifactId === artifacts.get(row.windowStart.slice(0, 10)) &&
        row.stream === selectedStream,
    );
  }
  const latest = new Map<
    string,
    { row: EconomicsObservation; revisions: EconomicsObservation[] }
  >();
  for (const row of candidates) {
    const key = `${row.seriesId}:${row.windowStart}`;
    const previous = latest.get(key);
    if (!previous || row.normalizedAt > previous.row.normalizedAt)
      latest.set(key, { row, revisions: [row] });
    else if (row.normalizedAt === previous.row.normalizedAt)
      previous.revisions.push(row);
  }
  const observations: ApplicationEconomicsReport["revenue"]["observations"] =
    [];
  const dimensionKeys = new Set<string>();
  const dimensionOwners = new Map<string, string>();
  const dimensionValues = new Map<string, Set<string>>();
  let proceeds = 0n;
  for (const { row, revisions } of latest.values()) {
    const day = row.windowStart.slice(0, 10);
    let micros: bigint;
    try {
      micros = decimalToSignedMicros(row.value);
      if (
        revisions.some(
          (revision) => decimalToSignedMicros(revision.value) !== micros,
        )
      )
        issues.add("conflicting_latest_revision");
    } catch {
      issues.add("unrepresentable_proceeds");
      continue;
    }
    if (
      !row.wholeUtcDay ||
      row.windowStart !== `${day}T00:00:00.000Z` ||
      Date.parse(row.windowEnd) - Date.parse(row.windowStart) !== 86_400_000 ||
      day < query.from ||
      day >= query.to
    )
      issues.add("non_daily_or_overlapping_window");
    if (
      row.unit !==
      (query.provider === appleAppStoreConnectProvider ? "usd" : "currency")
    )
      issues.add("unexpected_unit");
    const expectedStore =
      query.provider === appleAppStoreConnectProvider
        ? "apple_app_store"
        : "google_play";
    if (
      row.dimensions.store !== expectedStore ||
      (query.provider === googlePlayCloudStorageProvider &&
        row.dimensions.currency !== query.currency)
    )
      issues.add("source_currency_or_store_mismatch");
    if (
      revisions.some(
        (revision) => Date.parse(revision.freshUntil) <= input.now.getTime(),
      )
    )
      issues.add("stale_observations");
    const entries = Object.entries(row.dimensions).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    dimensionKeys.add(JSON.stringify(entries.map(([key]) => key)));
    const signature = JSON.stringify(entries);
    for (const [key, value] of entries) {
      if (typeof value !== "string") {
        issues.add("invalid_dimensions");
        continue;
      }
      const values = dimensionValues.get(key) ?? new Set<string>();
      values.add(value.trim().toLowerCase());
      dimensionValues.set(key, values);
    }
    const owner = dimensionOwners.get(signature);
    if (owner && owner !== row.seriesId)
      issues.add("duplicate_dimension_series");
    dimensionOwners.set(signature, row.seriesId);
    proceeds += micros;
    observations.push({
      id: row.id,
      seriesId: row.seriesId,
      rawArtifactId: row.rawArtifactId,
      day,
      valueMicros: micros.toString(),
      normalizedAt: row.normalizedAt,
      freshUntil: row.freshUntil,
    });
  }
  if (dimensionKeys.size > 1) issues.add("mixed_dimension_rollups");
  for (const values of dimensionValues.values()) {
    if (
      values.size > 1 &&
      ["all", "total", "*"].some((marker) => values.has(marker))
    )
      issues.add("aggregate_dimension_overlap");
  }
  observations.sort(
    (a, b) => a.day.localeCompare(b.day) || a.id.localeCompare(b.id),
  );
  const observedDays = new Set(observations.map((row) => row.day));
  const selectedObservationIds = new Set(observations.map((row) => row.id));
  const missingDays: string[] = [];
  for (
    let time = Date.parse(query.from);
    time < Date.parse(query.to);
    time += 86_400_000
  ) {
    const day = new Date(time).toISOString().slice(0, 10);
    if (!observedDays.has(day)) missingDays.push(day);
  }
  const costBuckets = {
    eve_model: emptyEconomicsCostBucket(),
    billed_tool: emptyEconomicsCostBucket(),
    unattributed: emptyEconomicsCostBucket(),
  };
  let attributionConflictCount = 0;
  for (const cost of input.costs) {
    const sourceValue: unknown = cost.source ?? "unattributed";
    if (!isEconomicsCostSource(sourceValue)) {
      throw economicsCostRefusal("Unknown economics cost source", cost.id);
    }
    const source = sourceValue;
    const statusValue: unknown = cost.status;
    if (!isEconomicsCostStatus(statusValue))
      throw economicsCostRefusal("Unknown economics cost status", cost.id);
    const costStatus = statusValue;
    if (
      cost.attributionConflict !== undefined &&
      typeof cost.attributionConflict !== "boolean"
    )
      throw economicsCostRefusal(
        "Invalid economics attribution conflict flag",
        cost.id,
      );
    if (cost.attributionConflict && source !== "unattributed")
      throw economicsCostRefusal(
        "Conflicting economics attribution must be unattributed",
        cost.id,
      );
    const bucket = costBuckets[source];
    bucket.reservationCount++;
    if (cost.attributionConflict === true) attributionConflictCount++;
    if (costStatus === "released") {
      bucket.releasedCount++;
    } else if (costStatus === "reserved") {
      const estimate = BigInt(cost.estimatedMicros);
      bucket.reserved += estimate;
      bucket.unresolvedCount++;
    } else if (cost.actualMicros === null) {
      bucket.unresolvedCount++;
    } else {
      const actual = BigInt(cost.actualMicros);
      bucket.settled += actual;
    }
  }
  const costTotals = Object.values(costBuckets).reduce(
    (totals, bucket) => ({
      settled: totals.settled + bucket.settled,
      reserved: totals.reserved + bucket.reserved,
      unresolvedCount: totals.unresolvedCount + bucket.unresolvedCount,
      releasedCount: totals.releasedCount + bucket.releasedCount,
    }),
    { settled: 0n, reserved: 0n, unresolvedCount: 0, releasedCount: 0 },
  );
  const sourceAudit = reconcileEconomicsSource({
    query,
    snapshots: input.sourceSnapshots ?? [],
    truncated: input.sourceSnapshotsTruncated ?? false,
    ledgerTruncated: input.observationsTruncated,
    ledger: observations,
    streams: new Map(
      input.observations.map((row) => [row.id, row.stream ?? "unknown"]),
    ),
  });
  for (const issue of sourceAudit.issues) issues.add(issue);
  const selectedArtifactIds = new Set([
    ...currentSourceArtifactIds,
    ...sourceAudit.days.flatMap((day) => day.artifactIds),
    ...observations.map((row) => row.rawArtifactId),
  ]);
  const historyTruncated =
    input.observationsTruncated || (input.sourceSnapshotsTruncated ?? false);
  const blocked = issues.size > 0;
  let status: ApplicationEconomicsReport["revenue"]["status"] = "covered";
  if (blocked) status = "blocked";
  else if (!observations.length) status = "missing";
  else if (missingDays.length) status = "partial";
  const advertising = reconcileEconomicsAdvertising(
    query,
    input.advertising ?? {
      bindings: [],
      reports: [],
      catalogTruncated: false,
      reportsTruncated: false,
    },
  );
  const observedContributionMicros =
    status === "covered" &&
    query.currency === "USD" &&
    !costTotals.unresolvedCount &&
    !input.costsTruncated
      ? proceeds - costTotals.settled
      : null;
  return ApplicationEconomicsReportSchema.parse({
    applicationId,
    applicationName: input.applicationName,
    query,
    generatedAt: input.now.toISOString(),
    revenue: {
      status,
      observedMicros:
        blocked || !observations.length ? null : proceeds.toString(),
      missingDays,
      issues: [...issues].sort(),
      observations,
      supersededCount: input.observations.length - latest.size,
      sourceAudit,
      sourceSelection: {
        mode: query.earningsConnectionId ? "current_snapshot" : "historical",
        selectedConnectionId: query.earningsConnectionId ?? null,
        connections: input.earningsConnections ?? [],
        catalogTruncated: input.earningsCatalogTruncated ?? false,
        historyTruncated,
        excludedObservationIds: historyTruncated
          ? []
          : input.observations
              .filter((row) => !selectedObservationIds.has(row.id))
              .map((row) => row.id)
              .sort(),
        // A bounded prefix cannot establish that an artifact is superseded.
        excludedArtifactIds: historyTruncated
          ? []
          : [
              ...new Set(
                [...(input.sourceSnapshots ?? []), ...input.observations]
                  .map((row) => row.rawArtifactId)
                  .filter((id) => !selectedArtifactIds.has(id)),
              ),
            ].sort(),
      },
    },
    costs: {
      currency: "USD",
      settledMicros: input.costsTruncated
        ? null
        : costTotals.settled.toString(),
      reservedMicros: input.costsTruncated
        ? null
        : costTotals.reserved.toString(),
      unresolvedCount: costTotals.unresolvedCount,
      releasedCount: costTotals.releasedCount,
      reservationIds: input.costs.map((cost) => cost.id),
      truncated: input.costsTruncated,
      provenance: {
        eve_model: economicsCostProvenanceBucket(
          costBuckets.eve_model,
          input.costsTruncated,
        ),
        billed_tool: economicsCostProvenanceBucket(
          costBuckets.billed_tool,
          input.costsTruncated,
        ),
        unattributed: economicsCostProvenanceBucket(
          costBuckets.unattributed,
          input.costsTruncated,
        ),
        attributionConflictCount,
      },
    },
    observedContributionMicros: observedContributionMicros?.toString() ?? null,
    advertising,
    observedAfterAdvertisingMicros:
      observedContributionMicros !== null &&
      advertising.status === "covered" &&
      advertising.currency === query.currency &&
      advertising.spendMicros !== null
        ? (
            observedContributionMicros - BigInt(advertising.spendMicros)
          ).toString()
        : null,
    caveats: [
      "Observed proceeds less recorded automation cost is not profit, CAC, LTV, or causal attribution.",
      "Daily observed coverage does not certify transaction or dimension-partition completeness; store proceeds may be revised.",
      "Costs are USD ledger actuals attributed by reservation occurrence time, not verified provider invoices; released reservations are excluded.",
      "Business coverage is partial: selected advertising is provider-reported, not an invoice or proof of all accounts/campaigns; infrastructure, payroll, taxes and other expenses are excluded.",
      ...(query.currency !== "USD"
        ? [
            "Revenue and cost currencies differ; no FX conversion or contribution is calculated.",
          ]
        : []),
    ],
  });
}
