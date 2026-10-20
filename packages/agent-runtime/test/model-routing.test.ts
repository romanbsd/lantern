import { describe, expect, it } from "vitest";
import {
  knownCapabilities,
  marketingCapabilities,
  modelClassForMarketingCapability,
} from "../src/model-routing.js";

describe("marketing model routing", () => {
  it("uses the large tier only for judgment-heavy strategy and quality work", () => {
    expect(
      Object.fromEntries(
        marketingCapabilities.map((capability) => [
          capability,
          modelClassForMarketingCapability(capability),
        ]),
      ),
    ).toEqual({
      "marketing.research": "default",
      "marketing.strategy": "large",
      "marketing.opportunity_review": "large",
      "marketing.content": "default",
      "marketing.content.strategy": "large",
      "marketing.content.produce": "default",
      "marketing.quality": "large",
      "marketing.aso": "default",
      "marketing.lifecycle": "default",
      "marketing.analytics": "default",
    });
  });

  it("recognizes queued support label extraction without a model route", () => {
    expect(knownCapabilities).toContain(
      "support.product_signals.extract_labels",
    );
  });
});
