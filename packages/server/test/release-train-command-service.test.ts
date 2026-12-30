import type { ExternalActionCommandStore } from "../src/operator-command-types.js";
import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  ApplicationIdSchema,
  CampaignIdSchema,
  EvidenceIdSchema,
  IdempotencyKeySchema,
  ObservationIdSchema,
  ReleaseArtifactIdSchema,
  ReleaseTrainIdSchema,
  ApplicationConfigurationSchema,
  CampaignSchema,
  GooglePlayOpenTestingActionRequestSchema,
  GooglePlayReleaseSubmissionActionRequestSchema,
  OperatorApplicationSchema,
  RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
  ReleaseArtifactSchema,
  ReleaseCampaignReadinessSchema,
  ReleaseTrainRollbackAuthorizationSchema,
  googlePlayOpenTestingPromotionCapability,
  googlePlayReleaseSubmissionCapability,
  type CreateReleaseTrainRequest,
  type DeliveryGatePolicy,
  type DeliveryGateReport,
  type GooglePlayOpenTestingActionRequest,
  type GooglePlayReleaseSubmissionActionRequest,
  type ReleaseTrain,
  type ReleaseTrainCommandAction,
  type ReleaseTrainCommandResult,
  type ReleaseTrainDetail,
  type ReleaseTrainObservationResult,
  type ReleaseTrainRollbackAuthorization,
} from "@lantern/contracts";
import {
  EvidenceIdempotencyConflictError,
  ExternalActionConflictError,
  ReleaseTrainConflictError,
  ReleaseTrainNotFoundError,
  ReleaseTrainPolicyError,
  canonicalSha256,
  type ApplicationStore,
  type ReleaseTrainArtifactBinding,
  type ReleaseTrainCommandStoreInput,
  type ReleaseTrainObservationStoreInput,
  type ReleaseTrainStore,
  type ReleaseArtifactStore,
  type PostgresEvidenceStore,
} from "@lantern/db";
import {
  RELEASE_TRAIN_GUARDRAIL_SAMPLE_SOURCE,
  RELEASE_TRAIN_PROVIDER_OBSERVATION_SOURCE,
  buildDeliveryGateEvidenceContent,
  evaluateDeliveryGate,
} from "@lantern/core";
import type { Evidence, ExternalAction } from "@lantern/company-model";
import { ApprovalCommandService } from "../src/approval-command-service.js";
import { ReleaseTrainCommandService } from "../src/release-train-command-service.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const otherApplicationId = ApplicationIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const trainId = ReleaseTrainIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);
const campaignId = CampaignIdSchema.parse(
  "44444444-4444-4444-8444-444444444444",
);
const artifactId = ReleaseArtifactIdSchema.parse(
  "55555555-5555-4555-8555-555555555555",
);
const gateEvidenceId = EvidenceIdSchema.parse(
  "77777777-7777-4777-8777-777777777777",
);
const approvedActionId = "88888888-8888-4888-8888-888888888888";
const proposedActionId = "99999999-9999-4999-8999-999999999999";
const artifactSha256 = "a".repeat(64);
const actionRequestSha256 = "c".repeat(64);
const rollbackApprovalCapability =
  RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY;
const rollbackApprovalRequestSha256 = "b".repeat(64);
const rollbackApprovedActionId = "1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a";
const rollbackProposedActionId = "2b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b";

function application(
  id: string,
  controls: { externalActionsEnabled: boolean; publishingEnabled: boolean } = {
    externalActionsEnabled: true,
    publishingEnabled: true,
  },
) {
  return OperatorApplicationSchema.parse({
    id,
    slug: `app-${id.slice(0, 8)}`,
    name: "Fixture App",
    status: "active",
    defaultMonthlyBudgetMicros: "1000000",
    timezone: "UTC",
    createdAt: "2026-09-04T00:00:00.000Z",
    updatedAt: "2026-09-04T00:00:00.000Z",
    controls: { modelActionsEnabled: true, ...controls },
    configuration: ApplicationConfigurationSchema.parse({
      productSummary: "A fixture application.",
    }),
  });
}

function applicationStore(controls?: {
  externalActionsEnabled: boolean;
  publishingEnabled: boolean;
}): ApplicationStore {
  return {
    list: async () => [application(applicationId, controls)],
    companyId: async (id: string) => (id === applicationId ? companyId : null),
  } as unknown as ApplicationStore;
}

function train(overrides: Partial<ReleaseTrain> = {}): ReleaseTrain {
  return {
    id: trainId,
    applicationId,
    state: "draft",
    revision: 3,
    stageIndex: 0,
    intent: {
      applicationId,
      campaignId,
      artifactId,
      artifactRevision: 2,
      artifactSha256,
      platform: "google_play",
      owner: { kind: "agent", id: "aso-release-manager" },
      gate: {
        evidenceId: gateEvidenceId,
        decisionSha256: gateDecisionSha256,
        maxAgeSeconds: 31_536_000,
      },
      externalAction: {
        actionId: approvedActionId,
        capability: googlePlayReleaseSubmissionCapability,
        requestSha256: actionRequestSha256,
      },
      rolloutStages: [
        { stageKey: "beta-5", track: "beta", rolloutPercentage: 5 },
        { stageKey: "beta-25", track: "beta", rolloutPercentage: 25 },
        { stageKey: "beta-100", track: "beta", rolloutPercentage: 100 },
      ],
      guardrails: [
        {
          metricKey: "crash_free_rate",
          comparison: "at_least",
          threshold: 0.995,
        },
      ],
      rollback: {
        requiresApproval: true,
        reconciledProviderStates: ["not_applied"],
      },
      observationMaxAgeSeconds: 600,
    },
    pauseReason: null,
    rollbackReason: null,
    lastObservationAt: null,
    createdBy: "operator-1",
    createdAt: "2026-09-10T00:00:00.000Z",
    updatedAt: "2026-09-10T00:00:00.000Z",
    ...overrides,
  };
}

function detail(
  overrides: Partial<ReleaseTrain> = {},
  observedAt = new Date().toISOString(),
  transitions: ReleaseTrainDetail["transitions"] = [],
): ReleaseTrainDetail {
  const base = train(overrides);
  return {
    train: base,
    transitions,
    observations: [
      {
        observationId: ObservationIdSchema.parse(
          "aaaaaaaa-1111-4111-8111-111111111111",
        ),
        observedAt,
        stageKey: "beta-100",
        source: {
          kind: "provider",
          reference: "poll-1",
          externalActionId: approvedActionId,
        },
        providerState: "reconciled",
        providerReference: "track-1",
        metrics: [
          {
            metricKey: "crash_free_rate",
            value: 0.999,
            evidenceId: guardrailSampleEvidenceId,
          },
        ],
        assessment: {
          usable: true,
          stale: false,
          beforeStage: false,
          attested: true,
          stageKey: "beta-100",
          stageIndex: 2,
          providerState: "reconciled",
          breaches: [],
          unconfirmedMetrics: [],
          pauseRequired: false,
          pauseReason: null,
          advancesStage: false,
        },
        actorId: "operator-1",
        createdAt: observedAt,
      },
    ],
  };
}

function evidence(
  id: string,
  source: string,
  content: unknown,
  observedAt = "2026-09-10T23:59:00.000Z",
): Evidence {
  return {
    id,
    applicationId,
    companyId,
    source,
    observedAt,
    content,
    contentSha256: "c".repeat(64),
    confidence: 1,
    sensitivity: "internal",
    traceId: "trace-1",
    createdBy: { kind: "service", id: "ci" },
    // The records these fixtures model are written by pinned adapters.
    provenance: [
      {
        kind: "tool",
        source: "google-play-mcp",
        observedAt,
        contentSha256: "d".repeat(64),
        revision: "google-play-mcp@1",
      },
    ],
    expiresAt: null,
    supersedesEvidenceId: null,
  } as unknown as Evidence;
}

function gateReport(
  status: "passed" | "failed" = "passed",
): DeliveryGateReport {
  return {
    requestId: "bbbbbbbb-1111-4111-8111-111111111111",
    repository: { url: "https://github.com/example/repo", path: null },
    commitSha: "abcdef1234567890abcdef1234567890abcdef12",
    ref: "refs/heads/main",
    ci: {
      provider: "github",
      runId: "1",
      runUrl: "https://github.com/example/repo/actions/runs/1",
      workflow: "ci",
      attempt: 1,
      startedAt: "2026-09-10T23:40:00.000Z",
      completedAt: "2026-09-10T23:50:00.000Z",
    },
    producer: { kind: "bot", id: "ci" },
    reviewer: null,
    sources: [
      {
        kind: "tests",
        status,
        passed: status === "passed" ? 1 : 0,
        failed: status === "passed" ? 0 : 1,
        skipped: 0,
        errored: 0,
        durationMs: 1,
        suiteCount: 1,
      },
    ],
    sourceArtifacts: [],
    completedAt: "2026-09-10T23:50:00.000Z",
  } as unknown as DeliveryGateReport;
}

function gatePolicy(): DeliveryGatePolicy {
  return {
    policyKey: "default",
    revision: 1,
    maxReportAgeSeconds: 31_536_000,
    requiredSourceKinds: ["tests"],
    requireIndependentReview: false,
    minTestCount: 1,
    minLineCoverageBps: 0,
    minBranchCoverageBps: 0,
    maxNewFindingsBySeverity: {
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      unknown: 0,
    },
    alwaysBlockSeverities: [],
    nonPassingSourceHandling: {
      skipped: "inconclusive",
      cancelled: "inconclusive",
      error: "inconclusive",
      unsupported: "inconclusive",
    },
    baselineEvidenceId: null,
    baselineContentSha256: null,
    allowedTools: [],
  } as unknown as DeliveryGatePolicy;
}

const gateDecision = evaluateDeliveryGate(
  gateReport(),
  gatePolicy(),
  null,
  "2026-09-10T23:55:00.000Z",
);
const gateDecisionSha256 = canonicalSha256(gateDecision);

function gateEvidence(): Evidence {
  return evidence(
    gateEvidenceId,
    "engineering:delivery_gate",
    buildDeliveryGateEvidenceContent({
      applicationId: applicationId as never,
      requestId: "cccccccc-1111-4111-8111-111111111111",
      report: gateReport(),
      policy: gatePolicy(),
      baseline: null,
      decision: gateDecision,
    }),
  );
}

const submissionConnectionId = "12121212-1212-4212-8212-121212121212";
const submissionPackageName = "com.example.fixture";

const submissionCampaign = CampaignSchema.parse({
  id: campaignId,
  applicationId,
  name: "Release 2.5",
  status: "active",
  version: 1,
  brief: {
    objective: "Ship a measured release",
    audience: "Active users",
    message: "A more reliable app",
    offer: null,
    constraints: [],
  },
  opportunityIds: ["13131313-1313-4313-8313-131313131313"],
  hypothesisIds: ["14141414-1414-4414-8414-141414141414"],
  experimentIds: [],
  startsAt: null,
  endsAt: null,
  deliverables: [
    {
      id: "15151515-1515-4515-8515-151515151515",
      applicationId,
      campaignId,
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
      assetId: "16161616-1616-4616-8616-161616161616",
      assetRevisionId: "17171717-1717-4717-8717-171717171717",
      runId: null,
      externalActionId: null,
      version: 1,
      readiness: {
        state: "approved",
        issues: [],
        assetStatus: "approved",
        currentContentSha256: "d".repeat(64),
        linkedContentSha256: "d".repeat(64),
        approvalStatus: "approved",
        externalActionStatus: null,
      },
      createdAt: "2026-09-10T00:00:00.000Z",
      updatedAt: "2026-09-10T00:00:00.000Z",
    },
  ],
  templateSource: null,
  createdBy: "operator-1",
  createdAt: "2026-09-10T00:00:00.000Z",
  updatedAt: "2026-09-10T00:00:00.000Z",
});

/** Artifact exactly matching what the artifact store reports for this train. */
const submissionArtifact = ReleaseArtifactSchema.parse({
  id: artifactId,
  applicationId,
  campaignId,
  platform: "google_play",
  kind: "aab",
  version: "2.5.0",
  build: "250",
  downloadUrl: "https://ci.example/app.aab",
  sha256: artifactSha256,
  byteSize: 1024,
  ci: {
    provider: "github-actions",
    repository: "example/app",
    workflow: "release",
    runId: "1",
    runUrl: "https://github.com/example/app/actions/runs/1",
    commitSha: "abcdef1234567890abcdef1234567890abcdef12",
    ref: "refs/tags/v2.5.0",
  },
  status: "verified",
  revision: 2,
  verification: null,
  createdBy: "ci",
  createdAt: "2026-09-10T00:00:00.000Z",
  updatedAt: "2026-09-10T00:01:00.000Z",
});

const submissionReadiness = ReleaseCampaignReadinessSchema.parse({
  applicationId,
  campaignId,
  artifactId,
  artifactRevision: 2,
  artifactSha256,
  platform: "google_play",
  target: {
    externalAppId: submissionPackageName,
    packageIdentifier: submissionPackageName,
  },
  submission: { ready: true, issues: [] },
  promotion: { ready: true, issues: [] },
  channels: [],
});

/** The approved external action request a train may legitimately pin. */
function submissionRequest(
  overrides: Record<string, unknown> = {},
): GooglePlayReleaseSubmissionActionRequest {
  return GooglePlayReleaseSubmissionActionRequestSchema.parse({
    connectionId: submissionConnectionId,
    packageName: submissionPackageName,
    campaign: submissionCampaign,
    campaignSha256: canonicalSha256(submissionCampaign),
    artifact: submissionArtifact,
    artifactSha256: canonicalSha256(submissionArtifact),
    readiness: submissionReadiness,
    readinessSha256: canonicalSha256(submissionReadiness),
    track: "beta",
    releaseName: "2.5.0 (250)",
    releaseStatus: "draft",
    ...overrides,
  });
}

/** Version code the pinned submission recorded with the provider. */
const submissionVersionCode = Number(submissionArtifact.build);

/** Provider release identity the submission adapter records on success. */
const submissionProviderReference = `${submissionPackageName}:beta:${String(submissionVersionCode)}`;

const promotionActionId = "41414141-4141-4141-8141-414141414141";

/**
 * The open-testing promotion a lifecycle poll cites. It promotes the submission
 * the train pins, which is what attributes the recorded release state to that
 * train's approved action.
 */
function promotionRequest(
  overrides: Record<string, unknown> = {},
): GooglePlayOpenTestingActionRequest {
  return GooglePlayOpenTestingActionRequestSchema.parse({
    connectionId: submissionConnectionId,
    packageName: submissionPackageName,
    campaign: submissionCampaign,
    campaignSha256: canonicalSha256(submissionCampaign),
    artifact: submissionArtifact,
    artifactSha256: canonicalSha256(submissionArtifact),
    readiness: submissionReadiness,
    readinessSha256: canonicalSha256(submissionReadiness),
    sourceSubmission: {
      actionId: approvedActionId,
      requestSha256: actionRequestSha256,
      providerReference: submissionProviderReference,
      track: "beta",
      versionCode: submissionVersionCode,
    },
    track: "beta",
    releaseName: "2.5.0 (250)",
    releaseStatus: "completed",
    releaseNotes: [{ language: "en-US", text: "Staged rollout." }],
    changesInReviewBehavior: "ERROR_IF_IN_REVIEW",
    ...overrides,
  });
}

let promotionRequestOverrides: Record<string, unknown> | null = null;

/** Names another promotion as the source of the cited record in this test. */
function rememberPromotionRequest(
  overrides: Record<string, unknown> | null,
): void {
  promotionRequestOverrides = overrides;
}

/** The promotion the cited record names in this test. */
function currentPromotionRequest(): GooglePlayOpenTestingActionRequest {
  return promotionRequest(promotionRequestOverrides ?? {});
}

/**
 * The request an approving rollback action carries. The train under test sits
 * on the final rollout stage, so that is the stage a valid approval names.
 */
function rollbackAuthorization(
  overrides: Record<string, unknown> = {},
): ReleaseTrainRollbackAuthorization {
  return ReleaseTrainRollbackAuthorizationSchema.parse({
    trainId,
    campaignId,
    artifactId,
    artifactSha256,
    stageKey: "beta-100",
    // The revision the paused train the approval is minted from carries.
    trainRevision: 3,
    ...overrides,
  });
}

function createRequest(
  overrides: Record<string, unknown> = {},
): CreateReleaseTrainRequest {
  return {
    requestId: "train-create-000001",
    campaignId,
    artifactId,
    owner: { kind: "agent", id: "aso-release-manager" },
    gate: {
      evidenceId: gateEvidenceId,
      decisionSha256: gateDecisionSha256,
      maxAgeSeconds: 31_536_000,
    },
    externalActionId: approvedActionId,
    rolloutStages: [
      { stageKey: "beta-5", track: "beta", rolloutPercentage: 5 },
      { stageKey: "beta-25", track: "beta", rolloutPercentage: 25 },
      { stageKey: "beta-100", track: "beta", rolloutPercentage: 100 },
    ],
    guardrails: [
      {
        metricKey: "crash_free_rate",
        comparison: "at_least",
        threshold: 0.995,
      },
    ],
    rollback: {
      requiresApproval: true,
      reconciledProviderStates: ["not_applied"],
    },
    observationMaxAgeSeconds: 600,
    ...overrides,
  } as CreateReleaseTrainRequest;
}

type Recorded = {
  apply: ReleaseTrainCommandStoreInput[];
  observe: ReleaseTrainObservationStoreInput[];
  creates: (ReleaseTrainArtifactBinding | null)[];
  audits: { eventType: string; metadata?: Record<string, unknown> }[];
  records: Evidence[];
};

type ReplayableCommand = {
  requestId: string;
  trainId: string;
  action: ReleaseTrainCommandAction;
  result: ReleaseTrainCommandResult;
};

type ReplayableObservation = {
  requestId: string;
  trainId: string;
  result: ReleaseTrainObservationResult;
};

function fakeStore(
  initial: ReleaseTrainDetail,
  replayable: readonly ReplayableCommand[] = [],
  replayableObservations: readonly ReplayableObservation[] = [],
  replayableCreate: ReleaseTrainCommandResult | null = null,
): {
  store: ReleaseTrainStore;
  recorded: Recorded;
  current: () => ReleaseTrainDetail;
  /** Moves the stored train, so a retry sees the state that changed. */
  set: (next: ReleaseTrainDetail) => void;
  evidence: Map<string, Evidence>;
} {
  const recorded: Recorded = {
    apply: [],
    observe: [],
    creates: [],
    audits: [],
    records: [],
  };
  const recordedEvidence = new Map<string, Evidence>();
  let state = initial;
  const store: ReleaseTrainStore = {
    list: async () => [state.train],
    get: async (_applicationId, id) =>
      id === state.train.id ? state.train : null,
    detail: async (_applicationId, id) =>
      id === state.train.id ? state : null,
    create: async (_applicationId, _request, _actorId, artifactBinding) => {
      recorded.creates.push(artifactBinding);
      return (
        replayableCreate ?? {
          train: state.train,
          eligibility: null,
          replayed: false,
        }
      );
    },
    replayCreate: async () => replayableCreate,
    replayCommand: async (_applicationId, id, requestId, _sha, action) => {
      const mutation = replayable.find(
        (candidate) => candidate.requestId === requestId,
      );
      if (!mutation) return null;
      if (mutation.trainId !== id || mutation.action !== action) {
        throw new ReleaseTrainConflictError(
          "Release train request ID was already used for a different command",
        );
      }
      return { ...mutation.result, replayed: true };
    },
    applyCommand: async (input) => {
      recorded.apply.push(input);
      const next: ReleaseTrain = {
        ...state.train,
        state: input.toState,
        revision: state.train.revision + 1,
        stageIndex: input.stageIndex,
        pauseReason: input.recordTransition
          ? input.pauseReason
          : state.train.pauseReason,
        rollbackReason:
          input.operation === "start_rollback"
            ? input.reason
            : state.train.rollbackReason,
      };
      state = { ...state, train: next };
      return { train: next, eligibility: input.eligibility, replayed: false };
    },
    assertPauseCurrent: async (_transaction, _applicationId, id, revision) => {
      if (
        id !== state.train.id ||
        state.train.state !== "paused" ||
        state.train.revision !== revision
      ) {
        throw new ReleaseTrainConflictError(
          "Release train pause changed before the write it authorized",
        );
      }
    },
    replayObservation: async (_applicationId, id, requestId) => {
      const mutation = replayableObservations.find(
        (candidate) => candidate.requestId === requestId,
      );
      if (!mutation) return null;
      if (mutation.trainId !== id) {
        throw new ReleaseTrainConflictError(
          "Release train request ID was already used for a different observation",
        );
      }
      return { ...mutation.result, replayed: true };
    },
    recordObservation: async (input) => {
      recorded.observe.push(input);
      const next: ReleaseTrain = {
        ...state.train,
        state: input.toState,
        revision: state.train.revision + 1,
        stageIndex: input.stageIndex,
        pauseReason: input.transition
          ? input.pauseReason
          : state.train.pauseReason,
        lastObservationAt: input.observation.observedAt,
      };
      state = { ...state, train: next };
      return {
        train: next,
        assessment: input.observation.assessment,
        issues: [...input.issues],
        replayed: false,
      };
    },
    recordGuardrailSample: async (input) => {
      if (input.trainId !== state.train.id) {
        throw new ReleaseTrainNotFoundError("Release train was not found");
      }
      if (
        !state.train.intent.guardrails.some(
          (guardrail) => guardrail.metricKey === input.metricKey,
        ) ||
        !state.train.intent.rolloutStages.some(
          (stage) => stage.track === input.track,
        )
      ) {
        throw new ReleaseTrainPolicyError(
          "guardrail_evidence_mismatch",
          "Guardrail sample reports a metric or track this train does not use",
        );
      }
      const existing = recordedEvidence.get(input.evidence.id);
      if (existing) {
        if (existing.contentSha256 !== input.evidence.contentSha256) {
          throw new EvidenceIdempotencyConflictError(
            `Evidence ${input.evidence.id} already exists with different content`,
          );
        }
        return { evidence: existing, recorded: false };
      }
      recordedEvidence.set(input.evidence.id, input.evidence);
      recorded.records.push(input.evidence);
      return { evidence: input.evidence, recorded: true };
    },
  };
  return {
    store,
    recorded,
    current: () => state,
    set: (next) => {
      state = next;
    },
    evidence: recordedEvidence,
  };
}

function commands(
  options: {
    detail?: ReleaseTrainDetail;
    controls?: { externalActionsEnabled: boolean; publishingEnabled: boolean };
    actions?: {
      id: string;
      status: string;
      capability?: string;
      requestSha256?: string;
      request?: unknown;
      idempotencyKey?: string;
      providerReference?: string | null;
    }[];
    replay?: readonly ReplayableCommand[];
    replayObservations?: readonly ReplayableObservation[];
    replayCreate?: ReleaseTrainCommandResult | null;
    /**
     * Runs after the caller read the train and before the proposal's own write,
     * which is where another command can move the train under it.
     */
    raceBeforeProposal?: () => void;
    /**
     * The action a racing request committed for the same key. The lookup does
     * not see it — it was not committed yet — and the proposal then finds it,
     * which is how the store reports a lost insert race.
     */
    racedProposal?: {
      id: string;
      approvalId: string;
      request: unknown;
      requestSha256: string;
      idempotencyKey: string;
    };
    artifact?: Partial<typeof submissionArtifact> | null;
    gate?: Evidence | null;
  } = {},
) {
  const fake = fakeStore(
    options.detail ?? detail(),
    options.replay ?? [],
    options.replayObservations ?? [],
    options.replayCreate ?? null,
  );
  const actions = (
    options.actions ?? [
      {
        id: approvedActionId,
        status: "succeeded",
        request: submissionRequest(),
        providerReference: submissionProviderReference,
      },
      { id: proposedActionId, status: "proposed" },
      {
        id: promotionActionId,
        status: "succeeded",
        capability: googlePlayOpenTestingPromotionCapability,
        request: currentPromotionRequest(),
        requestSha256: canonicalSha256(currentPromotionRequest()),
        providerReference: `${submissionPackageName}:beta:${String(submissionVersionCode)}:in_review`,
      },
    ]
  ).map((action) => ({
    capability: googlePlayReleaseSubmissionCapability,
    requestSha256: actionRequestSha256,
    providerReference: null,
    ...action,
  }));
  // Roughly the real store: a proposal lands once per capability + idempotency
  // key, and an approval flips the action in place. The list hands both back.
  const proposed: ExternalAction[] = [];
  const storedActions = (): readonly ExternalAction[] =>
    [...actions, ...proposed] as unknown as readonly ExternalAction[];
  const audits: Recorded["audits"] = fake.recorded.audits;
  const audit = vi.fn(
    async (event: {
      eventType: string;
      metadata?: Record<string, unknown>;
    }) => {
      audits.push({
        eventType: event.eventType,
        ...(event.metadata ? { metadata: event.metadata } : {}),
      });
    },
  );
  const recordedEvidence = fake.evidence;
  const applications = applicationStore(options.controls);
  const externalActions = {
    list: async () => storedActions(),
    get: async () => null,
    propose: async (
      action: ExternalAction,
      _notBefore?: string | null,
      guard?: (transaction: unknown) => Promise<void>,
    ) => {
      options.raceBeforeProposal?.();
      if (guard) await guard({});
      const raced = options.racedProposal;
      if (
        raced?.idempotencyKey === action.idempotencyKey &&
        raced.requestSha256 === action.requestSha256
      ) {
        return {
          applicationId,
          companyId,
          capability: action.capability,
          status: "pending_approval",
          providerReference: null,
          ...raced,
        } as unknown as ExternalAction;
      }
      const existing = storedActions().find(
        (candidate) =>
          candidate.capability === action.capability &&
          candidate.idempotencyKey === action.idempotencyKey,
      );
      if (existing) {
        // The real store refuses a key that committed a different request.
        if (existing.requestSha256 !== action.requestSha256) {
          throw new ExternalActionConflictError(
            "External-action idempotency key was reused for a different request",
          );
        }
        return existing;
      }
      proposed.push(action);
      return action;
    },
    resolve: async (
      _applicationId: string,
      id: string,
      status: "approved" | "rejected",
    ) => {
      const action = proposed.find((candidate) => candidate.id === id);
      if (!action) throw new Error("External action was not found");
      action.status = status;
      return action;
    },
  } as unknown as ExternalActionCommandStore;
  const releaseArtifacts = {
    get: async () =>
      options.artifact === null
        ? null
        : {
            ...submissionArtifact,
            id: artifactId,
            applicationId,
            campaignId,
            platform: "google_play",
            revision: 2,
            sha256: artifactSha256,
            status: "verified",

            ...(options.artifact ?? {}),
          },
  } satisfies Pick<ReleaseArtifactStore, "get">;
  const deliveryGateEvidence = {
    record: vi.fn(async (evidence: Evidence) => evidence),
    get: async () =>
      options.gate === null ? null : (options.gate ?? gateEvidence()),
  } satisfies Pick<PostgresEvidenceStore, "get" | "record">;
  const releaseTrainEvidence = {
    get: async (requestedApplicationId: string, id: string) => {
      if (requestedApplicationId !== applicationId) return null;
      if (id === providerEvidenceId) return providerEvidence();
      if (id === guardrailSampleEvidenceId) return guardrailSampleEvidence();
      return recordedEvidence.get(id) ?? null;
    },
    record: async (record: Evidence) => {
      const existing = recordedEvidence.get(record.id);
      if (existing) {
        if (existing.contentSha256 !== record.contentSha256) {
          throw new Error("Evidence content conflicts with the stored record");
        }
        return existing;
      }
      recordedEvidence.set(record.id, record);
      fake.recorded.records.push(record);
      return record;
    },
    getNewestReleaseObservation: async (
      requestedApplicationId: string,
      source: string,
      release: { artifactId: string; track: string; versionCode: number },
    ) => {
      if (requestedApplicationId !== applicationId) return null;
      if (source !== "google-play-mcp:release-lifecycle") return null;
      const records = [providerEvidence()];
      if (supersedingProviderObservation !== null) {
        const content = {
          ...(providerEvidence().content as Record<string, unknown>),
          ...supersedingProviderObservation,
        };
        records.push(
          evidence(
            supersedingProviderEvidenceId,
            "google-play-mcp:release-lifecycle",
            content,
            supersedingProviderObservation.observedAt,
          ),
        );
      }
      const matching = records.filter((record) => {
        const content = record.content as {
          artifactId: string;
          track: string;
          versionCode: number;
        };
        return (
          content.artifactId === release.artifactId &&
          content.track === release.track &&
          content.versionCode === release.versionCode
        );
      });
      const observedAt = (record: Evidence) => Date.parse(record.observedAt);
      matching.sort((left, right) => observedAt(right) - observedAt(left));
      return matching[0] ?? null;
    },
  } as unknown as Pick<
    PostgresEvidenceStore,
    "get" | "getNewestReleaseObservation" | "record"
  >;
  const trains = new ReleaseTrainCommandService(
    applications,
    externalActions,
    audit as never,
    fake.store,
    releaseArtifacts,
    releaseTrainEvidence,
    deliveryGateEvidence,
  );
  const approvals = new ApprovalCommandService(
    applications,
    {} as never,
    externalActions,
    audit as never,
  );
  const service = Object.assign(trains, {
    resolveExternalAction: approvals.resolveExternalAction.bind(approvals),
  });

  return {
    service,
    recorded: fake.recorded,
    audit,
    state: fake.current,
    setDetail: fake.set,
    proposed,
  };
}

function command(overrides: Record<string, unknown>) {
  return {
    requestId: "command-request-000001",
    expectedRevision: 3,
    ...overrides,
  } as never;
}

const providerEvidenceId = "31313131-3131-4131-8131-313131313131";
const supersedingProviderEvidenceId = "61616161-6161-4161-8161-616161616161";
const guardrailSampleEvidenceId = EvidenceIdSchema.parse(
  "51515151-5151-4151-8151-515151515151",
);

/** Observed-at the provider release record carries, overridable per test. */
const providerObservedAt = new Date().toISOString();
let providerEvidenceOverride: Record<string, unknown> | null = null;
let guardrailSampleOverride: Record<string, unknown> | null = null;
let supersedingProviderObservation:
  (Record<string, unknown> & { observedAt: string }) | null = null;

/** Replaces the cited provider record for the next observation in this test. */
function rememberProviderEvidence(
  overrides: Record<string, unknown> | null,
): void {
  providerEvidenceOverride = overrides;
}

/** Replaces the cited guardrail sample for the next observation in this test. */
function rememberGuardrailSample(
  overrides: Record<string, unknown> | null,
): void {
  guardrailSampleOverride = overrides;
}

/**
 * Records a later observation of the same release — for example a rejection
 * polled after the published record the request cites.
 */
function rememberNewerProviderObservation(
  overrides: (Record<string, unknown> & { observedAt: string }) | null,
): void {
  supersedingProviderObservation = overrides;
}

/**
 * The immutable guardrail sample record a metric-collection adapter writes. A
 * guardrail number is only confirmed by citing one of these.
 */
function guardrailSampleEvidence(): Evidence {
  return evidence(
    guardrailSampleEvidenceId,
    RELEASE_TRAIN_GUARDRAIL_SAMPLE_SOURCE,
    {
      schemaVersion: "1.0.0",
      applicationId,
      trainId,
      artifactId,
      track: "beta",
      versionCode: submissionVersionCode,
      metricKey: "crash_free_rate",
      value: 0.999,
      observedAt: providerObservedAt,
      captureMethod: "play-vitals",
      untrusted: true,
      ...(guardrailSampleOverride ?? {}),
    },
  );
}

/**
 * The immutable provider record the Google Play adapter writes when it observes
 * a release track. A provider observation must cite one of these.
 */
function providerEvidence(): Evidence {
  return evidence(providerEvidenceId, "google-play-mcp:release-lifecycle", {
    schemaVersion: "1.0.0",
    epistemicStatus: "source_claim",
    captureMethod: "google_play_mcp",
    untrusted: true,
    promotionActionId,
    promotionRequestSha256: canonicalSha256(currentPromotionRequest()),
    artifactId,
    supersedesEvidenceId: null,
    currentAtCapture: true,
    provider: "google-play-mcp",
    observedAt: providerObservedAt,
    packageName: submissionPackageName,
    track: "beta",
    versionCode: submissionVersionCode,
    releaseName: "2.5.0 (250)",
    providerLifecycleState: "RELEASE_LIFECYCLE_STATE_PUBLISHED",
    lifecycleState: "published",
    dataState: "observed",
    testerVisible: true,
    terminal: true,
    matchingReleaseCount: 1,
    trackReleaseCount: 1,
    providerResultSha256: "e".repeat(64),
    ...(providerEvidenceOverride ?? {}),
  });
}

function observation(overrides: Record<string, unknown> = {}) {
  return {
    requestId: "observation-request-01",
    expectedRevision: 3,
    observationId: "dddddddd-1111-4111-8111-111111111111",
    observedAt: providerObservedAt,
    stageKey: "beta-5",
    source: {
      kind: "provider",
      reference: providerEvidenceId,
      externalActionId: approvedActionId,
    },
    providerState: "reconciled",
    providerReference: null,
    metrics: [
      {
        metricKey: "crash_free_rate",
        value: 0.999,
        evidenceId: guardrailSampleEvidenceId,
      },
    ],
    ...overrides,
  } as never;
}

/** An operator claim: preserved as stated, but never attested. */
function claim(overrides: Record<string, unknown> = {}) {
  return observation({
    source: {
      kind: "operator",
      reference: "operator-check-1",
      externalActionId: null,
    },
    providerState: "applied",
    metrics: [{ metricKey: "crash_free_rate", value: 0.999 }],
    ...overrides,
  });
}

describe("release train command service", () => {
  it("downgrades mark_eligible to draft when a no-op evaluation fails", async () => {
    const { service, recorded } = commands({
      artifact: { sha256: "f".repeat(64) },
    });

    const result = await service.commandReleaseTrain(
      applicationId,
      trainId,
      command({ action: "mark_eligible" }),
      "operator-1",
    );

    expect(result.train.state).toBe("draft");
    expect(recorded.apply[0]).toMatchObject({
      operation: "mark_eligible",
      toState: "draft",
      recordTransition: false,
    });
    expect(
      recorded.apply[0]?.eligibility?.issues.map((issue) => issue.code),
    ).toEqual(["artifact_checksum_changed"]);
  });

  it("keeps mark_eligible a no-op when the train is already eligible", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "eligible" }),
    });

    const result = await service.commandReleaseTrain(
      applicationId,
      trainId,
      command({ action: "mark_eligible" }),
      "operator-1",
    );

    expect(result.train.state).toBe("eligible");
    expect(recorded.apply[0]).toMatchObject({
      toState: "eligible",
      recordTransition: false,
    });
  });

  it("blocks rollout when the application kill switch is engaged", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "eligible" }),
      controls: { externalActionsEnabled: false, publishingEnabled: true },
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "start_rollout" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "kill_switch_engaged" });
    expect(recorded.apply).toEqual([]);
  });

  it("blocks rollout when eligibility was lost after approval", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "eligible" }),
      gate: null,
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "start_rollout" }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainPolicyError);
    expect(recorded.apply).toEqual([]);
  });

  it("replays a committed command before rejecting it as illegal now", async () => {
    const stored: ReleaseTrainCommandResult = {
      train: detail({ state: "rolling_out" }).train,
      eligibility: null,
      replayed: false,
    };
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
      replay: [
        {
          requestId: "command-request-000001",
          trainId,
          action: "start_rollout",
          result: stored,
        },
      ],
    });

    const result = await service.commandReleaseTrain(
      applicationId,
      trainId,
      command({ action: "start_rollout" }),
      "operator-1",
    );

    expect(result.replayed).toBe(true);
    expect(result.train.state).toBe("rolling_out");
    expect(recorded.apply).toEqual([]);
  });

  it("replays a committed command whose retry names the revision it was issued from", async () => {
    // The command being retried is what moved the train, so the retry names a
    // revision the ledger's own result has already left behind.
    const stored: ReleaseTrainCommandResult = {
      train: detail({ state: "rolling_out", revision: 4 }).train,
      eligibility: null,
      replayed: false,
    };
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out", revision: 4 }),
      replay: [
        {
          requestId: "command-request-000001",
          trainId,
          action: "start_rollout",
          result: stored,
        },
      ],
    });

    const result = await service.commandReleaseTrain(
      applicationId,
      trainId,
      command({ action: "start_rollout" }),
      "operator-1",
    );

    expect(result.replayed).toBe(true);
    expect(result.train.revision).toBe(4);
    expect(recorded.apply).toEqual([]);
  });

  it("reports the recorded rollback approval when replaying the command", async () => {
    const approval = {
      actionId: rollbackApprovedActionId,
      capability: rollbackApprovalCapability,
      requestSha256: rollbackApprovalRequestSha256,
      authorization: rollbackAuthorization(),
    };
    const stored: ReleaseTrainCommandResult = {
      train: train({ state: "rolling_back", rollbackReason: "Breach" }),
      eligibility: null,
      replayed: false,
    };
    const { service, recorded, audit } = commands({
      detail: detail(
        { state: "rolling_back", rollbackReason: "Breach", stageIndex: 2 },
        "2026-09-10T09:00:00.000Z",
        [
          {
            sequence: 3,
            fromState: "paused",
            toState: "rolling_back",
            action: "start_rollback",
            reason: "Breach",
            pauseReason: null,
            stageIndex: 2,
            actorId: "operator-1",
            requestId: "command-request-000001",
            occurredAt: "2026-09-10T10:00:00.000Z",
            rollbackApproval: approval,
          },
        ],
      ),
      replay: [
        {
          requestId: "command-request-000001",
          trainId,
          action: "start_rollback",
          result: stored,
        },
      ],
    });

    const result = await service.commandReleaseTrain(
      applicationId,
      trainId,
      command({ action: "start_rollback", reason: "Breach" }),
      "operator-1",
    );

    expect(result.replayed).toBe(true);
    expect(recorded.apply).toEqual([]);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "release.train.start_rollback",
        metadata: expect.objectContaining({ rollbackApproval: approval }),
      }),
    );
  });

  it("rejects a replayed request ID used for a different command", async () => {
    const { service } = commands({
      detail: detail({ state: "rolling_out" }),
      replay: [
        {
          requestId: "command-request-000001",
          trainId,
          action: "start_rollout",
          result: {
            train: detail({ state: "rolling_out" }).train,
            eligibility: null,
            replayed: false,
          },
        },
      ],
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "pause", reason: "Hold" }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainConflictError);
  });

  it("rolls out only with a verified artifact, fresh gate, and approved action", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "eligible" }),
    });

    const result = await service.commandReleaseTrain(
      applicationId,
      trainId,
      command({ action: "start_rollout" }),
      "operator-1",
    );

    expect(result.train.state).toBe("rolling_out");
    expect(recorded.apply[0]).toMatchObject({
      operation: "start_rollout",
      toState: "rolling_out",
      recordTransition: true,
    });
    expect(recorded.apply[0]?.eligibility?.eligible).toBe(true);
  });

  it("rejects a command that is illegal for the current state", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "draft" }),
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "complete" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "transition_illegal" });
    expect(recorded.apply).toEqual([]);
  });

  it("records an operator pause with its reason", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });

    const result = await service.commandReleaseTrain(
      applicationId,
      trainId,
      command({ action: "pause", reason: "Investigating support spike" }),
      "operator-1",
    );

    expect(result.train.state).toBe("paused");
    expect(recorded.apply[0]).toMatchObject({
      operation: "pause",
      toState: "paused",
      pauseReason: "operator_request",
      reason: "Investigating support spike",
    });
  });

  it("refuses to resume a rejected provider release", async () => {
    const { service, recorded } = commands({
      detail: detail({
        state: "paused",
        pauseReason: "provider_state_rejected",
      }),
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "resume", reason: "Try again" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "resume_provider_state_rejected" });
    expect(recorded.apply).toEqual([]);
  });

  it("resumes once a fresh observation cleared the guardrail breach", async () => {
    const paused = detail({
      state: "paused",
      pauseReason: "guardrail_breach",
      stageIndex: 2,
    });
    const { service, recorded } = commands({ detail: paused });

    const result = await service.commandReleaseTrain(
      applicationId,
      trainId,
      command({ action: "resume", reason: "Error budget restored" }),
      "operator-1",
    );

    expect(result.train.state).toBe("rolling_out");
    expect(recorded.apply[0]).toMatchObject({
      toState: "rolling_out",
      pauseReason: null,
    });
    // Resuming rests on the cited record, so it carries the same citation.
    expect(recorded.apply[0]?.providerEvidenceGuard).toEqual({
      source: RELEASE_TRAIN_PROVIDER_OBSERVATION_SOURCE,
      evidenceId: "poll-1",
    });
    // It also rests on the samples that cleared the guardrail, so those are
    // re-read too.
    expect(recorded.apply[0]?.guardrailEvidenceGuards).toEqual([
      {
        metricKey: "crash_free_rate",
        evidenceId: guardrailSampleEvidenceId,
      },
    ]);
  });

  it("completes only against a fresh reconciled final-stage observation", async () => {
    const reconciled = commands({
      detail: detail({ state: "rolling_out", stageIndex: 2 }),
    });
    const completed = await reconciled.service.commandReleaseTrain(
      applicationId,
      trainId,
      command({ action: "complete" }),
      "operator-1",
    );
    expect(completed.train.state).toBe("completed");
    expect(reconciled.recorded.apply[0]).toMatchObject({
      toState: "completed",
      stageIndex: 2,
    });
    // The completion names the record it rests on so the store can re-read it.
    expect(reconciled.recorded.apply[0]?.providerEvidenceGuard).toEqual({
      source: RELEASE_TRAIN_PROVIDER_OBSERVATION_SOURCE,
      evidenceId: "poll-1",
    });
    // It ends the rollout, so the guardrail samples its observation cited are
    // re-read too: a sample captured since can supersede them.
    expect(reconciled.recorded.apply[0]?.guardrailEvidenceGuards).toEqual([
      {
        metricKey: "crash_free_rate",
        evidenceId: guardrailSampleEvidenceId,
      },
    ]);

    const stale = commands({
      detail: detail(
        { state: "rolling_out", stageIndex: 2 },
        "2026-09-10T20:00:00.000Z",
      ),
    });
    await expect(
      stale.service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "complete" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "reconciliation_stale" });
  });

  it("refuses to complete on an unattested claim about the final stage", async () => {
    const base = detail({ state: "rolling_out", stageIndex: 2 });
    const { service, recorded } = commands({
      detail: {
        ...base,
        observations: [
          {
            ...base.observations[0]!,
            assessment: {
              ...base.observations[0]!.assessment,
              attested: false,
            },
          },
        ],
      },
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "complete" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "reconciliation_unattested" });
    expect(recorded.apply).toEqual([]);
  });

  it("requires an approved external action before starting a rollback", async () => {
    const paused = detail({
      state: "paused",
      pauseReason: "guardrail_breach",
      stageIndex: 2,
    });
    const rollbackActions = [
      {
        id: rollbackApprovedActionId,
        status: "approved",
        capability: rollbackApprovalCapability,
        requestSha256: rollbackApprovalRequestSha256,
        request: rollbackAuthorization(),
      },
      {
        id: rollbackProposedActionId,
        status: "proposed",
        capability: rollbackApprovalCapability,
        requestSha256: "e".repeat(64),
        request: rollbackAuthorization(),
      },
    ];

    const missing = commands({ detail: paused });
    await expect(
      missing.service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "start_rollback", reason: "Breach" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "rollback_approval_missing" });

    const unapproved = commands({ detail: paused, actions: rollbackActions });
    await expect(
      unapproved.service.commandReleaseTrain(
        applicationId,
        trainId,
        command({
          action: "start_rollback",
          reason: "Breach",
          externalActionId: rollbackProposedActionId,
        }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "rollback_approval_not_approved" });

    // An approved action for something else never authorizes a rollback.
    const unrelated = commands({ detail: paused });
    await expect(
      unrelated.service.commandReleaseTrain(
        applicationId,
        trainId,
        command({
          action: "start_rollback",
          reason: "Breach",
          externalActionId: approvedActionId,
        }),
        "operator-1",
      ),
    ).rejects.toMatchObject({
      code: "rollback_approval_capability_mismatch",
    });

    // The action that submitted this release cannot authorize reverting it.
    const pinned = commands({
      detail: paused,
      actions: [
        {
          id: approvedActionId,
          status: "approved",
          capability: rollbackApprovalCapability,
          requestSha256: rollbackApprovalRequestSha256,
          request: rollbackAuthorization(),
        },
      ],
    });
    await expect(
      pinned.service.commandReleaseTrain(
        applicationId,
        trainId,
        command({
          action: "start_rollback",
          reason: "Breach",
          externalActionId: approvedActionId,
        }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "rollback_approval_binding_mismatch" });

    // A release submission of any kind is not a rollback authorization.
    const submission = commands({
      detail: paused,
      actions: [
        {
          id: rollbackApprovedActionId,
          status: "approved",
          capability: rollbackApprovalCapability,
          requestSha256: rollbackApprovalRequestSha256,
          request: submissionRequest(),
        },
      ],
    });
    await expect(
      submission.service.commandReleaseTrain(
        applicationId,
        trainId,
        command({
          action: "start_rollback",
          reason: "Breach",
          externalActionId: rollbackApprovedActionId,
        }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "rollback_approval_binding_mismatch" });

    // A capability match is not enough: the approval must name this train's
    // campaign, artifact revision, and the stage being reverted.
    for (const drifted of [
      { trainId: "12121212-1212-4212-8212-121212121212" },
      { campaignId: "13131313-1313-4313-8313-131313131313" },
      {
        artifactId: ReleaseArtifactIdSchema.parse(
          "14141414-1414-4414-8414-141414141414",
        ),
      },
      { artifactSha256: "f".repeat(64) },
      { stageKey: "internal" },
    ]) {
      const driftedApproval = commands({
        detail: paused,
        actions: [
          {
            id: rollbackApprovedActionId,
            status: "approved",
            capability: rollbackApprovalCapability,
            requestSha256: rollbackApprovalRequestSha256,
            request: rollbackAuthorization(drifted),
          },
        ],
      });
      await expect(
        driftedApproval.service.commandReleaseTrain(
          applicationId,
          trainId,
          command({
            action: "start_rollback",
            reason: "Breach",
            externalActionId: rollbackApprovedActionId,
          }),
          "operator-1",
        ),
      ).rejects.toMatchObject({ code: "rollback_approval_binding_mismatch" });
    }

    // An approved action with no parseable authorization is not an approval.
    const opaque = commands({
      detail: paused,
      actions: [
        {
          id: rollbackApprovedActionId,
          status: "approved",
          capability: rollbackApprovalCapability,
          requestSha256: rollbackApprovalRequestSha256,
        },
      ],
    });
    await expect(
      opaque.service.commandReleaseTrain(
        applicationId,
        trainId,
        command({
          action: "start_rollback",
          reason: "Breach",
          externalActionId: rollbackApprovedActionId,
        }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "rollback_approval_binding_mismatch" });

    const approved = commands({ detail: paused, actions: rollbackActions });
    const result = await approved.service.commandReleaseTrain(
      applicationId,
      trainId,
      command({
        action: "start_rollback",
        reason: "Breach",
        externalActionId: rollbackApprovedActionId,
      }),
      "operator-1",
    );
    expect(result.train.state).toBe("rolling_back");
    expect(approved.recorded.apply[0]).toMatchObject({
      operation: "start_rollback",
      reason: "Breach",
      rollbackApproval: {
        actionId: rollbackApprovedActionId,
        capability: rollbackApprovalCapability,
        requestSha256: rollbackApprovalRequestSha256,
        authorization: rollbackAuthorization(),
      },
    });
    expect(approved.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "release.train.start_rollback",
        metadata: expect.objectContaining({
          rollbackApproval: {
            actionId: rollbackApprovedActionId,
            capability: rollbackApprovalCapability,
            requestSha256: rollbackApprovalRequestSha256,
            authorization: rollbackAuthorization(),
          },
        }),
      }),
    );
  });

  it("refuses to resume when the newest observation reports a rejected release", async () => {
    const base = detail({
      state: "paused",
      pauseReason: "operator_request",
      stageIndex: 2,
    });
    const rejected = {
      ...base.observations[0]!,
      providerState: "rejected" as const,
    };
    const { service, recorded } = commands({
      detail: { ...base, observations: [rejected] },
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "resume", reason: "Operator decision" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "resume_provider_state_rejected" });
    expect(recorded.apply).toEqual([]);
  });

  it("blocks resume when the application kill switch is engaged", async () => {
    const { service, recorded } = commands({
      detail: detail({
        state: "paused",
        pauseReason: "operator_request",
        stageIndex: 2,
      }),
      controls: { externalActionsEnabled: false, publishingEnabled: false },
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "resume", reason: "Resume the rollout" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "kill_switch_engaged" });
    expect(recorded.apply).toEqual([]);
  });

  it("refuses to resume on healthy evidence for another rollout stage", async () => {
    // The train paused on the first stage; the observation covers the last.
    const { service, recorded } = commands({
      detail: detail({ state: "paused", pauseReason: "guardrail_breach" }),
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "resume", reason: "Error budget restored" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "resume_guardrail_breach_unresolved" });
    expect(recorded.apply).toEqual([]);
  });

  it("refuses to resume on evidence recorded before the pause", async () => {
    const observedAt = new Date(Date.now() - 120_000).toISOString();
    const pausedAt = new Date(Date.now() - 30_000).toISOString();
    const { service, recorded } = commands({
      detail: detail(
        { state: "paused", pauseReason: "guardrail_breach", stageIndex: 2 },
        observedAt,
        [
          {
            sequence: 2,
            fromState: "rolling_out",
            toState: "paused",
            action: "pause",
            reason: "Crash rate",
            pauseReason: "guardrail_breach",
            stageIndex: 2,
            actorId: "operator-1",
            requestId: "command-request-000009",
            occurredAt: pausedAt,
            rollbackApproval: null,
          },
        ],
      ),
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "resume", reason: "Error budget restored" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "resume_guardrail_breach_unresolved" });
    expect(recorded.apply).toEqual([]);
  });

  it("refuses to resume a safety pause on an unattested claim", async () => {
    const base = detail({
      state: "paused",
      pauseReason: "guardrail_breach",
      stageIndex: 2,
    });
    const { service, recorded } = commands({
      detail: {
        ...base,
        // Healthy metrics, but stated by an operator rather than read from the
        // provider, so they cannot clear the guardrail pause.
        observations: [
          {
            ...base.observations[0]!,
            assessment: {
              ...base.observations[0]!.assessment,
              attested: false,
            },
          },
        ],
      },
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "resume", reason: "Error budget restored" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "resume_evidence_unattested" });
    expect(recorded.apply).toEqual([]);
  });

  it("refuses to resume an ambiguous release until the state is resolved", async () => {
    const base = detail({
      state: "paused",
      pauseReason: "provider_state_ambiguous",
      stageIndex: 2,
    });
    const applying = {
      ...base.observations[0]!,
      providerState: "applying" as const,
    };
    const { service, recorded } = commands({
      detail: { ...base, observations: [applying] },
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "resume", reason: "Provider recovered" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "resume_provider_state_ambiguous" });
    expect(recorded.apply).toEqual([]);

    const applied = {
      ...base.observations[0]!,
      providerState: "applied" as const,
    };
    const resolved = commands({
      detail: { ...base, observations: [applied] },
    });
    await expect(
      resolved.service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "resume", reason: "Provider recovered" }),
        "operator-1",
      ),
    ).resolves.toMatchObject({ train: { state: "rolling_out" } });
  });

  it("refuses to complete before the rollout reached its final stage", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "complete" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "completion_stage_incomplete" });
    expect(recorded.apply).toEqual([]);
  });

  it("refuses to resume a breach on an observation that omits the metric", async () => {
    const base = detail({
      state: "paused",
      pauseReason: "guardrail_breach",
      stageIndex: 2,
    });
    const omitted = {
      ...base.observations[0]!,
      assessment: {
        ...base.observations[0]!.assessment,
        unconfirmedMetrics: ["crash_free_rate"],
      },
    };
    const { service, recorded } = commands({
      detail: { ...base, observations: [omitted] },
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "resume", reason: "Error budget restored" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "resume_guardrail_breach_unresolved" });
    expect(recorded.apply).toEqual([]);
  });

  it("requires completion proof recorded after the train entered rollout", async () => {
    const observedAt = new Date(Date.now() - 60_000).toISOString();
    const enteredAt = new Date(Date.now() - 30_000).toISOString();
    const { service } = commands({
      detail: detail({ state: "rolling_out", stageIndex: 2 }, observedAt, [
        {
          sequence: 1,
          fromState: "eligible",
          toState: "rolling_out",
          action: "start_rollout",
          reason: null,
          pauseReason: null,
          stageIndex: 2,
          actorId: "operator-1",
          requestId: "command-request-000001",
          occurredAt: enteredAt,
          rollbackApproval: null,
        },
      ]),
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "complete" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "reconciliation_precedes_transition" });
  });

  it("refuses to finish a rollback on a superseded revert observation", async () => {
    const base = detail({
      state: "rolling_back",
      rollbackReason: "Breach",
      stageIndex: 2,
    });
    const enteredAt = new Date(Date.now() - 120_000).toISOString();
    const observations = [
      {
        ...base.observations[0]!,
        observedAt: new Date(Date.now() - 90_000).toISOString(),
        providerState: "not_applied" as const,
      },
      {
        ...base.observations[0]!,
        observedAt: new Date(Date.now() - 10_000).toISOString(),
        providerState: "applying" as const,
      },
    ];
    const { service, recorded } = commands({
      detail: {
        ...base,
        observations,
        transitions: [
          {
            sequence: 1,
            fromState: "paused",
            toState: "rolling_back",
            action: "start_rollback",
            reason: "Breach",
            pauseReason: null,
            stageIndex: 2,
            actorId: "operator-1",
            requestId: "command-request-000002",
            occurredAt: enteredAt,
            rollbackApproval: null,
          },
        ],
      },
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "finish_rollback" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "reconciliation_provider_state" });
    expect(recorded.apply).toEqual([]);
  });

  it("refuses to call a still-published release rolled back", async () => {
    const base = detail({
      state: "rolling_back",
      rollbackReason: "Breach",
      stageIndex: 2,
    });
    const { service, recorded } = commands({
      detail: {
        ...base,
        // `reconciled` is what a live Play release reports, so it is the target
        // of a completion and never proof that the release was reverted.
        observations: [
          { ...base.observations[0]!, providerState: "reconciled" as const },
        ],
        transitions: [
          {
            sequence: 1,
            fromState: "paused",
            toState: "rolling_back",
            action: "start_rollback",
            reason: "Breach",
            pauseReason: null,
            stageIndex: 2,
            actorId: "operator-1",
            requestId: "command-request-000002",
            occurredAt: new Date(Date.now() - 60_000).toISOString(),
            rollbackApproval: null,
          },
        ],
      },
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ action: "finish_rollback" }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "reconciliation_provider_state" });
    expect(recorded.apply).toEqual([]);
  });

  it("finishes a rollback only after the provider confirms the revert", async () => {
    const base = detail({
      state: "rolling_back",
      rollbackReason: "Breach",
      stageIndex: 2,
    });
    const { service, recorded } = commands({
      detail: {
        ...base,
        observations: [
          { ...base.observations[0]!, providerState: "not_applied" as const },
        ],
        transitions: [
          {
            sequence: 1,
            fromState: "paused",
            toState: "rolling_back",
            action: "start_rollback",
            reason: "Breach",
            pauseReason: null,
            stageIndex: 2,
            actorId: "operator-1",
            requestId: "command-request-000002",
            occurredAt: new Date(Date.now() - 60_000).toISOString(),
            rollbackApproval: null,
          },
        ],
      },
    });

    const result = await service.commandReleaseTrain(
      applicationId,
      trainId,
      command({ action: "finish_rollback" }),
      "operator-1",
    );

    expect(result.train.state).toBe("rolled_back");
    expect(recorded.apply[0]).toMatchObject({ operation: "finish_rollback" });
    expect(recorded.apply[0]?.providerEvidenceGuard).toEqual({
      source: RELEASE_TRAIN_PROVIDER_OBSERVATION_SOURCE,
      evidenceId: "poll-1",
    });
  });

  it("cancels a train and audits the decision", async () => {
    const { service, recorded, audit } = commands({
      detail: detail({ state: "draft" }),
    });

    const result = await service.commandReleaseTrain(
      applicationId,
      trainId,
      command({ action: "cancel", reason: "Superseded by a hotfix" }),
      "operator-1",
    );

    expect(result.train.state).toBe("cancelled");
    expect(recorded.apply[0]).toMatchObject({
      operation: "cancel",
      toState: "cancelled",
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "release.train.cancel",
        applicationId,
        metadata: expect.objectContaining({
          trainId,
          requestId: "command-request-000001",
          rollbackApproval: null,
        }),
      }),
    );
  });

  it("reports a missing train as not found", async () => {
    const { service } = commands();

    await expect(
      service.commandReleaseTrain(
        applicationId,
        "eeeeeeee-1111-4111-8111-111111111111",
        command({ action: "mark_eligible" }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainNotFoundError);
  });

  it("pauses a rolling-out train on an ambiguous provider claim", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });

    const result = await service.recordReleaseTrainObservation(
      applicationId,
      trainId,
      claim({ providerState: "ambiguous" }),
      "operator-1",
    );

    expect(result.train.state).toBe("paused");
    expect(result.assessment.attested).toBe(false);
    expect(recorded.observe[0]).toMatchObject({
      toState: "paused",
      pauseReason: "provider_state_ambiguous",
      transition: true,
    });
    // A pause stops the rollout whatever a citation says, so it carries no
    // provider record for the store to re-read.
    expect(recorded.observe[0]?.providerEvidenceGuard).toBeNull();
  });

  it("advances the stage for a provider-confirmed observation on the current stage", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });

    const result = await service.recordReleaseTrainObservation(
      applicationId,
      trainId,
      observation(),
      "operator-1",
    );

    expect(result.assessment.attested).toBe(true);
    expect(result.train.stageIndex).toBe(1);
    expect(result.train.state).toBe("rolling_out");
    expect(recorded.observe[0]).toMatchObject({
      stageIndex: 1,
      transition: true,
      observation: {
        providerState: "reconciled",
        providerReference: submissionProviderReference,
        observedAt: providerObservedAt,
      },
    });
    // The advance is decided from one record, so the store is told which.
    expect(recorded.observe[0]?.providerEvidenceGuard).toEqual({
      source: RELEASE_TRAIN_PROVIDER_OBSERVATION_SOURCE,
      evidenceId: providerEvidenceId,
    });
    // It is also decided from the guardrail samples, so the store re-reads the
    // ones the advance rested on before it becomes durable.
    expect(recorded.observe[0]?.guardrailEvidenceGuards).toEqual([
      {
        metricKey: "crash_free_rate",
        evidenceId: guardrailSampleEvidenceId,
      },
    ]);
  });

  it("refuses a stage advance while the kill switch is engaged", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
      controls: { externalActionsEnabled: false, publishingEnabled: true },
    });

    await expect(
      service.recordReleaseTrainObservation(
        applicationId,
        trainId,
        observation(),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "kill_switch_engaged" });
    expect(recorded.observe).toEqual([]);
  });

  it("still records a pausing observation while the kill switch is engaged", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
      controls: { externalActionsEnabled: false, publishingEnabled: false },
    });

    // Stopping the rollout is the direction the switch asks for, so a breach
    // is recorded rather than refused.
    const result = await service.recordReleaseTrainObservation(
      applicationId,
      trainId,
      claim({ providerState: "ambiguous" }),
      "operator-1",
    );

    expect(result.train.state).toBe("paused");
    expect(result.train.pauseReason).toBe("provider_state_ambiguous");
    expect(recorded.observe[0]).toMatchObject({
      toState: "paused",
      stageIndex: 0,
      transition: true,
    });
  });

  it("records a guardrail sample for a metric the train actually guards", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });

    const result = await service.recordReleaseTrainGuardrailSample(
      applicationId,
      trainId,
      {
        requestId: IdempotencyKeySchema.parse("guardrail-sample-request-01"),
        track: "beta",
        versionCode: submissionVersionCode,
        metricKey: "crash_free_rate",
        value: 0.9985,
        observedAt: providerObservedAt,
        captureMethod: "play-vitals",
      },
      "operator-1",
    );

    expect(result.recorded).toBe(true);
    expect(result.metricKey).toBe("crash_free_rate");
    // The sample is what the consumer will cite, so it is written under the
    // reserved source rather than through the generic evidence endpoint.
    expect(recorded.records).toHaveLength(1);
    expect(recorded.records[0]).toMatchObject({
      id: result.evidenceId,
      source: RELEASE_TRAIN_GUARDRAIL_SAMPLE_SOURCE,
      applicationId,
      // The release the sample describes is named in the content, which is
      // where every reader resolves it; this column references raw artifacts.
      artifactId: null,
      observedAt: providerObservedAt,
      createdBy: { kind: "human", id: "operator-1" },
      provenance: [
        {
          // The operator reported this number; it is not a tool measurement,
          // and saying so is what keeps it from clearing a guardrail.
          kind: "human",
          source: "play-vitals",
          observedAt: providerObservedAt,
          revision: null,
        },
      ],
      content: {
        schemaVersion: "1.0.0",
        applicationId,
        trainId,
        artifactId,
        track: "beta",
        versionCode: submissionVersionCode,
        metricKey: "crash_free_rate",
        value: 0.9985,
        observedAt: providerObservedAt,
        captureMethod: "play-vitals",
        untrusted: true,
      },
    });
    expect(recorded.audits).toContainEqual({
      eventType: "release.train.guardrail_sample_recorded",
      metadata: expect.objectContaining({
        trainId,
        evidenceId: result.evidenceId,
        metricKey: "crash_free_rate",
      }),
    });

    // The recorded sample is what an observation citing that id resolves to,
    // and the train's own capture command is the producer of that source, so
    // the guardrail is confirmed and the stage advances.
    const cited = await service.recordReleaseTrainObservation(
      applicationId,
      trainId,
      observation({
        metrics: [
          {
            metricKey: "crash_free_rate",
            value: 0.9985,
            evidenceId: result.evidenceId,
          },
        ],
      }),
      "operator-1",
    );
    expect(cited.train.stageIndex).toBe(1);
    expect(cited.assessment.pauseReason).toBeNull();
    expect(cited.assessment.advancesStage).toBe(true);
  });

  it("refuses a guardrail sample the train does not guard or roll out on", async () => {
    const { service, recorded } = commands();
    const sample = {
      requestId: IdempotencyKeySchema.parse("guardrail-sample-request-02"),
      track: "beta",
      versionCode: submissionVersionCode,
      metricKey: "crash_free_rate",
      value: 0.9985,
      observedAt: providerObservedAt,
      captureMethod: "play-vitals",
    };

    await expect(
      service.recordReleaseTrainGuardrailSample(
        applicationId,
        trainId,
        { ...sample, metricKey: "anr_rate" },
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "guardrail_evidence_mismatch" });

    await expect(
      service.recordReleaseTrainGuardrailSample(
        applicationId,
        trainId,
        { ...sample, track: "production" },
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "guardrail_evidence_mismatch" });

    await expect(
      service.recordReleaseTrainGuardrailSample(
        applicationId,
        randomUUID(),
        sample,
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainNotFoundError);

    expect(recorded.records).toEqual([]);
  });

  it("replays a guardrail sample recorded under the same request ID", async () => {
    const { service, recorded } = commands();
    const sample = {
      requestId: IdempotencyKeySchema.parse("guardrail-sample-request-03"),
      track: "beta",
      versionCode: submissionVersionCode,
      metricKey: "crash_free_rate",
      value: 0.9985,
      observedAt: providerObservedAt,
      captureMethod: "play-vitals",
    };

    const first = await service.recordReleaseTrainGuardrailSample(
      applicationId,
      trainId,
      sample,
      "operator-1",
    );
    const replay = await service.recordReleaseTrainGuardrailSample(
      applicationId,
      trainId,
      sample,
      "operator-1",
    );
    expect(replay.recorded).toBe(false);
    expect(replay.evidenceId).toBe(first.evidenceId);
    expect(recorded.records).toHaveLength(1);
    // Only the call that recorded the sample audits it, so a retry cannot
    // duplicate the lineage of one measurement.
    expect(
      recorded.audits.filter(
        (event) =>
          event.eventType === "release.train.guardrail_sample_recorded",
      ),
    ).toHaveLength(1);

    // An ambiguous retry that changed the measurement must not silently
    // overwrite the sample the first call recorded.
    await expect(
      service.recordReleaseTrainGuardrailSample(
        applicationId,
        trainId,
        { ...sample, value: 0.5 },
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(EvidenceIdempotencyConflictError);
  });

  it("replays a recorded observation instead of re-reading moved provider state", async () => {
    const recordedResult = {
      train: train({ state: "rolling_out", revision: 4, stageIndex: 1 }),
      assessment: {
        usable: true,
        stale: false,
        beforeStage: false,
        attested: true,
        stageKey: "beta-5",
        stageIndex: 0,
        providerState: "reconciled" as const,
        breaches: [],
        unconfirmedMetrics: [],
        pauseRequired: false,
        pauseReason: null,
        advancesStage: true,
      },
      issues: [],
      replayed: true,
    };
    // The pinned action moved out of its dispatched status after the
    // observation was accepted; the retry must still return the record.
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
      actions: [{ id: approvedActionId, status: "failed" }],
      replayObservations: [
        {
          requestId: "observation-request-01",
          trainId,
          result: recordedResult,
        },
      ],
    });

    const result = await service.recordReleaseTrainObservation(
      applicationId,
      trainId,
      observation(),
      "operator-1",
    );

    expect(result.replayed).toBe(true);
    expect(result.train.stageIndex).toBe(1);
    expect(recorded.observe).toEqual([]);
  });

  it("refuses a provider observation that cites no recorded provider observation", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });

    await expect(
      service.recordReleaseTrainObservation(
        applicationId,
        trainId,
        observation({
          source: {
            kind: "provider",
            reference: "55555555-5555-4555-8555-555555555555",
            externalActionId: approvedActionId,
          },
        }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "provider_evidence_missing" });
    expect(recorded.observe).toEqual([]);
  });

  it("refuses a provider observation whose cited record is another release", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });
    rememberProviderEvidence({
      artifactId: ReleaseArtifactIdSchema.parse(
        "66666666-6666-4666-8666-666666666666",
      ),
    });
    try {
      await expect(
        service.recordReleaseTrainObservation(
          applicationId,
          trainId,
          observation(),
          "operator-1",
        ),
      ).rejects.toMatchObject({ code: "provider_evidence_mismatch" });
      expect(recorded.observe).toEqual([]);
    } finally {
      rememberProviderEvidence(null);
    }
  });

  it("refuses a provider observation whose cited record covers another track", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });
    rememberProviderEvidence({ track: "open-beta" });
    try {
      await expect(
        service.recordReleaseTrainObservation(
          applicationId,
          trainId,
          observation(),
          "operator-1",
        ),
      ).rejects.toMatchObject({ code: "provider_evidence_mismatch" });
      expect(recorded.observe).toEqual([]);
    } finally {
      rememberProviderEvidence(null);
    }
  });

  it("refuses a provider observation whose cited record is another version code", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });
    rememberProviderEvidence({ versionCode: submissionVersionCode + 1 });
    try {
      await expect(
        service.recordReleaseTrainObservation(
          applicationId,
          trainId,
          observation(),
          "operator-1",
        ),
      ).rejects.toMatchObject({ code: "provider_evidence_mismatch" });
      expect(recorded.observe).toEqual([]);
    } finally {
      rememberProviderEvidence(null);
    }
  });

  it("refuses a provider observation whose cited record was already superseded", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });
    rememberProviderEvidence({ currentAtCapture: false });
    try {
      await expect(
        service.recordReleaseTrainObservation(
          applicationId,
          trainId,
          observation(),
          "operator-1",
        ),
      ).rejects.toMatchObject({ code: "provider_evidence_mismatch" });
      expect(recorded.observe).toEqual([]);
    } finally {
      rememberProviderEvidence(null);
    }
  });

  it("refuses a published record a newer poll has already replaced", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });
    // The cited published record is still flagged current-at-capture, but the
    // provider has since reported the release rejected.
    rememberNewerProviderObservation({
      observedAt: new Date(Date.now() + 60_000).toISOString(),
      lifecycleState: "rejected",
      providerLifecycleState: "RELEASE_LIFECYCLE_STATE_NOT_APPROVED",
      testerVisible: false,
      terminal: true,
    });
    try {
      await expect(
        service.recordReleaseTrainObservation(
          applicationId,
          trainId,
          observation(),
          "operator-1",
        ),
      ).rejects.toMatchObject({ code: "provider_evidence_superseded" });
      expect(recorded.observe).toEqual([]);
    } finally {
      rememberNewerProviderObservation(null);
    }
  });

  it("refuses a provider record captured by a promotion of another submission", async () => {
    // The same citation is accepted while the record names a promotion of the
    // pinned submission, so only the attribution changes below.
    const accepted = commands({ detail: detail({ state: "rolling_out" }) });
    await expect(
      accepted.service.recordReleaseTrainObservation(
        applicationId,
        trainId,
        observation(),
        "operator-1",
      ),
    ).resolves.toMatchObject({ train: { state: "rolling_out" } });

    // The release identity is the same, but the poll came from a promotion of a
    // different submission action, so the record does not attribute the state to
    // this train's approved submission.
    rememberPromotionRequest({
      sourceSubmission: {
        actionId: "5c5c5c5c-5c5c-4c5c-8c5c-5c5c5c5c5c5c",
        requestSha256: "f".repeat(64),
        providerReference: submissionProviderReference,
        track: "beta",
        versionCode: submissionVersionCode,
      },
    });
    try {
      const { service, recorded } = commands({
        detail: detail({ state: "rolling_out" }),
      });

      await expect(
        service.recordReleaseTrainObservation(
          applicationId,
          trainId,
          observation(),
          "operator-1",
        ),
      ).rejects.toMatchObject({ code: "provider_evidence_unattributed" });
      expect(recorded.observe).toEqual([]);
    } finally {
      rememberPromotionRequest(null);
    }
  });

  it("refuses a guardrail sample that cites no recorded sample", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });

    await expect(
      service.recordReleaseTrainObservation(
        applicationId,
        trainId,
        observation({
          metrics: [
            {
              metricKey: "crash_free_rate",
              value: 0.999,
              evidenceId: "99999999-9999-4999-8999-999999999999",
            },
          ],
        }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "guardrail_evidence_missing" });
    expect(recorded.observe).toEqual([]);
  });

  it("refuses a guardrail sample whose record reports another value", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });
    rememberGuardrailSample({ value: 0.5 });
    try {
      await expect(
        service.recordReleaseTrainObservation(
          applicationId,
          trainId,
          observation(),
          "operator-1",
        ),
      ).rejects.toMatchObject({ code: "guardrail_evidence_mismatch" });
      expect(recorded.observe).toEqual([]);
    } finally {
      rememberGuardrailSample(null);
    }
  });

  it("refuses a guardrail sample recorded for another release", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });
    rememberGuardrailSample({ versionCode: submissionVersionCode + 1 });
    try {
      await expect(
        service.recordReleaseTrainObservation(
          applicationId,
          trainId,
          observation(),
          "operator-1",
        ),
      ).rejects.toMatchObject({ code: "guardrail_evidence_mismatch" });
      expect(recorded.observe).toEqual([]);
    } finally {
      rememberGuardrailSample(null);
    }
  });

  it("never advances on a guardrail number that cites no evidence", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });

    const result = await service.recordReleaseTrainObservation(
      applicationId,
      trainId,
      observation({
        metrics: [{ metricKey: "crash_free_rate", value: 0.999 }],
      }),
      "operator-1",
    );

    expect(result.assessment.attested).toBe(true);
    expect(result.assessment.unconfirmedMetrics).toEqual(["crash_free_rate"]);
    expect(result.train.state).toBe("paused");
    expect(result.train.pauseReason).toBe("guardrail_unconfirmed");
    expect(recorded.observe[0]).toMatchObject({
      toState: "paused",
      stageIndex: 0,
      transition: true,
    });
  });

  it("never advances on a guardrail number whose sample is stale", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });
    rememberGuardrailSample({
      observedAt: new Date(Date.now() - 3_600_000).toISOString(),
    });
    try {
      const result = await service.recordReleaseTrainObservation(
        applicationId,
        trainId,
        observation(),
        "operator-1",
      );

      expect(result.assessment.attested).toBe(true);
      expect(result.assessment.unconfirmedMetrics).toEqual(["crash_free_rate"]);
      expect(result.train.state).toBe("paused");
      expect(result.train.pauseReason).toBe("guardrail_unconfirmed");
      expect(recorded.observe[0]).toMatchObject({ stageIndex: 0 });
    } finally {
      rememberGuardrailSample(null);
    }
  });

  it("refuses a provider observation when the pinned submission never reached the provider", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
      actions: [
        {
          id: approvedActionId,
          status: "succeeded",
          request: submissionRequest(),
          providerReference: null,
        },
      ],
    });

    await expect(
      service.recordReleaseTrainObservation(
        applicationId,
        trainId,
        observation(),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "provider_evidence_missing" });
    expect(recorded.observe).toEqual([]);
  });

  it("refuses a provider observation the cited record does not report", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });
    rememberProviderEvidence({
      lifecycleState: "in_review",
      providerLifecycleState: "RELEASE_LIFECYCLE_STATE_IN_REVIEW",
      testerVisible: false,
      terminal: false,
    });
    try {
      await expect(
        service.recordReleaseTrainObservation(
          applicationId,
          trainId,
          observation(),
          "operator-1",
        ),
      ).rejects.toMatchObject({ code: "provider_state_unproven" });
      expect(recorded.observe).toEqual([]);
    } finally {
      rememberProviderEvidence(null);
    }
  });

  it("records an unattested operator claim without advancing the rollout", async () => {
    const { service, recorded, audit } = commands({
      detail: detail({ state: "rolling_out" }),
    });

    const result = await service.recordReleaseTrainObservation(
      applicationId,
      trainId,
      claim(),
      "operator-1",
    );

    // The claim's numbers cite nothing, so the guardrail stays unconfirmed and
    // the rollout pauses rather than treating a caller's word as telemetry.
    expect(result.train.state).toBe("paused");
    expect(result.train.stageIndex).toBe(0);
    expect(result.train.pauseReason).toBe("guardrail_unconfirmed");
    expect(result.assessment.attested).toBe(false);
    expect(result.assessment.unconfirmedMetrics).toEqual(["crash_free_rate"]);
    expect(recorded.observe[0]).toMatchObject({
      toState: "paused",
      stageIndex: 0,
      transition: true,
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ attested: false }),
      }),
    );
  });

  it("still pauses a rollout on an unattested rejected claim", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });

    const result = await service.recordReleaseTrainObservation(
      applicationId,
      trainId,
      claim({ providerState: "rejected" }),
      "operator-1",
    );

    expect(result.train.state).toBe("paused");
    expect(result.train.pauseReason).toBe("provider_state_rejected");
    expect(recorded.observe[0]).toMatchObject({
      toState: "paused",
      pauseReason: "provider_state_rejected",
      transition: true,
    });
  });

  it("refuses an observation attributed to an action this train did not pin", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
      actions: [
        { id: approvedActionId, status: "succeeded" },
        { id: rollbackApprovedActionId, status: "succeeded" },
      ],
    });

    await expect(
      service.recordReleaseTrainObservation(
        applicationId,
        trainId,
        observation({
          source: {
            kind: "provider",
            reference: providerEvidenceId,
            externalActionId: rollbackApprovedActionId,
          },
        }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "external_action_binding_mismatch" });
    expect(recorded.observe).toEqual([]);
  });

  it("refuses an observation attributed to a pinned action that was never dispatched", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
      actions: [{ id: approvedActionId, status: "approved" }],
    });

    await expect(
      service.recordReleaseTrainObservation(
        applicationId,
        trainId,
        observation(),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "external_action_not_approved" });
    expect(recorded.observe).toEqual([]);
  });

  it("preserves a stale observation without touching state", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });

    const result = await service.recordReleaseTrainObservation(
      applicationId,
      trainId,
      claim({
        observedAt: "2026-09-10T20:00:00.000Z",
        providerState: "reconciled",
      }),
      "operator-1",
    );

    expect(result.train.state).toBe("rolling_out");
    expect(result.issues.map((issue) => issue.code)).toEqual([
      "observation_stale",
    ]);
    expect(recorded.observe[0]).toMatchObject({
      toState: "rolling_out",
      transition: false,
    });
  });

  it("flags an unknown stage key and never advances", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });

    const result = await service.recordReleaseTrainObservation(
      applicationId,
      trainId,
      claim({ stageKey: "canary" }),
      "operator-1",
    );

    expect(result.issues.map((issue) => issue.code)).toEqual([
      "observation_stage_unknown",
    ]);
    expect(result.train.pauseReason).toBe("guardrail_unconfirmed");
    expect(recorded.observe[0]).toMatchObject({
      transition: true,
      stageIndex: 0,
      toState: "paused",
    });
  });

  it("never advances on a record captured before the stage began", async () => {
    const observedAt = new Date(Date.now() - 120_000).toISOString();
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }, observedAt, [
        {
          sequence: 1,
          fromState: "eligible",
          toState: "rolling_out",
          action: "start_rollout",
          reason: null,
          pauseReason: null,
          stageIndex: 0,
          actorId: "operator-1",
          requestId: "command-request-000001",
          occurredAt: new Date(Date.now() - 60_000).toISOString(),
          rollbackApproval: null,
        },
      ]),
    });
    // Fresh, healthy, attested, and on the current stage, but captured before
    // the train entered it, so it proves nothing about this stage.
    rememberProviderEvidence({ observedAt });
    try {
      const result = await service.recordReleaseTrainObservation(
        applicationId,
        trainId,
        observation(),
        "operator-1",
      );

      expect(result.issues.map((issue) => issue.code)).toEqual([
        "observation_precedes_stage",
      ]);
      expect(recorded.observe[0]).toMatchObject({
        transition: false,
        stageIndex: 0,
      });
    } finally {
      rememberProviderEvidence(null);
    }
  });

  it("rejects an observation from outside this application", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "rolling_out" }),
    });

    await expect(
      service.recordReleaseTrainObservation(
        applicationId,
        trainId,
        observation({
          source: {
            kind: "provider",
            reference: providerEvidenceId,
            externalActionId: "ffffffff-1111-4111-8111-111111111111",
          },
        }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "external_action_missing" });
    expect(recorded.observe).toEqual([]);
  });

  it("creates a train bound to the approved release submission", async () => {
    const { service, audit, recorded } = commands({
      actions: [
        {
          id: approvedActionId,
          status: "approved",
          request: submissionRequest(),
        },
      ],
    });

    await expect(
      service.createReleaseTrain(applicationId, createRequest(), "operator-1"),
    ).resolves.toMatchObject({ train: { id: trainId }, replayed: false });
    // The revision the approval was validated against travels into the store,
    // which refuses to pin a revision that moved since.
    expect(recorded.creates).toEqual([
      { revision: submissionArtifact.revision, sha256: artifactSha256 },
    ]);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "release.train.created" }),
    );
  });

  it("refuses to pin an action that is not a release submission", async () => {
    const { service, recorded } = commands({
      actions: [
        {
          id: approvedActionId,
          status: "approved",
          capability: rollbackApprovalCapability,
          request: submissionRequest(),
        },
      ],
    });

    await expect(
      service.createReleaseTrain(applicationId, createRequest(), "operator-1"),
    ).rejects.toMatchObject({ code: "external_action_capability_mismatch" });
    expect(recorded.audits).toEqual([]);
  });

  it("refuses to pin a submission that authorizes a different track", async () => {
    const { service } = commands({
      actions: [
        {
          id: approvedActionId,
          status: "approved",
          request: submissionRequest({ track: "production" }),
        },
      ],
    });

    await expect(
      service.createReleaseTrain(applicationId, createRequest(), "operator-1"),
    ).rejects.toMatchObject({ code: "external_action_binding_mismatch" });
  });

  it("refuses to pin an approved action whose request is not a submission", async () => {
    const { service } = commands({
      actions: [
        {
          id: approvedActionId,
          status: "approved",
          request: { track: "beta" },
        },
      ],
    });

    await expect(
      service.createReleaseTrain(applicationId, createRequest(), "operator-1"),
    ).rejects.toMatchObject({ code: "external_action_binding_mismatch" });
  });

  it("replays a committed create before revalidating the artifact binding", async () => {
    // The artifact was superseded after the create committed, so the binding no
    // longer matches: without the recorded create the same request is refused.
    const stale = commands({ artifact: { sha256: "f".repeat(64) } });
    await expect(
      stale.service.createReleaseTrain(
        applicationId,
        createRequest(),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "external_action_binding_mismatch" });

    // An ambiguous retry must still learn the recorded outcome of the create its
    // request ID already performed.
    const recorded = {
      train: detail().train,
      eligibility: null,
      replayed: true,
    };
    const { service, audit } = commands({
      artifact: { sha256: "f".repeat(64) },
      replayCreate: recorded,
    });

    await expect(
      service.createReleaseTrain(applicationId, createRequest(), "operator-1"),
    ).resolves.toMatchObject({ train: { id: trainId }, replayed: true });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "release.train.created" }),
    );
  });

  it("scopes every read and write to the requested application", async () => {
    const { service, recorded } = commands({
      detail: detail({ state: "draft" }),
    });

    await expect(
      service.getReleaseTrain(applicationId, trainId),
    ).resolves.toMatchObject({ train: { id: trainId } });

    await expect(
      service.getReleaseTrain(
        applicationId,
        "eeeeeeee-1111-4111-8111-111111111111",
      ),
    ).resolves.toBeNull();

    await expect(
      service.commandReleaseTrain(
        otherApplicationId,
        trainId,
        command({ action: "mark_eligible" }),
        "operator-1",
      ),
    ).rejects.toThrow();
    expect(recorded.apply).toEqual([]);
  });

  it("refuses a command that names a revision the read did not observe", async () => {
    // The decision is derived from the train the service read. A caller that
    // names a revision this read did not observe — here one the train has not
    // reached — cannot have that decision applied to whichever state the store
    // happens to hold when the write lands.
    const { service, recorded } = commands({ detail: detail() });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({ expectedRevision: 4, action: "mark_eligible" }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainConflictError);
    expect(recorded.apply).toEqual([]);
  });

  it("refuses an observation that names a revision the read did not observe", async () => {
    const { service, recorded } = commands({ detail: detail() });

    await expect(
      service.recordReleaseTrainObservation(
        applicationId,
        trainId,
        observation({ expectedRevision: 4 }),
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainConflictError);
    expect(recorded.observe).toEqual([]);
  });

  it("rejects a command whose expected revision is missing", async () => {
    const { service } = commands({ detail: detail() });
    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        {
          requestId: "command-request-000002",
          action: "mark_eligible",
        } as never,
        "operator-1",
      ),
    ).rejects.toThrow();
  });

  it("lists trains for the application", async () => {
    const { service } = commands({ detail: detail({ state: "draft" }) });
    await expect(
      service.listReleaseTrains(applicationId),
    ).resolves.toHaveLength(1);
  });
});

describe("release train rollback authorization", () => {
  // The rollout position an approval binds: the last stage a paused train
  // reverts from.
  const pausedTrain = () =>
    detail({ state: "paused", pauseReason: "guardrail_breach", stageIndex: 2 });
  const authorizationRequest = {
    requestId: IdempotencyKeySchema.parse("rollback-authorization-0001"),
  };

  it("mints a pending approval bound to the train's own rollout position", async () => {
    const { service, proposed, audit } = commands({ detail: pausedTrain() });

    const result = await service.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      authorizationRequest,
      "operator-1",
    );

    const authorization = rollbackAuthorization();
    expect(result).toMatchObject({
      capability: rollbackApprovalCapability,
      requestSha256: canonicalSha256(authorization),
      authorization,
    });
    expect(proposed).toHaveLength(1);
    const action = proposed[0];
    expect(action).toMatchObject({
      applicationId,
      companyId,
      capability: rollbackApprovalCapability,
      riskClass: 3,
      status: "pending_approval",
      request: authorization,
      requestSha256: canonicalSha256(authorization),
      idempotencyKey: `release-train-rollback:${trainId}:${canonicalSha256(
        authorizationRequest.requestId,
      )}`,
      createdBy: { kind: "human", id: "operator-1" },
    });
    expect(result.actionId).toBe(action?.id);
    expect(result.approvalId).toBe(action?.approvalId);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "release.train.rollback_authorization_requested",
        applicationId,
        metadata: expect.objectContaining({
          trainId,
          actionId: result.actionId,
          approvalId: result.approvalId,
          capability: rollbackApprovalCapability,
          stageKey: "beta-100",
        }),
      }),
    );
  });

  it("mints nothing for a rollback the train does not gate", async () => {
    const base = train();
    const { service, proposed } = commands({
      detail: detail({
        state: "paused",
        pauseReason: "operator_request",
        stageIndex: 2,
        intent: {
          ...base.intent,
          rollback: { ...base.intent.rollback, requiresApproval: false },
        },
      }),
    });

    await expect(
      service.requestReleaseTrainRollbackAuthorization(
        applicationId,
        trainId,
        authorizationRequest,
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "rollback_approval_not_required" });
    expect(proposed).toEqual([]);
  });

  it("replays the minted approval for a retried request ID", async () => {
    const { service, proposed } = commands({ detail: pausedTrain() });

    const first = await service.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      authorizationRequest,
      "operator-1",
    );
    const retried = await service.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      authorizationRequest,
      "operator-1",
    );

    expect(first.replayed).toBe(false);
    expect(retried.actionId).toBe(first.actionId);
    expect(retried.approvalId).toBe(first.approvalId);
    expect(retried.authorization).toEqual(first.authorization);
    expect(retried.replayed).toBe(true);
    expect(proposed).toHaveLength(1);
  });

  it("mints for a request ID at the contract's maximum length", async () => {
    const { service, proposed } = commands({ detail: pausedTrain() });
    // The composed key is what the external action carries, so the longest
    // request ID the contract accepts must still produce an acceptable key.
    const requestId = IdempotencyKeySchema.parse(`r${"a".repeat(199)}`);

    const result = await service.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      { requestId },
      "operator-1",
    );

    const key = `release-train-rollback:${trainId}:${canonicalSha256(requestId)}`;
    expect(key.length).toBeLessThanOrEqual(200);
    expect(proposed).toHaveLength(1);
    expect(proposed[0]?.idempotencyKey).toBe(key);
    expect(result.actionId).toBe(proposed[0]?.id);
  });

  it("reports a mint that lost the insert race as a replay", async () => {
    const { service, proposed, audit } = commands({
      detail: pausedTrain(),
      // Another request committed the key after this one's lookup missed it, so
      // the store hands this call that winner's row instead of inserting.
      racedProposal: {
        id: "9f9f9f9f-9f9f-4f9f-8f9f-9f9f9f9f9f9f",
        approvalId: "8e8e8e8e-8e8e-4e8e-8e8e-8e8e8e8e8e8e",
        request: rollbackAuthorization(),
        requestSha256: canonicalSha256(rollbackAuthorization()),
        idempotencyKey: `release-train-rollback:${trainId}:${canonicalSha256(
          authorizationRequest.requestId,
        )}`,
      },
    });

    const result = await service.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      authorizationRequest,
      "operator-1",
    );

    expect(result.replayed).toBe(true);
    expect(result.actionId).toBe("9f9f9f9f-9f9f-4f9f-8f9f-9f9f9f9f9f9f");
    expect(result.approvalId).toBe("8e8e8e8e-8e8e-4e8e-8e8e-8e8e8e8e8e8e");
    expect(proposed).toEqual([]);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          actionId: "9f9f9f9f-9f9f-4f9f-8f9f-9f9f9f9f9f9f",
          replayed: true,
        }),
      }),
    );
  });

  it("replays the recorded approval after the train moved to another stage", async () => {
    const { service, proposed, setDetail } = commands({
      detail: pausedTrain(),
    });
    const first = await service.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      authorizationRequest,
      "operator-1",
    );
    expect(first.authorization.stageKey).toBe("beta-100");

    // The train resumed, advanced, and paused again on an earlier stage. The
    // retry must return the approval already committed, not a re-derived one
    // the store would reject as a different request for the same key.
    setDetail(
      detail({
        state: "paused",
        pauseReason: "guardrail_breach",
        stageIndex: 0,
      }),
    );
    const retried = await service.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      authorizationRequest,
      "operator-1",
    );

    expect(retried.actionId).toBe(first.actionId);
    expect(retried.authorization).toEqual(first.authorization);
    expect(retried.replayed).toBe(true);
    expect(proposed).toHaveLength(1);
  });

  it("refuses a train outside the application and an unknown train", async () => {
    const { service, proposed } = commands({ detail: pausedTrain() });

    await expect(
      service.requestReleaseTrainRollbackAuthorization(
        otherApplicationId,
        trainId,
        authorizationRequest,
        "operator-1",
      ),
    ).rejects.toThrow();

    await expect(
      service.requestReleaseTrainRollbackAuthorization(
        applicationId,
        "3f3f3f3f-3f3f-4f3f-8f3f-3f3f3f3f3f3f",
        authorizationRequest,
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainNotFoundError);
    expect(proposed).toEqual([]);
  });

  it("refuses to mint while no rollback is pending", async () => {
    // The approval authorizes the transition out of a pause, so minting one for
    // a train that is not paused would leave it live until a later pause.
    const { service, proposed } = commands({
      detail: detail({ state: "rolling_out" }),
    });

    await expect(
      service.requestReleaseTrainRollbackAuthorization(
        applicationId,
        trainId,
        authorizationRequest,
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "rollback_approval_not_pending" });
    expect(proposed).toEqual([]);
  });

  it("refuses an approval minted for another pause", async () => {
    const paused = rollbackAuthorization({ trainRevision: 2 });
    const { service, recorded } = commands({
      detail: pausedTrain(),
      actions: [
        {
          id: rollbackApprovedActionId,
          status: "approved",
          capability: rollbackApprovalCapability,
          request: paused,
          requestSha256: canonicalSha256(paused),
        },
      ],
    });

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({
          action: "start_rollback",
          reason: "Crash-free rate breached",
          externalActionId: rollbackApprovedActionId,
        }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "rollback_approval_binding_mismatch" });
    expect(recorded.apply).toEqual([]);
  });

  it("mints past another capability's action holding the same composed key", async () => {
    // External-action uniqueness is scoped by capability, so an unrelated
    // action can carry this key; reading it as the authorization would fail the
    // mint and its retry for a request that never committed.
    const key = `release-train-rollback:${trainId}:${canonicalSha256(
      authorizationRequest.requestId,
    )}`;
    const { service, proposed } = commands({
      detail: pausedTrain(),
      actions: [
        {
          id: "7c7c7c7c-7c7c-4c7c-8c7c-7c7c7c7c7c7c",
          status: "pending_approval",
          capability: "payload_content_draft",
          idempotencyKey: key,
          request: { draftId: randomUUID() },
        },
      ],
    });

    const result = await service.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      authorizationRequest,
      "operator-1",
    );

    expect(result.replayed).toBe(false);
    expect(result.capability).toBe(
      RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
    );
    expect(proposed).toHaveLength(1);
    expect(result.actionId).toBe(proposed[0]?.id);
  });

  it("mints an authorization the external-action runtime cannot dispatch", async () => {
    // The approval is the evidence the state machine reads; a runtime that
    // claimed it by capability would hand the payload to a provider adapter.
    const { service, proposed } = commands({ detail: pausedTrain() });

    const minted = await service.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      authorizationRequest,
      "operator-1",
    );

    expect(minted.capability).toBe(
      RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
    );
    expect(proposed[0]?.capability).toBe(
      RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
    );
  });

  it("refuses to mint when the pause is gone by the time it is recorded", async () => {
    const paused = pausedTrain();
    const { service, proposed, setDetail } = commands({
      detail: paused,
      // A resume commits after the mint read the paused train and before its
      // approval is written.
      raceBeforeProposal: () =>
        setDetail({
          ...paused,
          train: { ...paused.train, state: "rolling_out", revision: 4 },
        }),
    });

    await expect(
      service.requestReleaseTrainRollbackAuthorization(
        applicationId,
        trainId,
        authorizationRequest,
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainConflictError);
    // The pause is validated inside the proposal, so no approval for the pause
    // that is gone is left for an operator to resolve.
    expect(proposed).toEqual([]);
  });

  it("authorizes nothing until the minted approval is resolved", async () => {
    const { service, proposed } = commands({ detail: pausedTrain() });
    const minted = await service.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      authorizationRequest,
      "operator-1",
    );

    await expect(
      service.commandReleaseTrain(
        applicationId,
        trainId,
        command({
          action: "start_rollback",
          reason: "Crash-free rate breached",
          externalActionId: minted.actionId,
        }),
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "rollback_approval_not_approved" });
    expect(proposed).toHaveLength(1);
  });

  it("records the minted approval as the rollback's lineage", async () => {
    const { service, recorded, proposed } = commands({ detail: pausedTrain() });
    const minted = await service.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      authorizationRequest,
      "operator-1",
    );
    await service.resolveExternalAction(
      applicationId,
      minted.actionId,
      { status: "approved", reason: "Rollback authorized" },
      "approver-1",
    );

    const result = await service.commandReleaseTrain(
      applicationId,
      trainId,
      command({
        action: "start_rollback",
        reason: "Crash-free rate breached",
        externalActionId: minted.actionId,
      }),
      "operator-1",
    );

    expect(result.train.state).toBe("rolling_back");
    expect(proposed).toHaveLength(1);
    expect(recorded.apply[0]?.rollbackApproval).toEqual({
      actionId: minted.actionId,
      capability: rollbackApprovalCapability,
      requestSha256: minted.requestSha256,
      authorization: rollbackAuthorization(),
    });
  });
});
