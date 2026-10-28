import type { StoreReportPoint } from "./store-reports.js";
import { isPlayCountryBucket } from "./play-country-bucket.js";

/** Observed population only: omitted/suppressed countries are not estimated. */
export function observedCountryConversion(
  points: readonly StoreReportPoint[],
  today: string,
): StoreReportPoint[] {
  const days = new Map<
    string,
    Map<string, { visitors?: bigint; acquisitions?: bigint }>
  >();
  const invalid = new Set<string>();
  for (const point of points) {
    if (!point.metric.startsWith("store_listing_")) continue;
    const country = point.dimensions.country;
    const groups =
      days.get(point.date) ??
      new Map<string, { visitors?: bigint; acquisitions?: bigint }>();
    days.set(point.date, groups);
    if (
      point.date >= today ||
      !country ||
      !isPlayCountryBucket(country) ||
      Object.keys(point.dimensions).some(
        (k) => !["store", "country"].includes(k),
      )
    ) {
      invalid.add(point.date);
      continue;
    }
    const row = groups.get(country) ?? {};
    groups.set(country, row);
    const key =
      point.metric === "store_listing_visitors"
        ? "visitors"
        : point.metric === "store_listing_acquisitions"
          ? "acquisitions"
          : null;
    if (!key) continue;
    if (point.unit !== "count" || !/^\d+$/.test(point.value)) {
      invalid.add(point.date);
      continue;
    }
    const value = BigInt(point.value);
    if (row[key] !== undefined && row[key] !== value) invalid.add(point.date);
    row[key] = value;
  }
  const result: StoreReportPoint[] = [];
  for (const [date, countries] of days) {
    let visitors = 0n,
      acquisitions = 0n;
    for (const row of countries.values()) {
      if (
        row.visitors === undefined ||
        row.acquisitions === undefined ||
        row.acquisitions > row.visitors
      ) {
        invalid.add(date);
        continue;
      }
      visitors += row.visitors;
      acquisitions += row.acquisitions;
    }
    if (invalid.has(date)) continue;
    // A measured zero day is coverage, but has no measurable conversion ratio.
    for (const [metric, value] of [
      ["store_listing_visitors", visitors.toString()],
      ["store_listing_acquisitions", acquisitions.toString()],
    ] as const)
      result.push({
        date,
        metric,
        unit: "count",
        value,
        dimensions: { store: "google_play" },
      });
    if (visitors === 0n) continue;
    const scaled = (
      (acquisitions * 1_000_000_000_000n + visitors / 2n) /
      visitors
    )
      .toString()
      .padStart(13, "0");
    const fraction = scaled.slice(-12).replace(/0+$/, "");
    const ratio = scaled.slice(0, -12) + (fraction ? `.${fraction}` : "");
    result.push({
      date,
      metric: "store_listing_conversion_rate",
      unit: "ratio",
      value: ratio,
      dimensions: { store: "google_play" },
    });
  }
  return result;
}
