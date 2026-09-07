"use client";

import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { ChartSeries } from "@lantern/db";
import { Card } from "./card";

export type ChartProps = {
  title: string;
  caption: string;
  series: readonly ChartSeries[];
};

const colors = ["#2f6f57", "#c56a37", "#3d6d91", "#8064a2"] as const;

export function Chart({ title, caption, series }: ChartProps) {
  const populated = series.filter((item) => item.points.length > 0);
  if (populated.length === 0) return null;

  const data = chartRows(populated);
  const units = new Set(populated.map((item) => item.unit));
  const axisUnit = units.size === 1 ? populated[0]?.unit : undefined;

  return (
    <Card>
      <div role="img" aria-label={`${title}. ${caption}`}>
        <h3 className="font-semibold">{title}</h3>
        <p className="mt-1 text-xs leading-5 text-lantern-ink/55">{caption}</p>
        <div className="mt-4 h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={data}
              margin={{ top: 8, right: 12, bottom: 8, left: 0 }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="#d6d3d1" />
              <XAxis dataKey="start" tickMargin={8} minTickGap={24} />
              <YAxis
                width={64}
                {...(axisUnit === undefined ? {} : { unit: axisUnit })}
              />
              <Tooltip />
              <Legend />
              {populated.map((item, index) => (
                <Line
                  key={item.id}
                  type="monotone"
                  dataKey={item.id}
                  name={item.title}
                  stroke={colors[index % colors.length] ?? colors[0]}
                  strokeWidth={2}
                  dot={false}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>
    </Card>
  );
}

function chartRows(series: readonly ChartSeries[]) {
  const rows = new Map<string, Record<string, string | number | null>>();
  for (const item of series) {
    for (const point of item.points) {
      const row = rows.get(point.start) ?? { start: point.start };
      row[item.id] = point.value;
      rows.set(point.start, row);
    }
  }
  return [...rows.values()].sort((left, right) =>
    String(left.start).localeCompare(String(right.start)),
  );
}
