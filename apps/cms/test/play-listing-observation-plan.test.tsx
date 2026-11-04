/// <reference lib="dom" />
// @vitest-environment jsdom

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ApplicationMeasurement } from "@lantern/db";
import { PlayListingObservationPlan } from "../src/components/PlayListingObservationPlan.js";

describe("PlayListingObservationPlan", () => {
  it("shows factual provenance and states that future experiment parameters are unconfigured", () => {
    const observation = {
      evidenceId: "77777777-7777-4777-8777-777777777777",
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
            observationId: "33333333-3333-4333-8333-333333333333",
            artifactId: "77777777-7777-4777-8777-777777777777",
            value: "100",
            unit: "count",
          },
          {
            metric: "store_listing_unique_user_install_clicks",
            observationId: "55555555-5555-4555-8555-555555555555",
            artifactId: "88888888-8888-4888-8888-888888888888",
            value: "20",
            unit: "count",
          },
          {
            metric: "store_listing_install_click_through_rate",
            observationId: "66666666-6666-4666-8666-666666666666",
            artifactId: "44444444-4444-4444-8444-444444444444",
            value: "0.2",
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
    const html = renderToStaticMarkup(
      <PlayListingObservationPlan observation={observation} />,
    );
    expect(html).toContain("Future listing intent observation");
    expect(html).toContain("source age 1 day(s)");
    expect(html).toContain("artifact 44444444-4444-4444-8444-444444444444");
    expect(html).toContain("target, minimum sample, and duration");
    expect(html).toContain("no causal lift");
    const pendingHtml = renderToStaticMarkup(
      <PlayListingObservationPlan
        observation={{
          ...observation,
          evidenceId: null,
          notReadyReasons: ["draft_not_yet_prepared"],
        }}
      />,
    );
    expect(pendingHtml).toContain("pending mission preparation");
    expect(pendingHtml).not.toContain("Derived evidence:");
  });

  it("shows unavailable reasons without inventing zero observations", () => {
    const html = renderToStaticMarkup(
      <PlayListingObservationPlan
        observation={{
          plan: null,
          evidenceId: null,
          sourceAgeDays: null,
          notReadyReasons: ["missing_metric", "source_stale"],
        }}
      />,
    );
    expect(html).toContain("latest CSV is missing");
    expect(html).toContain("more than seven days old");
    expect(html).not.toContain("0 visitors");
  });
});
