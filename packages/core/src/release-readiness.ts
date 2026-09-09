import {
  CampaignChannelSchema,
  ReleaseCampaignReadinessSchema,
  type Campaign,
  type ReleaseArtifact,
  type ReleaseCampaignReadiness,
  type ReleaseReadinessIssue,
} from "@lantern/contracts";

export type ReleaseReadinessApplication = {
  id: string;
  status: "draft" | "active" | "paused" | "retired";
  controls: {
    externalActionsEnabled: boolean;
    publishingEnabled: boolean;
  };
  stores: {
    appleAppId: string | null;
    googlePlayPackage: string | null;
  };
  packageIdentifiers: {
    iosBundleId: string | null;
    androidPackageName: string | null;
  };
};

const readyStates = new Set(["approved", "distributed"]);

export function evaluateReleaseCampaignReadiness(input: {
  application: ReleaseReadinessApplication;
  campaign: Campaign;
  artifact: ReleaseArtifact;
}): ReleaseCampaignReadiness {
  const { application, campaign, artifact } = input;
  const submissionIssues: ReleaseReadinessIssue[] = [];

  if (application.status !== "active") {
    submissionIssues.push(
      issue("application_not_active", "Application is not active"),
    );
  }
  if (!application.controls.externalActionsEnabled) {
    submissionIssues.push(
      issue("external_actions_disabled", "External actions are disabled"),
    );
  }
  if (!application.controls.publishingEnabled) {
    submissionIssues.push(
      issue("publishing_disabled", "Publishing is disabled"),
    );
  }
  if (campaign.applicationId !== application.id) {
    submissionIssues.push(
      issue(
        "campaign_scope_mismatch",
        "Campaign is outside the application scope",
      ),
    );
  }
  if (campaign.status !== "active") {
    submissionIssues.push(
      issue("campaign_not_active", "Campaign is not active"),
    );
  }
  if (
    artifact.applicationId !== application.id ||
    artifact.campaignId !== campaign.id
  ) {
    submissionIssues.push(
      issue(
        "artifact_scope_mismatch",
        "Artifact is outside the release campaign scope",
      ),
    );
  }
  if (artifact.status !== "verified") {
    submissionIssues.push(
      issue("artifact_not_verified", "Artifact has not passed verification"),
    );
  }

  const target = releaseTarget(
    application,
    artifact.platform,
    submissionIssues,
  );
  const storeDeliverables = campaign.deliverables.filter(
    (deliverable) => deliverable.channel === "store",
  );
  if (storeDeliverables.length === 0) {
    submissionIssues.push(
      issue("store_deliverable_missing", "Campaign has no store deliverable"),
    );
  }
  for (const deliverable of storeDeliverables) {
    if (!readyStates.has(deliverable.readiness.state)) {
      submissionIssues.push(
        issue(
          "store_deliverable_not_ready",
          `Store deliverable ${deliverable.name} is ${deliverable.readiness.state}`,
          deliverable.id,
        ),
      );
    }
  }

  const promotionIssues: ReleaseReadinessIssue[] = [];
  for (const deliverable of campaign.deliverables) {
    if (!readyStates.has(deliverable.readiness.state)) {
      promotionIssues.push(
        issue(
          "promotion_deliverable_not_ready",
          `${deliverable.channel} deliverable ${deliverable.name} is ${deliverable.readiness.state}`,
          deliverable.id,
        ),
      );
    }
    if (!deliverable.dueAt && !deliverable.distribution.scheduledAt) {
      promotionIssues.push(
        issue(
          "promotion_deliverable_unscheduled",
          `${deliverable.channel} deliverable ${deliverable.name} is not scheduled`,
          deliverable.id,
        ),
      );
    }
  }

  const channels = CampaignChannelSchema.options.map((channel) => {
    const deliverables = campaign.deliverables.filter(
      (deliverable) => deliverable.channel === channel,
    );
    const ready = deliverables.filter((deliverable) =>
      readyStates.has(deliverable.readiness.state),
    ).length;
    return {
      channel,
      total: deliverables.length,
      ready,
      blocked: deliverables.length - ready,
    };
  });

  return ReleaseCampaignReadinessSchema.parse({
    applicationId: application.id,
    campaignId: campaign.id,
    artifactId: artifact.id,
    artifactRevision: artifact.revision,
    artifactSha256: artifact.sha256,
    platform: artifact.platform,
    target,
    submission: {
      ready: submissionIssues.length === 0,
      issues: submissionIssues,
    },
    promotion: {
      ready: submissionIssues.length === 0 && promotionIssues.length === 0,
      issues: promotionIssues,
    },
    channels,
  });
}

function releaseTarget(
  application: ReleaseReadinessApplication,
  platform: ReleaseArtifact["platform"],
  issues: ReleaseReadinessIssue[],
): ReleaseCampaignReadiness["target"] {
  if (platform === "apple_app_store") {
    const externalAppId = application.stores.appleAppId;
    const packageIdentifier = application.packageIdentifiers.iosBundleId;
    if (!externalAppId || !packageIdentifier) {
      issues.push(
        issue(
          "store_identity_missing",
          "Apple app ID and bundle ID are required",
        ),
      );
      return null;
    }
    return { externalAppId, packageIdentifier };
  }

  const externalAppId = application.stores.googlePlayPackage;
  const packageIdentifier = application.packageIdentifiers.androidPackageName;
  if (!externalAppId || !packageIdentifier) {
    issues.push(
      issue(
        "store_identity_missing",
        "Google Play package and Android package name are required",
      ),
    );
    return null;
  }
  if (externalAppId !== packageIdentifier) {
    issues.push(
      issue(
        "store_identity_mismatch",
        "Google Play package does not match the Android package name",
      ),
    );
    return null;
  }
  return { externalAppId, packageIdentifier };
}

function issue(
  code: ReleaseReadinessIssue["code"],
  message: string,
  deliverableId: string | null = null,
): ReleaseReadinessIssue {
  return { code, message, deliverableId };
}
