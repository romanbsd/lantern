/// <reference lib="dom" />
// @vitest-environment jsdom

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it } from "vitest";
import type { ApplicationMeasurement } from "@lantern/db";
import { PlayListingObservationPlan } from "../src/components/PlayListingObservationPlan.js";

const evidenceId = "77777777-7777-4777-8777-777777777777";
const visitorsObservationId = "33333333-3333-4333-8333-333333333333";
const visitorsArtifactId = "99999999-9999-4999-8999-999999999999";
const clicksObservationId = "55555555-5555-4555-8555-555555555555";
const clicksArtifactId = "88888888-8888-4888-8888-888888888888";
const rateObservationId = "66666666-6666-4666-8666-666666666666";
const rateArtifactId = "44444444-4444-4444-8444-444444444444";

function fixture() {
  return {
    evidenceId,
    sourceAgeDays: 1,
    notReadyReasons: [],
    plan: {
      revision: "play-listing-observation-plan.v1",
      status: "draft",
      applicationId: "11111111-1111-4111-8111-111111111111",
      companyId: "22222222-2222-4222-8222-222222222222",
      packageName: "org.example.app",
      primaryMetric: "store_listing_install_click_through_rate",
      reportingDay: "2026-11-01",
      windowStart: "2026-11-01T07:00:00Z",
      windowEnd: "2026-11-02T08:00:00Z",
      sourceImportedAt: "2026-11-04T00:00:00Z",
      timezone: "America/Los_Angeles",
      sourceProfile: "play-listing-intent-csv-v1",
      scopeAttestation: "operator_declared_unfiltered_application",
      metrics: [
        {
          metric: "store_listing_install_intent_visitors",
          observationId: visitorsObservationId,
          artifactId: visitorsArtifactId,
          value: "900719925474099312345",
          unit: "count",
        },
        {
          metric: "store_listing_unique_user_install_clicks",
          observationId: clicksObservationId,
          artifactId: clicksArtifactId,
          value: "20",
          unit: "count",
        },
        {
          metric: "store_listing_install_click_through_rate",
          observationId: rateObservationId,
          artifactId: rateArtifactId,
          value: "0.203456",
          unit: "ratio",
        },
      ],
      limitations: [
        "Operator-declared scope.",
        "Clicks are not acquisitions.",
        "Descriptive only; no causal lift.",
      ],
      futureExperiment: {
        approvalRequired: true,
        target: null,
        minimumSample: null,
        durationDays: null,
      },
    },
  } as unknown as ApplicationMeasurement["playListingObservationPlan"];
}

const mountedRoots: Array<{ root: Root; container: HTMLDivElement }> = [];

function render(
  observation: ApplicationMeasurement["playListingObservationPlan"],
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.push({ root, container });
  flushSync(() =>
    root.render(createElement(PlayListingObservationPlan, { observation })),
  );
  return container;
}

afterEach(() => {
  for (const { root, container } of mountedRoots.splice(0)) {
    flushSync(() => root.unmount());
    container.remove();
  }
});

describe("PlayListingObservationPlan", () => {
  it("renders human metrics and readable Pacific dates while keeping exact provenance collapsed", () => {
    const container = render(fixture());
    expect(container.querySelector("h2")?.textContent).toBe(
      "Future listing intent observation",
    );
    expect(container.textContent).toContain(
      "Install listing visitors: 900,719,925,474,099,312,345",
    );
    expect(container.textContent).toContain("Unique install clicks: 20");
    expect(container.textContent).toContain(
      "Install click-through rate: 20.35%",
    );
    expect(container.textContent).toContain(
      "Reporting day November 1, 2026 (Pacific Time, America/Los_Angeles)",
    );
    expect(container.textContent).toContain("source age 1 day");
    expect(container.textContent).toContain(
      "CSV imported Nov 3, 2026, 4:00 PM",
    );
    expect(container.textContent).toContain("Reporting window:");
    expect(container.textContent).toContain("no causal lift");
    expect(container.textContent).toContain(
      "target, minimum sample, and duration",
    );

    const details = container.querySelector("details");
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(details?.querySelector("summary")?.textContent).toBe(
      "Exact source and evidence",
    );
    if (!details) throw new Error("Expected provenance details");
    details.open = true;
    expect(details.textContent).toContain(evidenceId);
    expect(details.textContent).toContain(visitorsObservationId);
    expect(details.textContent).toContain(visitorsArtifactId);
    expect(details.textContent).toContain(clicksObservationId);
    expect(details.textContent).toContain(clicksArtifactId);
    expect(details.textContent).toContain(rateObservationId);
    expect(details.textContent).toContain(rateArtifactId);
    expect(details.textContent).toContain("900719925474099312345 count");
    expect(details.textContent).toContain("0.203456 ratio");
    expect(details.textContent).toContain("2026-11-04T00:00:00Z");
    expect(details.textContent).toContain("2026-11-01T07:00:00Z");
    expect(details.textContent).toContain("2026-11-02T08:00:00Z");
    expect(details.textContent).toContain(
      "operator_declared_unfiltered_application",
    );
  });

  it("keeps real zero counts distinct from unknown age and shows stale status", () => {
    const observation = fixture() as unknown as {
      sourceAgeDays: number | null;
      notReadyReasons: string[];
      plan: {
        metrics: Array<{
          metric: string;
          observationId: string;
          artifactId: string;
          value: string;
          unit: string;
        }>;
      };
    };
    observation.sourceAgeDays = null;
    observation.notReadyReasons = ["source_stale"];
    if (!observation.plan) throw new Error("Expected fixture plan");
    observation.plan.metrics = [
      {
        metric: "store_listing_install_intent_visitors",
        observationId: visitorsObservationId,
        artifactId: visitorsArtifactId,
        value: "0",
        unit: "count",
      },
      {
        metric: "store_listing_unique_user_install_clicks",
        observationId: clicksObservationId,
        artifactId: clicksArtifactId,
        value: "0",
        unit: "count",
      },
      {
        metric: "store_listing_install_click_through_rate",
        observationId: rateObservationId,
        artifactId: rateArtifactId,
        value: "0",
        unit: "ratio",
      },
    ];
    const container = render(
      observation as unknown as ApplicationMeasurement["playListingObservationPlan"],
    );
    expect(container.textContent).toContain("Install listing visitors: 0");
    expect(container.textContent).toContain("Unique install clicks: 0");
    expect(container.textContent).toContain("Install click-through rate: 0%");
    expect(container.textContent).toContain("source age unknown");
    expect(container.textContent).toContain(
      "source reporting day is more than seven days old",
    );
    expect(container.textContent).not.toContain("0 day(s)");
  });

  it("shows unavailable reasons without inventing zero observations", () => {
    const container = render({
      plan: null,
      evidenceId: null,
      sourceAgeDays: null,
      notReadyReasons: ["missing_metric", "source_stale"],
    } as unknown as ApplicationMeasurement["playListingObservationPlan"]);
    expect(container.textContent).toContain("latest CSV is missing");
    expect(container.textContent).toContain("more than seven days old");
    expect(container.textContent).not.toContain("0 visitors");
  });
});
