import { randomUUID } from "node:crypto";
import {
  ApplicationConfigurationSchema,
  ExperimentSchema,
  GrowthStageReviewSchema,
  StoreListingContentSchema,
  type GrowthStageReview,
} from "../packages/contracts/src/index.js";
import {
  canonicalSha256,
  deterministicUuid,
  diffStoreListingContent,
  storeListingRevisionSha256,
} from "../packages/core/src/index.js";

export function growthStageFixture() {
  const applicationId = randomUUID(),
    companyId = randomUUID(),
    experimentId = randomUUID(),
    proposalId = randomUUID(),
    snapshotId = randomUUID(),
    evidenceId = randomUUID(),
    connectionId = randomUUID(),
    researchRunId = randomUUID();
  const now = new Date().toISOString();
  const hypothesisId = deterministicUuid(
    `${researchRunId}:hypothesis:positioning`,
  );
  const baseContent = StoreListingContentSchema.parse({
    defaultLocale: "en-US",
    localizations: [
      {
        locale: "en-US",
        name: "Grow App",
        shortDescription: "Original listing copy",
      },
    ],
  });
  const targetContent = StoreListingContentSchema.parse({
    ...baseContent,
    localizations: [
      {
        locale: "en-US",
        name: "Grow App",
        shortDescription: "Grow journal and cultivation planning",
      },
    ],
  });
  const configuration = ApplicationConfigurationSchema.parse({
    productSummary: "A culinary mushroom grow journal.",
    verifiedProductClaims: ["Grow journal", "Cultivation planning"],
    stores: { googlePlayPackage: "org.example.grow" },
    packageIdentifiers: { androidPackageName: "org.example.grow" },
  });
  const experiment = ExperimentSchema.parse({
    id: experimentId,
    applicationId,
    hypothesisId,
    title: "Test verified positioning",
    status: "draft",
    audience: "Default Play listing",
    channel: "google_play",
    message: "Grow journal and cultivation planning",
    mechanism: `Review listing proposal ${proposalId}. Exploratory pre/post only.`,
    assetIds: [],
    primaryMetric: "store_listing_conversion_rate",
    guardrails: [
      "Do not claim causal uplift",
      "Insufficient traffic is inconclusive",
    ],
    baseline: 0.2,
    target: 0.22,
    minimumSample: 100,
    timeboxDays: 28,
    budgetLimitMicros: "0",
    autonomyLevel: "L1",
    result: null,
    confidence: null,
    decision: "pending",
    learning: null,
    createdAt: now,
    updatedAt: now,
  });
  const plan = {
    revision: 1,
    method: "observed_store_conversion_pre_post",
    applicationId,
    experimentId,
    experimentSha256: canonicalSha256(
      Object.fromEntries(
        Object.entries(experiment).filter(
          ([key]) =>
            ![
              "storeConversionPlan",
              "storeConversionReadout",
              "updatedAt",
            ].includes(key),
        ),
      ),
    ),
    planSha256: "0".repeat(64),
    provider: "google-play-cloud-storage",
    normalizationRevision: "google-play-cloud-storage-v4",
    rawArtifactId: randomUUID(),
    baseline: {
      ratioObservationId: randomUUID(),
      ratioSeriesId: randomUUID(),
      visitorsObservationId: randomUUID(),
      visitorsSeriesId: randomUUID(),
      acquisitionsObservationId: randomUUID(),
      acquisitionsSeriesId: randomUUID(),
      visitors: "100",
      acquisitions: "20",
      ratio: 0.2,
      windowStart: new Date(Date.now() - 86400000 * 2).toISOString(),
      windowEnd: new Date(Date.now() - 86400000).toISOString(),
      freshUntil: new Date(Date.now() + 86400000 * 7).toISOString(),
    },
    target: 0.22,
    minimumVisitors: 100,
    durationDays: 28,
    guardrails: experiment.guardrails,
    windowStartsAfter: "separately_approved_verified_publication",
    coverage:
      "Observed exported country buckets only, including privacy-grouped Other. Omitted populations remain unknown; pre/post differences do not establish causal lift.",
    preparedAt: now,
    binding: null,
  };
  plan.planSha256 = canonicalSha256(
    Object.fromEntries(
      Object.entries(plan).filter(
        ([key]) => !["planSha256", "binding"].includes(key),
      ),
    ),
  );
  const completeExperiment = ExperimentSchema.parse({
    ...experiment,
    storeConversionPlan: plan,
  });
  const proposal = {
    id: proposalId,
    applicationId,
    platform: "google_play",
    externalAppId: "org.example.grow",
    baseSnapshotId: snapshotId,
    baseRevisionSha256: storeListingRevisionSha256({
      platform: "google_play",
      externalAppId: "org.example.grow",
      sourceRevision: "stage-fixture",
      content: baseContent,
    }),
    targetContent,
    targetContentSha256: canonicalSha256(targetContent),
    diff: diffStoreListingContent(baseContent, targetContent),
    evidenceIds: [evidenceId],
    opportunityIds: [],
    status: "current",
    createdBy: "growth-mission",
    createdAt: now,
  };
  const stageSha256 = canonicalSha256({
    applicationId,
    experimentId,
    planSha256: plan.planSha256,
    proposalId,
    targetContentSha256: proposal.targetContentSha256,
    requireStageApproval: true,
    configurationSha256: canonicalSha256(configuration),
  });
  const review: GrowthStageReview = GrowthStageReviewSchema.parse({
    applicationId,
    companyId,
    stageSha256,
    requireStageApproval: true,
    state: "awaiting_approval",
    proposal,
    experiment: completeExperiment,
    rationale: [
      "Clear verified wording may improve conversion.",
      "Disproved if the observed target is not met.",
    ],
    research: [
      {
        runId: researchRunId,
        summary:
          "Research identified a positioning opportunity; causal lift is not established.",
      },
    ],
    evidence: [
      {
        id: evidenceId,
        source: "google-play-public:org.example.grow:us:en",
        observedAt: now,
        summary: "The public listing describes a grow journal.",
      },
    ],
    connectionId,
    actionId: null,
    actionStatus: null,
    blockers: [],
  });
  return { review, baseContent, configuration, now, researchRunId };
}
