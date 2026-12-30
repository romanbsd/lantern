import type { ApplicationStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { ApplicationCommandService } from "../../src/application-command-service.js";
import { ApprovalCommandService } from "../../src/approval-command-service.js";
import { CampaignCommandService } from "../../src/campaign-command-service.js";
import { GooglePlayReleaseLifecycleCommandService } from "../../src/google-play-release-lifecycle-command-service.js";
import { IntegrationConnectionCommandService } from "../../src/integration-connection-command-service.js";
import { LifecycleOpsCommandService } from "../../src/lifecycle-ops-command-service.js";
import {
  OperatorCommandService,
  type OperatorCommandServices,
} from "../../src/operator-command-service.js";
import { OpportunityPlanningCommandService } from "../../src/opportunity-planning-command-service.js";
import { ProductFeedbackCommandService } from "../../src/product-feedback-command-service.js";
import { ReleaseTrainCommandService } from "../../src/release-train-command-service.js";
import { ScheduleCommandService } from "../../src/schedule-command-service.js";
import { SocialExportCommandService } from "../../src/social-export-command-service.js";

const emptyApplications = {
  list: async () => [],
  companyId: async () => null,
  create: async () => {
    throw new Error("not configured");
  },
  updateConfiguration: async () => {
    throw new Error("not configured");
  },
  updateControls: async () => {
    throw new Error("not configured");
  },
  updateBudgetLimit: async () => {
    throw new Error("not configured");
  },
  transitionLifecycle: async () => {
    throw new Error("not configured");
  },
} as unknown as ApplicationStore;

/**
 * Builds a full OperatorCommandServices bag for unit tests. Override only the
 * domain services or stores the case under test needs.
 */
export function testOperatorServices(
  overrides: Partial<OperatorCommandServices> & {
    applicationStore?: ApplicationStore;
    auditRecorder?: AuditRecorder;
  } = {},
): OperatorCommandServices {
  const audit =
    overrides.audit ?? overrides.auditRecorder ?? (async () => undefined);
  const applicationStore = overrides.applicationStore ?? emptyApplications;

  return {
    applications:
      overrides.applications ??
      new ApplicationCommandService(
        applicationStore,
        audit,
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      ),
    approvals:
      overrides.approvals ??
      new ApprovalCommandService(
        applicationStore,
        {} as never,
        {} as never,
        audit,
      ),
    campaigns: overrides.campaigns ?? new CampaignCommandService(audit),
    googlePlayReleaseLifecycle:
      overrides.googlePlayReleaseLifecycle ??
      new GooglePlayReleaseLifecycleCommandService(
        applicationStore,
        audit,
        {} as never,
      ),
    integrationConnections:
      overrides.integrationConnections ??
      new IntegrationConnectionCommandService(audit),
    lifecycleOps:
      overrides.lifecycleOps ??
      new LifecycleOpsCommandService(applicationStore, audit),
    opportunityPlanning:
      overrides.opportunityPlanning ??
      new OpportunityPlanningCommandService(audit),
    productFeedback:
      overrides.productFeedback ??
      new ProductFeedbackCommandService(applicationStore, audit),
    releaseTrains:
      overrides.releaseTrains ??
      new ReleaseTrainCommandService(applicationStore, {} as never, audit),
    schedules:
      overrides.schedules ??
      new ScheduleCommandService(applicationStore, audit),
    socialExports:
      overrides.socialExports ?? new SocialExportCommandService(audit),
    audit,
    ...(overrides.appTweakCredits
      ? { appTweakCredits: overrides.appTweakCredits }
      : {}),
    ...(overrides.billedToolRecovery
      ? { billedToolRecovery: overrides.billedToolRecovery }
      : {}),
    ...(overrides.collectionQueues
      ? { collectionQueues: overrides.collectionQueues }
      : {}),
    ...(overrides.paidMedia ? { paidMedia: overrides.paidMedia } : {}),
    ...(overrides.paidMediaDrafts
      ? { paidMediaDrafts: overrides.paidMediaDrafts }
      : {}),
    ...(overrides.externalActionProposals
      ? { externalActionProposals: overrides.externalActionProposals }
      : {}),
    ...(overrides.githubIssueProposals
      ? { githubIssueProposals: overrides.githubIssueProposals }
      : {}),
    ...(overrides.memoryProjections
      ? { memoryProjections: overrides.memoryProjections }
      : {}),
    ...(overrides.eveFleet ? { eveFleet: overrides.eveFleet } : {}),
    ...(overrides.productRoadmap
      ? { productRoadmap: overrides.productRoadmap }
      : {}),
    ...(overrides.productGoalCommitments
      ? { productGoalCommitments: overrides.productGoalCommitments }
      : {}),
    ...(overrides.posthogContractSchedules
      ? { posthogContractSchedules: overrides.posthogContractSchedules }
      : {}),
    ...(overrides.marketScouting
      ? { marketScouting: overrides.marketScouting }
      : {}),
    ...(overrides.playListingMetrics
      ? { playListingMetrics: overrides.playListingMetrics }
      : {}),
    ...(overrides.repositoryBindings
      ? { repositoryBindings: overrides.repositoryBindings }
      : {}),
    ...(overrides.codingSandboxJobs
      ? { codingSandboxJobs: overrides.codingSandboxJobs }
      : {}),
  };
}

export function testOperatorCommands(
  overrides: Parameters<typeof testOperatorServices>[0] = {},
): OperatorCommandService {
  return new OperatorCommandService(testOperatorServices(overrides));
}
