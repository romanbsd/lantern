import {
  AsoConnectPublicationActionRequestSchema,
  CapabilityReliabilityConfigBodySchema,
  CreateReliabilityConfigInputSchema,
  GooglePlayOpenTestingActionRequestSchema,
  GooglePlayPublicationActionRequestSchema,
  GooglePlayReleaseSubmissionActionRequestSchema,
  ReliabilityDimensionResultSchema,
  ReliabilityDimensions,
  ReliabilityEvaluationSchema,
  ReliabilitySourceFactsSchema,
  SocialPublicationActionRequestSchema,
  asoConnectPublicationCapability,
  googlePlayListingPublicationCapability,
  googlePlayOpenTestingPromotionCapability,
  googlePlayReleaseSubmissionCapability,
  mastodonPublicationCapability,
  type CapabilityReliabilityConfigBody,
  type ReliabilityActionFact,
  type ReliabilityIncidentFact,
  type ReliabilitySourceFacts,
} from "@lantern/contracts";
import { describe, expect, it } from "vitest";
import { canonicalSha256 } from "../src/canonical-json.js";
import {
  classifyReliabilityAction,
  evaluateCapabilityReliability,
  reliabilityDigests,
  reliabilityMapping,
} from "../src/capability-reliability.js";

const capability = "support.chatwoot.human_assist";
const actionType = "private_note";

function config(
  overrides: Partial<CapabilityReliabilityConfigBody> = {},
): CapabilityReliabilityConfigBody {
  return CapabilityReliabilityConfigBodySchema.parse({
    capability,
    actionType,
    windowDays: 30,
    minCompletedActions: 4,
    maxFailureRateBps: 2500,
    maxUnresolvedReconciliationRateBps: 2000,
    maxSeriousIncidents: 1,
    minEvidenceCoverageBps: 7500,
    reviewer: { minDecisions: 4, maxRejectionRateBps: 2500 },
    outcomeConfidence: { minAssessed: 2, minConfidentRateBps: 5000 },
    cost: null,
    ...overrides,
  });
}

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

function action(
  n: number,
  overrides: Partial<ReliabilityActionFact> = {},
): ReliabilityActionFact {
  return {
    id: uuid(n),
    createdAt: "2026-09-01T00:00:00.000Z",
    classification: "matched",
    status: "succeeded",
    approval: "approved",
    evidence: { linked: 1, resolved: 1 },
    outcome: { assessmentId: uuid(1000 + n), grade: "strong" },
    cost: null,
    ...overrides,
  } as ReliabilityActionFact;
}

function incident(
  n: number,
  overrides: Partial<ReliabilityIncidentFact> = {},
): ReliabilityIncidentFact {
  return {
    alertId: uuid(5000 + n),
    occurrence: 1,
    severity: "error",
    status: "resolved",
    firstSeenAt: "2026-09-02T00:00:00.000Z",
    ...overrides,
  };
}

function facts(
  actions: ReliabilityActionFact[],
  incidents: ReliabilityIncidentFact[] = [],
  mapping: Partial<ReliabilitySourceFacts["mapping"]> = {},
): ReliabilitySourceFacts {
  return {
    mapping: {
      actionType: "supported",
      evidence: true,
      cost: false,
      ...mapping,
    },
    actions,
    incidents,
  };
}

const healthy = () => [1, 2, 3, 4].map((n) => action(n));

describe("capability reliability contracts", () => {
  it("rejects unknown keys, out-of-range bounds, and bad windows", () => {
    expect(
      CapabilityReliabilityConfigBodySchema.safeParse({ ...config(), extra: 1 })
        .success,
    ).toBe(false);
    for (const bad of [
      { maxFailureRateBps: 10_001 },
      { maxFailureRateBps: -1 },
      { minCompletedActions: 0 },
      { windowDays: 0 },
      { windowDays: 367 },
      { maxSeriousIncidents: 1.5 },
      { cost: { minSamples: 1, toleranceBps: 0 } },
      { reviewer: { minDecisions: 0, maxRejectionRateBps: 100 } },
      { actionType: "Private Note" },
    ])
      expect(
        CapabilityReliabilityConfigBodySchema.safeParse({ ...config(), ...bad })
          .success,
      ).toBe(false);
    expect(
      CreateReliabilityConfigInputSchema.safeParse({
        requestId: "not-a-uuid",
        expectedActiveConfigId: null,
        config: config(),
        reason: "x",
      }).success,
    ).toBe(false);
  });

  it("rejects contradictory dimension and fact states", () => {
    const parse = (value: object) =>
      ReliabilityDimensionResultSchema.safeParse({
        dimension: "reconciliation",
        coverage: "measured",
        numerator: 1,
        denominator: 2,
        passed: true,
        ...value,
      }).success;
    expect(parse({})).toBe(true);
    expect(parse({ passed: null })).toBe(false);
    expect(parse({ coverage: "insufficient_data" })).toBe(false);
    expect(parse({ coverage: "not_applicable", passed: null })).toBe(false);
    expect(parse({ numerator: 3 })).toBe(false);
    expect(parse({ numerator: 0, denominator: 0 })).toBe(false);
    expect(
      ReliabilitySourceFactsSchema.safeParse(
        facts([action(1)], [], { actionType: "unsupported" }),
      ).success,
    ).toBe(false);
    expect(
      ReliabilitySourceFactsSchema.safeParse(
        facts([action(1, { classification: "invalid" })]),
      ).success,
    ).toBe(false);
    expect(
      ReliabilitySourceFactsSchema.safeParse(
        facts([action(1, { evidence: { linked: 1, resolved: 2 } })]),
      ).success,
    ).toBe(false);
  });

  it("requires catalog-ordered reasons that agree with the recommendation", () => {
    const evaluation = evaluateCapabilityReliability(
      config(),
      facts(healthy()),
    );
    const parse = (value: object) =>
      ReliabilityEvaluationSchema.safeParse({ ...evaluation, ...value })
        .success;
    expect(parse({})).toBe(true);
    expect(parse({ recommendation: "hold" })).toBe(false);
    expect(
      parse({
        recommendation: "downgrade",
        reasons: ["failure_rate_exceeded", "critical_incident"],
      }),
    ).toBe(false);
    expect(
      parse({ reasons: ["all_thresholds_passed", "all_thresholds_passed"] }),
    ).toBe(false);
    expect(
      parse({
        recommendation: "hold",
        reasons: ["completed_sample_insufficient", "all_thresholds_passed"],
      }),
    ).toBe(false);
    expect(parse({ dimensions: [...evaluation.dimensions].reverse() })).toBe(
      false,
    );
  });
});

describe("evaluateCapabilityReliability", () => {
  it("promotes only when every gate passes, and says so exactly", () => {
    const evaluation = evaluateCapabilityReliability(
      config(),
      facts(healthy()),
    );
    expect(evaluation.recommendation).toBe("promote");
    expect(evaluation.reasons).toEqual(["all_thresholds_passed"]);
    expect(evaluation.dimensions.map((result) => result.dimension)).toEqual(
      ReliabilityDimensions,
    );
    expect(
      evaluation.dimensions.find((d) => d.dimension === "cost_predictability")
        ?.coverage,
    ).toBe("not_applicable");
    expect(evaluation.sampleCounts).toEqual({
      records: 4,
      completed: 4,
      succeeded: 4,
      failed: 0,
      unresolvedReconciliations: 0,
      seriousIncidents: 0,
      criticalIncidents: 0,
    });
  });

  it("holds on an insufficient completed sample, keeping the counts", () => {
    const evaluation = evaluateCapabilityReliability(
      config(),
      facts([
        action(1),
        action(2, { status: "failed" }),
        action(3, { status: "not_completed" }),
      ]),
    );
    expect(evaluation.recommendation).toBe("hold");
    expect(evaluation.reasons).toEqual([
      "completed_sample_insufficient",
      "reviewer_acceptance_insufficient_data",
      "external_action_success_insufficient_data",
      "reconciliation_insufficient_data",
    ]);
    // Insufficient data keeps the observed counts but never passes or fails.
    expect(evaluation.dimensions[3]).toEqual({
      dimension: "external_action_success",
      coverage: "insufficient_data",
      numerator: 1,
      denominator: 2,
      passed: null,
    });
  });

  it("distinguishes missing data from a real zero", () => {
    const empty = evaluateCapabilityReliability(config(), facts([]));
    expect(empty.recommendation).toBe("hold");
    expect(empty.dimensions[0]!.coverage).toBe("insufficient_data");
    // Zero incidents is measured and passing.
    expect(empty.dimensions[5]).toEqual({
      dimension: "incidents",
      coverage: "measured",
      numerator: 0,
      denominator: null,
      passed: true,
    });
    const zeroFailures = evaluateCapabilityReliability(
      config(),
      facts(healthy()),
    );
    expect(zeroFailures.dimensions[3]).toMatchObject({
      coverage: "measured",
      numerator: 0,
      denominator: 4,
      passed: true,
    });
  });

  it("holds when an optional dimension lacks data even if the rest pass", () => {
    const evaluation = evaluateCapabilityReliability(
      config(),
      facts(healthy().map((fact) => ({ ...fact, outcome: null }))),
    );
    expect(evaluation.recommendation).toBe("hold");
    expect(evaluation.reasons).toEqual([
      "outcome_confidence_insufficient_data",
    ]);
  });

  it("holds unsupported mappings and missing evidence links as insufficient data", () => {
    const unsupported = evaluateCapabilityReliability(
      config({ actionType: "unknown_op" }),
      facts([], [], { actionType: "unsupported", evidence: false }),
    );
    expect(unsupported.recommendation).toBe("hold");
    expect(unsupported.reasons[0]).toBe("action_type_mapping_unsupported");
    const noEvidence = evaluateCapabilityReliability(
      config(),
      facts(
        healthy().map((fact) => ({ ...fact, evidence: null })),
        [],
        { evidence: false },
      ),
    );
    expect(noEvidence.reasons).toEqual([
      "evidence_sufficiency_insufficient_data",
    ]);
  });

  it("downgrades above the failure-rate ceiling but not at it", () => {
    const at = healthy();
    at[0] = action(1, { status: "failed" });
    expect(
      evaluateCapabilityReliability(config(), facts(at)).recommendation,
    ).toBe("promote");
    const above = [
      ...at,
      action(5, { status: "failed" }),
      action(6, { status: "failed" }),
    ];
    const evaluation = evaluateCapabilityReliability(config(), facts(above));
    expect(evaluation.recommendation).toBe("downgrade");
    expect(evaluation.reasons).toEqual(["failure_rate_exceeded"]);
  });

  it("downgrades above the unresolved-reconciliation ceiling", () => {
    const evaluation = evaluateCapabilityReliability(
      config(),
      facts([
        ...healthy(),
        action(5, { status: "reconciling" }),
        action(6, { status: "reconciling" }),
      ]),
    );
    expect(evaluation.recommendation).toBe("downgrade");
    expect(evaluation.reasons).toEqual([
      "unresolved_reconciliation_rate_exceeded",
    ]);
    expect(evaluation.dimensions[4]).toMatchObject({
      numerator: 2,
      denominator: 6,
    });
  });

  it("downgrades on any critical incident even with an insufficient sample", () => {
    const evaluation = evaluateCapabilityReliability(
      config(),
      facts([], [incident(1, { severity: "critical" })]),
    );
    expect(evaluation.recommendation).toBe("downgrade");
    expect(evaluation.reasons[0]).toBe("critical_incident");
    expect(evaluation.reasons).toContain("completed_sample_insufficient");
  });

  it("downgrades on an open serious incident and on too many resolved ones", () => {
    expect(
      evaluateCapabilityReliability(
        config(),
        facts(healthy(), [incident(1, { status: "open" })]),
      ).reasons,
    ).toEqual(["open_serious_incident"]);
    expect(
      evaluateCapabilityReliability(config(), facts(healthy(), [incident(1)]))
        .recommendation,
    ).toBe("promote");
    expect(
      evaluateCapabilityReliability(
        config(),
        facts(healthy(), [incident(1), incident(2)]),
      ).reasons,
    ).toEqual(["serious_incidents_exceeded"]);
  });

  it("holds on invalid records, weak evidence, rejections, and low confidence", () => {
    const evaluation = evaluateCapabilityReliability(
      config(),
      facts([
        action(1, {
          evidence: { linked: 2, resolved: 1 },
          approval: "rejected",
          outcome: { assessmentId: uuid(9001), grade: "weak" },
        }),
        action(2, {
          evidence: { linked: 0, resolved: 0 },
          approval: "rejected",
          outcome: { assessmentId: uuid(9002), grade: "unusable" },
        }),
        action(3),
        action(4),
        {
          ...action(5),
          classification: "invalid",
          status: "not_completed",
          approval: null,
          evidence: null,
          outcome: null,
        },
      ]),
    );
    expect(evaluation.recommendation).toBe("hold");
    expect(evaluation.reasons).toEqual([
      "schema_invalid_records",
      "evidence_coverage_below_minimum",
      "reviewer_rejection_rate_exceeded",
    ]);
    // 2 of 4 confident sits exactly on the 50% floor.
    expect(evaluation.dimensions[6]).toMatchObject({
      numerator: 2,
      denominator: 4,
      passed: true,
    });
  });

  it("applies the explicit cost rule: overrun downgrades, underrun holds", () => {
    const costed = (actual: string) =>
      facts(
        healthy().map((fact) => ({
          ...fact,
          cost: { predictedMicros: "1000000", actualMicros: actual },
        })) as ReliabilityActionFact[],
        [],
        { cost: true },
      );
    const withCost = config({ cost: { minSamples: 4, toleranceBps: 1000 } });
    expect(
      evaluateCapabilityReliability(withCost, costed("1100000")).recommendation,
    ).toBe("promote");
    expect(
      evaluateCapabilityReliability(withCost, costed("1100001")).reasons,
    ).toEqual(["cost_overrun_exceeded"]);
    const under = evaluateCapabilityReliability(withCost, costed("899999"));
    expect(under.recommendation).toBe("hold");
    expect(under.reasons).toEqual(["cost_underrun_exceeded"]);
    // No settled-cost link (the current registry) is missing data, not zero.
    expect(
      evaluateCapabilityReliability(withCost, facts(healthy())).reasons,
    ).toEqual(["cost_predictability_insufficient_data"]);
  });

  it("orders downgrade reasons before hold reasons deterministically", () => {
    const evaluation = evaluateCapabilityReliability(
      config(),
      facts(
        [action(1, { status: "failed" })],
        [
          incident(1, { status: "open" }),
          incident(2, { severity: "critical" }),
        ],
      ),
    );
    expect(evaluation.reasons.slice(0, 3)).toEqual([
      "critical_incident",
      "open_serious_incident",
      "serious_incidents_exceeded",
    ]);
  });

  it("is byte-deterministic regardless of input order", () => {
    const forward = facts(healthy(), [
      incident(1),
      incident(2, { status: "open" }),
    ]);
    const backward = facts([...healthy()].reverse(), [
      incident(2, { status: "open" }),
      incident(1),
    ]);
    const a = evaluateCapabilityReliability(config(), forward);
    const b = evaluateCapabilityReliability(config(), backward);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(reliabilityDigests(forward, a)).toEqual(
      reliabilityDigests(backward, b),
    );
    expect(
      reliabilityDigests(facts(healthy()), a).sourceRecordsSha256,
    ).not.toBe(reliabilityDigests(forward, a).sourceRecordsSha256);
  });
});

describe("reliability classifier registry", () => {
  const publicationEvidenceId = uuid(901);
  const publicationApplicationId = uuid(902);
  const publicationConnectionId = uuid(903);
  const content = {
    defaultLocale: "en-US",
    localizations: [
      {
        locale: "en-US",
        name: "Spore",
        subtitle: "Mindful journal",
        shortDescription: "A private journal",
        fullDescription: "Reflect privately.",
        promotionalText: null,
        keywords: ["journal"],
        releaseNotes: null,
      },
    ],
    screenshots: [],
    rating: null,
    reviews: [],
  };
  const listingProposal = (platform: "google_play" | "apple_app_store") => ({
    id: uuid(904),
    applicationId: publicationApplicationId,
    platform,
    externalAppId:
      platform === "google_play" ? "com.example.spore" : "123456789",
    baseSnapshotId: uuid(905),
    baseRevisionSha256: "a".repeat(64),
    targetContent: content,
    targetContentSha256: "b".repeat(64),
    diff: [
      {
        type: "CHANGE",
        path: ["localizations", 0, "name"],
        oldValue: "Old name",
        value: "Spore",
      },
    ],
    evidenceIds: [publicationEvidenceId],
    opportunityIds: [],
    status: "current",
    createdBy: "operator",
    createdAt: "2026-09-09T12:00:00Z",
  });

  const releaseCampaignId = uuid(909);
  const releaseArtifactId = uuid(910);
  const artifactEvidenceId = uuid(911);
  const testEvidenceId = uuid(912);
  const releaseArtifact = {
    id: releaseArtifactId,
    applicationId: publicationApplicationId,
    campaignId: releaseCampaignId,
    platform: "google_play",
    kind: "aab",
    version: "1.0.0",
    build: "100",
    downloadUrl: "https://ci.example.com/app.aab",
    sha256: "d".repeat(64),
    byteSize: 1024,
    ci: {
      provider: "github-actions",
      repository: "example/spore",
      workflow: "release",
      runId: "100",
      runUrl: "https://github.com/example/spore/actions/runs/100",
      commitSha: "abcdef1234567890abcdef1234567890abcdef12",
      ref: "refs/tags/v1.0.0",
    },
    status: "verified",
    revision: 2,
    verification: {
      artifactEvidenceId,
      testEvidenceIds: [testEvidenceId],
      observedSha256: "d".repeat(64),
      observedByteSize: 1024,
      verifiedAt: "2026-09-09T12:00:00.000Z",
      verifiedBy: "operator",
    },
    createdBy: "operator",
    createdAt: "2026-09-09T11:00:00.000Z",
    updatedAt: "2026-09-09T12:00:00.000Z",
  };
  const releaseCampaign = {
    id: releaseCampaignId,
    applicationId: publicationApplicationId,
    name: "Spore release",
    status: "active",
    version: 1,
    brief: {
      objective: "Ship a verified release",
      audience: "Spore users",
      message: "A more reliable app",
      offer: null,
      constraints: [],
    },
    opportunityIds: [uuid(913)],
    hypothesisIds: [uuid(914)],
    experimentIds: [],
    startsAt: null,
    endsAt: null,
    deliverables: [
      {
        id: uuid(915),
        applicationId: publicationApplicationId,
        campaignId: releaseCampaignId,
        name: "Store release",
        channel: "store",
        format: "release",
        brief: "Approved store release",
        risk: "high",
        distribution: {
          destination: "google-play:internal",
          locale: "en-US",
          scheduledAt: null,
          notes: "",
        },
        targetMetric: {
          metricKey: "activation",
          direction: "increase",
          baseline: 0.2,
          target: 0.23,
          unit: "ratio",
        },
        dueAt: null,
        assetId: uuid(916),
        assetRevisionId: uuid(917),
        runId: null,
        externalActionId: null,
        version: 1,
        readiness: {
          state: "approved",
          issues: [],
          assetStatus: "approved",
          currentContentSha256: "e".repeat(64),
          linkedContentSha256: "e".repeat(64),
          approvalStatus: "approved",
          externalActionStatus: null,
        },
        createdAt: "2026-09-09T11:00:00.000Z",
        updatedAt: "2026-09-09T12:00:00.000Z",
      },
    ],
    templateSource: null,
    createdBy: "operator",
    createdAt: "2026-09-09T11:00:00.000Z",
    updatedAt: "2026-09-09T12:00:00.000Z",
  };
  const releaseReadiness = {
    applicationId: publicationApplicationId,
    campaignId: releaseCampaignId,
    artifactId: releaseArtifactId,
    artifactRevision: 2,
    artifactSha256: releaseArtifact.sha256,
    platform: "google_play",
    target: {
      externalAppId: "com.example.spore",
      packageIdentifier: "com.example.spore",
    },
    submission: { ready: true, issues: [] },
    promotion: { ready: true, issues: [] },
    channels: [],
  };

  it("counts only pinned artifact verification evidence for release actions", () => {
    const submission = GooglePlayReleaseSubmissionActionRequestSchema.parse({
      connectionId: publicationConnectionId,
      packageName: "com.example.spore",
      campaign: releaseCampaign,
      campaignSha256: canonicalSha256(releaseCampaign),
      artifact: releaseArtifact,
      artifactSha256: canonicalSha256(releaseArtifact),
      readiness: releaseReadiness,
      readinessSha256: canonicalSha256(releaseReadiness),
      track: "internal",
      releaseName: "1.0.0 (100)",
      releaseStatus: "draft",
    });
    const promotion = GooglePlayOpenTestingActionRequestSchema.parse({
      ...submission,
      sourceSubmission: {
        actionId: uuid(918),
        requestSha256: "f".repeat(64),
        providerReference: "com.example.spore:internal:100",
        track: "internal",
        versionCode: 100,
      },
      track: "beta",
      releaseStatus: "completed",
      releaseNotes: [{ language: "en-US", text: "A more reliable app." }],
      changesInReviewBehavior: "ERROR_IF_IN_REVIEW",
    });
    for (const [capabilityName, action, request] of [
      [googlePlayReleaseSubmissionCapability, "submit", submission],
      [googlePlayOpenTestingPromotionCapability, "promote", promotion],
    ] as const) {
      expect(reliabilityMapping(capabilityName, action)).toMatchObject({
        actionType: "supported",
        evidence: true,
        cost: false,
      });
      expect(
        classifyReliabilityAction(capabilityName, action, request),
      ).toEqual({
        kind: "matched",
        evidenceIds: [artifactEvidenceId, testEvidenceId],
      });
      expect(
        classifyReliabilityAction(capabilityName, action, {
          ...request,
          evidenceIds: [uuid(919)],
        }),
      ).toEqual({ kind: "invalid" });
      expect(
        classifyReliabilityAction(capabilityName, action, {
          ...request,
          artifact: { ...releaseArtifact, verification: null },
        }),
      ).toEqual({ kind: "matched", evidenceIds: [] });
    }
  });

  it("hydrates evidence links only from strict publication request contracts", () => {
    const googleProposal = listingProposal("google_play");
    const googleRequest = GooglePlayPublicationActionRequestSchema.parse({
      connectionId: publicationConnectionId,
      packageName: "com.example.spore",
      proposal: googleProposal,
      previewDiff: googleProposal.diff,
    });
    const appleProposal = listingProposal("apple_app_store");
    const appleRequest = AsoConnectPublicationActionRequestSchema.parse({
      connectionId: publicationConnectionId,
      bundleId: "com.example.spore",
      proposal: appleProposal,
      previewDiff: appleProposal.diff,
    });
    const socialRevision = {
      packageId: uuid(906),
      applicationId: publicationApplicationId,
      revision: 1,
      sha256: "c".repeat(64),
      campaignId: uuid(907),
      campaignRevision: 1,
      deliverableId: uuid(908),
      deliverableRevision: 1,
      constraintPack: {
        key: "x_post",
        revision: 1,
        platform: "mastodon",
        placement: "status",
      },
      accountRef: "spore-mastodon-main",
      locale: "en-US",
      copy: "Spore makes the first grow calm.",
      thread: [],
      media: [],
      destination: null,
      scheduledAt: null,
      checklist: [],
      sourceEvidenceIds: [publicationEvidenceId],
      createdBy: "operator",
      createdAt: "2026-09-09T12:00:00.000Z",
    };
    const socialRequest = SocialPublicationActionRequestSchema.parse({
      connectionId: publicationConnectionId,
      accountIdentity: "mastodon://mastodon.social/accounts/1",
      packageId: socialRevision.packageId,
      revision: socialRevision,
      revisionSha256: socialRevision.sha256,
      scheduledAt: null,
    });
    for (const [capabilityName, request] of [
      [googlePlayListingPublicationCapability, googleRequest],
      [asoConnectPublicationCapability, appleRequest],
      [mastodonPublicationCapability, socialRequest],
    ] as const) {
      expect(reliabilityMapping(capabilityName, "publish")).toMatchObject({
        actionType: "supported",
        evidence: true,
      });
      expect(
        classifyReliabilityAction(capabilityName, "publish", request),
      ).toEqual({
        kind: "matched",
        evidenceIds: [publicationEvidenceId],
      });
      expect(
        classifyReliabilityAction(capabilityName, "publish", {
          ...request,
          looseEvidenceIds: [publicationEvidenceId],
        }),
      ).toEqual({ kind: "invalid" });
    }
  });
  it("maps only registered exact tuples", () => {
    expect(reliabilityMapping(capability, "private_note")).toEqual({
      actionType: "supported",
      evidence: true,
      cost: false,
    });
    expect(reliabilityMapping(capability, "delete_everything").actionType).toBe(
      "unsupported",
    );
    expect(reliabilityMapping("release.submit.google_play", "submit")).toEqual({
      actionType: "supported",
      evidence: true,
      cost: false,
    });
    expect(
      reliabilityMapping("payload_content_publication", "publish").actionType,
    ).toBe("unsupported");
    expect(reliabilityMapping("constructor", "publish").actionType).toBe(
      "unsupported",
    );
  });

  it("never infers an action type from loose request JSON", () => {
    // Looks like a private note but fails the strict contract.
    expect(
      classifyReliabilityAction(capability, actionType, {
        operation: "private_note",
        evidenceIds: [],
      }),
    ).toEqual({ kind: "invalid" });
    expect(
      classifyReliabilityAction("unregistered.capability", "publish", {
        operation: "publish",
      }),
    ).toEqual({ kind: "other" });
  });
});
