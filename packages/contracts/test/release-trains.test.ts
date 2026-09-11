import { describe, expect, it } from "vitest";
import {
  CreateReleaseTrainRequestSchema,
  RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
  ReleaseTrainCommandRequestSchema,
  ReleaseTrainGuardrailSampleEvidenceContentSchema,
  ReleaseTrainIntentSchema,
  ReleaseTrainObservationRequestSchema,
  RequestReleaseTrainRollbackAuthorizationRequestSchema,
  RequestReleaseTrainRollbackAuthorizationResultSchema,
} from "../src/release-trains.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const campaignId = "22222222-2222-4222-8222-222222222222";
const artifactId = "33333333-3333-4333-8333-333333333333";
const trainId = "33333333-3333-4333-8333-333333333334";
const evidenceId = "44444444-4444-4444-8444-444444444444";
const externalActionId = "55555555-5555-4555-8555-555555555555";
const externalAction = {
  actionId: externalActionId,
  capability: "release.submit.google_play",
  requestSha256: "c".repeat(64),
};

const intent = {
  applicationId,
  campaignId,
  artifactId,
  artifactRevision: 2,
  artifactSha256: "a".repeat(64),
  platform: "google_play" as const,
  owner: { kind: "human", id: "operator-1" },
  gate: {
    evidenceId,
    decisionSha256: "b".repeat(64),
    maxAgeSeconds: 3_600,
  },
  externalAction,
  rolloutStages: [
    { stageKey: "internal", track: "internal", rolloutPercentage: 100 },
    { stageKey: "production", track: "production", rolloutPercentage: 100 },
  ],
  guardrails: [
    {
      metricKey: "crash_free_sessions",
      comparison: "at_least",
      threshold: 0.99,
    },
  ],
  rollback: {
    requiresApproval: true,
    reconciledProviderStates: ["not_applied"],
  },
  observationMaxAgeSeconds: 900,
};

const createRequest = {
  requestId: "release-train-create-001",
  campaignId,
  artifactId,
  owner: intent.owner,
  gate: intent.gate,
  externalActionId,
  rolloutStages: intent.rolloutStages,
  guardrails: intent.guardrails,
  rollback: intent.rollback,
  observationMaxAgeSeconds: 900,
};

describe("release train contracts", () => {
  it("accepts a complete immutable intent", () => {
    expect(ReleaseTrainIntentSchema.parse(intent)).toEqual(intent);
    expect(CreateReleaseTrainRequestSchema.parse(createRequest)).toEqual(
      createRequest,
    );
  });

  it("rejects stage keys and metrics that are not unique", () => {
    expect(
      ReleaseTrainIntentSchema.safeParse({
        ...intent,
        rolloutStages: [
          { stageKey: "internal", track: "internal", rolloutPercentage: 10 },
          { stageKey: "internal", track: "production", rolloutPercentage: 100 },
        ],
      }).success,
    ).toBe(false);
    expect(
      ReleaseTrainIntentSchema.safeParse({
        ...intent,
        guardrails: [
          { metricKey: "crashes", comparison: "at_most", threshold: 1 },
          { metricKey: "crashes", comparison: "at_least", threshold: 0 },
        ],
      }).success,
    ).toBe(false);
  });

  it("rejects rollout percentages that decrease across stages", () => {
    expect(
      ReleaseTrainIntentSchema.safeParse({
        ...intent,
        rolloutStages: [
          { stageKey: "internal", track: "internal", rolloutPercentage: 100 },
          {
            stageKey: "production",
            track: "production",
            rolloutPercentage: 10,
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("only accepts states that prove a completed rollback", () => {
    expect(
      ReleaseTrainIntentSchema.safeParse({
        ...intent,
        rollback: {
          requiresApproval: false,
          reconciledProviderStates: ["applied"],
        },
      }).success,
    ).toBe(false);
    // A published release reports `reconciled`, which is the target of a
    // completion; accepting it would let a live release prove its own revert.
    expect(
      ReleaseTrainIntentSchema.safeParse({
        ...intent,
        rollback: {
          requiresApproval: false,
          reconciledProviderStates: ["reconciled"],
        },
      }).success,
    ).toBe(false);
    expect(
      ReleaseTrainIntentSchema.safeParse({
        ...intent,
        rollback: {
          requiresApproval: false,
          reconciledProviderStates: ["not_applied", "not_applied"],
        },
      }).success,
    ).toBe(false);
  });

  it("takes no caller-declared approval capability", () => {
    // The approving action carries the reserved authorization capability, which
    // the external-action runtime registers no adapter for; a caller that could
    // name it could make an authorization dispatchable as a provider mutation.
    expect(
      ReleaseTrainIntentSchema.safeParse({
        ...intent,
        rollback: {
          requiresApproval: true,
          approvalCapability: "release.submit.google_play",
          reconciledProviderStates: ["not_applied"],
        },
      }).success,
    ).toBe(false);
    expect(
      ReleaseTrainIntentSchema.safeParse({
        ...intent,
        rollback: {
          requiresApproval: false,
          reconciledProviderStates: ["not_applied"],
        },
      }).success,
    ).toBe(true);
  });

  it("pins the approving action to a capability and request digest", () => {
    expect(
      ReleaseTrainIntentSchema.safeParse({
        ...intent,
        externalAction: { ...externalAction, requestSha256: "nope" },
      }).success,
    ).toBe(false);
    expect(
      ReleaseTrainIntentSchema.safeParse({
        ...intent,
        externalAction: { ...externalAction, capability: "" },
      }).success,
    ).toBe(false);
    expect(
      ReleaseTrainIntentSchema.safeParse({
        ...intent,
        externalAction: undefined,
        externalActionId,
      }).success,
    ).toBe(false);
  });

  it("requires an action-scoped reason and defaults optional command fields", () => {
    expect(
      ReleaseTrainCommandRequestSchema.safeParse({
        action: "pause",
        requestId: "release-train-command-001",
        expectedRevision: 1,
      }).success,
    ).toBe(false);
    expect(
      ReleaseTrainCommandRequestSchema.safeParse({
        action: "pause",
        requestId: "release-train-command-001",
        expectedRevision: 1,
        reason: "Operator paused the rollout",
      }).success,
    ).toBe(true);
    const rollback = ReleaseTrainCommandRequestSchema.parse({
      action: "start_rollback",
      requestId: "release-train-command-002",
      expectedRevision: 4,
      reason: "Guardrail breach",
    });
    expect(rollback).toMatchObject({
      action: "start_rollback",
      externalActionId: null,
    });
  });

  it("rejects duplicate metric keys in one observation", () => {
    const observation = {
      requestId: "release-train-observation-001",
      expectedRevision: 3,
      observationId: "66666666-6666-4666-8666-666666666666",
      observedAt: "2026-09-11T00:00:00.000Z",
      stageKey: "internal",
      source: {
        kind: "provider",
        reference: "77777777-7777-4777-8777-777777777777",
        externalActionId: "88888888-8888-4888-8888-888888888888",
      },
      providerState: "applied",
      providerReference: null,
      metrics: [
        { metricKey: "crashes", value: 1 },
        { metricKey: "crashes", value: 2 },
      ],
    };
    expect(
      ReleaseTrainObservationRequestSchema.safeParse(observation).success,
    ).toBe(false);
    expect(
      ReleaseTrainObservationRequestSchema.safeParse({
        ...observation,
        metrics: [{ metricKey: "crashes", value: 1 }],
      }).success,
    ).toBe(true);
  });

  it("defaults an uncited metric sample to a claim", () => {
    const parsed = ReleaseTrainObservationRequestSchema.parse({
      requestId: "release-train-observation-001",
      expectedRevision: 3,
      observationId: "66666666-6666-4666-8666-666666666666",
      observedAt: "2026-09-11T00:00:00.000Z",
      stageKey: "internal",
      source: {
        kind: "operator",
        reference: "operator-check-1",
        externalActionId: null,
      },
      providerState: "applied",
      providerReference: null,
      metrics: [{ metricKey: "crashes", value: 1 }],
    });
    expect(parsed.metrics).toEqual([
      { metricKey: "crashes", value: 1, evidenceId: null },
    ]);
  });

  it("only lets a provider observation cite guardrail samples", () => {
    const observation = {
      requestId: "release-train-observation-001",
      expectedRevision: 3,
      observationId: "66666666-6666-4666-8666-666666666666",
      observedAt: "2026-09-11T00:00:00.000Z",
      stageKey: "internal",
      source: {
        kind: "provider",
        reference: "77777777-7777-4777-8777-777777777777",
        externalActionId: "88888888-8888-4888-8888-888888888888",
      },
      providerState: "applied",
      providerReference: null,
      metrics: [
        {
          metricKey: "crashes",
          value: 1,
          evidenceId: "99999999-9999-4999-8999-999999999999",
        },
      ],
    };
    expect(
      ReleaseTrainObservationRequestSchema.safeParse(observation).success,
    ).toBe(true);
    expect(
      ReleaseTrainObservationRequestSchema.safeParse({
        ...observation,
        source: {
          kind: "operator",
          reference: "operator-check-1",
          externalActionId: null,
        },
      }).success,
    ).toBe(false);
  });

  it("validates the guardrail sample evidence a citation must resolve to", () => {
    const content = {
      schemaVersion: "1.0.0",
      applicationId,
      trainId,
      artifactId,
      track: "internal",
      versionCode: 250,
      metricKey: "crashes",
      value: 0.999,
      observedAt: "2026-09-11T00:00:00.000Z",
      captureMethod: "play-vitals",
      untrusted: true,
    };
    expect(
      ReleaseTrainGuardrailSampleEvidenceContentSchema.parse(content),
    ).toEqual(content);
    expect(
      ReleaseTrainGuardrailSampleEvidenceContentSchema.safeParse({
        ...content,
        metricKey: "",
      }).success,
    ).toBe(false);
    expect(
      ReleaseTrainGuardrailSampleEvidenceContentSchema.safeParse({
        ...content,
        untrusted: false,
      }).success,
    ).toBe(false);
    expect(
      ReleaseTrainGuardrailSampleEvidenceContentSchema.safeParse({
        ...content,
        extra: "nope",
      }).success,
    ).toBe(false);
  });

  it("bounds the rollback-authorization request and result", () => {
    expect(
      RequestReleaseTrainRollbackAuthorizationRequestSchema.parse({
        requestId: "rollback-authorization-001",
      }),
    ).toEqual({ requestId: "rollback-authorization-001" });
    // The minted action is named only by its request ID; a caller cannot
    // propose its own binding.
    expect(
      RequestReleaseTrainRollbackAuthorizationRequestSchema.safeParse({
        requestId: "rollback-authorization-001",
        stageKey: "production",
      }).success,
    ).toBe(false);

    const result = {
      actionId: externalAction.actionId,
      approvalId: "88888888-8888-4888-8888-888888888888",
      capability: RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
      requestSha256: "c".repeat(64),
      authorization: {
        trainId,
        campaignId,
        artifactId,
        artifactSha256: "d".repeat(64),
        stageKey: "internal",
        trainRevision: 4,
      },
      replayed: false,
    };
    expect(
      RequestReleaseTrainRollbackAuthorizationResultSchema.parse(result),
    ).toEqual(result);
    expect(
      RequestReleaseTrainRollbackAuthorizationResultSchema.safeParse({
        ...result,
        capability: "",
      }).success,
    ).toBe(false);
  });
});
