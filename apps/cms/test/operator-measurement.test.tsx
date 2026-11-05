/// <reference lib="dom" />

// @vitest-environment jsdom

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ApplicationChartWindow,
  ApplicationMeasurement,
} from "@lantern/db";
import { OperatorMeasurement } from "../src/components/OperatorMeasurement.js";
import MeasurementPage from "../src/app/(operator)/applications/[applicationId]/measurement/page.js";

const {
  applicationMeasurement,
  applicationChartWindow,
  requireOperatorUser,
  notFound,
} = vi.hoisted(() => ({
  applicationMeasurement: vi.fn(),
  applicationChartWindow: vi.fn(),
  requireOperatorUser: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  notFound,
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternDashboardStore: () => ({
    applicationMeasurement,
    applicationChartWindow,
  }),
}));

const applicationId = "11111111-1111-4111-8111-111111111111";

const emptyMeasurement: ApplicationMeasurement = {
  playListingObservationPlan: {
    plan: null,
    evidenceId: null,
    sourceAgeDays: null,
    notReadyReasons: ["no_csv_observations"],
  },
  id: applicationId,
  name: "Spore",
  collections: [],
  integrationConnections: [],
};

const failedMeasurement: ApplicationMeasurement = {
  ...emptyMeasurement,
  collections: [
    {
      provider: "google-analytics-data",
      stream: "traffic",
      status: "failed",
      watermarkAt: null,
      lastAttemptAt: "2026-09-07T08:00:00.000Z",
      lastSuccessAt: "2026-09-06T08:00:00.000Z",
      freshUntil: "2026-09-07T08:00:00.000Z",
      errorCode: "provider_timeout",
      errorMessage: "Provider timeout",
    },
    {
      provider: "google-search-console",
      stream: "pages",
      status: "never",
      watermarkAt: null,
      lastAttemptAt: "2026-09-07T08:00:00.000Z",
      lastSuccessAt: null,
      freshUntil: null,
      errorCode: null,
      errorMessage: null,
    },
  ],
};

const workingConnectionMeasurement: ApplicationMeasurement = {
  ...emptyMeasurement,
  collections: [
    {
      provider: "google-analytics-data",
      stream: "traffic",
      status: "healthy",
      watermarkAt: "2026-11-03T08:00:00.000Z",
      lastAttemptAt: "2026-11-03T08:00:00.000Z",
      lastSuccessAt: "2026-11-03T08:00:00.000Z",
      freshUntil: "2026-11-04T08:00:00.000Z",
      errorCode: null,
      errorMessage: null,
    },
  ],
  integrationConnections: [
    {
      id: "12121212-1212-4121-8121-121212121212",
      scope: "application",
      provider: "google-analytics-data",
      displayName: "Analytics — awaiting Viewer permission",
      accountIdentity: "GA4 property",
      secretRef: null,
      enabled: true,
      healthStatus: "healthy",
      lastCheckedAt: "2026-11-03T08:00:00.000Z",
    },
  ],
};

const emptyChartWindow: ApplicationChartWindow = {
  applicationId,
  range: {
    start: "2026-08-10T00:00:00.000Z",
    end: "2026-09-07T00:00:00.000Z",
    timezone: "UTC",
  },
  spend: null,
  metrics: [],
  collectors: [],
};

const populatedChartWindow: ApplicationChartWindow = {
  ...emptyChartWindow,
  metrics: [
    {
      id: "activation",
      title: "Activation",
      unit: "ratio",
      points: [
        {
          start: "2026-09-01",
          value: 0.42,
          identityCoverage: 0.8,
          attributionConfidence: 0.7,
        },
      ],
    },
  ],
};

describe("OperatorMeasurement", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    applicationMeasurement.mockReset();
    applicationChartWindow.mockReset();
    requireOperatorUser.mockReset();
    notFound.mockClear();
  });

  it("shows a failed cursor errorMessage and keeps redact/delete copy off the page", () => {
    const html = renderToStaticMarkup(
      <OperatorMeasurement
        measurement={failedMeasurement}
        chartWindow={emptyChartWindow}
      />,
    );

    expect(html).toContain("Provider timeout");
    expect(html).toMatch(/bg-orange-100[^"]*">Failed</);
    expect(html).toContain("last success never");
    expect(html).not.toContain("Redact from operational use");
    expect(html).not.toContain("Apply privacy request");
    expect(html).not.toContain("Customer voice privacy request");
    expect(html).not.toContain("No collection cursors are available.");
  });

  it("renders unknown freshness for missing or invalid deadlines and preserves failed status", () => {
    const measurement: ApplicationMeasurement = {
      ...emptyMeasurement,
      collections: [
        {
          provider: "google-analytics-data",
          stream: "missing-deadline",
          status: "healthy",
          watermarkAt: null,
          lastAttemptAt: "2026-11-03T08:00:00.000Z",
          lastSuccessAt: "2026-11-03T08:00:00.000Z",
          freshUntil: null,
          errorCode: null,
          errorMessage: null,
        },
        {
          provider: "google-analytics-data",
          stream: "invalid-deadline",
          status: "healthy",
          watermarkAt: null,
          lastAttemptAt: "2026-11-03T08:00:00.000Z",
          lastSuccessAt: "2026-11-03T08:00:00.000Z",
          freshUntil: "not-a-timestamp",
          errorCode: null,
          errorMessage: null,
        },
        {
          provider: "google-analytics-data",
          stream: "missing-success-time",
          status: "healthy",
          watermarkAt: null,
          lastAttemptAt: "2026-11-03T08:00:00.000Z",
          lastSuccessAt: null,
          freshUntil: "2026-12-03T08:00:00.000Z",
          errorCode: null,
          errorMessage: null,
        },
        {
          provider: "google-analytics-data",
          stream: "failed-with-future-deadline",
          status: "failed",
          watermarkAt: null,
          lastAttemptAt: "2026-11-03T08:00:00.000Z",
          lastSuccessAt: "2026-11-03T07:00:00.000Z",
          freshUntil: "2026-12-03T08:00:00.000Z",
          errorCode: "provider_timeout",
          errorMessage: "Provider timeout",
        },
      ],
    };
    const html = renderToStaticMarkup(
      <OperatorMeasurement
        measurement={measurement}
        chartWindow={emptyChartWindow}
      />,
    );

    expect(html.match(/>Unknown freshness</g)).toHaveLength(3);
    expect(html).toMatch(/bg-orange-100[^\"]*\">Failed</);
    expect(html).toContain("last success 2026-11-03T07:00:00.000Z");
    expect(html).toContain("fresh until 2026-12-03T08:00:00.000Z");
    expect(
      measurement.collections.find(
        (collection) => collection.stream === "failed-with-future-deadline",
      )?.status,
    ).toBe("failed");
  });

  it("uses provider identity and current health/collection receipts instead of a configured permission claim", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T10:00:00.000Z"));
    const html = renderToStaticMarkup(
      <OperatorMeasurement
        measurement={workingConnectionMeasurement}
        chartWindow={emptyChartWindow}
      />,
    );
    const element = document.createElement("div");
    element.innerHTML = html;
    const heading = element.querySelector("h3");
    expect(heading?.textContent).toBe("google-analytics-data connection");
    expect(html).toContain(
      "Configured name (metadata): Analytics — awaiting Viewer permission",
    );
    expect(html).toContain("Latest connection health receipt: healthy");
    expect(html).toContain("Collection evidence");
    expect(html).toContain("Fresh");
    expect(html).toContain("traffic");
    expect(html).not.toContain(
      "google-analytics-data connection — awaiting Viewer permission",
    );
  });

  it("shows an empty cursor list without mounting Chart", () => {
    const html = renderToStaticMarkup(
      <OperatorMeasurement
        measurement={emptyMeasurement}
        chartWindow={emptyChartWindow}
      />,
    );

    expect(html).toContain("No collection cursors are available.");
    expect(html).toContain(
      "No measurement series are available for this window.",
    );
    expect(html).toContain("No collector connections are configured.");
    expect(html).not.toContain('role="img"');
  });

  it("omits Chart when the measurement window has no series points", () => {
    const html = renderToStaticMarkup(
      <OperatorMeasurement
        measurement={emptyMeasurement}
        chartWindow={{
          ...emptyChartWindow,
          metrics: [
            {
              id: "empty",
              title: "Empty series",
              unit: "count",
              points: [],
            },
          ],
        }}
      />,
    );

    expect(html).not.toContain('role="img"');
    expect(html).not.toContain("Empty series");
    expect(html).toContain(
      "No measurement series are available for this window.",
    );
  });

  it("renders Chart for spend and metric series that have points", () => {
    const html = renderToStaticMarkup(
      <OperatorMeasurement
        measurement={emptyMeasurement}
        chartWindow={{
          ...populatedChartWindow,
          spend: {
            id: "spend",
            title: "Spend",
            unit: "usd",
            points: [
              {
                start: "2026-09-01",
                value: 12,
                identityCoverage: 1,
                attributionConfidence: 1,
              },
            ],
          },
        }}
      />,
    );

    expect(html).toContain('role="img"');
    expect(html).toContain("What moved in the last 28 days?");
    expect(html).toContain("Did spend stay inside the ceiling?");
    expect(html).not.toContain(
      "No measurement series are available for this window.",
    );
  });

  it("renders Chart for series that have points", () => {
    const html = renderToStaticMarkup(
      <OperatorMeasurement
        measurement={emptyMeasurement}
        chartWindow={populatedChartWindow}
      />,
    );

    expect(html).toContain('role="img"');
    expect(html).toContain("What moved in the last 28 days?");
    expect(html).not.toContain("Did spend stay inside the ceiling?");
  });

  it("authenticates and reads measurement before the chart window", async () => {
    applicationMeasurement.mockResolvedValue(emptyMeasurement);
    applicationChartWindow.mockResolvedValue(emptyChartWindow);

    const page = await MeasurementPage({
      params: Promise.resolve({ applicationId }),
    });
    const html = renderToStaticMarkup(page);

    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}/measurement`,
    );
    expect(applicationMeasurement).toHaveBeenCalledWith(applicationId);
    expect(applicationChartWindow).toHaveBeenCalledWith(applicationId);
    expect(
      applicationMeasurement.mock.invocationCallOrder[0] ?? 0,
    ).toBeLessThan(applicationChartWindow.mock.invocationCallOrder[0] ?? 0);
    expect(html).not.toContain("Redact from operational use");
  });

  it("returns a scoped 404 when the application does not exist", async () => {
    applicationMeasurement.mockResolvedValue(null);

    await expect(
      MeasurementPage({ params: Promise.resolve({ applicationId }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalled();
    expect(applicationChartWindow).not.toHaveBeenCalled();
  });
});
