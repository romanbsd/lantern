import { describe, expect, it, vi } from "vitest";
import type {
  Evidence,
  ExternalAction,
  IntegrationConnection,
  JsonValue,
} from "@lantern/company-model";
import {
  ReleaseArtifactIdSchema,
  ApplicationConfigurationSchema,
  CampaignSchema,
  GooglePlayReleaseSubmissionActionRequestSchema,
  ReleaseArtifactSchema,
  googlePlayBundleUploadScope,
  googlePlayEditCommitScope,
  googlePlayListingCollectionCapability,
  googlePlayMcpAdapterRevision,
  googlePlayMcpProvider,
  googlePlayPublisherScope,
  googlePlayReleaseSubmissionCapability,
  googlePlayTrackWriteScope,
} from "@lantern/contracts";
import { evaluateReleaseCampaignReadiness } from "@lantern/core";
import { canonicalSha256 } from "@lantern/db";
import { GooglePlayMcpError } from "@lantern/adapters";
import { SecretResolutionError } from "@lantern/config";
import type { ExternalActionExecutionError } from "../src/external-action-runtime.js";
import { createGooglePlayReleaseSubmissionActionAdapter } from "../src/google-play-release-submission-actions.js";
import { ReleaseArtifactMaterializationError } from "../src/release-artifact-materializer.js";

const companyId = "11111111-1111-4111-8111-111111111111";
const applicationId = "22222222-2222-4222-8222-222222222222";
const connectionId = "33333333-3333-4333-8333-333333333333";
const campaignId = "44444444-4444-4444-8444-444444444444";
const artifactId = ReleaseArtifactIdSchema.parse(
  "55555555-5555-4555-8555-555555555555",
);
const packageName = "com.example.spore";
const configuration = ApplicationConfigurationSchema.parse({
  productSummary: "Private microdosing journal",
  platforms: ["android"],
  packageIdentifiers: { iosBundleId: null, androidPackageName: packageName },
  stores: { appleAppId: null, googlePlayPackage: packageName },
  releaseArtifacts: { allowedDownloadHosts: ["ci.example"] },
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
const application = {
  id: applicationId,
  companyId,
  status: "active" as const,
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
  traceId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: googlePlayMcpProvider as typeof googlePlayMcpProvider,
  displayName: "Google Play MCP",
  capabilities: [
    googlePlayListingCollectionCapability,
    googlePlayReleaseSubmissionCapability,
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

function action(): ExternalAction {
  const request = GooglePlayReleaseSubmissionActionRequestSchema.parse({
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
  return {
    id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    type: "external_action",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-10T00:02:00.000Z",
    createdBy: { kind: "human", id: "operator" },
    traceId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    causationId: artifactId,
    correlationId: campaignId,
    provenance: [],
    runId: null,
    capability: googlePlayReleaseSubmissionCapability,
    riskClass: 3,
    status: "approved",
    request: request as JsonValue,
    requestSha256: canonicalSha256(request),
    idempotencyKey: "google-play-release-submission-1",
    approvalId: "12121212-1212-4212-8212-121212121212",
    providerReference: null,
  };
}

function harness(currentArtifact = artifact) {
  const recorded: Evidence[] = [];
  const submit = vi.fn(async () => ({
    provider: googlePlayMcpProvider as typeof googlePlayMcpProvider,
    observedAt: "2026-09-10T00:03:00.000Z",
    kind: "release_submission" as const,
    packageName,
    artifactId,
    artifactSha256: artifact.sha256,
    artifactByteSize: artifact.byteSize,
    track: "internal",
    releaseName: "2.4.0 (240)",
    releaseStatus: "draft" as const,
    versionCode: 240,
    committedEditId: "edit-1",
    reconciled: true as const,
  }));
  const getConnection = vi.fn(async () => connection);
  const getArtifact = vi.fn(async () => currentArtifact);
  const loadCampaign = vi.fn(async () => campaign);
  const loadApplication = vi.fn(
    async (): Promise<typeof application | null> => application,
  );
  const loadSecret = vi.fn(() => "service-account-json");
  const recordEvidence = vi.fn(
    async (evidence: Evidence): Promise<Evidence> => {
      recorded.push(evidence);
      return evidence;
    },
  );
  const dependencies = {
    connections: { get: getConnection },
    artifacts: { get: getArtifact },
    loadCampaign,
    loadApplication,
    loadSecret,
    submit,
    recordEvidence,
    now: () => new Date("2026-09-10T00:03:01.000Z"),
  };
  return {
    recorded,
    submit,
    dependencies,
    adapter: createGooglePlayReleaseSubmissionActionAdapter(dependencies),
  };
}

describe("Google Play release submission external action", () => {
  it("rehydrates exact authority and persists reconciled submission evidence", async () => {
    const test = harness();
    const approved = action();
    await expect(
      test.adapter.execute({
        action: approved,
        idempotencyKey: approved.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).resolves.toMatchObject({
      providerReference: `${packageName}:internal:240`,
      response: { kind: "release_submission", evidenceId: expect.any(String) },
    });
    expect(test.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({ artifact, campaign }),
        secretJson: "service-account-json",
        allowedDownloadHosts: ["ci.example"],
      }),
    );
    expect(test.recorded).toHaveLength(1);
    expect(test.recorded[0]).toMatchObject({
      source: "google-play-mcp:release-submission",
      applicationId,
      artifactId,
      causationId: approved.id,
      content: { versionCode: 240, reconciled: true },
    });
  });

  it("refuses a changed artifact before provider or credential access", async () => {
    const test = harness({ ...artifact, revision: artifact.revision + 1 });
    const approved = action();
    await expect(
      test.adapter.execute({
        action: approved,
        idempotencyKey: approved.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "stale_release_submission" });
    expect(test.submit).not.toHaveBeenCalled();
    expect(test.recorded).toHaveLength(0);
  });

  it("refuses tampered requests and missing runtime authority", async () => {
    const test = harness();
    const tampered = { ...action(), requestSha256: "f".repeat(64) };
    await expect(
      test.adapter.execute({
        action: tampered,
        idempotencyKey: tampered.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "invalid_release_submission_request" });

    test.dependencies.loadApplication.mockResolvedValueOnce(null);
    const approved = action();
    await expect(
      test.adapter.execute({
        action: approved,
        idempotencyKey: approved.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "release_submission_unauthorized" });
    expect(test.submit).not.toHaveBeenCalled();
  });

  it("maps unavailable credentials and artifact downloads without provider replay", async () => {
    const approved = action();
    const credentialTest = harness();
    credentialTest.dependencies.loadSecret.mockImplementationOnce(() => {
      throw new SecretResolutionError(
        "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
        "missing",
        "missing",
      );
    });
    await expect(
      credentialTest.adapter.execute({
        action: approved,
        idempotencyKey: approved.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "credential_unavailable" });

    const downloadTest = harness();
    downloadTest.submit.mockRejectedValueOnce(
      new ReleaseArtifactMaterializationError(
        "download failed",
        "download_failed",
        true,
      ),
    );
    await expect(
      downloadTest.adapter.execute({
        action: approved,
        idempotencyKey: approved.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject<Partial<ExternalActionExecutionError>>({
      code: "release_artifact_download_failed",
      retryable: true,
      outcomeUnknown: false,
    });
  });

  it("marks post-commit provider and evidence failures for reconciliation", async () => {
    const approved = action();
    const providerTest = harness();
    providerTest.submit.mockRejectedValueOnce(
      new GooglePlayMcpError(
        "readback failed",
        "reconciliation_required",
        false,
      ),
    );
    await expect(
      providerTest.adapter.execute({
        action: approved,
        idempotencyKey: approved.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ outcomeUnknown: true, retryable: false });

    const evidenceTest = harness();
    evidenceTest.dependencies.recordEvidence.mockRejectedValueOnce(
      new Error("database unavailable"),
    );
    await expect(
      evidenceTest.adapter.execute({
        action: approved,
        idempotencyKey: approved.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      code: "release_submission_evidence_persistence_failed",
      outcomeUnknown: true,
    });
  });
});
