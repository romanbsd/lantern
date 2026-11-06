/// <reference lib="dom" />

// @vitest-environment jsdom

import { flushSync } from "react-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApplicationLearning, ApplicationOverview } from "@lantern/db";
import {
  OpportunityPlanningSnapshotSchema,
  ProductFeedbackSchema,
  LearningPromotionSchema,
  EvidenceIdSchema,
  ExperimentDecisionMaterializationSchema,
  ExperimentDecisionRecordSchema,
  ExperimentSchema,
  ListingIntentPlanSchema,
  ListingIntentReadoutSchema,
  StoreConversionMeasurementPlanSchema,
  StoreListingProposalSchema,
  StoreConversionReadoutSchema,
  type ProductFeedback,
  type LearningPromotion,
} from "@lantern/contracts";
import { OperatorLearning } from "../src/components/OperatorLearning.js";
import { OperatorOverview } from "../src/components/OperatorOverview.js";
import LearningPage from "../src/app/(operator)/applications/[applicationId]/learning/page.js";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";

const { applicationLearning, requireOperatorUser, refresh, notFound } =
  vi.hoisted(() => ({
    applicationLearning: vi.fn(),
    requireOperatorUser: vi.fn(),
    refresh: vi.fn(),
    notFound: vi.fn(() => {
      throw new Error("NEXT_NOT_FOUND");
    }),
  }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
  notFound,
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternDashboardStore: () => ({ applicationLearning }),
}));
vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));

const applicationId = "11111111-1111-4111-8111-111111111111";
const opportunityId = "11111111-2222-4222-8222-222222222222";
const activeFeedbackId = "33333333-3333-4333-8333-333333333333";
const redactedFeedbackId = "44444444-4444-4444-8444-444444444444";

function learningPromotion(
  id: string,
  patch: Partial<LearningPromotion> = {},
): LearningPromotion {
  return LearningPromotionSchema.parse({
    applicationId,
    experimentId: "55555555-5555-4555-8555-555555555555",
    requestId: "66666666-6666-4666-8666-666666666666",
    requestSha256: "a".repeat(64),
    policyRevision: "learning-promotion/v1",
    status: "pending",
    reasonCodes: [],
    applicability: "New users",
    validUntil: null,
    supersedesMemoryId: null,
    memoryId: null,
    learning: "Short onboarding improved activation",
    confidence: null,
    evidenceIds: ["77777777-7777-4777-8777-777777777777"],
    createdBy: "payload-user:7",
    createdAt: "2026-09-20T00:00:00.000Z",
    decidedAt: null,
    ...patch,
    id,
  });
}

const memoryQuality = {
  windowDays: 30,
  recallCount: 0,
  candidateCount: 0,
  returnedCount: 0,
  staleCandidateCount: 0,
  supersededCandidateCount: 0,
  policyFilteredCandidateCount: 0,
  assessedReturnedCount: 0,
  irrelevantReturnedCount: 0,
  contradictoryReturnedCount: 0,
  staleCandidateRate: null,
  supersededCandidateRate: null,
  policyFilteredCandidateRate: null,
  assessmentCoverageRate: null,
  irrelevantReturnedRate: null,
  contradictoryReturnedRate: null,
};

const opportunityPlanning = OpportunityPlanningSnapshotSchema.parse({
  policy: null,
  rankings: [
    {
      opportunityId,
      opportunity: {
        id: opportunityId,
        applicationId,
        observedAt: "2026-09-05T08:00:00.000Z",
        observationIds: ["22222222-2222-4222-8222-222222222222"],
        audience: "Curious beginners",
        topic: "First-week guidance",
        whyNow: "Recent reviews show early confusion.",
        productConnection: "Improves onboarding.",
        suggestedHypothesis: "A guided week improves activation.",
        estimatedHalfLifeDays: 30,
        confidence: 0.8,
        risk: "low",
        derivation: {
          method: "deterministic",
          ruleId: "aso.keyword_visibility_gap",
          ruleVersion: "1.0.0",
          deduplicationKey: "private-key-not-rendered",
          cooldownUntil: "2026-10-16T02:45:00.000Z",
        },
      },
      evaluation: null,
      disposition: null,
    },
  ],
});

const emptyLearning: ApplicationLearning = {
  id: applicationId,
  name: "Spore",
  opportunityPlanning: { policy: null, rankings: [] },
  lifecycle: {
    experiments: { draft: 0, running: 0, concluded: 0 },
    latestLearning: null,
  },
  productFeedback: [],
  learningPromotions: [],
  memoryQuality,
  experimentDecisions: [],
  experimentDecisionMaterializations: [],
  decisionWorkspace: {
    experiments: [],
    measurementPlans: [],
    admittedMeasurements: [],
  },
};

const populatedLearning: ApplicationLearning = {
  id: applicationId,
  name: "Spore",
  experimentDecisions: [
    ExperimentDecisionRecordSchema.parse({
      id: "12121212-1212-4212-8212-121212121212",
      applicationId,
      experimentId: "13131313-1313-4313-8313-131313131313",
      bindingId: "14141414-1414-4414-8414-141414141414",
      measurementSnapshotId: "15151515-1515-4515-8515-151515151515",
      measurementEvidenceId: "16161616-1616-4616-8616-161616161616",
      requestId: "17171717-1717-4717-8717-171717171717",
      requestSha256: "a".repeat(64),
      action: "scale",
      rationale: "Precommitted activation target was met.",
      verdict: "accepted",
      reasonCodes: [],
      measurementDecision: "candidate_win",
      measurementAdmissible: true,
      measurementIssues: [],
      measurementAllowedUses: ["experiment_decision_evidence"],
      measurementObservedAt: "2026-09-10T10:00:00.000Z",
      policyVersion: "1.0.0",
      maxSnapshotAgeHours: 168,
      experimentStatus: "running",
      createdBy: "payload-user:7",
      createdAt: "2026-09-10T12:00:00.000Z",
    }),
  ],
  experimentDecisionMaterializations: [
    ExperimentDecisionMaterializationSchema.parse({
      id: "18181818-1818-4818-8818-181818181818",
      applicationId,
      experimentId: "13131313-1313-4313-8313-131313131313",
      decisionId: "12121212-1212-4212-8212-121212121212",
      requestId: "12121212-1212-4212-8212-121212121212",
      requestSha256: "b".repeat(64),
      lifecycleRequestId: "12121212-1212-4212-8212-121212121212",
      effectKind: "transitioned",
      fromStatus: "running",
      toStatus: "won",
      createdBy: "payload-user:7",
      createdAt: "2026-09-10T12:01:00.000Z",
    }),
  ],
  decisionWorkspace: {
    experiments: [],
    measurementPlans: [],
    admittedMeasurements: [],
  },
  opportunityPlanning: OpportunityPlanningSnapshotSchema.parse({
    policy: {
      applicationId,
      version: 2,
      weights: {
        evidenceQuality: 2,
        impact: 3,
        confidence: 2,
        effort: 1,
        fit: 2,
        risk: 2,
        freshness: 1,
      },
      createdAt: "2026-09-05T08:00:00.000Z",
      createdBy: "payload-user:7",
    },
    rankings: [
      {
        opportunityId,
        opportunity: {
          id: opportunityId,
          applicationId,
          observedAt: "2026-09-05T08:00:00.000Z",
          observationIds: ["22222222-2222-4222-8222-222222222222"],
          audience: "Curious beginners",
          topic: "First-week guidance",
          whyNow: "Recent reviews show early confusion.",
          productConnection: "Improves onboarding.",
          suggestedHypothesis: "A guided week improves activation.",
          estimatedHalfLifeDays: 30,
          confidence: 0.8,
          risk: "low",
        },
        evaluation: {
          id: "77777777-7777-4777-8777-777777777777",
          applicationId,
          opportunityId,
          policyVersion: 2,
          dimensions: {
            evidenceQuality: 0.8,
            impact: 0.9,
            confidence: 0.7,
            effort: 0.4,
            fit: 0.8,
            risk: 0.2,
            freshness: 0.9,
          },
          weights: {
            evidenceQuality: 2,
            impact: 3,
            confidence: 2,
            effort: 1,
            fit: 2,
            risk: 2,
            freshness: 1,
          },
          score: 0.82,
          observationIds: ["22222222-2222-4222-8222-222222222222"],
          evidenceIds: ["55555555-5555-4555-8555-555555555555"],
          evaluatedAt: "2026-09-06T10:00:00.000Z",
          evaluatedBy: "payload-user:7",
          requestId: "88888888-8888-4888-8888-888888888888",
        },
        disposition: {
          id: "99999999-9999-4999-8999-999999999999",
          applicationId,
          opportunityId,
          status: "accepted",
          reason: "Evidence is strong enough for hypothesis design.",
          actorId: "payload-user:7",
          requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          decidedAt: "2026-09-06T11:00:00.000Z",
        },
      },
    ],
  }),
  lifecycle: {
    experiments: { draft: 1, running: 2, concluded: 3 },
    latestLearning: {
      experimentTitle: "Short onboarding",
      experimentStatus: "won",
      summary: "Activation improved without harming retention.",
    },
  },
  productFeedback: [],
  learningPromotions: [],
  memoryQuality: {
    ...memoryQuality,
    recallCount: 4,
    candidateCount: 10,
    returnedCount: 8,
    assessedReturnedCount: 4,
    irrelevantReturnedCount: 1,
    staleCandidateRate: 0.1,
    assessmentCoverageRate: 0.5,
    irrelevantReturnedRate: 0.25,
  },
  blockingReviews: [
    {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      assetTitle: "Onboarding hero",
      verdict: "failed",
    },
  ],
};

const draftOverview = {
  id: applicationId,
  name: "Spore",
  slug: "spore",
  status: "draft",
  onboardingState: "draft",
  controls: {
    modelActionsEnabled: true,
    externalActionsEnabled: false,
    publishingEnabled: false,
  },
  monthlyLimitMicros: "10000000",
  spentMicros: "0",
  reservedMicros: "0",
  readiness: {
    activation: { target: "activation" as const, ready: false, issues: [] },
    pagespeed: {
      target: "evidence.collect.pagespeed" as const,
      ready: false,
      issues: [],
    },
  },
  latestLearning: null,
  topOpportunities: [],
  nextDecision: null,
  support: {
    staleOrFailedCollections: 0,
    unreadyDeliverables: 0,
    listingSummary: null,
    untriagedFeedback: 0,
    collections: [],
  },
} satisfies ApplicationOverview;

const emptyChartWindow = {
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

function feedback(
  overrides: Partial<ProductFeedback> &
    Pick<ProductFeedback, "id" | "lifecycle">,
): ProductFeedback {
  return ProductFeedbackSchema.parse({
    applicationId,
    currentEvidenceId: "55555555-5555-4555-8555-555555555555",
    category: "feature_request",
    platform: "ios",
    locale: null,
    appVersion: "2.4.0",
    status: "new",
    priority: "normal",
    version: 1,
    triageReason: null,
    submittedBy: "payload-user:7",
    occurredAt: "2026-09-06T10:00:00.000Z",
    createdAt: "2026-09-06T10:00:00.000Z",
    updatedAt: "2026-09-06T10:00:00.000Z",
    text: "Please add calendar export",
    redactions: {},
    ...overrides,
  });
}

function observedPlanLearning(): ApplicationLearning {
  const experimentId = "13131313-1313-4313-8313-131313131313";
  const plan = StoreConversionMeasurementPlanSchema.parse({
    revision: 1,
    method: "observed_store_conversion_pre_post",
    applicationId,
    experimentId,
    experimentSha256: "b".repeat(64),
    planSha256: "a".repeat(64),
    provider: "google-play-cloud-storage",
    normalizationRevision: "google-play-cloud-storage-v4",
    rawArtifactId: "14141414-1414-4414-8414-141414141414",
    baseline: {
      ratioObservationId: "15151515-1515-4515-8515-151515151515",
      ratioSeriesId: "16161616-1616-4616-8616-161616161616",
      visitorsObservationId: "17171717-1717-4717-8717-171717171717",
      visitorsSeriesId: "18181818-1818-4818-8818-181818181818",
      acquisitionsObservationId: "19191919-1919-4919-8919-191919191919",
      acquisitionsSeriesId: "20202020-2020-4020-8020-202020202020",
      visitors: "100",
      acquisitions: "20",
      ratio: 0.2,
      windowStart: "2026-10-20T00:00:00.000Z",
      windowEnd: "2026-10-21T00:00:00.000Z",
      freshUntil: "2026-10-29T00:00:00.000Z",
    },
    target: 0.22,
    minimumVisitors: 100,
    durationDays: 28,
    guardrails: ["Do not claim causal lift"],
    windowStartsAfter: "separately_approved_verified_publication",
    coverage:
      "Observed exported country buckets only, including privacy-grouped Other. Omitted populations remain unknown; pre/post differences do not establish causal lift.",
    preparedAt: "2026-10-27T20:00:00.000Z",
    binding: null,
  });
  const specification = ExperimentSchema.parse({
    id: experimentId,
    applicationId,
    hypothesisId: "21212121-2121-4121-8121-212121212121",
    title: "Observed wording pilot",
    status: "draft",
    audience: "Default listing",
    channel: "google_play",
    message: "Grow journal",
    mechanism: "Pre/post only",
    assetIds: [],
    primaryMetric: "store_listing_conversion_rate",
    guardrails: plan.guardrails,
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
    createdAt: plan.preparedAt,
    updatedAt: plan.preparedAt,
    storeConversionPlan: plan,
  });
  return {
    ...emptyLearning,
    listingProposals: [
      StoreListingProposalSchema.parse({
        id: "24242424-2424-4424-8424-242424242424",
        applicationId,
        platform: "google_play",
        externalAppId: "com.example.spore",
        baseSnapshotId: "25252525-2525-4525-8525-252525252525",
        baseRevisionSha256: "c".repeat(64),
        targetContentSha256: "d".repeat(64),
        targetContent: {
          defaultLocale: "en-US",
          localizations: [
            {
              locale: "en-US",
              name: "Spore",
              shortDescription: "Grow journal",
            },
          ],
        },
        diff: [
          {
            type: "CHANGE",
            path: ["localizations", 0, "shortDescription"],
            oldValue: "Old text",
            value: "Grow journal",
          },
        ],
        evidenceIds: ["26262626-2626-4626-8626-262626262626"],
        opportunityIds: [],
        status: "current",
        createdBy: "system",
        createdAt: plan.preparedAt,
      }),
    ],
    decisionWorkspace: {
      ...emptyLearning.decisionWorkspace,
      experiments: [
        {
          id: experimentId,
          title: specification.title,
          status: "draft",
          binding: null,
          specification,
        },
      ],
    },
  };
}

describe("OperatorLearning", () => {
  it("requires a current same-application proposal before binding", async () => {
    sessionStorage.clear();
    const learning = observedPlanLearning();
    const foreign = StoreListingProposalSchema.parse({
      ...learning.listingProposals![0]!,
      applicationId: "22222222-2222-4222-8222-222222222222",
    });
    learning.listingProposals = [foreign];
    const { root, container } = renderLearning(learning);
    const button = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === "Bind reviewed measurement plan",
    )!;
    expect(button.disabled).toBe(true);
    expect(container.textContent).toContain("No current Google Play proposal");
    expect(
      container.querySelectorAll(
        "select#observed-proposal-13131313-1313-4313-8313-131313131313 option",
      ),
    ).toHaveLength(1);
    await act(async () => button.click());
    expect(submitLanternCommand).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });

  it("shows source-linked observational progress and an inconclusive advisory result without granting actions", () => {
    const learning = observedPlanLearning();
    const experiment =
      learning.decisionWorkspace.experiments[0]!.specification!;
    const plan = experiment.storeConversionPlan!;
    const proposal = learning.listingProposals![0]!;
    plan.binding = {
      requestId: "27272727-2727-4727-8727-272727272727",
      boundAt: plan.preparedAt,
      boundBy: "staff:1",
      publicationTarget: {
        proposalId: proposal.id,
        targetContentSha256: proposal.targetContentSha256,
        baseSnapshotId: proposal.baseSnapshotId,
        externalAppId: proposal.externalAppId,
        reportingGraceDays: 7,
      },
    };
    experiment.storeConversionReadout = StoreConversionReadoutSchema.parse({
      revision: 1,
      status: "collecting",
      planSha256: plan.planSha256,
      bindRequestId: plan.binding.requestId,
      publication: {
        proposalId: proposal.id,
        externalActionId: "28282828-2828-4828-8828-282828282828",
        approvalId: "29292929-2929-4929-8929-292929292929",
        evidenceId: "30303030-3030-4030-8030-303030303030",
        snapshotId: "31313131-3131-4131-8131-313131313131",
        publishedAt: "2026-10-27T21:10:00.123Z",
      },
      window: {
        startDay: "2026-10-28",
        endDay: "2026-11-25",
        reportingDeadlineDay: "2026-12-02",
        durationDays: 28,
      },
      days: [],
      coveredDays: 0,
      missingDays: ["2026-10-28", "2026-10-29"],
      aggregate: { visitors: "42", acquisitions: "7", ratio: "0.166666666667" },
      collectionFreshness: "stale",
      reportingCoverage: {
        asOf: "2026-10-29T12:00:00.000Z",
        sourceState: "source_unavailable",
        discoveryCursorId: "32323232-3232-4232-8232-323232323232",
        lastAttemptAt: "2026-10-29T10:00:00.000Z",
        lastAttemptStatus: "unavailable",
        lastAttemptErrorCode: "store_report.unavailable",
        lastSuccessAt: "2026-10-28T10:00:00.000Z",
        latestReportingDay: "2026-10-24",
        latestReportingArtifactId: "33333333-3333-4333-8333-333333333333",
        latestCanonicalDay: "2026-10-24",
        latestCanonicalArtifactId: "34343434-3434-4434-8434-343434343434",
        latestCanonicalObservationIds: [
          "35353535-3535-4535-8535-353535353535",
          "36363636-3636-4636-8636-363636363636",
        ],
        nextNeededClosedDay: "2026-10-28",
      },
      blocker: "The latest export is missing a closed daily report.",
      outcome: null,
      completedAt: null,
      learning: null,
    });
    let html = renderToStaticMarkup(<OperatorLearning learning={learning} />);
    expect(html).toContain("Observing — collecting");
    expect(html).toContain("Lifecycle: draft");
    const currentProposals = learning.listingProposals ?? [];
    learning.listingProposals = [];
    expect(
      renderToStaticMarkup(<OperatorLearning learning={learning} />),
    ).toContain("Observing — collecting");
    learning.listingProposals = currentProposals;
    for (const mismatchedProposal of [
      StoreListingProposalSchema.parse({
        ...proposal,
        targetContentSha256: "e".repeat(64),
      }),
      StoreListingProposalSchema.parse({
        ...proposal,
        baseSnapshotId: "37373737-3737-4737-8737-373737373737",
      }),
      StoreListingProposalSchema.parse({
        ...proposal,
        externalAppId: "com.example.different-app",
      }),
    ]) {
      learning.listingProposals = [mismatchedProposal];
      expect(
        renderToStaticMarkup(<OperatorLearning learning={learning} />),
      ).toContain("Observation unverified — refresh before continuing");
    }
    learning.listingProposals = currentProposals;
    expect(html).toContain("Measuring observed conversion");
    expect(html).toContain("42 observed visitors / 100 required");
    expect(html).toContain("2026-11-25");
    expect(html).toContain("Missing data is not zero activity.");
    expect(html).toContain("1 closed daily reports are missing");
    expect(html).toContain("Waiting for reporting data");
    expect(html).toContain("2026-10-24");
    expect(html).toContain("Last successful collection");
    experiment.storeConversionReadout.reportingCoverage!.lastAttemptStatus =
      "failed";
    html = renderToStaticMarkup(<OperatorLearning learning={learning} />);
    expect(html).toContain("Latest collection failed");
    expect(html).not.toContain("Waiting for reporting data");
    expect(html).toContain("2026-10-28T10:00:00.000Z");
    expect(html).toContain(
      experiment.storeConversionReadout.publication!.externalActionId,
    );
    expect(html).not.toContain("Bind reviewed measurement plan");
    experiment.storeConversionReadout.aggregate = {
      visitors: "0",
      acquisitions: "0",
      ratio: null,
    };
    html = renderToStaticMarkup(<OperatorLearning learning={learning} />);
    expect(html).toContain("conversion is not measurable without visitors");
    experiment.storeConversionReadout = {
      ...experiment.storeConversionReadout,
      status: "completed",
      outcome: "inconclusive",
      completedAt: "2026-11-25T03:00:00.000Z",
      learning:
        "Insufficient traffic and incomplete exports; do not infer improvement.",
    };
    html = renderToStaticMarkup(<OperatorLearning learning={learning} />);
    expect(html).toContain("Observation inconclusive");
    expect(html).toContain("Advisory learning: Insufficient traffic");
    expect(html).toContain("not a causal win");
    expect(html).toContain("Observation complete");
    expect(html).toContain("Experiment outcome: pending");
    expect(html).toContain("Lifecycle: draft");
    experiment.storeConversionReadout = {
      ...experiment.storeConversionReadout,
      status: "blocked",
      outcome: null,
      completedAt: null,
      learning: null,
    };
    html = renderToStaticMarkup(<OperatorLearning learning={learning} />);
    expect(html).toContain("Observation blocked");
    experiment.storeConversionReadout = {
      ...experiment.storeConversionReadout,
      status: "collecting",
      outcome: null,
      completedAt: null,
      learning: null,
    };
    experiment.storeConversionReadout.planSha256 = "e".repeat(64);
    html = renderToStaticMarkup(<OperatorLearning learning={learning} />);
    expect(html).toContain(
      "Observation unverified — refresh before continuing",
    );
    expect(html).not.toContain("Measuring observed conversion");
    experiment.storeConversionReadout.planSha256 = plan.planSha256;
    experiment.storeConversionReadout.bindRequestId =
      "37373737-3737-4737-8737-373737373737";
    html = renderToStaticMarkup(<OperatorLearning learning={learning} />);
    expect(html).toContain(
      "Observation unverified — refresh before continuing",
    );
    experiment.storeConversionReadout.bindRequestId = plan.binding.requestId;
    experiment.storeConversionReadout.publication!.proposalId =
      "38383838-3838-4838-8838-383838383838" as typeof proposal.id;
    html = renderToStaticMarkup(<OperatorLearning learning={learning} />);
    expect(html).toContain(
      "Observation unverified — refresh before continuing",
    );
    experiment.storeConversionReadout.publication!.proposalId = proposal.id;
    plan.experimentId =
      "39393939-3939-4939-8939-393939393939" as typeof plan.experimentId;
    html = renderToStaticMarkup(<OperatorLearning learning={learning} />);
    expect(html).toContain(
      "Observation unverified — refresh before continuing",
    );
    plan.experimentId = experiment.id;
    plan.applicationId =
      "22222222-2222-4222-8222-222222222222" as typeof plan.applicationId;
    html = renderToStaticMarkup(<OperatorLearning learning={learning} />);
    expect(html).toContain(
      "Observation unverified — refresh before continuing",
    );
    plan.applicationId = applicationId as typeof plan.applicationId;
    plan.binding.publicationTarget = undefined;
    html = renderToStaticMarkup(<OperatorLearning learning={learning} />);
    expect(html).toContain(
      "Observation unverified — refresh before continuing",
    );
    plan.binding.publicationTarget = {
      proposalId: proposal.id,
      targetContentSha256: proposal.targetContentSha256,
      baseSnapshotId: proposal.baseSnapshotId,
      externalAppId: proposal.externalAppId,
      reportingGraceDays: 7,
    };
    experiment.storeConversionReadout = {
      ...experiment.storeConversionReadout,
      status: "waiting_publication",
      publication: null,
    };
    html = renderToStaticMarkup(<OperatorLearning learning={learning} />);
    expect(html).toContain(
      "Observation unverified — awaiting verified publication",
    );
    expect(html).not.toContain("Measuring observed conversion");
    expect(html).not.toContain("Measuring observed conversion");
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });
  it("shows the exact observed plan and a bound plan never offers another binding or launch", () => {
    const learning = observedPlanLearning();
    const option = learning.decisionWorkspace.experiments[0]!;
    const plan = option.specification!.storeConversionPlan!;
    let html = renderToStaticMarkup(<OperatorLearning learning={learning} />);
    expect(html).toContain("Bind reviewed measurement plan");
    expect(html).toContain("20");
    expect(html).toContain("100");
    expect(html).toContain(plan.rawArtifactId);
    expect(html).toContain(plan.planSha256);
    expect(html).toContain("not a randomized experiment");
    expect(html).not.toContain(
      "Experiment launch is blocked: no measurement plan is configured",
    );
    expect(submitLanternCommand).not.toHaveBeenCalled();
    plan.binding = {
      requestId: "22222222-2222-4222-8222-222222222222",
      boundAt: plan.preparedAt,
      boundBy: "staff:1",
    };
    html = renderToStaticMarkup(<OperatorLearning learning={learning} />);
    expect(html).toContain("Measurement plan bound");
    expect(html).not.toContain("Bind reviewed measurement plan");
  });
  it("refuses a recovered binding command for another application", async () => {
    sessionStorage.clear();
    const learning = observedPlanLearning(),
      option = learning.decisionWorkspace.experiments[0]!,
      plan = option.specification!.storeConversionPlan!;
    const key = `lantern:observed-plan:${applicationId}:${option.id}:${plan.planSha256}`;
    sessionStorage.setItem(
      key,
      JSON.stringify({
        type: "experiment.store_conversion_plan.bind",
        applicationId: "22222222-2222-4222-8222-222222222222",
        experimentId: option.id,
        input: {
          requestId: "33333333-3333-4333-8333-333333333333",
          planSha256: plan.planSha256,
          listingProposalId: learning.listingProposals![0]!.id,
          targetContentSha256:
            learning.listingProposals![0]!.targetContentSha256,
        },
      }),
    );
    const { root, container } = renderLearning(learning);
    await act(async () => {});
    await act(async () =>
      Array.from(container.querySelectorAll("button"))
        .find((b) => b.textContent === "Bind reviewed measurement plan")!
        .click(),
    );
    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(container.textContent).toContain("does not match this application");
    await act(async () => root.unmount());
    sessionStorage.clear();
  });
  it("retains the same reviewed binding intent across an ambiguous failure and remount", async () => {
    sessionStorage.clear();
    const learning = observedPlanLearning();
    vi.mocked(submitLanternCommand).mockRejectedValueOnce(
      new Error("Connection lost"),
    );
    const first = renderLearning(learning);
    const selection = first.container.querySelector<HTMLSelectElement>(
      `#observed-proposal-${learning.decisionWorkspace.experiments[0]!.id}`,
    )!;
    await act(async () => {
      selection.value = learning.listingProposals![0]!.id;
      selection.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const button = Array.from(first.container.querySelectorAll("button")).find(
      (b) => b.textContent === "Bind reviewed measurement plan",
    )!;
    await act(async () => button.click());
    await vi.waitFor(() =>
      expect(submitLanternCommand).toHaveBeenCalledTimes(1),
    );
    const command = vi.mocked(submitLanternCommand).mock.calls[0]![0];
    expect(command).toMatchObject({
      type: "experiment.store_conversion_plan.bind",
      applicationId,
      experimentId: learning.decisionWorkspace.experiments[0]!.id,
      input: {
        planSha256: "a".repeat(64),
        listingProposalId: learning.listingProposals![0]!.id,
        targetContentSha256: learning.listingProposals![0]!.targetContentSha256,
      },
    });
    await act(async () => first.root.unmount());
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      Response.json({ result: { status: "draft" } }),
    );
    const second = renderLearning(learning);
    await act(async () => {});
    expect(
      second.container.querySelector<HTMLSelectElement>(
        `#observed-proposal-${learning.decisionWorkspace.experiments[0]!.id}`,
      )?.disabled,
    ).toBe(true);
    await act(async () =>
      Array.from(second.container.querySelectorAll("button"))
        .find((b) => b.textContent === "Bind reviewed measurement plan")!
        .click(),
    );
    await vi.waitFor(() =>
      expect(submitLanternCommand).toHaveBeenCalledTimes(2),
    );
    expect(vi.mocked(submitLanternCommand).mock.calls[1]![0]).toEqual(command);
    expect(second.container.textContent).toContain(
      "Nothing was published or launched",
    );
    await act(async () => second.root.unmount());
    sessionStorage.clear();
  });
  it("keeps a running intent readout visible with its actual publication phase", () => {
    const learning = observedPlanLearning();
    const original = learning.decisionWorkspace.experiments[0]!.specification!;
    const ids = Array.from({ length: 21 }, () => crypto.randomUUID());
    const plan = ListingIntentPlanSchema.parse({
      revision: 1,
      method: "median_daily_ratio",
      applicationId,
      companyId: ids[0],
      experimentId: original.id,
      experimentSha256: "a".repeat(64),
      decisionEvidenceId: ids[1],
      preparationEvidenceId: ids[2],
      sourceProtocolId: ids[3],
      evidenceHashes: {
        decisionSha256: "a".repeat(64),
        preparationSha256: "b".repeat(64),
        sourceProtocolSha256: "c".repeat(64),
      },
      packageName: "org.example.app",
      sourceRevision: "play-listing-intent-csv-v1",
      sourceAttestationPolicy: "operator_declared_unfiltered_application",
      timezone: "America/Los_Angeles",
      baseline: {
        reportingDay: "2026-10-25",
        visitorDays: "140",
        medianDailyRatio: 0.2,
        observationIds: ids,
        artifactIds: ids,
      },
      target: 0.22,
      minimumVisitorDays: 100,
      durationDays: 28,
      reportingGraceDays: 7,
      windowStartsAfter: "separately_approved_verified_publication",
      publicationTarget: {
        proposalId: ids[4],
        targetContentSha256: "b".repeat(64),
        baseSnapshotId: ids[5],
        externalAppId: "org.example.app",
      },
      planSha256: "d".repeat(64),
      preparedAt: "2026-10-26T00:00:00Z",
      binding: {
        requestId: ids[6],
        boundAt: "2026-10-27T00:00:00Z",
        boundBy: "operator",
      },
    });
    const intent = ExperimentSchema.parse({
      ...original,
      primaryMetric: "store_listing_install_click_through_rate",
      status: "running",
      storeConversionPlan: undefined,
      storeConversionReadout: undefined,
      listingIntentPlan: plan,
      listingIntentReadout: ListingIntentReadoutSchema.parse({
        revision: 1,
        status: "collecting",
        planSha256: plan.planSha256,
        bindRequestId: plan.binding!.requestId,
        publication: {
          proposalId: plan.publicationTarget.proposalId,
          externalActionId: ids[7],
          approvalId: ids[8],
          evidenceId: ids[9],
          snapshotId: ids[10],
          publishedAt: "2026-10-31T13:00:00Z",
        },
        window: {
          startDay: "2026-11-01",
          endDay: "2026-11-28",
          reportingDeadlineDay: "2026-12-06",
          durationDays: 28,
        },
        days: [],
        coveredDays: 0,
        missingDays: Array.from({ length: 28 }, (_, i) =>
          new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10),
        ),
        visitorDays: "0",
        medianDailyRatio: null,
        blocker: null,
        outcome: null,
        completedAt: null,
        learning: null,
        evidenceIds: [ids[9]],
      }),
    });
    learning.decisionWorkspace.experiments = [
      {
        id: intent.id,
        title: intent.title,
        status: intent.status,
        binding: null,
        specification: intent,
      },
    ];
    const html = renderToStaticMarkup(<OperatorLearning learning={learning} />);
    expect(html).toContain("Published — observing intent");
    expect(html).toContain("Readout: collecting");
    expect(html).toContain("28 complete days in America/Los_Angeles");
    expect(html).not.toContain("Draft — not launched");
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });
  it("renders the saved draft criteria and next measurement step, not only counts", () => {
    const draft = ExperimentSchema.parse({
      id: "13131313-1313-4313-8313-131313131313",
      applicationId,
      hypothesisId: "14141414-1414-4414-8414-141414141414",
      title: "Verified wording pilot",
      status: "draft",
      audience: "Default listing en-US",
      channel: "google_play",
      message: "Grow journal. Cultivation planning",
      mechanism: "Observed exported visitors only; coverage is incomplete.",
      assetIds: [],
      primaryMetric: "store_listing_conversion_rate",
      guardrails: ["No win below 100 visitors", "Keep the title unchanged"],
      baseline: 0,
      target: 0.01,
      minimumSample: 100,
      timeboxDays: 28,
      budgetLimitMicros: "0",
      autonomyLevel: "L1",
      result: null,
      confidence: null,
      decision: "pending",
      learning: null,
      createdAt: "2026-10-27T20:00:00.000Z",
      updatedAt: "2026-10-27T20:00:00.000Z",
    });
    const learning = {
      ...emptyLearning,
      decisionWorkspace: {
        ...emptyLearning.decisionWorkspace,
        experiments: [
          {
            id: draft.id,
            title: draft.title,
            status: draft.status,
            binding: null,
            specification: draft,
          },
        ],
      },
    };
    const html = renderToStaticMarkup(<OperatorLearning learning={learning} />);
    expect(html).toContain("Review draft experiments");
    expect(html).toContain("Draft — not launched");
    expect(html).toContain("Lifecycle: draft");
    expect(html).toContain(draft.message);
    expect(html).toContain("0% → 1%");
    expect(html).toContain("100");
    expect(html).toContain("28");
    expect(html).toContain(draft.guardrails[0]);
    expect(html).toContain(draft.mechanism);
    expect(html).toContain(`href="/applications/${applicationId}/measurement"`);
    expect(html).toContain(
      "Experiment launch is blocked: no measurement plan is configured",
    );
    expect(html).not.toContain("create a measurement plan in Measurement");
    expect(submitLanternCommand).not.toHaveBeenCalled();
    const foreign = {
      ...learning,
      decisionWorkspace: {
        ...learning.decisionWorkspace,
        experiments: [
          {
            ...learning.decisionWorkspace.experiments[0]!,
            specification: {
              ...draft,
              applicationId:
                "22222222-2222-4222-8222-222222222222" as typeof draft.applicationId,
            },
          },
        ],
      },
    };
    expect(
      renderToStaticMarkup(<OperatorLearning learning={foreign} />),
    ).not.toContain(draft.message);
    const noBaseline = {
      ...learning,
      decisionWorkspace: {
        ...learning.decisionWorkspace,
        experiments: [
          {
            ...learning.decisionWorkspace.experiments[0]!,
            specification: { ...draft, baseline: null },
          },
        ],
      },
    };
    expect(
      renderToStaticMarkup(<OperatorLearning learning={noBaseline} />),
    ).toContain("Not recorded");
  });
  beforeEach(() => {
    applicationLearning.mockReset();
    requireOperatorUser.mockReset();
    refresh.mockReset();
    notFound.mockClear();
    vi.mocked(submitLanternCommand).mockReset();
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("puts ranking weight inputs on Learning and not on Overview", () => {
    const learningHtml = renderToStaticMarkup(
      <OperatorLearning learning={{ ...emptyLearning, opportunityPlanning }} />,
    );
    const overviewHtml = renderToStaticMarkup(
      <OperatorOverview
        overview={draftOverview}
        chartWindow={emptyChartWindow}
      />,
    );

    expect(learningHtml).toMatch(/input[^>]*id="ranking-weight-/);
    expect(learningHtml).toContain("aso.keyword_visibility_gap");
    expect(learningHtml).toContain("2026-10-16T02:45:00.000Z UTC");
    expect(learningHtml).not.toContain("private-key-not-rendered");
    expect(overviewHtml).not.toMatch(/ranking-weight-/);
    expect(overviewHtml).not.toContain("Save ranking policy");
  });

  it("uses the empty ranking and feedback copy", () => {
    const html = renderToStaticMarkup(
      <OperatorLearning learning={emptyLearning} />,
    );

    expect(html).toContain("No opportunities recorded for this application.");
    expect(html).toContain("No product feedback has been recorded.");
    expect(html).toContain("Record experiment decisions");
    expect(html).toContain(
      "Need an unbound experiment and at least one measurement plan",
    );
  });

  it("shows recorded promotion status, validity, lineage, and nullable fields safely", () => {
    const promotions = [
      learningPromotion("81111111-1111-4111-8111-111111111111", {
        reasonCodes: ["confidence_missing"],
        learning: null,
        confidence: null,
        decidedAt: null,
      }),
      learningPromotion("82222222-2222-4222-8222-222222222222", {
        status: "promoted",
        learning: "<script>window.pwned = true</script>",
        confidence: 0,
        memoryId: "83333333-3333-4333-8333-333333333333",
        supersedesMemoryId: "84444444-4444-4444-8444-444444444444",
        validUntil: "2020-01-01T00:00:00.000Z",
        decidedAt: "2026-09-20T00:01:00.000Z",
        evidenceIds: [
          EvidenceIdSchema.parse("85555555-5555-4555-8555-555555555555"),
        ],
      }),
      learningPromotion("86666666-6666-4666-8666-666666666666", {
        status: "rejected",
        reasonCodes: ["learning_missing"],
      }),
      learningPromotion("87777777-7777-4777-8777-777777777777", {
        status: "invalidation_pending",
        invalidationReasonCodes: ["supporting_evidence_unavailable"],
        invalidationStartedAt: "2026-09-20T00:02:00.000Z",
      }),
      learningPromotion("88888888-8888-4888-8888-888888888888", {
        status: "invalidated",
        invalidationReasonCodes: ["memory_superseded"],
        invalidationStartedAt: "2026-09-20T00:02:00.000Z",
        invalidatedAt: "2026-09-20T00:03:00.000Z",
      }),
    ];
    const { container, root } = renderLearning({
      ...emptyLearning,
      learningPromotions: promotions,
    });

    const section = container.querySelector<HTMLElement>(
      'section[aria-labelledby="learning-promotions-heading"]',
    );
    expect(section).not.toBeNull();
    expect(section?.textContent).toContain(
      "At most 100 recent recorded decisions",
    );
    for (const status of [
      "pending",
      "promoted",
      "rejected",
      "invalidation_pending",
      "invalidated",
    ]) {
      expect(section?.textContent).toContain(status);
    }
    expect(section?.textContent).toContain("Learning unavailable");
    expect(section?.textContent).toContain("Unknown");
    expect(section?.textContent).toContain("Confidence0");
    expect(section?.textContent).toContain("No expiry recorded");
    expect(section?.textContent).toContain("2020-01-01T00:00:00.000Z");
    expect(section?.textContent).toContain("learning_missing");
    expect(section?.textContent).toContain("supporting_evidence_unavailable");
    expect(section?.textContent).toContain("memory_superseded");
    expect(section?.textContent).toContain(
      "85555555-5555-4555-8555-555555555555",
    );
    expect(section?.textContent).toContain(
      "83333333-3333-4333-8333-333333333333",
    );
    expect(section?.textContent).toContain(
      "84444444-4444-4444-8444-444444444444",
    );
    expect(section?.querySelector("script")).toBeNull();
    expect(section?.textContent).toContain(
      "<script>window.pwned = true</script>",
    );
    expect(section?.querySelectorAll("time[datetime]")).toHaveLength(10);
    expect(section?.querySelector("button, form, a")).toBeNull();
    root.unmount();
  });

  it("renders malformed recorded timestamps as escaped text without hiding neighboring promotions", () => {
    const invalidTimestamp = "unparseable <script>window.pwned = true</script>";
    const validPromotion = learningPromotion(
      "89999999-9999-4999-8999-999999999991",
      {
        status: "promoted",
        learning: "Valid neighboring promotion remains visible",
      },
    );
    const invalidDatePromotion = {
      ...learningPromotion("89999999-9999-4999-8999-999999999992"),
      createdAt: invalidTimestamp,
    };
    const { container, root } = renderLearning({
      ...emptyLearning,
      learningPromotions: [validPromotion, invalidDatePromotion],
    });

    const section = container.querySelector<HTMLElement>(
      'section[aria-labelledby="learning-promotions-heading"]',
    );
    const validTime = section?.querySelector<HTMLTimeElement>(
      'time[datetime="2026-09-20T00:00:00.000Z"]',
    );
    expect(validTime?.textContent).toBe("2026-09-20T00:00:00.000Z (UTC)");
    expect(section?.textContent).toContain(
      "Valid neighboring promotion remains visible",
    );
    expect(section?.textContent).toContain("unparseable");
    expect(section?.textContent).toContain(
      "<script>window.pwned = true</script>",
    );
    expect(section?.querySelector("script")).toBeNull();
    expect(section?.querySelectorAll("time[datetime]")).toHaveLength(1);
    expect(section?.querySelector("button, form, a")).toBeNull();
    root.unmount();
  });

  it("shows a recorded but unevaluated opportunity from the planning read model", () => {
    const html = renderToStaticMarkup(
      <OperatorLearning learning={{ ...emptyLearning, opportunityPlanning }} />,
    );

    expect(html).toContain("First-week guidance");
    expect(html).toContain("Not evaluated yet.");
    expect(html).not.toContain(
      "No opportunities recorded for this application.",
    );
  });

  it("binds a measurement plan through the operator command", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ replayed: false }, { status: 201 }),
    );
    const experimentId = "13131313-1313-4313-8313-131313131313";
    const planId = "19191919-1919-4919-8919-191919191919";
    const { container, root } = renderLearning({
      ...emptyLearning,
      decisionWorkspace: {
        experiments: [
          {
            id: experimentId,
            title: "Onboarding nudge",
            status: "running",
            binding: null,
          },
        ],
        measurementPlans: [
          {
            id: planId,
            planKey: "activation",
            revision: 2,
            createdAt: "2026-09-10T00:00:00.000Z",
          },
        ],
        admittedMeasurements: [],
      },
    });
    await submitForm(container.querySelectorAll("form")[0] as HTMLFormElement);
    expect(submitLanternCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "experiment.measurement.bind",
        experimentId,
        input: expect.objectContaining({ measurementPlanId: planId }),
      }),
    );
    expect(refresh).toHaveBeenCalled();
    root.unmount();
  });

  it("materializes an accepted decision after confirm", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ replayed: false }, { status: 201 }),
    );
    const decisionId = "12121212-1212-4212-8212-121212121212";
    const experimentId = "13131313-1313-4313-8313-131313131313";
    const { container, root } = renderLearning({
      ...emptyLearning,
      experimentDecisions: [
        ExperimentDecisionRecordSchema.parse({
          id: decisionId,
          applicationId,
          experimentId,
          bindingId: "14141414-1414-4414-8414-141414141414",
          measurementSnapshotId: "15151515-1515-4515-8515-151515151515",
          measurementEvidenceId: "16161616-1616-4616-8616-161616161616",
          requestId: "17171717-1717-4717-8717-171717171717",
          requestSha256: "a".repeat(64),
          action: "stop",
          rationale: "Guardrail tripped.",
          verdict: "accepted",
          reasonCodes: [],
          measurementDecision: "stop_harm",
          measurementAdmissible: true,
          measurementIssues: [],
          measurementAllowedUses: ["experiment_decision_evidence"],
          measurementObservedAt: "2026-09-10T10:00:00.000Z",
          policyVersion: "1.0.0",
          maxSnapshotAgeHours: 168,
          experimentStatus: "running",
          createdBy: "payload-user:7",
          createdAt: "2026-09-10T12:00:00.000Z",
        }),
      ],
    });
    expect(container.textContent).toContain("Accepted, not yet materialized");
    const checkbox = container.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )!;
    checkbox.click();
    flushSync(() => {});
    const button = Array.from(container.querySelectorAll("button")).find(
      (entry) => entry.textContent === "Materialize",
    ) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    button.click();
    await vi.waitFor(() =>
      expect(submitLanternCommand).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "experiment.decision.materialize",
          experimentId,
          decisionId,
          input: {},
        }),
      ),
    );
    root.unmount();
  });

  it("renders outcomes, policy version, and blocking reviews when they exist", () => {
    const html = renderToStaticMarkup(
      <OperatorLearning learning={populatedLearning} />,
    );

    expect(html).toContain("Activation improved without harming retention.");
    expect(html).toContain("Ranking policy v2");
    expect(html).toContain("Score: 82.0%");
    expect(html).toContain("Current decision: accepted");
    expect(html).toContain("Onboarding hero");
    expect(html).toContain("failed");
    expect(html).toContain("Memory retrieval quality");
    expect(html).toContain("Assessment coverage");
    expect(html).toContain("Experiment decisions");
    expect(html).toContain("candidate win");
    expect(html).toContain("Effect: running");
    expect(html).toContain("won");
    expect(html).toContain("50%");
    expect(html).not.toContain(
      "No opportunities recorded for this application.",
    );
  });

  it("shows a command error without refreshing on non-conflict failures", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json(
        { readiness: { issues: [{ message: "Missing ranking evidence" }] } },
        { status: 422 },
      ),
    );
    const { container, root } = renderLearning(emptyLearning);
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[aria-label="Configure ranking policy for Spore"]',
      )!,
    );

    expect(container.textContent).toContain("Missing ranking evidence");
    expect(refresh).not.toHaveBeenCalled();
    root.unmount();
  });

  it("keeps the operator message when a command is rejected by the network", async () => {
    vi.mocked(submitLanternCommand).mockRejectedValue(
      new Error("network request failed"),
    );
    const { container, root } = renderLearning(emptyLearning);
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[aria-label="Configure ranking policy for Spore"]',
      )!,
    );

    expect(container.textContent).toContain("network request failed");
    expect(refresh).not.toHaveBeenCalled();
    root.unmount();
  });

  it("falls back to the HTTP status when the error body cannot be parsed", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response("nope", { status: 500 }),
    );
    const { container, root } = renderLearning(emptyLearning);
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[aria-label="Configure ranking policy for Spore"]',
      )!,
    );

    expect(container.textContent).toContain("Command failed with status 500");
    root.unmount();
  });

  it("surfaces the command error string when the body has no readiness issues", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      Response.json({ message: "blocked by policy" }, { status: 403 }),
    );
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      Response.json({ error: "denied" }, { status: 500 }),
    );
    const { container, root } = renderLearning(emptyLearning);
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="Configure ranking policy for Spore"]',
    )!;
    await submitForm(form);
    expect(container.textContent).toContain("blocked by policy");
    await submitForm(form);
    expect(container.textContent).toContain("denied");
    root.unmount();
  });

  it("explains unavailable feedback without inventing a deleted lifecycle", () => {
    const html = renderToStaticMarkup(
      <OperatorLearning
        learning={{
          ...emptyLearning,
          productFeedback: [
            feedback({ id: activeFeedbackId, lifecycle: "active", text: null }),
          ],
        }}
      />,
    );
    expect(html).toContain(
      "Feedback unavailable: source evidence is no longer available.",
    );
    expect(html).toContain(`data-feedback-id="${activeFeedbackId}"`);
  });

  it("does not render redacted or deleted rows as triage targets", () => {
    const html = renderToStaticMarkup(
      <OperatorLearning
        learning={{
          ...emptyLearning,
          productFeedback: [
            feedback({
              id: activeFeedbackId,
              lifecycle: "active",
              text: "Please add calendar export",
            }),
            feedback({
              id: redactedFeedbackId,
              lifecycle: "redacted",
              text: null,
            }),
            feedback({
              id: "66666666-6666-4666-8666-666666666666",
              lifecycle: "deleted",
              text: null,
            }),
          ],
        }}
      />,
    );

    expect(html).toContain("Please add calendar export");
    expect(html).toContain(`data-feedback-id="${activeFeedbackId}"`);
    expect(html).not.toContain(`data-feedback-id="${redactedFeedbackId}"`);
    expect(html).not.toContain(
      'data-feedback-id="66666666-6666-4666-8666-666666666666"',
    );
  });

  it("reuses expectedVersion and shows State changed — refresh on stale triage", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ error: "conflict" }, { status: 409 }),
    );
    const { container, root } = renderLearning({
      ...emptyLearning,
      productFeedback: [
        feedback({ id: activeFeedbackId, lifecycle: "active", version: 3 }),
      ],
    });
    const reason = container.querySelector<HTMLTextAreaElement>(
      `#product-feedback-triage-reason-${applicationId}`,
    )!;
    changeInput(reason, "Validated need");
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[aria-label="Triage product feedback"]',
      )!,
    );

    expect(submitLanternCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "product_feedback.triage",
        feedbackId: activeFeedbackId,
        input: expect.objectContaining({ expectedVersion: 3 }),
      }),
    );
    expect(container.textContent).toContain("State changed — refresh");
    expect(refresh).toHaveBeenCalled();
    root.unmount();
  });

  it("authenticates and reads applicationLearning for the production page", async () => {
    applicationLearning.mockResolvedValue(emptyLearning);

    const page = await LearningPage({
      params: Promise.resolve({ applicationId }),
    });
    const html = renderToStaticMarkup(page);

    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}/learning`,
    );
    expect(applicationLearning).toHaveBeenCalledWith(applicationId);
    expect(html).toContain("No opportunities recorded for this application.");
    expect(html).toContain("Learning promotions");
    expect(html).toContain("No learning promotions have been recorded.");
  });

  it("returns a scoped 404 when the application does not exist", async () => {
    applicationLearning.mockResolvedValue(null);

    await expect(
      LearningPage({ params: Promise.resolve({ applicationId }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalled();
  });

  it("does not read learning when authentication rejects", async () => {
    requireOperatorUser.mockRejectedValue(new Error("redirect"));

    await expect(
      LearningPage({ params: Promise.resolve({ applicationId }) }),
    ).rejects.toThrow("redirect");
    expect(applicationLearning).not.toHaveBeenCalled();
  });
});

function renderLearning(learning: ApplicationLearning) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  flushSync(() => root.render(<OperatorLearning learning={learning} />));
  return { container, root };
}

function changeInput(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const descriptor = Object.getOwnPropertyDescriptor(
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype,
    "value",
  );
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

async function submitForm(form: HTMLFormElement) {
  await act(async () => {
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await Promise.resolve();
  });
}
