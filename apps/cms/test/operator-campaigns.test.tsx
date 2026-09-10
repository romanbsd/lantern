/// <reference lib="dom" />

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApplicationCampaigns } from "@lantern/db";
import {
  ApplicationConfigurationSchema,
  CampaignSchema,
  ReleaseArtifactSchema,
  ReleaseCampaignReadinessSchema,
} from "@lantern/contracts";
import { OperatorCampaigns } from "../src/components/OperatorCampaigns.js";
import CampaignsPage from "../src/app/(operator)/applications/[applicationId]/campaigns/page.js";

const {
  applicationCampaigns,
  applicationSetup,
  requireOperatorUser,
  notFound,
} = vi.hoisted(() => ({
  applicationCampaigns: vi.fn(),
  applicationSetup: vi.fn(),
  requireOperatorUser: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({
  notFound,
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternDashboardStore: () => ({ applicationCampaigns, applicationSetup }),
}));

const applicationId = "11111111-1111-4111-8111-111111111111";
const secretDeliverableBrief = '{"secret":"do-not-dump-the-brief"}';
const secretMessage = "INTERNAL_MESSAGE_DO_NOT_DUMP";

const blockedCampaign = CampaignSchema.parse({
  id: "71111111-1111-4111-8111-111111111111",
  applicationId,
  name: "Autumn launch",
  status: "active",
  version: 2,
  brief: {
    objective: "Increase qualified activation",
    audience: "New growers",
    message: secretMessage,
    offer: null,
    constraints: ["No unsupported claims"],
  },
  opportunityIds: ["73333333-3333-4333-8333-333333333333"],
  hypothesisIds: ["74444444-4444-4444-8444-444444444444"],
  experimentIds: [],
  startsAt: null,
  endsAt: null,
  deliverables: [
    {
      id: "75555555-5555-4555-8555-555555555555",
      applicationId,
      campaignId: "71111111-1111-4111-8111-111111111111",
      name: "Store listing",
      channel: "store",
      format: "listing",
      brief: secretDeliverableBrief,
      risk: "medium",
      distribution: {
        destination: "google-play:production",
        locale: "en-US",
        scheduledAt: null,
        notes: "",
      },
      targetMetric: {
        metricKey: "store_conversion",
        direction: "increase",
        baseline: 0.2,
        target: 0.24,
        unit: "ratio",
      },
      dueAt: null,
      assetId: "76666666-6666-4666-8666-666666666666",
      assetRevisionId: "77777777-7777-4777-8777-777777777777",
      runId: null,
      externalActionId: null,
      version: 1,
      readiness: {
        state: "blocked",
        issues: ["The asset failed review or approval"],
        assetStatus: "quality_rejected",
        currentContentSha256: "a".repeat(64),
        linkedContentSha256: "a".repeat(64),
        approvalStatus: "rejected",
        externalActionStatus: null,
      },
      createdAt: "2026-09-06T00:00:00.000Z",
      updatedAt: "2026-09-06T00:00:00.000Z",
    },
  ],
  templateSource: null,
  createdBy: "operator-1",
  createdAt: "2026-09-06T00:00:00.000Z",
  updatedAt: "2026-09-06T00:01:00.000Z",
});

const emptyCampaigns: ApplicationCampaigns = {
  id: applicationId,
  name: "Spore",
  configuration: ApplicationConfigurationSchema.parse({
    productSummary: "Private journal",
  }),
  campaigns: [],
  templates: { publicTemplates: [], applicationTemplates: [] },
  releaseArtifacts: [],
  releaseReadiness: [],
  releaseActions: [],
};

const populatedCampaigns: ApplicationCampaigns = {
  ...emptyCampaigns,
  campaigns: [blockedCampaign],
  releaseArtifacts: [
    ReleaseArtifactSchema.parse({
      id: "78888888-8888-4888-8888-888888888888",
      applicationId,
      campaignId: blockedCampaign.id,
      platform: "google_play",
      kind: "aab",
      version: "2.4.0",
      build: "240",
      downloadUrl: "https://ci.example/artifacts/app.aab",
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
        artifactEvidenceId: "79999999-9999-4999-8999-999999999999",
        testEvidenceIds: ["70000000-0000-4000-8000-000000000001"],
        observedSha256: "b".repeat(64),
        observedByteSize: 1024,
        verifiedAt: "2026-09-09T00:00:00.000Z",
        verifiedBy: "operator-1",
      },
      createdBy: "operator-1",
      createdAt: "2026-09-09T00:00:00.000Z",
      updatedAt: "2026-09-09T00:01:00.000Z",
    }),
  ],
  releaseReadiness: [
    ReleaseCampaignReadinessSchema.parse({
      applicationId,
      campaignId: blockedCampaign.id,
      artifactId: "78888888-8888-4888-8888-888888888888",
      artifactRevision: 2,
      artifactSha256: "b".repeat(64),
      platform: "google_play",
      target: {
        externalAppId: "com.example.spore",
        packageIdentifier: "com.example.spore",
      },
      submission: {
        ready: false,
        issues: [
          {
            code: "store_deliverable_not_ready",
            message: "Store deliverable Store listing is blocked",
            deliverableId: "75555555-5555-4555-8555-555555555555",
          },
        ],
      },
      promotion: {
        ready: false,
        issues: [
          {
            code: "promotion_deliverable_not_ready",
            message: "store deliverable Store listing is blocked",
            deliverableId: "75555555-5555-4555-8555-555555555555",
          },
          {
            code: "promotion_deliverable_unscheduled",
            message: "store deliverable Store listing is not scheduled",
            deliverableId: "75555555-5555-4555-8555-555555555555",
          },
        ],
      },
      channels: [
        { channel: "web", total: 0, ready: 0, blocked: 0 },
        { channel: "store", total: 1, ready: 0, blocked: 1 },
        { channel: "lifecycle", total: 0, ready: 0, blocked: 0 },
        { channel: "social", total: 0, ready: 0, blocked: 0 },
      ],
    }),
  ],
};

describe("OperatorCampaigns", () => {
  beforeEach(() => {
    applicationCampaigns.mockReset();
    applicationSetup.mockReset();
    applicationSetup.mockResolvedValue(null);
    requireOperatorUser.mockReset();
    notFound.mockClear();
  });

  it("lists a blocked deliverable's readiness issue without JSON-dumping the brief", () => {
    const html = renderToStaticMarkup(
      <OperatorCampaigns workspace={populatedCampaigns} />,
    );

    expect(html).toContain("Autumn launch");
    expect(html).toContain("Increase qualified activation");
    expect(html).toContain("Store listing");
    expect(html).toContain("blocked");
    expect(html).toContain("The asset failed review or approval");
    expect(html).toContain("2.4.0");
    expect(html).toContain("verified");
    expect(html).toContain("Submission: blocked");
    expect(html).toContain("Store deliverable Store listing is blocked");
    expect(html).not.toContain(JSON.stringify(blockedCampaign.brief));
    expect(html).not.toContain(secretDeliverableBrief);
    expect(html).not.toContain(secretMessage);
    expect(html).not.toContain("campaign.create");
    expect(html).not.toContain("campaign.instantiate");
  });

  it("uses the empty campaign copy", () => {
    const html = renderToStaticMarkup(
      <OperatorCampaigns workspace={emptyCampaigns} />,
    );

    expect(html).toContain("No campaign plans are available.");
    expect(html).toContain("No release artifacts are registered.");
  });

  it("distinguishes submission readiness from incomplete promotion work", () => {
    const current = populatedCampaigns.releaseReadiness[0]!;
    const html = renderToStaticMarkup(
      <OperatorCampaigns
        workspace={{
          ...populatedCampaigns,
          releaseReadiness: [
            {
              ...current,
              submission: { ready: true, issues: [] },
              promotion: {
                ready: false,
                issues: [
                  {
                    code: "promotion_deliverable_unscheduled",
                    message: "social deliverable Launch post is not scheduled",
                    deliverableId: current.submission.issues[0]!.deliverableId,
                  },
                ],
              },
            },
          ],
        }}
      />,
    );

    expect(html).toContain("Submission: ready");
    expect(html).toContain("Promotion: blocked");
    expect(html).toContain("social deliverable Launch post is not scheduled");
    expect(html).toContain("submittable");
  });

  it("exposes approval staging only for a ready Google artifact and healthy connection", () => {
    const current = populatedCampaigns.releaseReadiness[0]!;
    const html = renderToStaticMarkup(
      <OperatorCampaigns
        googlePlayConnectionId="33333333-3333-4333-8333-333333333333"
        workspace={{
          ...populatedCampaigns,
          releaseReadiness: [
            { ...current, submission: { ready: true, issues: [] } },
          ],
        }}
      />,
    );
    expect(html).toContain("Stage draft internal release");
    expect(html).toContain(
      'data-action="stage-google-play-release-submission"',
    );
  });

  it("fails visibly when an artifact lacks a readiness projection", () => {
    const html = renderToStaticMarkup(
      <OperatorCampaigns
        workspace={{ ...populatedCampaigns, releaseReadiness: [] }}
      />,
    );

    expect(html).toContain("Release readiness projection unavailable");
  });

  it("authenticates and reads applicationCampaigns for the production page", async () => {
    applicationCampaigns.mockResolvedValue(emptyCampaigns);

    const page = await CampaignsPage({
      params: Promise.resolve({ applicationId }),
    });
    const html = renderToStaticMarkup(page);

    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}/campaigns`,
    );
    expect(applicationCampaigns).toHaveBeenCalledWith(applicationId);
    expect(html).toContain("No campaign plans are available.");
  });

  it("returns a scoped 404 when the application does not exist", async () => {
    applicationCampaigns.mockResolvedValue(null);

    await expect(
      CampaignsPage({ params: Promise.resolve({ applicationId }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalled();
  });
});
