import { describe, expect, it } from "vitest";
import {
  ApplicationIdSchema,
  CampaignIdSchema,
  EvidenceIdSchema,
  ReleaseArtifactIdSchema,
  ReleaseTrainIntentSchema,
  type ReleaseTrainCommandAction,
  type ReleaseTrainIntent,
  type ReleaseTrainIssueCode,
  type ReleaseTrainState,
} from "@lantern/contracts";
import {
  RELEASE_TRAIN_DISPATCHED_STATUSES,
  RELEASE_TRAIN_TRANSITIONS,
  assessReleaseTrainObservation,
  evaluateReleaseTrainEligibility,
  evaluateReleaseTrainReconciliation,
  evaluateReleaseTrainResume,
  isReleaseTrainDispatchedStatus,
  isReleaseTrainObservationFresh,
  releaseTrainActionAllowed,
  releaseTrainFinalStageKey,
  resolveReleaseTrainStageIndex,
  resolveReleaseTrainTransition,
  selectReleaseTrainResumeObservation,
} from "../src/release-trains.js";

const now = "2026-09-11T00:00:00.000Z";
const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const campaignId = CampaignIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const artifactId = ReleaseArtifactIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);
const evidenceId = EvidenceIdSchema.parse(
  "44444444-4444-4444-8444-444444444444",
);
const externalActionId = "55555555-5555-4555-8555-555555555555";
const actionCapability = "release.submit.google_play";
const actionRequestSha256 = "d".repeat(64);
const commitSha = "a".repeat(40);
const sha256 = "b".repeat(64);
const decisionSha256 = "c".repeat(64);

function intent(
  overrides: Partial<ReleaseTrainIntent> = {},
): ReleaseTrainIntent {
  return ReleaseTrainIntentSchema.parse({
    applicationId,
    campaignId,
    artifactId,
    artifactRevision: 3,
    artifactSha256: sha256,
    platform: "apple_app_store",
    owner: { kind: "agent", id: "aso-release-manager" },
    gate: { evidenceId, decisionSha256, maxAgeSeconds: 3600 },
    externalAction: {
      actionId: externalActionId,
      capability: actionCapability,
      requestSha256: actionRequestSha256,
    },
    rolloutStages: [
      { stageKey: "internal", track: "internal", rolloutPercentage: 5 },
      { stageKey: "beta", track: "beta", rolloutPercentage: 25 },
      { stageKey: "production", track: "production", rolloutPercentage: 100 },
    ],
    guardrails: [
      {
        metricKey: "crash_free_rate",
        comparison: "at_least",
        threshold: 0.995,
      },
      { metricKey: "support_tickets", comparison: "at_most", threshold: 25 },
    ],
    rollback: {
      requiresApproval: true,
      approvalCapability: "release.rollback.google_play",
      reconciledProviderStates: ["not_applied"],
    },
    observationMaxAgeSeconds: 600,
    ...overrides,
  });
}

const artifact = {
  id: artifactId,
  applicationId,
  campaignId,
  platform: "apple_app_store" as const,
  revision: 3,
  sha256,
  status: "verified" as const,
  ciCommitSha: commitSha,
};

const gate = {
  evidenceId,
  decisionSha256,
  decisionStatus: "passed" as const,
  evaluatedAt: "2026-09-10T23:55:00.000Z",
  expiresAt: null,
  reportCommitSha: commitSha,
};

function eligibilityInput(
  overrides: Partial<
    Parameters<typeof evaluateReleaseTrainEligibility>[0]
  > = {},
): Parameters<typeof evaluateReleaseTrainEligibility>[0] {
  return {
    intent: intent(),
    artifact,
    gate,
    externalAction: {
      id: externalActionId,
      capability: actionCapability,
      requestSha256: actionRequestSha256,
      status: "approved",
    },
    now,
    ...overrides,
  };
}

function codes(issues: readonly { code: ReleaseTrainIssueCode }[]): string[] {
  return issues.map((entry) => entry.code);
}

describe("release train transitions", () => {
  const legal: [
    ReleaseTrainState,
    ReleaseTrainCommandAction,
    ReleaseTrainState,
  ][] = [
    ["draft", "mark_eligible", "eligible"],
    ["draft", "cancel", "cancelled"],
    ["eligible", "start_rollout", "rolling_out"],
    ["eligible", "cancel", "cancelled"],
    ["rolling_out", "pause", "paused"],
    ["rolling_out", "complete", "completed"],
    ["paused", "resume", "rolling_out"],
    ["paused", "start_rollback", "rolling_back"],
    ["rolling_back", "finish_rollback", "rolled_back"],
  ];

  it.each(legal)("allows %s -%s-> %s", (state, action, target) => {
    expect(resolveReleaseTrainTransition(state, action)).toBe(target);
    expect(releaseTrainActionAllowed(state, action)).toBe(true);
  });

  it("rejects every command from a terminal state", () => {
    for (const state of ["completed", "rolled_back", "cancelled"] as const) {
      for (const action of [
        "mark_eligible",
        "start_rollout",
        "pause",
        "resume",
        "complete",
        "start_rollback",
        "finish_rollback",
        "cancel",
      ] as const) {
        expect(resolveReleaseTrainTransition(state, action)).toBeNull();
        expect(releaseTrainActionAllowed(state, action)).toBe(false);
      }
    }
  });

  it("rejects commands that skip a state", () => {
    expect(resolveReleaseTrainTransition("draft", "start_rollout")).toBeNull();
    expect(resolveReleaseTrainTransition("eligible", "complete")).toBeNull();
    expect(resolveReleaseTrainTransition("rolling_out", "resume")).toBeNull();
    expect(
      resolveReleaseTrainTransition("rolling_out", "start_rollback"),
    ).toBeNull();
    expect(resolveReleaseTrainTransition("paused", "complete")).toBeNull();
    expect(resolveReleaseTrainTransition("rolling_back", "cancel")).toBeNull();
    expect(
      resolveReleaseTrainTransition("completed", "finish_rollback"),
    ).toBeNull();
  });

  it("allows mark_eligible from draft and eligible only", () => {
    expect(releaseTrainActionAllowed("draft", "mark_eligible")).toBe(true);
    expect(releaseTrainActionAllowed("eligible", "mark_eligible")).toBe(true);
    for (const state of [
      "rolling_out",
      "paused",
      "completed",
      "rolling_back",
      "rolled_back",
      "cancelled",
    ] as const) {
      expect(releaseTrainActionAllowed(state, "mark_eligible")).toBe(false);
    }
  });

  it("exposes a frozen graph for every state", () => {
    for (const state of Object.keys(RELEASE_TRAIN_TRANSITIONS)) {
      expect(
        Object.isFrozen(RELEASE_TRAIN_TRANSITIONS[state as ReleaseTrainState]),
      ).toBe(true);
    }
  });
});

describe("release train eligibility", () => {
  it("is eligible for a verified artifact, fresh passing gate, and approved action", () => {
    const result = evaluateReleaseTrainEligibility(eligibilityInput());
    expect(result.issues).toEqual([]);
    expect(result.eligible).toBe(true);
  });

  it("treats a missing artifact as ineligible rather than an error", () => {
    const result = evaluateReleaseTrainEligibility(
      eligibilityInput({ artifact: null }),
    );
    expect(result.eligible).toBe(false);
    expect(codes(result.issues)).toEqual(["artifact_missing"]);
  });

  it("rejects an artifact from another application", () => {
    const result = evaluateReleaseTrainEligibility(
      eligibilityInput({
        artifact: {
          ...artifact,
          applicationId: ApplicationIdSchema.parse(
            "99999999-9999-4999-8999-999999999999",
          ),
        },
      }),
    );
    expect(codes(result.issues)).toContain("artifact_missing");
    expect(result.eligible).toBe(false);
  });

  it("rejects an artifact outside the train campaign", () => {
    const result = evaluateReleaseTrainEligibility(
      eligibilityInput({
        artifact: {
          ...artifact,
          campaignId: CampaignIdSchema.parse(
            "88888888-8888-4888-8888-888888888888",
          ),
        },
      }),
    );
    expect(codes(result.issues)).toEqual(["artifact_campaign_mismatch"]);
  });

  it("rejects a platform change since intent capture", () => {
    const result = evaluateReleaseTrainEligibility(
      eligibilityInput({ artifact: { ...artifact, platform: "google_play" } }),
    );
    expect(codes(result.issues)).toEqual(["artifact_platform_mismatch"]);
  });

  it("rejects an unverified artifact", () => {
    const result = evaluateReleaseTrainEligibility(
      eligibilityInput({ artifact: { ...artifact, status: "rejected" } }),
    );
    expect(codes(result.issues)).toEqual(["artifact_not_verified"]);
  });

  it("rejects a changed revision and checksum", () => {
    const revisionChanged = evaluateReleaseTrainEligibility(
      eligibilityInput({ artifact: { ...artifact, revision: 4 } }),
    );
    expect(codes(revisionChanged.issues)).toEqual([
      "artifact_revision_changed",
    ]);

    const checksumChanged = evaluateReleaseTrainEligibility(
      eligibilityInput({ artifact: { ...artifact, sha256: "d".repeat(64) } }),
    );
    expect(codes(checksumChanged.issues)).toEqual([
      "artifact_checksum_changed",
    ]);
  });

  it("treats missing and mismatched gate evidence as ineligible", () => {
    expect(
      codes(
        evaluateReleaseTrainEligibility(eligibilityInput({ gate: null }))
          .issues,
      ),
    ).toEqual(["gate_evidence_missing"]);

    expect(
      codes(
        evaluateReleaseTrainEligibility(
          eligibilityInput({
            gate: {
              ...gate,
              evidenceId: EvidenceIdSchema.parse(
                "77777777-7777-4777-8777-777777777777",
              ),
            },
          }),
        ).issues,
      ),
    ).toEqual(["gate_evidence_missing"]);

    expect(
      codes(
        evaluateReleaseTrainEligibility(
          eligibilityInput({
            gate: { ...gate, decisionSha256: "e".repeat(64) },
          }),
        ).issues,
      ),
    ).toEqual(["gate_evidence_digest_mismatch"]);
  });

  it("rejects a gate that did not pass", () => {
    for (const decisionStatus of ["failed", "inconclusive"] as const) {
      expect(
        codes(
          evaluateReleaseTrainEligibility(
            eligibilityInput({ gate: { ...gate, decisionStatus } }),
          ).issues,
        ),
      ).toEqual(["gate_evidence_not_passed"]);
    }
  });

  it("rejects an expired gate", () => {
    const result = evaluateReleaseTrainEligibility(
      eligibilityInput({
        gate: { ...gate, expiresAt: "2026-09-10T23:59:00.000Z" },
      }),
    );
    expect(codes(result.issues)).toEqual(["gate_evidence_expired"]);
  });

  it("rejects a gate older than the intent allows", () => {
    const result = evaluateReleaseTrainEligibility(
      eligibilityInput({
        gate: { ...gate, evaluatedAt: "2026-09-10T20:00:00.000Z" },
      }),
    );
    expect(codes(result.issues)).toEqual(["gate_evidence_stale"]);
  });

  it("rejects a gate evaluated in the future", () => {
    const result = evaluateReleaseTrainEligibility(
      eligibilityInput({
        gate: { ...gate, evaluatedAt: "2026-09-11T00:05:00.000Z" },
      }),
    );
    expect(codes(result.issues)).toEqual(["gate_evidence_stale"]);
  });

  it("rejects a gate evaluated against another commit", () => {
    const result = evaluateReleaseTrainEligibility(
      eligibilityInput({
        gate: { ...gate, reportCommitSha: "f".repeat(40) },
      }),
    );
    expect(codes(result.issues)).toEqual(["gate_commit_mismatch"]);
  });

  it("rejects a missing or unapproved external action", () => {
    expect(
      codes(
        evaluateReleaseTrainEligibility(
          eligibilityInput({ externalAction: null }),
        ).issues,
      ),
    ).toEqual(["external_action_missing"]);

    for (const status of ["proposed", "rejected", "cancelled", "failed"]) {
      expect(
        codes(
          evaluateReleaseTrainEligibility(
            eligibilityInput({
              externalAction: {
                id: externalActionId,
                capability: actionCapability,
                requestSha256: actionRequestSha256,
                status,
              },
            }),
          ).issues,
        ),
      ).toEqual(["external_action_not_approved"]);
    }
  });

  it("keeps eligibility while an approved action is being executed", () => {
    for (const status of [
      "approved",
      "executing",
      "reconciling",
      "succeeded",
    ]) {
      expect(
        evaluateReleaseTrainEligibility(
          eligibilityInput({
            externalAction: {
              id: externalActionId,
              capability: actionCapability,
              requestSha256: actionRequestSha256,
              status,
            },
          }),
        ).eligible,
      ).toBe(true);
    }
  });

  it("rejects an approval that is not the pinned action for this train", () => {
    const other = "66666666-6666-4666-8666-666666666666";
    expect(
      codes(
        evaluateReleaseTrainEligibility(
          eligibilityInput({
            externalAction: {
              id: other,
              capability: actionCapability,
              requestSha256: actionRequestSha256,
              status: "approved",
            },
          }),
        ).issues,
      ),
    ).toEqual(["external_action_missing"]);

    expect(
      codes(
        evaluateReleaseTrainEligibility(
          eligibilityInput({
            externalAction: {
              id: externalActionId,
              capability: "lifecycle.engagement.dry_run",
              requestSha256: actionRequestSha256,
              status: "approved",
            },
          }),
        ).issues,
      ),
    ).toEqual(["external_action_capability_mismatch"]);

    expect(
      codes(
        evaluateReleaseTrainEligibility(
          eligibilityInput({
            externalAction: {
              id: externalActionId,
              capability: actionCapability,
              requestSha256: "e".repeat(64),
              status: "approved",
            },
          }),
        ).issues,
      ),
    ).toEqual(["external_action_request_changed"]);
  });

  it("accumulates every blocking issue instead of stopping at the first", () => {
    const result = evaluateReleaseTrainEligibility(
      eligibilityInput({
        artifact: {
          ...artifact,
          status: "unverified",
          revision: 9,
          sha256: "0".repeat(64),
        },
        gate: { ...gate, decisionStatus: "failed" },
        externalAction: null,
      }),
    );
    expect(result.eligible).toBe(false);
    expect(codes(result.issues)).toEqual([
      "artifact_not_verified",
      "artifact_revision_changed",
      "artifact_checksum_changed",
      "gate_evidence_not_passed",
      "external_action_missing",
    ]);
  });
});

describe("release train observation assessment", () => {
  const sampleObservedAt = "2026-09-10T23:59:00.000Z";

  /**
   * An evidence-backed sample: a record captured at `observedAt` vouches for
   * it. A sample without a capture time is a claim that can only stop a
   * rollout.
   */
  function sample(
    metricKey: string,
    value: number,
    evidenceObservedAt: string | null = sampleObservedAt,
  ) {
    return { metricKey, value, evidenceObservedAt };
  }

  function assess(
    overrides: Partial<
      Parameters<typeof assessReleaseTrainObservation>[0]
    > = {},
  ): ReturnType<typeof assessReleaseTrainObservation> {
    return assessReleaseTrainObservation({
      intent: intent(),
      currentStageIndex: 0,
      observation: {
        stageKey: "internal",
        providerState: "applied",
        metrics: [
          sample("crash_free_rate", 0.999),
          sample("support_tickets", 3),
        ],
      },
      attested: true,
      observedAt: "2026-09-10T23:59:00.000Z",
      stageEnteredAt: null,
      now,
      ...overrides,
    });
  }

  it("advances the stage for a fresh healthy observation on the current stage", () => {
    const assessment = assess();
    expect(assessment.usable).toBe(true);
    expect(assessment.stale).toBe(false);
    expect(assessment.attested).toBe(true);
    expect(assessment.stageIndex).toBe(0);
    expect(assessment.pauseRequired).toBe(false);
    expect(assessment.pauseReason).toBeNull();
    expect(assessment.advancesStage).toBe(true);
  });

  it("never advances on an unattested claim, however healthy it looks", () => {
    const assessment = assess({ attested: false });
    expect(assessment.usable).toBe(true);
    expect(assessment.attested).toBe(false);
    expect(assessment.pauseRequired).toBe(false);
    expect(assessment.advancesStage).toBe(false);
  });

  it("pauses a rollout whose provider state was never recognized", () => {
    // An unrecognized lifecycle state is not a healthy release: it fails closed
    // exactly like an ambiguous poll, even when every guardrail is healthy.
    const assessment = assess({
      observation: {
        stageKey: "internal",
        providerState: "unknown",
        metrics: [
          sample("crash_free_rate", 0.999),
          sample("support_tickets", 3),
        ],
      },
    });
    expect(assessment.usable).toBe(true);
    expect(assessment.pauseRequired).toBe(true);
    expect(assessment.pauseReason).toBe("provider_state_ambiguous");
    expect(assessment.advancesStage).toBe(false);
  });

  it("never advances on a record captured before the stage began", () => {
    // Fresh, healthy, attested, and on the current stage — but it and the
    // samples it carries describe the previous stage, so neither can confirm
    // this one.
    const assessment = assess({ stageEnteredAt: now });
    expect(assessment.beforeStage).toBe(true);
    expect(assessment.usable).toBe(true);
    expect(assessment.stale).toBe(false);
    expect(assessment.pauseRequired).toBe(true);
    expect(assessment.pauseReason).toBe("guardrail_unconfirmed");
    expect(assessment.unconfirmedMetrics).toEqual([
      "crash_free_rate",
      "support_tickets",
    ]);
    expect(assessment.advancesStage).toBe(false);
  });

  it("advances once a record postdates the stage it reports on", () => {
    const assessment = assess({ stageEnteredAt: "2026-09-10T23:00:00.000Z" });
    expect(assessment.beforeStage).toBe(false);
    expect(assessment.advancesStage).toBe(true);
  });

  it("does not confirm a guardrail from a sample that cites no record", () => {
    const assessment = assess({
      observation: {
        stageKey: "internal",
        providerState: "applied",
        metrics: [
          sample("crash_free_rate", 0.999, null),
          sample("support_tickets", 3, null),
        ],
      },
    });
    expect(assessment.pauseRequired).toBe(true);
    expect(assessment.pauseReason).toBe("guardrail_unconfirmed");
    expect(assessment.unconfirmedMetrics).toEqual([
      "crash_free_rate",
      "support_tickets",
    ]);
    expect(assessment.advancesStage).toBe(false);
  });

  it("does not confirm a guardrail from a stale sample", () => {
    const assessment = assess({
      observation: {
        stageKey: "internal",
        providerState: "applied",
        metrics: [
          sample("crash_free_rate", 0.999, "2026-09-10T22:00:00.000Z"),
          sample("support_tickets", 3, "2026-09-11T00:10:00.000Z"),
        ],
      },
    });
    expect(assessment.stale).toBe(false);
    expect(assessment.pauseReason).toBe("guardrail_unconfirmed");
    expect(assessment.unconfirmedMetrics).toEqual([
      "crash_free_rate",
      "support_tickets",
    ]);
    expect(assessment.advancesStage).toBe(false);
  });

  it("does not confirm a guardrail from a sample captured before the stage began", () => {
    const assessment = assess({
      stageEnteredAt: "2026-09-11T00:05:00.000Z",
      now: "2026-09-11T00:10:00.000Z",
      observedAt: "2026-09-11T00:09:00.000Z",
      observation: {
        stageKey: "internal",
        providerState: "applied",
        metrics: [
          sample("crash_free_rate", 0.999, "2026-09-10T23:59:00.000Z"),
          sample("support_tickets", 3, "2026-09-11T00:05:30.000Z"),
        ],
      },
    });
    expect(assessment.beforeStage).toBe(false);
    expect(assessment.pauseReason).toBe("guardrail_unconfirmed");
    expect(assessment.unconfirmedMetrics).toEqual(["crash_free_rate"]);
    expect(assessment.advancesStage).toBe(false);
  });

  it("still pauses on a guardrail breach reported by an uncited sample", () => {
    const assessment = assess({
      observation: {
        stageKey: "internal",
        providerState: "applied",
        metrics: [
          sample("crash_free_rate", 0.1, null),
          sample("support_tickets", 3, null),
        ],
      },
    });
    expect(assessment.pauseRequired).toBe(true);
    expect(assessment.pauseReason).toBe("guardrail_breach");
    expect(assessment.advancesStage).toBe(false);
  });

  it("only treats a dispatched provider call as attesting evidence", () => {
    expect(RELEASE_TRAIN_DISPATCHED_STATUSES).toEqual([
      "executing",
      "reconciling",
      "succeeded",
    ]);
    expect(isReleaseTrainDispatchedStatus("executing")).toBe(true);
    expect(isReleaseTrainDispatchedStatus("succeeded")).toBe(true);
    expect(isReleaseTrainDispatchedStatus("approved")).toBe(false);
    expect(isReleaseTrainDispatchedStatus("failed")).toBe(false);
  });

  it("still pauses on an unattested claim that reports trouble", () => {
    const assessment = assess({
      attested: false,
      observation: {
        stageKey: "internal",
        providerState: "rejected",
        metrics: [sample("crash_free_rate", 0.1)],
      },
    });
    expect(assessment.attested).toBe(false);
    expect(assessment.pauseRequired).toBe(true);
    expect(assessment.pauseReason).toBe("provider_state_rejected");
    expect(assessment.advancesStage).toBe(false);
  });

  it("marks an observation older than the intent allows as stale and inert", () => {
    const assessment = assess({ observedAt: "2026-09-10T22:00:00.000Z" });
    expect(assessment.stale).toBe(true);
    expect(assessment.usable).toBe(false);
    expect(assessment.advancesStage).toBe(false);
    expect(assessment.pauseRequired).toBe(false);
  });

  it("marks a future-dated observation as stale", () => {
    const assessment = assess({ observedAt: "2026-09-11T00:10:00.000Z" });
    expect(assessment.stale).toBe(true);
    expect(assessment.advancesStage).toBe(false);
    expect(assessment.pauseRequired).toBe(false);
  });

  it("does not pause on a stale observation even when guardrails are breached", () => {
    const assessment = assess({
      observedAt: "2026-09-10T22:00:00.000Z",
      observation: {
        stageKey: "internal",
        providerState: "rejected",
        metrics: [sample("crash_free_rate", 0.1)],
      },
    });
    expect(assessment.stale).toBe(true);
    expect(assessment.pauseRequired).toBe(false);
    expect(assessment.pauseReason).toBeNull();
  });

  it("reports an unknown stage key without advancing", () => {
    const assessment = assess({
      observation: {
        stageKey: "canary",
        providerState: "applied",
        metrics: [
          sample("crash_free_rate", 0.999),
          sample("support_tickets", 3),
        ],
      },
    });
    expect(assessment.stageIndex).toBeNull();
    expect(assessment.advancesStage).toBe(false);
    expect(assessment.pauseRequired).toBe(false);
  });

  it("pauses on a guardrail breach using the worst-case sample", () => {
    const assessment = assess({
      observation: {
        stageKey: "internal",
        providerState: "applied",
        metrics: [
          sample("crash_free_rate", 0.999),
          sample("crash_free_rate", 0.9),
          sample("support_tickets", 3),
        ],
      },
    });
    expect(assessment.pauseRequired).toBe(true);
    expect(assessment.pauseReason).toBe("guardrail_breach");
    expect(assessment.breaches).toEqual([
      {
        metricKey: "crash_free_rate",
        comparison: "at_least",
        threshold: 0.995,
        observedValue: 0.9,
      },
    ]);
    expect(assessment.advancesStage).toBe(false);
  });

  it("breaches an at_most guardrail above its threshold", () => {
    const assessment = assess({
      observation: {
        stageKey: "internal",
        providerState: "applied",
        metrics: [
          sample("crash_free_rate", 0.999),
          sample("support_tickets", 40),
        ],
      },
    });
    expect(assessment.pauseReason).toBe("guardrail_breach");
    expect(assessment.breaches[0]?.metricKey).toBe("support_tickets");
  });

  it("pauses when a guardrail metric was never confirmed", () => {
    const assessment = assess({
      observation: {
        stageKey: "internal",
        providerState: "applied",
        metrics: [sample("crash_free_rate", 0.999)],
      },
    });
    expect(assessment.pauseRequired).toBe(true);
    expect(assessment.pauseReason).toBe("guardrail_unconfirmed");
    expect(assessment.unconfirmedMetrics).toEqual(["support_tickets"]);
    expect(assessment.advancesStage).toBe(false);
  });

  it("still stops a rollout on a breach an uncited claim reported", () => {
    const assessment = assess({
      observation: {
        stageKey: "internal",
        providerState: "applied",
        metrics: [
          sample("crash_free_rate", 0.1, null),
          sample("support_tickets", 3, null),
        ],
      },
    });
    expect(assessment.pauseReason).toBe("guardrail_breach");
    expect(assessment.breaches[0]?.metricKey).toBe("crash_free_rate");
    expect(assessment.advancesStage).toBe(false);
  });

  it("prioritizes ambiguous over rejected, breach, and unconfirmed", () => {
    const assessment = assess({
      observation: {
        stageKey: "internal",
        providerState: "ambiguous",
        metrics: [sample("crash_free_rate", 0.1)],
      },
    });
    expect(assessment.pauseReason).toBe("provider_state_ambiguous");
  });

  it("prioritizes rejected over breach and unconfirmed", () => {
    const assessment = assess({
      observation: {
        stageKey: "internal",
        providerState: "rejected",
        metrics: [sample("crash_free_rate", 0.1)],
      },
    });
    expect(assessment.pauseReason).toBe("provider_state_rejected");
  });

  it("pauses but does not advance on an applying provider state", () => {
    const assessment = assess({
      observation: {
        stageKey: "internal",
        providerState: "applying",
        metrics: [
          sample("crash_free_rate", 0.999),
          sample("support_tickets", 3),
        ],
      },
    });
    expect(assessment.pauseRequired).toBe(false);
    expect(assessment.advancesStage).toBe(false);
  });

  it("does not advance when the observation covers a later stage than current", () => {
    const assessment = assess({
      observation: {
        stageKey: "production",
        providerState: "reconciled",
        metrics: [
          sample("crash_free_rate", 0.999),
          sample("support_tickets", 3),
        ],
      },
    });
    expect(assessment.stageIndex).toBe(2);
    expect(assessment.advancesStage).toBe(false);
  });

  it("does not advance past the final stage", () => {
    const assessment = assess({
      currentStageIndex: 2,
      observation: {
        stageKey: "production",
        providerState: "reconciled",
        metrics: [
          sample("crash_free_rate", 0.999),
          sample("support_tickets", 3),
        ],
      },
    });
    expect(assessment.advancesStage).toBe(false);
  });

  it("resolves stage indexes and the final stage key", () => {
    expect(resolveReleaseTrainStageIndex(intent(), "beta")).toBe(1);
    expect(resolveReleaseTrainStageIndex(intent(), "nope")).toBeNull();
    expect(releaseTrainFinalStageKey(intent())).toBe("production");
  });
});

describe("release train reconciliation", () => {
  const phaseStartedAt = "2026-09-10T23:58:00.000Z";
  const observations = [
    {
      observedAt: "2026-09-10T23:59:30.000Z",
      stageKey: "production",
      providerState: "reconciled" as const,
      attested: true,
      evidenceId: "evidence-lifecycle-1",
      guardrailEvidenceGuards: [],
    },
  ];

  it("reconciles a fresh provider state at the final stage", () => {
    expect(
      evaluateReleaseTrainReconciliation({
        action: "complete",
        requiredStageKey: "production",
        intent: intent(),
        observations,
        notBefore: phaseStartedAt,
        now,
      }),
    ).toEqual({
      reconciled: true,
      issues: [],
      observation: observations[0],
    });
  });

  it("refuses to reconcile from an unattested claim", () => {
    const result = evaluateReleaseTrainReconciliation({
      action: "complete",
      requiredStageKey: "production",
      intent: intent(),
      observations: [{ ...observations[0]!, attested: false }],
      notBefore: phaseStartedAt,
      now,
    });
    expect(result.reconciled).toBe(false);
    expect(codes(result.issues)).toEqual(["reconciliation_unattested"]);
  });

  it("lets a later unattested claim block older recorded evidence", () => {
    const result = evaluateReleaseTrainReconciliation({
      action: "complete",
      requiredStageKey: "production",
      intent: intent(),
      observations: [
        observations[0]!,
        {
          ...observations[0]!,
          observedAt: "2026-09-10T23:59:45.000Z",
          attested: false,
        },
      ],
      notBefore: phaseStartedAt,
      now,
    });
    expect(result.reconciled).toBe(false);
    expect(codes(result.issues)).toEqual(["reconciliation_unattested"]);
  });

  it("refuses to reconcile with no observations", () => {
    const result = evaluateReleaseTrainReconciliation({
      action: "complete",
      requiredStageKey: "production",
      intent: intent(),
      observations: [],
      notBefore: phaseStartedAt,
      now,
    });
    expect(result.reconciled).toBe(false);
    expect(codes(result.issues)).toEqual(["reconciliation_missing"]);
  });

  it("refuses to reconcile from stale observations", () => {
    const result = evaluateReleaseTrainReconciliation({
      action: "complete",
      requiredStageKey: "production",
      intent: intent(),
      observations: [
        { ...observations[0]!, observedAt: "2026-09-10T20:00:00.000Z" },
      ],
      notBefore: phaseStartedAt,
      now,
    });
    expect(result.reconciled).toBe(false);
    expect(codes(result.issues)).toEqual(["reconciliation_stale"]);
  });

  it("refuses proof recorded before the transition being reconciled", () => {
    const result = evaluateReleaseTrainReconciliation({
      action: "finish_rollback",
      requiredStageKey: "production",
      intent: intent(),
      observations: [
        {
          ...observations[0]!,
          observedAt: "2026-09-10T23:57:00.000Z",
          providerState: "not_applied",
        },
      ],
      notBefore: phaseStartedAt,
      now,
    });
    expect(result.reconciled).toBe(false);
    expect(codes(result.issues)).toEqual([
      "reconciliation_precedes_transition",
    ]);
  });

  it("refuses to complete from a pristine but not-yet-reconciled track", () => {
    const result = evaluateReleaseTrainReconciliation({
      action: "complete",
      requiredStageKey: "production",
      intent: intent(),
      observations: [{ ...observations[0]!, providerState: "applied" }],
      notBefore: phaseStartedAt,
      now,
    });
    expect(result.reconciled).toBe(false);
    expect(codes(result.issues)).toEqual(["reconciliation_provider_state"]);
  });

  it("refuses to complete from an observation of an earlier stage", () => {
    const result = evaluateReleaseTrainReconciliation({
      action: "complete",
      requiredStageKey: "production",
      intent: intent(),
      observations: [{ ...observations[0]!, stageKey: "beta" }],
      notBefore: phaseStartedAt,
      now,
    });
    expect(result.reconciled).toBe(false);
    expect(codes(result.issues)).toEqual(["reconciliation_stage_mismatch"]);
  });

  it("accepts the configured reverted state for finish_rollback", () => {
    const reverted = {
      ...observations[0]!,
      providerState: "not_applied" as const,
    };
    expect(
      evaluateReleaseTrainReconciliation({
        action: "finish_rollback",
        requiredStageKey: "production",
        intent: intent(),
        observations: [reverted],
        notBefore: phaseStartedAt,
        now,
      }),
    ).toEqual({ reconciled: true, issues: [], observation: reverted });
  });

  it("refuses to call a still-published release rolled back", () => {
    // `reconciled` is what a live Play release reports, so it is the target of
    // a completion and never proof that the release was reverted.
    const result = evaluateReleaseTrainReconciliation({
      action: "finish_rollback",
      requiredStageKey: "production",
      intent: intent(),
      observations: [{ ...observations[0]!, providerState: "reconciled" }],
      notBefore: phaseStartedAt,
      now,
    });
    expect(result.reconciled).toBe(false);
    expect(codes(result.issues)).toEqual(["reconciliation_provider_state"]);
  });

  it("requires the rollback proof on the stage being reverted", () => {
    const reverted = {
      ...observations[0]!,
      stageKey: "internal",
      providerState: "not_applied" as const,
    };
    expect(
      evaluateReleaseTrainReconciliation({
        action: "finish_rollback",
        requiredStageKey: "internal",
        intent: intent(),
        observations: [reverted],
        notBefore: phaseStartedAt,
        now,
      }),
    ).toEqual({ reconciled: true, issues: [], observation: reverted });

    const wrongStage = evaluateReleaseTrainReconciliation({
      action: "finish_rollback",
      requiredStageKey: "internal",
      intent: intent(),
      observations: [{ ...observations[0]!, providerState: "not_applied" }],
      notBefore: phaseStartedAt,
      now,
    });
    expect(codes(wrongStage.issues)).toEqual(["reconciliation_stage_mismatch"]);

    const unproven = evaluateReleaseTrainReconciliation({
      action: "finish_rollback",
      requiredStageKey: "production",
      intent: intent(),
      observations: [{ ...observations[0]!, providerState: "applying" }],
      notBefore: phaseStartedAt,
      now,
    });
    expect(codes(unproven.issues)).toEqual(["reconciliation_provider_state"]);
  });

  it("lets the newest proof win over an older qualifying observation", () => {
    const result = evaluateReleaseTrainReconciliation({
      action: "finish_rollback",
      requiredStageKey: "production",
      intent: intent(),
      observations: [
        {
          ...observations[0]!,
          observedAt: "2026-09-10T23:52:00.000Z",
          providerState: "not_applied",
        },
        {
          ...observations[0]!,
          observedAt: "2026-09-10T23:59:00.000Z",
          providerState: "applying",
        },
      ],
      notBefore: "2026-09-10T23:50:00.000Z",
      now,
    });
    expect(result.reconciled).toBe(false);
    expect(codes(result.issues)).toEqual(["reconciliation_provider_state"]);
  });

  it("accepts a fresh observation among stale ones", () => {
    const result = evaluateReleaseTrainReconciliation({
      action: "complete",
      requiredStageKey: "production",
      intent: intent(),
      observations: [
        { ...observations[0]!, observedAt: "2026-09-10T20:00:00.000Z" },
        observations[0]!,
      ],
      notBefore: null,
      now,
    });
    expect(result.reconciled).toBe(true);
  });
});

describe("release train resume", () => {
  const healthy = {
    observedAt: "2026-09-10T23:59:30.000Z",
    providerState: "reconciled" as const,
    stale: false,
    attested: true,
    breaches: [],
    unconfirmedMetrics: [],
  };

  it("always allows resume when no guardrail or provider problem caused the pause", () => {
    expect(
      evaluateReleaseTrainResume({
        pauseReason: "operator_request",
        latestObservation: healthy,
      }),
    ).toEqual({ allowed: true, issues: [] });
  });

  it("rejects an unsafe provider state no matter why the train paused", () => {
    for (const pauseReason of [
      "operator_request",
      "guardrail_breach",
      "guardrail_unconfirmed",
      "provider_state_ambiguous",
    ] as const) {
      const rejected = evaluateReleaseTrainResume({
        pauseReason,
        latestObservation: { ...healthy, providerState: "rejected" as const },
      });
      expect(rejected.allowed).toBe(false);
      expect(codes(rejected.issues)).toEqual([
        "resume_provider_state_rejected",
      ]);

      const ambiguous = evaluateReleaseTrainResume({
        pauseReason,
        latestObservation: { ...healthy, providerState: "ambiguous" as const },
      });
      expect(ambiguous.allowed).toBe(false);
      expect(codes(ambiguous.issues)).toEqual([
        "resume_provider_state_ambiguous",
      ]);

      // An unrecognized state is no more resolved than an ambiguous one.
      const unknown = evaluateReleaseTrainResume({
        pauseReason,
        latestObservation: { ...healthy, providerState: "unknown" as const },
      });
      expect(unknown.allowed).toBe(false);
      expect(codes(unknown.issues)).toEqual([
        "resume_provider_state_ambiguous",
      ]);
    }
  });

  it("blocks resume while the provider state is still ambiguous", () => {
    for (const latestObservation of [
      null,
      { ...healthy, providerState: "ambiguous" as const },
      { ...healthy, providerState: "applying" as const },
      { ...healthy, providerState: "unknown" as const },
      { ...healthy, providerState: "not_applied" as const },
      { ...healthy, stale: true },
    ]) {
      const result = evaluateReleaseTrainResume({
        pauseReason: "provider_state_ambiguous",
        latestObservation,
      });
      expect(result.allowed).toBe(false);
      expect(codes(result.issues)).toEqual(["resume_provider_state_ambiguous"]);
    }
  });

  it("allows resume once a fresh observation resolved the ambiguity", () => {
    for (const providerState of ["applied", "reconciled"] as const) {
      expect(
        evaluateReleaseTrainResume({
          pauseReason: "provider_state_ambiguous",
          latestObservation: { ...healthy, providerState },
        }),
      ).toEqual({ allowed: true, issues: [] });
    }
  });

  it("never lets another pause reason clear a breached or unmeasured guardrail", () => {
    // An operator pause, and a provider ambiguity the fresh observation
    // resolved, both reach the end of the evaluation; neither may restart a
    // rollout whose newest evidence reports an unsafe guardrail.
    const breach = {
      metricKey: "crash_free_rate",
      comparison: "at_least" as const,
      threshold: 0.995,
      observedValue: 0.9,
    };
    for (const pauseReason of [
      "operator_request",
      "provider_state_ambiguous",
    ] as const) {
      const breached = evaluateReleaseTrainResume({
        pauseReason,
        latestObservation: { ...healthy, breaches: [breach] },
      });
      expect(breached.allowed).toBe(false);
      expect(codes(breached.issues)).toEqual([
        "resume_guardrail_breach_unresolved",
      ]);

      const unmeasured = evaluateReleaseTrainResume({
        pauseReason,
        latestObservation: {
          ...healthy,
          unconfirmedMetrics: ["crash_free_rate"],
        },
      });
      expect(unmeasured.allowed).toBe(false);
      expect(codes(unmeasured.issues)).toEqual([
        "resume_guardrail_breach_unresolved",
      ]);
    }
  });

  it("refuses to clear a safety pause from an unattested claim", () => {
    for (const pauseReason of [
      "guardrail_breach",
      "guardrail_unconfirmed",
      "provider_state_ambiguous",
    ] as const) {
      const result = evaluateReleaseTrainResume({
        pauseReason,
        latestObservation: { ...healthy, attested: false },
      });
      expect(result.allowed).toBe(false);
      expect(codes(result.issues)).toEqual(["resume_evidence_unattested"]);
    }
  });

  it("clears an operator pause on either a claim or recorded evidence", () => {
    for (const attested of [true, false] as const) {
      expect(
        evaluateReleaseTrainResume({
          pauseReason: "operator_request",
          latestObservation: { ...healthy, attested },
        }),
      ).toEqual({ allowed: true, issues: [] });
    }
  });

  it("never resumes a rejected provider release", () => {
    const result = evaluateReleaseTrainResume({
      pauseReason: "provider_state_rejected",
      latestObservation: healthy,
    });
    expect(result.allowed).toBe(false);
    expect(codes(result.issues)).toEqual(["resume_provider_state_rejected"]);
  });

  it("blocks resume until a fresh observation clears the breached guardrail", () => {
    const breach = {
      metricKey: "crash_free_rate",
      comparison: "at_least" as const,
      threshold: 0.995,
      observedValue: 0.9,
    };
    for (const latestObservation of [
      null,
      { ...healthy, stale: true },
      { ...healthy, breaches: [breach] },
      // A newly unconfirmed metric is not proof the breach cleared.
      { ...healthy, unconfirmedMetrics: ["crash_free_rate"] },
    ]) {
      const result = evaluateReleaseTrainResume({
        pauseReason: "guardrail_breach",
        latestObservation,
      });
      expect(result.allowed).toBe(false);
      expect(codes(result.issues)).toEqual([
        "resume_guardrail_breach_unresolved",
      ]);
    }
    expect(
      evaluateReleaseTrainResume({
        pauseReason: "guardrail_breach",
        latestObservation: healthy,
      }),
    ).toEqual({ allowed: true, issues: [] });
  });

  it("requires the previously unconfirmed metric before resuming", () => {
    expect(
      codes(
        evaluateReleaseTrainResume({
          pauseReason: "guardrail_unconfirmed",
          latestObservation: {
            ...healthy,
            unconfirmedMetrics: ["support_tickets"],
          },
        }).issues,
      ),
    ).toEqual(["resume_guardrail_breach_unresolved"]);

    expect(
      evaluateReleaseTrainResume({
        pauseReason: "guardrail_unconfirmed",
        latestObservation: { ...healthy, unconfirmedMetrics: [] },
      }),
    ).toEqual({ allowed: true, issues: [] });
  });
});

describe("release train resume evidence selection", () => {
  const pausedAt = "2026-09-10T23:58:00.000Z";
  const recorded = (stageKey: string, observedAt: string) => ({
    observedAt,
    stageKey,
    providerState: "reconciled" as const,
  });

  it("selects the newest observation for the paused stage after the pause", () => {
    const selected = selectReleaseTrainResumeObservation(
      [
        recorded("internal", "2026-09-10T23:57:00.000Z"),
        recorded("internal", "2026-09-10T23:59:30.000Z"),
        recorded("beta", "2026-09-10T23:59:45.000Z"),
      ],
      { notBefore: pausedAt, stageKey: "internal" },
    );
    expect(selected?.observedAt).toBe("2026-09-10T23:59:30.000Z");
  });

  it("ignores evidence for another stage and evidence from before the pause", () => {
    expect(
      selectReleaseTrainResumeObservation(
        [
          recorded("beta", "2026-09-10T23:59:45.000Z"),
          recorded("internal", "2026-09-10T23:57:00.000Z"),
        ],
        { notBefore: pausedAt, stageKey: "internal" },
      ),
    ).toBeNull();
  });

  it("accepts any stage and any time when no criteria are given", () => {
    expect(
      selectReleaseTrainResumeObservation(
        [recorded("beta", "2026-09-10T10:00:00.000Z")],
        { notBefore: null, stageKey: null },
      )?.stageKey,
    ).toBe("beta");
  });

  it("keeps the later entry when two observations share a timestamp", () => {
    const first = recorded("internal", "2026-09-10T23:59:30.000Z");
    const second = { ...first, providerState: "applied" as const };
    expect(
      selectReleaseTrainResumeObservation([first, second], {
        notBefore: pausedAt,
        stageKey: "internal",
      }),
    ).toBe(second);
  });
});

describe("release train observation freshness", () => {
  it("accepts an observation inside the configured window", () => {
    expect(
      isReleaseTrainObservationFresh(intent(), "2026-09-10T23:59:00.000Z", now),
    ).toBe(true);
  });

  it("rejects expired, future, and unparseable timestamps", () => {
    expect(
      isReleaseTrainObservationFresh(intent(), "2026-09-10T20:00:00.000Z", now),
    ).toBe(false);
    expect(
      isReleaseTrainObservationFresh(intent(), "2026-09-11T00:05:00.000Z", now),
    ).toBe(false);
    expect(isReleaseTrainObservationFresh(intent(), "not-a-date", now)).toBe(
      false,
    );
  });
});
