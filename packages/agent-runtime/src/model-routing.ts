import {
  growthMissionCapability,
  marketScoutingCapability,
  publicPlayEvidenceCapability,
  appMarketCollectionCapability,
  googlePlayReleaseLifecycleCollectionCapability,
  lifecycleMeasurementCollectionCapability,
  paidMediaCollectionCapability,
  posthogCollectionCapability,
  mastodonRecoveryReadCapability,
  experimentEvaluationCapability,
  supportProductSignalExtractLabelsCapability,
} from "@lantern/contracts";

export const marketingCapabilities = [
  "marketing.research",
  "marketing.strategy",
  "marketing.opportunity_review",
  "marketing.content",
  "marketing.content.strategy",
  "marketing.content.produce",
  "marketing.quality",
  "marketing.aso",
  "marketing.lifecycle",
  "marketing.analytics",
] as const;

export type MarketingCapability = (typeof marketingCapabilities)[number];
export type MarketingModelClass = "default" | "large";

// Aggregate of every registered capability provider. HTTP layer validates
// against this instead of a single provider's list, so adding a provider here
// extends the accepted run-capability set without touching the router.
export const evidenceCollectionCapabilities = [
  publicPlayEvidenceCapability,
  "evidence.collect.pagespeed",
  "evidence.collect.customer_voice",
  "evidence.record.market_claim",
  "measurement.collect.ga4",
  posthogCollectionCapability,
  "measurement.collect.search_console",
  "measurement.collect.store_reports",
  appMarketCollectionCapability,
  googlePlayReleaseLifecycleCollectionCapability,
  lifecycleMeasurementCollectionCapability,
  paidMediaCollectionCapability,
] as const;
export const supportProductSignalCapabilities = [
  supportProductSignalExtractLabelsCapability,
] as const;

export const integrationCapabilities = ["integration.health.check"] as const;
export const memoryMaintenanceCapabilities = [
  "memory.reevaluate.learning_promotions",
] as const;

export const knownCapabilities = [
  growthMissionCapability,
  marketScoutingCapability,
  experimentEvaluationCapability,
  mastodonRecoveryReadCapability,
  ...marketingCapabilities,
  ...evidenceCollectionCapabilities,
  ...integrationCapabilities,
  ...memoryMaintenanceCapabilities,
  ...supportProductSignalCapabilities,
] as const;

const largeModelCapabilities = new Set<MarketingCapability>([
  "marketing.strategy",
  "marketing.opportunity_review",
  "marketing.quality",
  "marketing.content.strategy",
]);

export function modelClassForMarketingCapability(
  capability: MarketingCapability,
): MarketingModelClass {
  return largeModelCapabilities.has(capability) ? "large" : "default";
}
