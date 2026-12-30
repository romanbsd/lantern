import { ReleaseArtifactIdSchema } from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import { GooglePlayMcpError } from "@lantern/adapters";
import { SecretResolutionError } from "@lantern/config";
import type {
  Evidence,
  ExternalAction,
  IntegrationConnection,
  JsonValue,
} from "@lantern/company-model";
import {
  IntegrationConnectionIdSchema,
  ApplicationConfigurationSchema,
  CampaignSchema,
  GooglePlayOpenTestingActionRequestSchema,
  type GooglePlayOpenTestingResult,
  GooglePlayReleaseSubmissionActionRequestSchema,
  ReleaseArtifactSchema,
  googlePlayEditCommitScope,
  googlePlayMcpAdapterRevision,
  googlePlayMcpProvider,
  googlePlayOpenTestingPromotionCapability,
  googlePlayPublisherScope,
  googlePlayReleaseSubmissionCapability,
  googlePlayTrackWriteScope,
} from "@lantern/contracts";
import { evaluateReleaseCampaignReadiness } from "@lantern/core";
import { canonicalSha256 } from "@lantern/db";
import { createGooglePlayOpenTestingActionAdapter } from "../src/google-play-open-testing-actions.js";

const companyId = "11111111-1111-4111-8111-111111111111";
const applicationId = "22222222-2222-4222-8222-222222222222";
const connectionId = IntegrationConnectionIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);
const campaignId = "44444444-4444-4444-8444-444444444444";
const artifactId = ReleaseArtifactIdSchema.parse(
  "55555555-5555-4555-8555-555555555555",
);
const sourceActionId = "66666666-6666-4666-8666-666666666666";
const packageName = "com.example.spore";

const configuration = ApplicationConfigurationSchema.parse({
  productSummary: "Private microdosing journal",
  platforms: ["android"],
  packageIdentifiers: { iosBundleId: null, androidPackageName: packageName },
  stores: {
    appleAppId: null,
    googlePlayPackage: packageName,
    googlePlayOpenTestingTrack: "beta",
  },
  releaseArtifacts: { allowedDownloadHosts: ["ci.example"] },
});
const campaign = CampaignSchema.parse({
  id: campaignId,
  applicationId,
  name: "Release 2.4",
  status: "active" as const,
  version: 1,
  brief: {
    objective: "Ship a measured release",
    audience: "Active users",
    message: "A more reliable journal",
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
      id: "77777777-7777-4777-8777-777777777777",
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
      assetId: "88888888-8888-4888-8888-888888888888",
      assetRevisionId: "99999999-9999-4999-8999-999999999999",
      runId: null,
      externalActionId: null,
      version: 1,
      readiness: {
        state: "approved",
        issues: [],
        assetStatus: "approved",
        currentContentSha256: "a".repeat(64),
        linkedContentSha256: "a".repeat(64),
        approvalStatus: "approved",
        externalActionStatus: null,
      },
      createdAt: "2026-09-10T00:00:00.000Z",
      updatedAt: "2026-09-10T00:00:00.000Z",
    },
  ],
  templateSource: null,
  createdBy: "operator",
  createdAt: "2026-09-10T00:00:00.000Z",
  updatedAt: "2026-09-10T00:00:00.000Z",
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
  sha256: "b".repeat(64),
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
  revision: 2,
  verification: {
    artifactEvidenceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    testEvidenceIds: ["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"],
    observedSha256: "b".repeat(64),
    observedByteSize: 1024,
    verifiedAt: "2026-09-10T00:01:00.000Z",
    verifiedBy: "operator",
  },
  createdBy: "operator",
  createdAt: "2026-09-10T00:00:00.000Z",
  updatedAt: "2026-09-10T00:01:00.000Z",
});
const application = {
  id: applicationId,
  companyId,
  status: "active" as "active" | "paused",
  controls: {
    externalActionsEnabled: true,
    modelActionsEnabled: true,
    publishingEnabled: true,
  },
  configuration,
};
const readiness = evaluateReleaseCampaignReadiness({
  application: {
    id: applicationId,
    status: application.status,
    controls: application.controls,
    stores: configuration.stores,
    packageIdentifiers: configuration.packageIdentifiers,
  },
  campaign,
  artifact,
});
const connection: IntegrationConnection = {
  id: connectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-10T00:00:00.000Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: googlePlayMcpProvider,
  displayName: "Google Play MCP",
  capabilities: [googlePlayOpenTestingPromotionCapability],
  secretRef: "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
  grantedScopes: [
    googlePlayPublisherScope,
    googlePlayTrackWriteScope,
    googlePlayEditCommitScope,
  ],
  accountIdentity: `applications/${packageName}`,
  manifestRevision: googlePlayMcpAdapterRevision,
  enabled: true,
  health: { status: "healthy", code: null, message: null, retryAt: null },
  lastCheckedAt: "2026-09-10T00:00:00.000Z",
  updatedAt: "2026-09-10T00:00:00.000Z",
};
const sourceRequest = GooglePlayReleaseSubmissionActionRequestSchema.parse({
  connectionId,
  packageName,
  campaign,
  campaignSha256: canonicalSha256(campaign),
  artifact,
  artifactSha256: canonicalSha256(artifact),
  readiness,
  readinessSha256: canonicalSha256(readiness),
  track: "internal",
  releaseName: "2.4.0 (240)",
  releaseStatus: "draft",
});
const sourceAction: ExternalAction = {
  id: sourceActionId,
  type: "external_action",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-10T00:02:00.000Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  causationId: artifactId,
  correlationId: campaignId,
  provenance: [],
  runId: null,
  capability: googlePlayReleaseSubmissionCapability,
  riskClass: 3,
  status: "succeeded",
  request: sourceRequest as JsonValue,
  requestSha256: canonicalSha256(sourceRequest),
  idempotencyKey: "source-submission",
  approvalId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  providerReference: `${packageName}:internal:240`,
};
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
    actionId: sourceAction.id,
    requestSha256: sourceAction.requestSha256,
    providerReference: sourceAction.providerReference,
    track: "internal",
    versionCode: 240,
  },
  track: "beta",
  releaseName: "2.4.0 (240)",
  releaseStatus: "completed",
  releaseNotes: [{ language: "en-US", text: "Improved reliability." }],
  changesInReviewBehavior: "ERROR_IF_IN_REVIEW",
});
const action: ExternalAction = {
  ...sourceAction,
  id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
  capability: googlePlayOpenTestingPromotionCapability,
  status: "approved",
  request: request as JsonValue,
  requestSha256: canonicalSha256(request),
  idempotencyKey: "open-testing-1",
  approvalId: "12121212-1212-4212-8212-121212121212",
  providerReference: null,
};

function harness(
  source: ExternalAction = sourceAction,
  overrides: {
    application?:
      | (Omit<typeof application, "status"> & { status: "active" | "paused" })
      | null;
    connection?: IntegrationConnection | null;
    artifact?: typeof artifact | null;
    campaign?: typeof campaign | null;
    sourceActions?: readonly ExternalAction[];
    loadSecret?: () => string;
    promote?: () => Promise<GooglePlayOpenTestingResult>;
    recordEvidence?: (evidence: Evidence) => Promise<Evidence>;
  } = {},
) {
  const recorded: Evidence[] = [];
  const promote = vi.fn(async () => ({
    provider: "google-play-mcp" as const,
    observedAt: "2026-09-10T00:03:00.000Z",
    kind: "open_testing_promotion" as const,
    packageName,
    artifactId,
    artifactSha256: artifact.sha256,
    versionCode: 240,
    track: "beta",
    releaseName: "2.4.0 (240)",
    releaseStatus: "completed" as const,
    releaseNotes: [{ language: "en-US", text: "Improved reliability." }],
    lifecycleState: "in_review" as const,
    committedEditId: "edit-2",
    reconciled: true as const,
  }));
  const adapter = createGooglePlayOpenTestingActionAdapter({
    connections: {
      get: vi.fn(async () =>
        overrides.connection === undefined ? connection : overrides.connection,
      ),
    },
    artifacts: {
      get: vi.fn(async () =>
        overrides.artifact === undefined ? artifact : overrides.artifact,
      ),
    },
    sourceActions: {
      list: vi.fn(async () => overrides.sourceActions ?? [source]),
    },
    loadCampaign: vi.fn(async () =>
      overrides.campaign === undefined ? campaign : overrides.campaign,
    ),
    loadApplication: vi.fn(async () =>
      overrides.application === undefined ? application : overrides.application,
    ),
    loadSecret: vi.fn(overrides.loadSecret ?? (() => "service-account-json")),
    promote: overrides.promote ?? promote,
    recordEvidence: vi.fn(
      overrides.recordEvidence ??
        (async (evidence: Evidence) => {
          recorded.push(evidence);
          return evidence;
        }),
    ),
    now: () => new Date("2026-09-10T00:03:01.000Z"),
  });
  return { adapter, promote, recorded };
}

describe("Google Play open-testing external action", () => {
  it("rehydrates source authority and records reconciled lifecycle evidence", async () => {
    const test = harness();
    await expect(
      test.adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).resolves.toMatchObject({
      providerReference: `${packageName}:beta:240:in_review`,
      response: { evidenceId: expect.any(String), lifecycleState: "in_review" },
    });
    expect(test.promote).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({
          sourceSubmission: expect.objectContaining({
            actionId: sourceActionId,
          }),
        }),
        secretJson: "service-account-json",
      }),
    );
    expect(test.recorded).toHaveLength(1);
    expect(test.recorded[0]).toMatchObject({
      source: "google-play-mcp:open-testing-promotion",
      applicationId,
      artifactId,
      content: { lifecycleState: "in_review", versionCode: 240 },
    });
  });

  it("refuses a source submission whose status changed after approval", async () => {
    const test = harness({ ...sourceAction, status: "failed" });
    await expect(
      test.adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "stale_source_submission" });
    expect(test.promote).not.toHaveBeenCalled();
    expect(test.recorded).toHaveLength(0);
  });

  it("refuses a request whose approval digest no longer matches", async () => {
    const test = harness();
    await expect(
      test.adapter.execute({
        action: { ...action, requestSha256: "0".repeat(64) },
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "invalid_open_testing_request" });
    expect(test.promote).not.toHaveBeenCalled();
  });

  it("refuses an approval rebound to a different capability", async () => {
    const test = harness();
    await expect(
      test.adapter.execute({
        action: { ...action, capability: "release.promote.other" },
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "invalid_open_testing_scope" });
    expect(test.promote).not.toHaveBeenCalled();
  });

  it("refuses a malformed request before loading authoritative state", async () => {
    const test = harness();
    await expect(
      test.adapter.execute({
        action: { ...action, request: {} },
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "invalid_open_testing_request" });
    expect(test.promote).not.toHaveBeenCalled();
  });

  it("refuses execution when the authoritative application disappeared", async () => {
    const test = harness(sourceAction, { application: null });
    await expect(
      test.adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "open_testing_unauthorized" });
    expect(test.promote).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a paused application",
      {
        application: { ...application, status: "paused" as const },
      },
    ],
    [
      "disabled external actions",
      {
        application: {
          ...application,
          controls: { ...application.controls, externalActionsEnabled: false },
        },
      },
    ],
    [
      "a disabled connection",
      { connection: { ...connection, enabled: false } },
    ],
    [
      "an unhealthy connection",
      {
        connection: {
          ...connection,
          health: {
            ...connection.health,
            status: "unavailable" as const,
          },
        },
      },
    ],
    [
      "a malformed provider identity",
      { connection: { ...connection, accountIdentity: "not-json" } },
    ],
    [
      "a connection without edit-commit scope",
      {
        connection: {
          ...connection,
          grantedScopes: connection.grantedScopes.filter(
            (scope) => scope !== googlePlayEditCommitScope,
          ),
        },
      },
    ],
  ])("refuses %s at the execution authority boundary", async (_, overrides) => {
    const test = harness(sourceAction, overrides);
    await expect(
      test.adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "open_testing_unauthorized" });
    expect(test.promote).not.toHaveBeenCalled();
  });

  it("refuses execution when the authoritative artifact changed", async () => {
    const test = harness(sourceAction, {
      artifact: { ...artifact, revision: artifact.revision + 1 },
    });
    await expect(
      test.adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "stale_open_testing_release" });
    expect(test.promote).not.toHaveBeenCalled();
  });

  it("refuses execution when the source submission disappeared", async () => {
    const test = harness(sourceAction, { sourceActions: [] });
    await expect(
      test.adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "stale_source_submission" });
    expect(test.promote).not.toHaveBeenCalled();
  });

  it("classifies missing credentials as a permanent refusal", async () => {
    const test = harness(sourceAction, {
      loadSecret: () => {
        throw new SecretResolutionError(
          "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
          "missing",
          "missing",
        );
      },
    });
    await expect(
      test.adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      code: "credential_unavailable",
      retryable: false,
    });
    expect(test.promote).not.toHaveBeenCalled();
  });

  it("preserves provider reconciliation uncertainty", async () => {
    const test = harness(sourceAction, {
      promote: async () => {
        throw new GooglePlayMcpError(
          "commit response was lost",
          "reconciliation_required",
          false,
        );
      },
    });
    await expect(
      test.adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      code: "google_play_mcp_reconciliation_required",
      retryable: false,
      outcomeUnknown: true,
    });
  });

  it("does not relabel unexpected provider errors", async () => {
    const unexpected = new Error("unexpected provider failure");
    const test = harness(sourceAction, {
      promote: async () => {
        throw unexpected;
      },
    });
    await expect(
      test.adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toBe(unexpected);
  });

  it("marks an accepted promotion uncertain when evidence persistence fails", async () => {
    const test = harness(sourceAction, {
      recordEvidence: async () => {
        throw new Error("database unavailable");
      },
    });
    await expect(
      test.adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      code: "open_testing_evidence_persistence_failed",
      retryable: false,
      outcomeUnknown: true,
    });
    expect(test.promote).toHaveBeenCalledOnce();
  });
});
