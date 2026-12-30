import { describe, expect, it } from "vitest";
import {
  CampaignIdSchema,
  CampaignSchema,
  ReleaseArtifactSchema,
  type Campaign,
  type ReleaseArtifact,
} from "@lantern/contracts";
import { evaluateReleaseCampaignReadiness } from "../src/release-readiness.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const campaignId = "22222222-2222-4222-8222-222222222222";

function application() {
  return {
    id: applicationId,
    status: "active" as const,
    controls: { externalActionsEnabled: true, publishingEnabled: true },
    stores: {
      appleAppId: "1234567890",
      googlePlayPackage: "com.example.spore",
    },
    packageIdentifiers: {
      iosBundleId: "com.example.spore",
      androidPackageName: "com.example.spore",
    },
  };
}

function campaign(): Campaign {
  return CampaignSchema.parse({
    id: campaignId,
    applicationId,
    name: "Release 2.4",
    status: "active",
    version: 1,
    brief: {
      objective: "Ship a measured release",
      audience: "Active growers",
      message: "A more reliable grow journal",
      offer: null,
      constraints: [],
    },
    opportunityIds: ["33333333-3333-4333-8333-333333333333"],
    hypothesisIds: ["44444444-4444-4444-8444-444444444444"],
    experimentIds: [],
    startsAt: "2026-09-10T00:00:00.000Z",
    endsAt: "2026-09-20T00:00:00.000Z",
    deliverables: [
      deliverable(
        "55555555-5555-4555-8555-555555555555",
        "store",
        "Store listing",
      ),
      deliverable(
        "66666666-6666-4666-8666-666666666666",
        "social",
        "Launch post",
      ),
    ],
    templateSource: null,
    createdBy: "operator-1",
    createdAt: "2026-09-10T00:00:00.000Z",
    updatedAt: "2026-09-10T00:00:00.000Z",
  });
}

function deliverable(id: string, channel: "store" | "social", name: string) {
  return {
    id,
    applicationId,
    campaignId,
    name,
    channel,
    format: channel === "store" ? "listing" : "post",
    brief: "Approved release material",
    risk: "medium",
    distribution: {
      destination:
        channel === "store" ? "google-play:production" : "social:organic",
      locale: "en-US",
      scheduledAt: "2026-09-11T08:00:00.000Z",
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
    assetId: "77777777-7777-4777-8777-777777777777",
    assetRevisionId: "88888888-8888-4888-8888-888888888888",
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
  };
}

function artifact(): ReleaseArtifact {
  return ReleaseArtifactSchema.parse({
    id: "99999999-9999-4999-8999-999999999999",
    applicationId,
    campaignId,
    platform: "google_play",
    kind: "aab",
    version: "2.4.0",
    build: "240",
    downloadUrl: "https://ci.example/releases/spore.aab",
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
      verifiedAt: "2026-09-10T01:00:00.000Z",
      verifiedBy: "operator-1",
    },
    createdBy: "ci",
    createdAt: "2026-09-10T00:00:00.000Z",
    updatedAt: "2026-09-10T01:00:00.000Z",
  });
}

describe("evaluateReleaseCampaignReadiness", () => {
  it("binds a ready submission to the exact verified artifact and target", () => {
    const result = evaluateReleaseCampaignReadiness({
      application: application(),
      campaign: campaign(),
      artifact: artifact(),
    });

    expect(result).toMatchObject({
      artifactRevision: 2,
      artifactSha256: "b".repeat(64),
      target: {
        externalAppId: "com.example.spore",
        packageIdentifier: "com.example.spore",
      },
      submission: { ready: true, issues: [] },
      promotion: { ready: true, issues: [] },
    });
    expect(result.channels).toEqual([
      { channel: "web", total: 0, ready: 0, blocked: 0 },
      { channel: "store", total: 1, ready: 1, blocked: 0 },
      { channel: "lifecycle", total: 0, ready: 0, blocked: 0 },
      { channel: "social", total: 1, ready: 1, blocked: 0 },
    ]);
  });

  it("fails closed for an unverified artifact and unready store work", () => {
    const inputCampaign = campaign();
    const result = evaluateReleaseCampaignReadiness({
      application: application(),
      campaign: {
        ...inputCampaign,
        deliverables: inputCampaign.deliverables.map((item) => ({
          ...item,
          readiness: { ...item.readiness, state: "blocked" as const },
        })),
      },
      artifact: { ...artifact(), status: "unverified", verification: null },
    });

    expect(result.submission.ready).toBe(false);
    expect(result.submission.issues.map((item) => item.code)).toEqual([
      "artifact_not_verified",
      "store_deliverable_not_ready",
    ]);
    expect(result.promotion.ready).toBe(false);
    expect(result.promotion.issues).toHaveLength(2);
  });

  it("reports scope, controls, identity, and scheduling failures independently", () => {
    const inputCampaign = campaign();
    const result = evaluateReleaseCampaignReadiness({
      application: {
        ...application(),
        status: "paused",
        controls: { externalActionsEnabled: false, publishingEnabled: false },
        stores: { appleAppId: null, googlePlayPackage: "com.wrong.app" },
      },
      campaign: {
        ...inputCampaign,
        status: "paused",
        deliverables: inputCampaign.deliverables.map((item) => ({
          ...item,
          dueAt: null,
          distribution: { ...item.distribution, scheduledAt: null },
        })),
      },
      artifact: {
        ...artifact(),
        campaignId: CampaignIdSchema.parse(
          "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        ),
      },
    });

    expect(result.target).toBeNull();
    expect(result.submission.issues.map((item) => item.code)).toEqual([
      "application_not_active",
      "external_actions_disabled",
      "publishing_disabled",
      "campaign_not_active",
      "artifact_scope_mismatch",
      "store_identity_mismatch",
    ]);
    expect(result.promotion.issues.map((item) => item.code)).toEqual([
      "promotion_deliverable_unscheduled",
      "promotion_deliverable_unscheduled",
    ]);
  });

  it("requires an Apple app ID and bundle ID without comparing unlike identifiers", () => {
    const result = evaluateReleaseCampaignReadiness({
      application: {
        ...application(),
        stores: { appleAppId: "1234567890", googlePlayPackage: null },
      },
      campaign: campaign(),
      artifact: { ...artifact(), platform: "apple_app_store", kind: "ipa" },
    });

    expect(result.target).toEqual({
      externalAppId: "1234567890",
      packageIdentifier: "com.example.spore",
    });
    expect(result.submission.ready).toBe(true);
  });
});
