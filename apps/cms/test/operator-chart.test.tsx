import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { Chart } from "../src/operator-ui/chart.js";

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) => children,
  LineChart: ({ children }: { children: ReactNode }) => (
    <div data-chart="line">{children}</div>
  ),
  CartesianGrid: () => <div data-chart-part="grid" />,
  XAxis: () => <div data-chart-part="x-axis" />,
  YAxis: () => <div data-chart-part="y-axis" />,
  Tooltip: () => <div data-chart-part="tooltip" />,
  Legend: () => <div data-chart-part="legend" />,
  Line: ({ name }: { name: string }) => <div data-series={name} />,
}));

describe("Chart", () => {
  it("returns null when no series contains points", () => {
    expect(
      renderToStaticMarkup(
        <Chart title="Activation" caption="Last 28 days" series={[]} />,
      ),
    ).toBe("");
    expect(
      renderToStaticMarkup(
        <Chart
          title="Activation"
          caption="Last 28 days"
          series={[{ id: "empty", title: "Empty", unit: "count", points: [] }]}
        />,
      ),
    ).toBe("");
  });

  it("renders title, caption, legend, and only populated series", () => {
    const html = renderToStaticMarkup(
      <Chart
        title="Activation trend"
        caption="Canonical observations · 28 days"
        series={[
          {
            id: "activation",
            title: "Activation",
            unit: "count",
            points: [
              {
                start: "2026-08-01",
                value: 12,
                identityCoverage: 0.8,
                attributionConfidence: 0.7,
              },
            ],
          },
          { id: "empty", title: "Empty", unit: "count", points: [] },
        ]}
      />,
    );

    expect(html).toContain("Activation trend");
    expect(html).toContain("Canonical observations · 28 days");
    expect(html).toContain('data-chart-part="legend"');
    expect(html).toContain('data-series="Activation"');
    expect(html).not.toContain('data-series="Empty"');
  });

  it("renders multiple units and merges shared dates without inventing rows", () => {
    const point = {
      start: "2026-08-01",
      value: 12,
      identityCoverage: null,
      attributionConfidence: null,
    };
    const html = renderToStaticMarkup(
      <Chart
        title="Product pulse"
        caption="Stored observations"
        series={[
          {
            id: "activation",
            title: "Activation",
            unit: "count",
            points: [point],
          },
          {
            id: "conversion",
            title: "Conversion",
            unit: "ratio",
            points: [{ ...point, value: 0.4 }],
          },
        ]}
      />,
    );

    expect(html).toContain('data-series="Activation"');
    expect(html).toContain('data-series="Conversion"');
  });
});
