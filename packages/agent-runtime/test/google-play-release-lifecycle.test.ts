import { describe, expect, it, vi } from "vitest";
import { GooglePlayMcpError } from "@lantern/adapters";
import type {
  Evidence,
  ExternalAction,
  IntegrationConnection,
  JsonValue,
  Run,
} from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  CampaignSchema,
  GooglePlayOpenTestingActionRequestSchema,
  ReleaseArtifactSchema,
  googlePlayMcpProvider,
  googlePlayOpenTestingPromotionCapability,
  googlePlayPublisherScope,
  googlePlayReleaseLifecycleCollectionCapability,
  type GooglePlayReleaseLifecycleObservation,
} from "@lantern/contracts";
import { evaluateReleaseCampaignReadiness } from "@lantern/core";
import { canonicalSha256 } from "@lantern/db";
import { createGooglePlayReleaseLifecycleHandler } from "../src/google-play-release-lifecycle.js";

const companyId = "11111111-1111-4111-8111-111111111111";
const applicationId = "22222222-2222-4222-8222-222222222222";
const connectionId = "33333333-3333-4333-8333-333333333333";
const campaignId = "44444444-4444-4444-8444-444444444444";
const artifactId = "55555555-5555-4555-8555-555555555555";
const promotionActionId = "66666666-6666-4666-8666-666666666666";
const manifestRevision = "mcp-factory-google-play@test";
const packageName = "com.example.spore";

const configuration = ApplicationConfigurationSchema.parse({
  productSummary: "Private microdosing journal",
  platforms: ["android"],
  packageIdentifiers: {
    iosBundleId: null,
    androidPackageName: packageName,
  },
  stores: {
    appleAppId: null,
    googlePlayPackage: packageName,
    googlePlayOpenTestingTrack: "beta",
  },
});
const campaign = CampaignSchema.parse({
  id: campaignId,
  applicationId,
  name: "Release 2.4",
  status: "active",
  version: 1,
  brief: {
    objective: "Ship a measured release",
    audience: "Active users",
    message: "A more reliable journal",
    offer: null,
    constraints: [],
  },
  opportunityIds: ["77777777-7777-4777-8777-777777777777"],
  hypothesisIds: ["88888888-8888-4888-8888-888888888888"],
  experimentIds: [],
  startsAt: "2026-09-10T10:00:00.000Z",
  endsAt: "2026-09-17T10:00:00.000Z",
  deliverables: [
    {
      id: "99999999-9999-4999-8999-999999999999",
      applicationId,
      campaignId,
      name: "Store release",
      channel: "store",
      format: "release",
      brief: "Approved store release",
      risk: "high",
      distribution: {
        destination: "google-play:beta",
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
      assetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      assetRevisionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      runId: null,
      externalActionId: null,
      version: 1,
      readiness: {
        state: "approved",
        issues: [],
        assetStatus: "approved",
        currentContentSha256: "c".repeat(64),
        linkedContentSha256: "c".repeat(64),
        approvalStatus: "approved",
        externalActionStatus: null,
      },
      createdAt: "2026-09-10T10:00:00.000Z",
      updatedAt: "2026-09-10T10:00:00.000Z",
    },
  ],
  templateSource: null,
  createdBy: "operator",
  createdAt: "2026-09-10T10:00:00.000Z",
  updatedAt: "2026-09-10T10:00:00.000Z",
});
const artifact = ReleaseArtifactSchema.parse({
  id: artifactId,
  applicationId,
  campaignId,
  platform: "google_play",
  kind: "aab",
  version: "2.4.0",
  build: "240",
  downloadUrl: "https://ci.example/releases/app.aab",
  sha256: "d".repeat(64),
  byteSize: 1024,
  ci: {
    provider: "github-actions",
    repository: "roman/spore",
    workflow: "release",
    runId: "123",
    runUrl: "https://github.com/roman/spore/actions/runs/123",
    commitSha: "abcdef1234567",
    ref: "refs/tags/v2.4.0",
  },
  status: "verified",
  revision: 1,
  verification: {
    artifactEvidenceId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    testEvidenceIds: ["ffffffff-ffff-4fff-8fff-ffffffffffff"],
    observedSha256: "d".repeat(64),
    observedByteSize: 1024,
    verifiedAt: "2026-09-10T10:01:00.000Z",
    verifiedBy: "operator",
  },
  createdBy: "operator",
  createdAt: "2026-09-10T10:00:00.000Z",
  updatedAt: "2026-09-10T10:01:00.000Z",
});
const controls = {
  externalActionsEnabled: true,
  modelActionsEnabled: true,
  publishingEnabled: true,
};
const readiness = evaluateReleaseCampaignReadiness({
  application: {
    id: applicationId,
    status: "active",
    controls,
    stores: configuration.stores,
    packageIdentifiers: configuration.packageIdentifiers,
  },
  campaign,
  artifact,
});
const request = GooglePlayOpenTestingActionRequestSchema.parse({
  connectionId,
  packageName,
  campaign,
  campaignSha256: canonicalSha256(campaign),
  artifact,
  artifactSha256: canonicalSha256(artifact),
  readiness,
  readinessSha256: canonicalSha256(readiness),
  sourceSubmission: {
    actionId: "12121212-1212-4212-8212-121212121212",
    requestSha256: "e".repeat(64),
    providerReference: `${packageName}:internal:240`,
    track: "internal",
    versionCode: 240,
  },
  track: "beta",
  releaseName: "Spore 2.4.0",
  releaseStatus: "completed",
  releaseNotes: [{ language: "en-US", text: "Improved reliability." }],
  changesInReviewBehavior: "ERROR_IF_IN_REVIEW",
});
const promotion: ExternalAction = {
  id: promotionActionId,
  type: "external_action",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-10T10:02:00.000Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "13131313-1313-4313-8313-131313131313",
  causationId: request.sourceSubmission.actionId,
  correlationId: campaignId,
  provenance: [],
  runId: null,
  capability: googlePlayOpenTestingPromotionCapability,
  riskClass: 3,
  status: "succeeded",
  request: request as JsonValue,
  requestSha256: canonicalSha256(request),
  idempotencyKey: "promote-beta-240",
  approvalId: "14141414-1414-4414-8414-141414141414",
  providerReference: `${packageName}:beta:240:in_review`,
};
const connection: IntegrationConnection = {
  id: connectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-10T10:00:00.000Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "15151515-1515-4515-8515-151515151515",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: googlePlayMcpProvider,
  displayName: "Spore Google Play MCP",
  capabilities: [googlePlayReleaseLifecycleCollectionCapability],
  secretRef: "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
  grantedScopes: [googlePlayPublisherScope],
  accountIdentity: `applications/${packageName}`,
  manifestRevision,
  enabled: true,
  health: { status: "healthy", code: null, message: null, retryAt: null },
  lastCheckedAt: "2026-09-10T10:00:00.000Z",
  updatedAt: "2026-09-10T10:00:00.000Z",
};
const run: Run = {
  id: "16161616-1616-4616-8616-161616161616",
  type: "run",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-10T10:03:00.000Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "17171717-1717-4717-8717-171717171717",
  causationId: promotionActionId,
  correlationId: campaignId,
  provenance: [],
  role: "aso-release-manager",
  capability: googlePlayReleaseLifecycleCollectionCapability,
  status: "running",
  input: {
    connectionId,
    promotionActionId,
    promotionRequestSha256: promotion.requestSha256,
  },
  parentRunId: null,
  roleRevision: null,
  startedAt: "2026-09-10T10:03:00.000Z",
  completedAt: null,
};

function harness(
  options: {
    source?: ExternalAction;
    actions?: readonly ExternalAction[];
    connection?: IntegrationConnection | null;
    application?: {
      companyId: string;
      status: string;
      configuration: unknown;
    } | null;
    prior?: readonly { evidenceId: string; observedAt: string }[];
    observedAt?: string;
    lifecycleState?: "absent" | "in_review" | "rejected" | "published";
    observe?: () => Promise<GooglePlayReleaseLifecycleObservation>;
    recordEvidence?: (evidence: Evidence) => Promise<Evidence>;
  } = {},
) {
  const recorded: Evidence[] = [];
  const lifecycleState = options.lifecycleState ?? "published";
  const observe = vi.fn(
    options.observe ??
      (async () => ({
        provider: "google-play-mcp" as const,
        observedAt: options.observedAt ?? "2026-09-10T10:04:00.000Z",
        packageName,
        track: "beta" as const,
        versionCode: 240,
        releaseName: lifecycleState === "absent" ? null : "Spore 2.4.0",
        providerLifecycleState:
          lifecycleState === "published"
            ? ("RELEASE_LIFECYCLE_STATE_PUBLISHED" as const)
            : lifecycleState === "rejected"
              ? ("RELEASE_LIFECYCLE_STATE_NOT_APPROVED" as const)
              : lifecycleState === "in_review"
                ? ("RELEASE_LIFECYCLE_STATE_IN_REVIEW" as const)
                : null,
        lifecycleState,
        dataState:
          lifecycleState === "absent"
            ? ("no_data" as const)
            : ("observed" as const),
        testerVisible: lifecycleState === "published",
        terminal:
          lifecycleState === "published" || lifecycleState === "rejected",
        matchingReleaseCount: lifecycleState === "absent" ? 0 : 1,
        trackReleaseCount: lifecycleState === "absent" ? 0 : 1,
        providerResultSha256: "f".repeat(64),
      })),
  );
  const execute = createGooglePlayReleaseLifecycleHandler({
    connections: {
      get: async () =>
        options.connection === undefined ? connection : options.connection,
    },
    listActions: async () => options.actions ?? [options.source ?? promotion],
    loadApplication: async () =>
      options.application === undefined
        ? { companyId, status: "active", configuration }
        : options.application,
    listPriorObservations: async () => options.prior ?? [],
    observe,
    recordEvidence:
      options.recordEvidence ??
      (async (evidence) => {
        recorded.push(evidence);
        return evidence;
      }),
    expectedManifestRevision: manifestRevision,
  });
  return { execute, observe, recorded };
}

describe("Google Play release lifecycle capability", () => {
  it("records published tester visibility as immutable superseding evidence", async () => {
    const previousEvidenceId = "18181818-1818-4818-8818-181818181818";
    const test = harness({
      prior: [
        {
          evidenceId: previousEvidenceId,
          observedAt: "2026-09-10T10:03:30.000Z",
        },
      ],
    });
    const progress = vi.fn(async () => undefined);
    await expect(
      test.execute({
        run,
        progress,
        isCancellationRequested: async () => false,
      }),
    ).resolves.toMatchObject({
      lifecycleState: "published",
      testerVisible: true,
      terminal: true,
      currentAtCapture: true,
      supersedesEvidenceId: previousEvidenceId,
    });
    expect(test.recorded).toHaveLength(1);
    expect(test.recorded[0]).toMatchObject({
      source: "google-play-mcp:release-lifecycle",
      applicationId,
      artifactId,
      causationId: promotionActionId,
      content: {
        promotionActionId,
        lifecycleState: "published",
        testerVisible: true,
        supersedesEvidenceId: previousEvidenceId,
        currentAtCapture: true,
      },
    });
    expect(progress).toHaveBeenCalledTimes(2);
  });

  it("retains an out-of-order observation without superseding newer evidence", async () => {
    const test = harness({
      observedAt: "2026-09-10T10:03:30.000Z",
      lifecycleState: "in_review",
      prior: [
        {
          evidenceId: "19191919-1919-4919-8919-191919191919",
          observedAt: "2026-09-10T10:05:00.000Z",
        },
      ],
    });
    await expect(
      test.execute({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).resolves.toMatchObject({
      lifecycleState: "in_review",
      currentAtCapture: false,
      supersedesEvidenceId: null,
    });
    expect(test.recorded[0]?.content).toMatchObject({
      currentAtCapture: false,
      supersedesEvidenceId: null,
    });
  });

  it("refuses a stale promotion digest before provider access", async () => {
    const test = harness({
      source: { ...promotion, requestSha256: "0".repeat(64) },
    });
    await expect(
      test.execute({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toThrow(/exact reconciled match/i);
    expect(test.recorded).toHaveLength(0);
    expect(test.observe).not.toHaveBeenCalled();
  });

  it("records delayed provider propagation as lower-confidence no-data", async () => {
    const test = harness({ lifecycleState: "absent" });
    await test.execute({
      run,
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    });
    expect(test.recorded[0]).toMatchObject({
      confidence: 0.5,
      content: {
        lifecycleState: "absent",
        dataState: "no_data",
        testerVisible: false,
      },
    });
  });

  it.each([
    ["missing application", { application: null }],
    ["missing connection", { connection: null }],
    ["disabled connection", { connection: { ...connection, enabled: false } }],
    [
      "unhealthy connection",
      {
        connection: {
          ...connection,
          health: { ...connection.health, status: "unavailable" as const },
        },
      },
    ],
    [
      "missing lifecycle capability",
      { connection: { ...connection, capabilities: [] } },
    ],
    [
      "missing publisher scope",
      { connection: { ...connection, grantedScopes: [] } },
    ],
    [
      "malformed provider identity",
      { connection: { ...connection, accountIdentity: "not-an-identity" } },
    ],
  ])("refuses %s before provider access", async (_, options) => {
    const test = harness(options);
    await expect(
      test.execute({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toThrow(/not found|not authorized/i);
    expect(test.observe).not.toHaveBeenCalled();
    expect(test.recorded).toHaveLength(0);
  });

  it("refuses a missing source promotion", async () => {
    const test = harness({ actions: [] });
    await expect(
      test.execute({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toThrow(/exact reconciled match/i);
    expect(test.observe).not.toHaveBeenCalled();
  });

  it("refuses a changed source provider reference", async () => {
    const test = harness({
      source: { ...promotion, providerReference: `${packageName}:beta:239` },
    });
    await expect(
      test.execute({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toThrow(/exact reconciled match/i);
    expect(test.observe).not.toHaveBeenCalled();
  });

  it("classifies a permanent provider contract failure as non-retryable", async () => {
    const test = harness({
      observe: async () => {
        throw new GooglePlayMcpError("bad response", "contract", false);
      },
    });
    await expect(
      test.execute({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toMatchObject({ name: "NonRetryableAgentError" });
    expect(test.recorded).toHaveLength(0);
  });

  it("preserves retryable provider failures", async () => {
    const failure = new GooglePlayMcpError(
      "temporarily unavailable",
      "provider",
      true,
    );
    const test = harness({
      observe: async () => {
        throw failure;
      },
    });
    await expect(
      test.execute({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toBe(failure);
    expect(test.recorded).toHaveLength(0);
  });

  it("selects the newest prior observation before creating supersession", async () => {
    const newestEvidenceId = "20202020-2020-4020-8020-202020202020";
    const test = harness({
      prior: [
        {
          evidenceId: "21212121-2121-4121-8121-212121212121",
          observedAt: "2026-09-10T10:01:00.000Z",
        },
        {
          evidenceId: newestEvidenceId,
          observedAt: "2026-09-10T10:03:45.000Z",
        },
      ],
    });
    await expect(
      test.execute({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).resolves.toMatchObject({ supersedesEvidenceId: newestEvidenceId });
  });

  it("falls back to the source correlation when the run has none", async () => {
    const test = harness();
    await test.execute({
      run: { ...run, correlationId: null },
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    });
    expect(test.recorded[0]?.correlationId).toBe(campaignId);
  });

  it("falls back to the run id when no earlier correlation exists", async () => {
    const test = harness({ source: { ...promotion, correlationId: null } });
    await test.execute({
      run: { ...run, correlationId: null },
      progress: async () => undefined,
      isCancellationRequested: async () => false,
    });
    expect(test.recorded[0]?.correlationId).toBe(run.id);
  });

  it("propagates evidence persistence failure without reporting completion", async () => {
    const failure = new Error("evidence store unavailable");
    const progress = vi.fn(async () => undefined);
    const test = harness({
      recordEvidence: async () => {
        throw failure;
      },
    });
    await expect(
      test.execute({
        run,
        progress,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toBe(failure);
    expect(progress).toHaveBeenCalledOnce();
  });

  it.each([
    ["wrong company", { companyId: "23232323-2323-4323-8323-232323232323" }],
    ["inactive application", { status: "paused" }],
    [
      "wrong configured package",
      {
        configuration: ApplicationConfigurationSchema.parse({
          ...configuration,
          stores: {
            ...configuration.stores,
            googlePlayPackage: "com.example.other",
          },
        }),
      },
    ],
  ])("refuses an application with %s", async (_, override) => {
    const test = harness({
      application: {
        companyId,
        status: "active",
        configuration,
        ...override,
      },
    });
    await expect(
      test.execute({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toThrow(/not authorized/i);
    expect(test.observe).not.toHaveBeenCalled();
  });

  it.each([
    ["wrong id", { id: "24242424-2424-4424-8424-242424242424" }],
    ["wrong company", { companyId: "25252525-2525-4525-8525-252525252525" }],
    [
      "wrong application",
      { applicationId: "26262626-2626-4626-8626-262626262626" },
    ],
    ["portfolio scope", { scope: "portfolio" as const }],
    ["wrong provider", { provider: "app-store-connect" as const }],
    ["stale manifest", { manifestRevision: "stale-manifest" }],
    [
      "wrong package identity",
      { accountIdentity: "applications/com.example.other" },
    ],
  ])("refuses a connection with %s", async (_, override) => {
    const test = harness({ connection: { ...connection, ...override } });
    await expect(
      test.execute({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toThrow(/not authorized/i);
    expect(test.observe).not.toHaveBeenCalled();
  });

  it.each([
    ["wrong company", { companyId: "27272727-2727-4727-8727-272727272727" }],
    [
      "wrong application",
      { applicationId: "28282828-2828-4828-8828-282828282828" },
    ],
    ["not succeeded", { status: "failed" as const }],
    ["wrong capability", { capability: "store.measure.collect.google_play" }],
    ["malformed request", { request: {} as JsonValue }],
  ])("refuses a source action with %s", async (_, override) => {
    const test = harness({ source: { ...promotion, ...override } });
    await expect(
      test.execute({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toThrow(/exact reconciled match/i);
    expect(test.observe).not.toHaveBeenCalled();
  });
});
