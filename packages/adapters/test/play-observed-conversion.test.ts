import { expect, it } from "vitest";
import { observedCountryConversion } from "../src/play-observed-conversion.js";
import type { StoreReportPoint } from "../src/store-reports.js";
const pair = (
  country: string,
  visitors: string,
  acquisitions: string,
): StoreReportPoint[] => [
  {
    date: "2026-10-20",
    metric: "store_listing_visitors",
    unit: "count",
    value: visitors,
    dimensions: { store: "google_play", country },
  },
  {
    date: "2026-10-20",
    metric: "store_listing_acquisitions",
    unit: "count",
    value: acquisitions,
    dimensions: { store: "google_play", country },
  },
];
it("weights counts rather than averaging ratios, retains exact large integers and deduplicates identical pairs", () => {
  const input = [
    ...pair("US", "100", "20"),
    ...pair("GB", "10", "5"),
    ...pair("GB", "10", "5"),
  ];
  const result = observedCountryConversion(input, "2026-10-21");
  expect(result.map((p) => p.value)).toEqual(["110", "25", "0.227272727273"]);
  expect(input).toHaveLength(6);
  expect(
    observedCountryConversion(
      pair("US", "90071992547409930", "45035996273704965"),
      "2026-10-21",
    ).map((p) => p.value),
  ).toEqual(["90071992547409930", "45035996273704965", "0.5"]);
});
it("refuses missing pairs, conflicts, mixed totals, invalid counts, impossible ratios and open dates", () => {
  for (const input of [
    pair("US", "0", "1"),
    pair("US", "2", "3"),
    pair("US", "-1", "0"),
    pair("US", "1.5", "1"),
    pair("", "10", "2"),
    pair("ALL", "10", "2"),
    pair("ZZ", "10", "2"),
    pair("EU", "10", "2"),
    pair("US", "10", "2").slice(0, 1),
    [...pair("US", "10", "2"), ...pair("US", "11", "2")],
  ])
    expect(observedCountryConversion(input, "2026-10-21")).toEqual([]);
  expect(
    observedCountryConversion(pair("US", "10", "2"), "2026-10-20"),
  ).toEqual([]);
});
it("retains exact measured zero counts without fabricating a conversion ratio", () => {
  expect(
    observedCountryConversion(
      [...pair("US", "0", "0"), ...pair("Other", "0", "0")],
      "2026-10-21",
    ),
  ).toEqual([
    {
      date: "2026-10-20",
      metric: "store_listing_visitors",
      unit: "count",
      value: "0",
      dimensions: { store: "google_play" },
    },
    {
      date: "2026-10-20",
      metric: "store_listing_acquisitions",
      unit: "count",
      value: "0",
      dimensions: { store: "google_play" },
    },
  ]);
});

it("includes the explicit privacy-grouped Other bucket without treating it as complete coverage", () => {
  expect(
    observedCountryConversion(pair("Other", "10", "2"), "2026-10-21").map(
      (p) => p.value,
    ),
  ).toEqual(["10", "2", "0.2"]);
  expect(
    observedCountryConversion(
      [...pair("US", "100", "20"), ...pair("Other", "10", "5")],
      "2026-10-21",
    ).map((p) => p.value),
  ).toEqual(["110", "25", "0.227272727273"]);
});
