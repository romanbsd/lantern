import { describe, expect, it, vi } from "vitest";
import type {
  ExternalAction,
  IntegrationConnection,
} from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  CampaignSchema,
  ReleaseArtifactSchema,
  googlePlayBundleUploadScope,
  googlePlayEditCommitScope,
  googlePlayMcpAdapterRevision,
  googlePlayMcpProvider,
  googlePlayPublisherScope,
  googlePlayOpenTestingPromotionCapability,
  googlePlayReleaseSubmissionCapability,
  googlePlayTrackWriteScope,
  type OperatorApplication,
} from "@lantern/contracts";
import type {
  ApplicationStore,
  AssetApprovalStore,
  CampaignStore,
  IntegrationConnectionStore,
  ReleaseArtifactStore,
} from "@lantern/db";
import type { ExternalActionCommandStore } from "../src/operator-command-service.js";
import { OperatorCommandService } from "../src/operator-command-service.js";

const companyId = "11111111-1111-4111-8111-111111111111";
const applicationId = "22222222-2222-4222-8222-222222222222";
const connectionId = "33333333-3333-4333-8333-333333333333";
const campaignId = "44444444-4444-4444-8444-444444444444";
const artifactId = "55555555-5555-4555-8555-555555555555";
const packageName = "com.example.spore";
const configuration = ApplicationConfigurationSchema.parse({
  productSummary: "Private journal",
  platforms: ["android"],
  packageIdentifiers: { iosBundleId: null, androidPackageName: packageName },
  stores: {
    appleAppId: null,
    googlePlayPackage: packageName,
    googlePlayOpenTestingTrack: "beta",
  },
  releaseArtifacts: { allowedDownloadHosts: ["ci.example"] },
});
const application: OperatorApplication = {
  id: applicationId,
  slug: "spore",
  name: "Spore",
  status: "active",
  defaultMonthlyBudgetMicros: "1000000",
  timezone: "UTC",
  createdAt: "2026-09-10T00:00:00.000Z",
  updatedAt: "2026-09-10T00:00:00.000Z",
  controls: {
    modelActionsEnabled: true,
    externalActionsEnabled: true,
    publishingEnabled: true,
  },
  configuration,
};
const campaign = CampaignSchema.parse({
  id: campaignId,
  applicationId,
  name: "Release 2.4",
  status: "active",
  version: 1,
  brief: {
    objective: "Ship",
    audience: "Users",
    message: "Reliable journaling",
    offer: null,
    constraints: [],
  },
  opportunityIds: ["66666666-6666-4666-8666-666666666666"],
  hypothesisIds: ["77777777-7777-4777-8777-777777777777"],
  experimentIds: [],
  startsAt: null,
  endsAt: null,
  deliverables: [
    {
      id: "88888888-8888-4888-8888-888888888888",
      applicationId,
      campaignId,
      name: "Store release",
      channel: "store",
      format: "release",
      brief: "Approved release",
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
      assetId: "99999999-9999-4999-8999-999999999999",
      assetRevisionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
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
  downloadUrl: "https://ci.example/app.aab",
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
    artifactEvidenceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    testEvidenceIds: ["cccccccc-cccc-4ccc-8ccc-cccccccccccc"],
    observedSha256: "b".repeat(64),
    observedByteSize: 1024,
    verifiedAt: "2026-09-10T00:01:00.000Z",
    verifiedBy: "operator",
  },
  createdBy: "operator",
  createdAt: "2026-09-10T00:00:00.000Z",
  updatedAt: "2026-09-10T00:01:00.000Z",
});
const connection: IntegrationConnection = {
  id: connectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-10T00:00:00.000Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: googlePlayMcpProvider,
  displayName: "Google Play MCP",
  capabilities: [
    googlePlayReleaseSubmissionCapability,
    googlePlayOpenTestingPromotionCapability,
  ],
  secretRef: "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
  grantedScopes: [
    googlePlayPublisherScope,
    googlePlayBundleUploadScope,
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

function service(
  allowedArtifact = artifact,
  existingActions: readonly ExternalAction[] = [],
) {
  const propose = vi.fn(async (action: ExternalAction) => action);
  const externalActions = {
    propose,
    list: vi.fn(async () => existingActions),
  } as unknown as ExternalActionCommandStore;
  const applications = {
    list: vi.fn(async () => [application]),
    companyId: vi.fn(async () => companyId),
  } as unknown as ApplicationStore;
  const connections = {
    get: vi.fn(async () => connection),
  } as unknown as IntegrationConnectionStore;
  const campaigns = {
    snapshot: vi.fn(async () => ({ campaigns: [campaign] })),
  } as unknown as CampaignStore;
  const artifacts = {
    get: vi.fn(async () => allowedArtifact),
  } as unknown as ReleaseArtifactStore;
  return {
    propose,
    commands: new OperatorCommandService(
      applications,
      {} as AssetApprovalStore,
      externalActions,
      vi.fn(async () => undefined),
      undefined,
      connections,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      campaigns,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      artifacts,
    ),
  };
}

describe("Google Play release submission command", () => {
  it("stages an exact readiness-bound risk-class-3 approval", async () => {
    const test = service();
    await expect(
      test.commands.proposeGooglePlayReleaseSubmission(
        applicationId,
        {
          connectionId,
          campaignId,
          artifactId,
          track: "internal",
          requestId: "release-submission-1",
        },
        "operator",
      ),
    ).resolves.toMatchObject({
      capability: googlePlayReleaseSubmissionCapability,
      riskClass: 3,
      status: "pending_approval",
      request: {
        packageName,
        campaign,
        artifact,
        track: "internal",
        releaseStatus: "draft",
      },
    });
    expect(test.propose).toHaveBeenCalledOnce();
    expect(test.propose.mock.calls[0]![0]).toMatchObject({
      idempotencyKey: `google-play-release-submission:${connectionId}:release-submission-1`,
      requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });

  it("returns the existing action when an ambiguous proposal is retried", async () => {
    const first = service();
    const action = await first.commands.proposeGooglePlayReleaseSubmission(
      applicationId,
      {
        connectionId,
        campaignId,
        artifactId,
        track: "internal",
        requestId: "release-submission-retry",
      },
      "operator",
    );
    const retry = service(artifact, [action]);

    await expect(
      retry.commands.proposeGooglePlayReleaseSubmission(
        applicationId,
        {
          connectionId,
          campaignId,
          artifactId,
          track: "internal",
          requestId: "release-submission-retry",
        },
        "operator",
      ),
    ).resolves.toBe(action);
    expect(retry.propose).not.toHaveBeenCalled();
  });

  it("refuses a non-current artifact before creating an approval", async () => {
    const test = service({ ...artifact, status: "rejected" });
    await expect(
      test.commands.proposeGooglePlayReleaseSubmission(
        applicationId,
        {
          connectionId,
          campaignId,
          artifactId,
          track: "internal",
          requestId: "release-submission-2",
        },
        "operator",
      ),
    ).rejects.toThrow(/cannot submit/i);
    expect(test.propose).not.toHaveBeenCalled();
  });
});

describe("Google Play open-testing promotion command", () => {
  async function succeededSubmission(): Promise<ExternalAction> {
    const seed = service();
    const staged = await seed.commands.proposeGooglePlayReleaseSubmission(
      applicationId,
      {
        connectionId,
        campaignId,
        artifactId,
        track: "internal",
        requestId: "release-submission-for-open-testing",
      },
      "operator",
    );
    return {
      ...staged,
      status: "succeeded",
      providerReference: `${packageName}:internal:240`,
    };
  }

  it("binds source submission, notes, track, and review policy to approval", async () => {
    const source = await succeededSubmission();
    const test = service(artifact, [source]);

    await expect(
      test.commands.proposeGooglePlayOpenTesting(
        applicationId,
        {
          connectionId,
          campaignId,
          artifactId,
          releaseNotes: [
            {
              language: "en-US",
              text: "Improved reminders and reliability.",
            },
          ],
          allowInReviewReplacement: false,
          requestId: "open-testing-promotion-1",
        },
        "operator",
      ),
    ).resolves.toMatchObject({
      capability: googlePlayOpenTestingPromotionCapability,
      riskClass: 3,
      status: "pending_approval",
      causationId: source.id,
      request: {
        track: "beta",
        releaseStatus: "completed",
        changesInReviewBehavior: "ERROR_IF_IN_REVIEW",
        sourceSubmission: {
          actionId: source.id,
          versionCode: 240,
        },
      },
    });
    expect(test.propose).toHaveBeenCalledOnce();
  });

  it("refuses promotion without a reconciled source submission", async () => {
    const test = service();
    await expect(
      test.commands.proposeGooglePlayOpenTesting(
        applicationId,
        {
          connectionId,
          campaignId,
          artifactId,
          releaseNotes: [{ language: "en-US", text: "Release notes" }],
          requestId: "open-testing-promotion-2",
        },
        "operator",
      ),
    ).rejects.toThrow(/reconciled Google Play draft submission/i);
    expect(test.propose).not.toHaveBeenCalled();
  });

  it("binds explicit cancellation of an existing review to the approval", async () => {
    const source = await succeededSubmission();
    const test = service(artifact, [source]);
    const promoted = await test.commands.proposeGooglePlayOpenTesting(
      applicationId,
      {
        connectionId,
        campaignId,
        artifactId,
        releaseNotes: [{ language: "en-US", text: "Release notes" }],
        allowInReviewReplacement: true,
        requestId: "open-testing-promotion-replace-review",
      },
      "operator",
    );
    expect(promoted.request).toMatchObject({
      changesInReviewBehavior: "CANCEL_IN_REVIEW_AND_SUBMIT",
    });
  });
});
