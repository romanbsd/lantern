export type ChartRange = {
  start: Date;
  end: Date;
  timezone: string;
};

export type ChartPoint = {
  start: string;
  value: number;
  identityCoverage: number | null;
  attributionConfidence: number | null;
};

export type ChartSeries = {
  id: string;
  title: string;
  unit: string;
  points: readonly ChartPoint[];
};

export type ChartCollector = {
  provider: string;
  stream: string;
  status: "never" | "healthy" | "stale" | "failed";
  lastSuccessAt: string | null;
  freshUntil: string | null;
};

export type ApplicationChartWindow = {
  applicationId: string;
  range: { start: string; end: string; timezone: string };
  spend: ChartSeries | null;
  metrics: readonly ChartSeries[];
  collectors: readonly ChartCollector[];
};

export type MetricChartObservationSource = {
  seriesId: string;
  metric: string;
  unit: string;
  windowStart: string;
  value: string;
  identityCoverage: number | null;
  attributionConfidence: number | null;
  normalizedAt: string;
};

export type SpendChartSource = {
  occurredAt: string;
  actualCostMicros: string;
};

export type ChartWindowSource = {
  applicationId: string;
  timezone: string;
  rangeDays?: number;
  rangeEnd: Date;
  observations: readonly MetricChartObservationSource[];
  spend: readonly SpendChartSource[];
  collectors: readonly ChartCollector[];
};

type MetricAccumulator = {
  title: string;
  unit: string;
  latestAt: number;
  days: Map<string, { normalizedAt: number; point: ChartPoint }>;
};

const millisecondsPerDay = 86_400_000;

export function resolveChartRange(input: {
  timezone: string;
  rangeDays?: number;
  rangeEnd: Date;
}): ChartRange {
  const days = input.rangeDays ?? 28;
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    throw new Error("rangeDays must be an integer between 1 and 365");
  }
  if (Number.isNaN(input.rangeEnd.getTime())) {
    throw new Error("rangeEnd must be a valid date");
  }
  // Constructing the formatter validates the IANA timezone before any rows map.
  dayFormatter(input.timezone);
  return {
    start: new Date(input.rangeEnd.getTime() - days * millisecondsPerDay),
    end: new Date(input.rangeEnd),
    timezone: input.timezone,
  };
}

export function mapChartWindow(
  input: ChartWindowSource,
): ApplicationChartWindow {
  const applicationId = input.applicationId.trim();
  if (!applicationId) throw new Error("applicationId is required");
  const range = resolveChartRange(input);

  const grouped = new Map<string, MetricAccumulator>();

  for (const observation of input.observations) {
    const windowStart = parseDate(observation.windowStart, "windowStart");
    if (windowStart < range.start || windowStart >= range.end) continue;
    const normalizedAt = parseDate(
      observation.normalizedAt,
      "normalizedAt",
    ).getTime();
    const day = calendarDay(windowStart, range.timezone);
    const series: MetricAccumulator = grouped.get(observation.seriesId) ?? {
      title: humanizeMetric(observation.metric),
      unit: observation.unit,
      latestAt: normalizedAt,
      days: new Map<string, { normalizedAt: number; point: ChartPoint }>(),
    };
    const current = series.days.get(day);
    if (!current || normalizedAt > current.normalizedAt) {
      series.days.set(day, {
        normalizedAt,
        point: {
          start: day,
          value: finiteNumber(observation.value, "observation value"),
          identityCoverage: observation.identityCoverage,
          attributionConfidence: observation.attributionConfidence,
        },
      });
    }
    series.latestAt = Math.max(series.latestAt, normalizedAt);
    grouped.set(observation.seriesId, series);
  }

  const metrics = [...grouped.entries()]
    .map(([id, series]) => ({
      id,
      title: series.title,
      unit: series.unit,
      latestAt: series.latestAt,
      points: [...series.days.values()]
        .map(({ point }) => point)
        .sort((left, right) => left.start.localeCompare(right.start)),
    }))
    .filter((series) => series.points.length > 0)
    .sort(
      (left, right) =>
        right.latestAt - left.latestAt || left.id.localeCompare(right.id),
    )
    .slice(0, 3)
    .map((series): ChartSeries => ({
      id: series.id,
      title: series.title,
      unit: series.unit,
      points: series.points,
    }));

  const spendByDay = new Map<string, bigint>();
  for (const cost of input.spend) {
    const occurredAt = parseDate(cost.occurredAt, "spend occurredAt");
    if (occurredAt < range.start || occurredAt >= range.end) continue;
    const day = calendarDay(occurredAt, range.timezone);
    spendByDay.set(
      day,
      (spendByDay.get(day) ?? 0n) + BigInt(cost.actualCostMicros),
    );
  }
  const spendPoints = [...spendByDay.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([start, micros]) => ({
      start,
      value: Number(micros) / 1_000_000,
      identityCoverage: null,
      attributionConfidence: null,
    }));

  return {
    applicationId,
    range: {
      start: range.start.toISOString(),
      end: range.end.toISOString(),
      timezone: range.timezone,
    },
    spend:
      spendPoints.length === 0
        ? null
        : { id: "spend", title: "Spend", unit: "USD", points: spendPoints },
    metrics,
    collectors: [...input.collectors].sort(
      (left, right) =>
        left.provider.localeCompare(right.provider) ||
        left.stream.localeCompare(right.stream),
    ),
  };
}

function calendarDay(value: Date, timezone: string): string {
  const parts = dayFormatter(timezone).formatToParts(value);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function dayFormatter(timezone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

function parseDate(value: string, field: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`${field} must be valid`);
  return date;
}

function finiteNumber(value: string, field: string): number {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`${field} must be finite`);
  return number;
}

function humanizeMetric(metric: string): string {
  return metric
    .replaceAll(/[._-]+/g, " ")
    .replace(/^./, (character) => character.toUpperCase());
}
