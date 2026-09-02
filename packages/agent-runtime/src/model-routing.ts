export const marketingCapabilities = [
  "marketing.research",
  "marketing.strategy",
  "marketing.content",
  "marketing.quality",
  "marketing.aso",
  "marketing.lifecycle",
  "marketing.analytics",
] as const;

export type MarketingCapability = (typeof marketingCapabilities)[number];
export type MarketingModelClass = "default" | "large";

const largeModelCapabilities = new Set<MarketingCapability>([
  "marketing.strategy",
  "marketing.quality",
]);

export function modelClassForMarketingCapability(
  capability: MarketingCapability,
): MarketingModelClass {
  return largeModelCapabilities.has(capability) ? "large" : "default";
}
