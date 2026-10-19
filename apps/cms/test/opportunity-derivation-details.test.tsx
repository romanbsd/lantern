/// <reference lib="dom" />

// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpportunitySchema, type Opportunity } from "@lantern/contracts";
import { OpportunityDerivationDetails } from "../src/components/OpportunityDerivationDetails.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const opportunityId = "22222222-2222-4222-8222-222222222222";

function automaticOpportunity(): Opportunity {
  return OpportunitySchema.parse({
    id: opportunityId,
    applicationId,
    observedAt: "2026-10-01T10:00:00.000Z",
    observationIds: ["33333333-3333-4333-8333-333333333333"],
    audience: "Apple App Store searchers in US",
    topic: "Improve keyword visibility",
    whyNow: "The app is outside the top ten.",
    productConnection: "The listing explains the product.",
    suggestedHypothesis: "Listing relevance improves rank.",
    estimatedHalfLifeDays: 28,
    confidence: 0.7,
    risk: "low",
    derivation: {
      method: "deterministic",
      ruleId: "aso.keyword_visibility_gap",
      ruleVersion: "1.0.0",
      deduplicationKey: "private-key-not-rendered",
      cooldownUntil: "2026-10-16T02:45:00.000Z",
    },
  });
}

function mount(
  opportunity: Opportunity,
  requestedApplicationId = applicationId,
) {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => {
    root.render(
      <OpportunityDerivationDetails
        applicationId={requestedApplicationId}
        opportunity={opportunity}
      />,
    );
  });
  return {
    container,
    unmount: () => act(() => root.unmount()),
  };
}

describe("OpportunityDerivationDetails", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("shows recorded deterministic provenance and a stable UTC end time", () => {
    vi.stubEnv("TZ", "Pacific/Honolulu");
    const view = mount(automaticOpportunity());

    expect(view.container.textContent).toContain("aso.keyword_visibility_gap");
    expect(view.container.textContent).toContain("1.0.0");
    const time = view.container.querySelector("time");
    expect(time?.getAttribute("datetime")).toBe("2026-10-16T02:45:00.000Z");
    expect(time?.textContent).toBe(`${time?.getAttribute("datetime")} UTC`);
    expect(view.container.textContent).toContain(
      "same rule key reuse the existing candidate",
    );
    expect(view.container.textContent).not.toContain(
      "private-key-not-rendered",
    );
    view.unmount();
  });

  it("renders no metadata for manual or foreign-application opportunities", () => {
    const manual = automaticOpportunity();
    delete manual.derivation;
    const manualView = mount(manual);
    expect(manualView.container.childElementCount).toBe(0);
    manualView.unmount();

    const foreignView = mount(
      automaticOpportunity(),
      "44444444-4444-4444-8444-444444444444",
    );
    expect(foreignView.container.childElementCount).toBe(0);
    foreignView.unmount();
  });

  it("escapes hostile rule fields and falls back without a time or UTC claim", () => {
    const opportunity = automaticOpportunity();
    opportunity.derivation = {
      method: "deterministic",
      ruleId: "<img src=x onerror=alert(1)>",
      ruleVersion: "<script>alert(1)</script>",
      deduplicationKey: "private-key-not-rendered",
      cooldownUntil: "bad-date <img src=x onerror=alert(1)>" as NonNullable<
        Opportunity["derivation"]
      >["cooldownUntil"],
    };
    const view = mount(opportunity);

    expect(view.container.querySelector("img, script, time")).toBeNull();
    expect(view.container.textContent).toContain(
      "<img src=x onerror=alert(1)>",
    );
    expect(view.container.textContent).toContain("<script>alert(1)</script>");
    expect(view.container.textContent).toContain(
      "invalid recorded date: bad-date <img src=x onerror=alert(1)>",
    );
    expect(view.container.textContent).not.toContain("UTC");
    view.unmount();
  });

  it.each(["2026-02-30T00:00:00.000Z", "2025-02-29T00:00:00.000Z"])(
    "rejects impossible recorded calendar dates: %s",
    (date) => {
      const opportunity = automaticOpportunity();
      opportunity.derivation!.cooldownUntil = date as NonNullable<
        Opportunity["derivation"]
      >["cooldownUntil"];
      const view = mount(opportunity);

      expect(view.container.querySelector("time")).toBeNull();
      expect(view.container.textContent).toContain(
        `invalid recorded date: ${date}`,
      );
      expect(view.container.textContent).not.toContain(" UTC");
      view.unmount();
    },
  );

  it("accepts a valid leap-day timestamp and renders its recorded UTC instant", () => {
    const opportunity = automaticOpportunity();
    opportunity.derivation!.cooldownUntil = "2024-02-29T02:00:00.000+02:00";
    const view = mount(opportunity);

    expect(view.container.querySelector("time")?.getAttribute("datetime")).toBe(
      "2024-02-29T00:00:00.000Z",
    );
    expect(view.container.textContent).toContain(
      "2024-02-29T00:00:00.000Z UTC",
    );
    view.unmount();
  });
});
