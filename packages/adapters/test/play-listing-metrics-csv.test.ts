import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parsePlayListingMetricsCsv } from "../src/play-listing-metrics-csv.js";
const now = new Date("2026-11-04T12:00:00Z");
const fixture = (name: string) =>
  readFileSync(
    new URL(`./fixtures/play-listing-metrics-${name}.csv`, import.meta.url),
    "utf8",
  );
const header =
  'Date,"Unique user install clicks (Per interval, Daily): All countries / regions",Notes\n';
describe("Play listing-intent CSV", () => {
  it("preserves the exact artifact digest, explicit zero and separate country totals", () => {
    const csv = "\uFEFF" + fixture("clicks");
    const result = parsePlayListingMetricsCsv(csv, now);
    expect(result.csvSha256).toBe(
      createHash("sha256").update(csv).digest("hex"),
    );
    expect(result.points.map((p) => p.value)).toEqual(["1", "0", "1"]);
    expect(result.metrics).toEqual([
      "store_listing_unique_user_install_clicks",
    ]);
    expect(result.points[2]).toMatchObject({
      windowStart: "2026-11-01T07:00:00Z",
      windowEnd: "2026-11-02T08:00:00Z",
    });
  });
  it("uses 23-hour spring and 25-hour autumn Pacific reporting days", () => {
    const spring = parsePlayListingMetricsCsv(
      header + '"Mar 8, 2026",2,\n',
      now,
    ).points[0]!;
    expect(Date.parse(spring.windowEnd) - Date.parse(spring.windowStart)).toBe(
      23 * 3600000,
    );
    const autumn = parsePlayListingMetricsCsv(fixture("clicks"), now)
      .points[2]!;
    expect(Date.parse(autumn.windowEnd) - Date.parse(autumn.windowStart)).toBe(
      25 * 3600000,
    );
  });
  it("normalizes percentages exactly without treating missing as zero", () => {
    const result = parsePlayListingMetricsCsv(fixture("ctr"), now);
    expect(result.points.map((p) => p.value)).toEqual(["0.5", "0.1429"]);
    expect(
      result.points.every(
        (p) => p.metric === "store_listing_install_click_through_rate",
      ),
    ).toBe(true);
    expect(
      parsePlayListingMetricsCsv(fixture("visitors"), now).metrics,
    ).toEqual(["store_listing_install_intent_visitors"]);
  });
  it.each([
    "+1",
    "-1",
    "1.2",
    "1e3",
    "1,000",
    "01",
    " 1",
    "9999999999999999999",
  ])("rejects invalid count %s", (value) => {
    expect(() =>
      parsePlayListingMetricsCsv(header + `"Oct 30, 2026","${value}",\n`, now),
    ).toThrow("unsigned integer");
  });
  it.each(["+1%", "100.1%", "NaN%", "0.5", "-1%", "101%"])(
    "rejects invalid CTR %s",
    (value) => {
      const csv = fixture("ctr").replace("50%", value);
      expect(() => parsePlayListingMetricsCsv(csv, now)).toThrow();
    },
  );
  it.each(["2026-02-30", "0000-01-01", "2026-11-04", "2026-11-05"])(
    "rejects impossible or unclosed date %s",
    (day) => {
      expect(() =>
        parsePlayListingMetricsCsv(header + `${day},1,\n`, now),
      ).toThrow();
    },
  );
  it("rejects malformed, unsupported and duplicate input without echoing notes", () => {
    for (const csv of [
      header + "2026-10-30,1,\n2026-10-30,2,\n",
      header + "2026-10-30,-,\n",
      header + "2026-10-30,1,extra,column\n",
      header + '2026-10-30,1,"SECRET',
      header.replace("All countries / regions", "Germany") + "2026-10-30,1,\n",
      header.replace("Daily", "Weekly") + "2026-10-30,1,\n",
      header + "2026-10-30,1,\ud800",
      header + "2026-10-30,1,\0",
      "x".repeat(131073),
    ]) {
      expect(() => parsePlayListingMetricsCsv(csv, now)).toThrow();
      try {
        parsePlayListingMetricsCsv(csv, now);
      } catch (error) {
        expect(String(error)).not.toContain("SECRET");
      }
    }
  });
  it("retains missing calendar days without fabrication and handles multiline notes", () => {
    const result = parsePlayListingMetricsCsv(
      header + '2026-10-28,2,"quoted ""release""\nnote"\n2026-10-30,3,\n',
      now,
    );
    expect(result.points.map((p) => p.day)).toEqual([
      "2026-10-28",
      "2026-10-30",
    ]);
  });
});

it("accepts wider country breakdowns within the file/record limits", () => {
  const extra = Array.from(
    { length: 60 },
    (_, i) =>
      `"Unique user install clicks (Per interval, Daily): Country ${String(i)}"`,
  );
  const csv =
    header.trimEnd().replace(/,Notes$/, "," + extra.join(",") + ",Notes") +
    "\n2026-10-30,1," +
    Array(60).fill("999").join(",") +
    ",\n";
  expect(
    parsePlayListingMetricsCsv(csv, now).points.map((p) => p.value),
  ).toEqual(["1"]);
});

it("locates invalid measurements without exposing their raw value or notes", () => {
  expect(() =>
    parsePlayListingMetricsCsv(header + "2026-10-30,+7,SECRET\n", now),
  ).toThrow("2026-10-30, Unique user install clicks");
});

it("reports unsupported runtime separately from malformed data", async () => {
  const { vi } = await import("vitest");
  const { PlayListingCsvRuntimeError } =
    await import("../src/play-listing-metrics-csv.js");
  vi.stubGlobal("Temporal", undefined);
  try {
    expect(() =>
      parsePlayListingMetricsCsv(header + "2026-10-30,1,\n", now),
    ).toThrow(PlayListingCsvRuntimeError);
  } finally {
    vi.unstubAllGlobals();
  }
});
