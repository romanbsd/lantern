/// <reference lib="esnext.temporal" />
/// <reference lib="es2024.string" />
import { parse } from "csv-parse/sync";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  playListingCsvByteLimit,
  playListingMetrics,
  playListingReportingTimezone,
  type PlayListingMetric,
} from "@lantern/contracts";

export class PlayListingCsvRuntimeError extends Error {
  override readonly name = "PlayListingCsvRuntimeError";
}
const overallSuffix = "All countries / regions";

export type PlayListingCsvPoint = {
  day: string;
  metric: PlayListingMetric;
  value: string;
  unit: "count" | "ratio";
  windowStart: string;
  windowEnd: string;
};

function invalid(message: string): never {
  throw new z.ZodError([{ code: "custom", path: ["csv"], message }]);
}

const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function sourceDay(value: string): Temporal.PlainDate {
  const english = /^([A-Z][a-z]{2}) ([1-9]|[12][0-9]|3[01]), ([0-9]{4})$/.exec(
    value,
  );
  let iso = value;
  if (english) {
    const month = months.indexOf(english[1] ?? "") + 1;
    if (!month) invalid("Unsupported reporting date");
    iso = `${english[3] ?? ""}-${String(month).padStart(2, "0")}-${(english[2] ?? "").padStart(2, "0")}`;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || iso.startsWith("0000-"))
    invalid("Unsupported reporting date");
  try {
    return Temporal.PlainDate.from(iso, { overflow: "reject" });
  } catch {
    return invalid("Invalid reporting date");
  }
}

function valueFor(
  value: string,
  unit: "count" | "ratio",
  context: string,
): string | null {
  if (value === "" || value === "-") return null;
  if (unit === "count") {
    if (!/^(?:0|[1-9][0-9]{0,17})$/.test(value))
      invalid(`${context}: Invalid unsigned integer count`);
    return value;
  }
  const match = /^(0|[1-9][0-9]{0,2})(?:\.([0-9]{1,8}))?%$/.exec(value);
  if (!match)
    invalid(
      `${context}: CTR must be an explicit percentage between 0% and 100%`,
    );
  const fraction = match[2] ?? "";
  const scaled = BigInt(`${match[1] ?? "0"}${fraction}`);
  const scale = 10n ** BigInt(fraction.length + 2);
  if (scaled > scale) invalid(`${context}: CTR exceeds 100%`);
  const digits = scaled.toString().padStart(fraction.length + 3, "0");
  const whole = digits.slice(0, -fraction.length - 2);
  const decimal = digits.slice(-fraction.length - 2).replace(/0+$/, "");
  return decimal ? `${whole}.${decimal}` : whole;
}

export function parsePlayListingMetricsCsv(csv: string, now = new Date()) {
  if (typeof Temporal === "undefined")
    throw new PlayListingCsvRuntimeError(
      "Play listing CSV import requires Node 26 Temporal support",
    );
  if (Buffer.byteLength(csv, "utf8") > playListingCsvByteLimit)
    invalid(`CSV exceeds ${String(playListingCsvByteLimit)} UTF-8 bytes`);
  if (csv.includes("\0") || !csv.isWellFormed())
    invalid("CSV contains invalid Unicode or NUL characters");
  let rows: string[][];
  try {
    rows = parse(csv, {
      bom: true,
      skip_empty_lines: true,
      max_record_size: 16_384,
    });
  } catch {
    return invalid("Invalid time-series CSV syntax");
  }
  const header = rows.shift();
  if (header?.[0] !== "Date" || rows.length === 0 || rows.length > 366) {
    invalid("Expected Date and 1–366 daily rows with overall metric columns");
  }
  if (new Set(header).size !== header.length) invalid("Duplicate CSV column");
  const columns: { index: number; metric: PlayListingMetric }[] = [];
  for (const [index, name] of header.entries()) {
    if (index === 0 || name === "Notes") continue;
    const matches = (
      Object.keys(playListingMetrics) as PlayListingMetric[]
    ).filter((metric) => name.startsWith(playListingMetrics[metric].column));
    const match = matches[0];
    if (
      matches.length !== 1 ||
      !match ||
      name.length === playListingMetrics[match].column.length
    )
      invalid("Unsupported metric, dimension or granularity");
    if (name === `${playListingMetrics[match].column}${overallSuffix}`) {
      columns.push({ index, metric: match });
    }
  }
  if (columns.length === 0) invalid(`An ${overallSuffix} column is required`);
  const today = Temporal.Instant.from(now.toISOString())
    .toZonedDateTimeISO(playListingReportingTimezone)
    .toPlainDate();
  const days = new Set<string>();
  const points: PlayListingCsvPoint[] = [];
  for (const row of rows) {
    if (row.length !== header.length)
      invalid("CSV row does not match its header");
    const date = sourceDay(row[0] ?? "");
    const day = date.toString();
    if (days.has(day)) invalid("Duplicate reporting day");
    if (Temporal.PlainDate.compare(date, today) >= 0)
      invalid("Reporting days must be fully closed in Pacific time");
    days.add(day);
    const windowStart = date
      .toZonedDateTime(playListingReportingTimezone)
      .toInstant()
      .toString();
    const windowEnd = date
      .add({ days: 1 })
      .toZonedDateTime(playListingReportingTimezone)
      .toInstant()
      .toString();
    for (const { index, metric } of columns) {
      const unit = playListingMetrics[metric].unit;
      const value = valueFor(
        row[index] ?? "",
        unit,
        `${day}, ${playListingMetrics[metric].label}`,
      );
      if (value !== null)
        points.push({ day, metric, unit, value, windowStart, windowEnd });
    }
  }
  if (points.length === 0)
    invalid("The overall columns contain no reported observations");
  const dates = [...days].sort();
  return {
    csvSha256: createHash("sha256").update(csv, "utf8").digest("hex"),
    firstDay: dates[0] ?? invalid("Missing reporting day"),
    lastDay: dates.at(-1) ?? invalid("Missing reporting day"),
    rowCount: rows.length,
    metrics: columns.map((column) => column.metric),
    points,
  };
}
