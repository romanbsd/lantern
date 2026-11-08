import {
  PlayListingCsvPreviewInputSchema,
  PlayListingCsvImportInputSchema,
} from "./play-listing-metrics.js";
import { z } from "zod";
import { GrowthStageApprovalInputSchema } from "./growth-stage.js";
import { SupportAutomationConfigurationSchema } from "./support-acknowledgements.js";
import {
  AppTweakMonthlyCreditLimitSchema,
  AppTweakCreditReconciliationInputSchema,
} from "./apptweak-credits.js";
import { MastodonDispatchGapInputSchema } from "./mastodon-dispatch-gap.js";
import {
  MastodonRecoveryReadInputSchema,
  MastodonRecoveryAttributionInputSchema,
  MastodonRecoveryAcceptanceInputSchema,
} from "./mastodon-reconciliation.js";
import { ExternalActionAutonomyPreviewInputSchema } from "./external-action-autonomy.js";
import {
  BilledToolRecoveryApplicationIdSchema,
  BilledToolRecoveryPreviewInputSchema,
  BilledToolRecoveryReleaseInputSchema,
} from "./billed-tools.js";
import {
  ActivatePolicyRevisionInputSchema,
  CreatePolicyDraftInputSchema,
  RetirePolicyRevisionInputSchema,
  SetCapabilityKillInputSchema,
  CapabilityNameSchema,
  CapabilityActionPreviewSchema,
  DraftPolicySimulationInputSchema,
} from "./capability-autonomy.js";
import { ContentReviewPolicySchema } from "./content-review.js";
import {
  MarketScoutingActivationInputSchema,
  MarketScoutingPauseInputSchema,
  MarketScoutingPreviewInputSchema,
} from "./market-scouting.js";
import { MoneyMicrosSchema } from "./budgets.js";
import {
  ApplicationSchema,
  ApplicationSlugSchema,
  GoalSchema,
} from "./common.js";
import {
  ApplicationIdSchema,
  ExperimentIdSchema,
  IntegrationConnectionIdSchema,
  OpportunityIdSchema,
  RepositoryBindingIdSchema,
  RoadmapItemIdSchema,
  RunScheduleIdSchema,
  StoreListingProposalIdSchema,
} from "./identifiers.js";
import {
  RepositoryBindingCreateRequestSchema,
  RepositoryBindingEnabledRequestSchema,
  RepositoryBindingUpdateRequestSchema,
  RepositoryCiCollectionQueueRequestSchema,
} from "./repository-ci-evidence.js";
import {
  CodingSandboxJobCancelRequestSchema,
  CodingSandboxJobIdSchema,
  CodingSandboxJobRequestSchema,
  CodingSandboxPolicyCreateRequestSchema,
} from "./coding-sandbox.js";
import {
  ExperimentDecisionMaterializationRequestSchema,
  ExperimentDecisionRequestSchema,
  ExperimentMeasurementBindingRequestSchema,
} from "./experiment-decisions.js";
import {
  HypothesisRecordInputSchema,
  OpportunityRecordInputSchema,
} from "./experiments.js";
import { GrowthBookProposeCommandInputSchema } from "./growthbook-experiment-actions.js";
import {
  PaidMediaBindingInputSchema,
  PaidMediaCollectionQueueRequestSchema,
} from "./paid-media-reconciliation.js";
import {
  PaidMediaDraftAppendRequestSchema,
  PaidMediaDraftCreateRequestSchema,
  PaidMediaDraftPreviewRequestSchema,
  PaidMediaProviderPreviewRequestSchema,
  PaidMediaDraftWithdrawRequestSchema,
} from "./paid-media-drafts.js";
import { ApprovalSchema } from "./publishing.js";
import {
  CreateReliabilityConfigInputSchema,
  RecomputeReliabilityInputSchema,
  RecordReliabilityDecisionInputSchema,
} from "./capability-reliability.js";
import { Ga4CollectionInputSchema } from "./ga4.js";
import { SearchConsoleCollectionInputSchema } from "./search-console.js";
import { StoreReportCollectionInputSchema } from "./store-reports.js";
import {
  AppleStoreListingCollectionInputSchema,
  GooglePlayListingCollectionInputSchema,
} from "./store-listings.js";
import { AppTweakKeywordMetricsCollectionInputSchema } from "./aso-intelligence.js";
import {
  AppMarketCollectionInputSchema,
  AppMarketScanPlanInputSchema,
} from "./app-market.js";
import { AsoConnectInspectionInputSchema } from "./aso-connect.js";
import { AsoConnectPublicationProposalInputSchema } from "./aso-connect.js";
import { SocialPublicationProposalInputSchema } from "./social-publisher.js";
import { SupportHumanAssistProposalInputSchema } from "./support-actions.js";
import {
  SupportProductClusterDispositionInputSchema,
  SupportProductClusterProposeInputSchema,
  SupportProductMaterializeInputSchema,
  SupportProductSignalDispositionInputSchema,
  SupportProductSignalProposeInputSchema,
  SupportProductSignalExtractLabelInputSchema,
  SupportProductSignalExtractLabelsInputSchema,
  SupportProductSignalSupersedeInputSchema,
} from "./support-product-signals.js";
import { GooglePlayPublicationProposalInputSchema } from "./google-play-publication.js";
import { GooglePlayReleaseSubmissionProposalInputSchema } from "./google-play-release-submission.js";
import {
  GooglePlayOpenTestingProposalInputSchema,
  GooglePlayOpenTestingTrackSchema,
} from "./google-play-open-testing.js";
import { GooglePlayReleaseLifecycleObservationRequestSchema } from "./google-play-release-lifecycle.js";
import {
  CustomerVoiceCollectionInputSchema,
  CustomerVoicePrivacyRequestSchema,
} from "./customer-voice.js";
import { MarketClaimInputSchema } from "./market-claims.js";
import {
  ProductFeedbackSubmissionInputSchema,
  ProductFeedbackTriageInputSchema,
} from "./product-feedback.js";
import {
  RoadmapDecisionRequestSchema,
  RoadmapItemCreateInputSchema,
} from "./product-roadmap-decisions.js";
import {
  GoalCommitmentCreateInputSchema,
  RoadmapItemGoalCommitmentLinkCreateInputSchema,
} from "./product-goal-commitments.js";
import {
  PosthogContractScheduleApplySchema,
  PosthogContractScheduleOptionsSchema,
} from "./posthog.js";
import {
  RunScheduleInputSchema,
  RunSchedulePatchSchema,
  ScheduleRunNowInputSchema,
} from "./schedules.js";
import {
  IntegrationConnectionCheckInputSchema,
  IntegrationConnectionEnabledSchema,
  IntegrationConnectionInputSchema,
  IntegrationConnectionPatchSchema,
} from "./integrations.js";
import {
  OpportunityDispositionRequestSchema,
  OpportunityRankingEvaluationRequestSchema,
  OpportunityRankingPolicyRequestSchema,
} from "./opportunity-planning.js";
import {
  EveFleetAgentKeySchema,
  EveFleetAgentPatchSchema,
} from "./eve-fleet.js";
import { GitHubIssueCreateProposalInputSchema } from "./github-issue-publication.js";
import {
  OperationalAlertRecoveryResolveInputSchema,
  OperationalAlertTriageReadInputSchema,
} from "./operational-alert-triage.js";

/** RFC-1123 hostname (lowercase), max 253 chars total. */
export const HostnamePattern =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const ApplicationControlsSchema = z
  .object({
    externalActionsEnabled: z.boolean(),
    modelActionsEnabled: z.boolean(),
    publishingEnabled: z.boolean(),
  })
  .strict();
export type ApplicationControls = z.infer<typeof ApplicationControlsSchema>;

const OptionalIdentifierSchema = z.string().min(1).max(500).nullable();

/** BCP-47-shaped locale tag, e.g. en-US or zh-Hant-TW. */
const LocaleTagSchema = z
  .string()
  .min(2)
  .max(35)
  .regex(/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/)
  .transform((value) => value.toLowerCase());

/** Conventional reverse-DNS identifier such as com.example.app. */
const ReverseDnsIdentifierSchema = z
  .string()
  .min(3)
  .max(200)
  .regex(/^(?:[a-zA-Z][a-zA-Z0-9_]*\.)+[a-zA-Z][a-zA-Z0-9_]*$/);

/** Lowercase-normalized RFC-1123 hostname. */
const HostnameSchema = z
  .string()
  .transform((value) => value.trim().toLowerCase())
  .pipe(z.string().min(1).max(253).regex(HostnamePattern));

const RepositoryUrlSchema = z
  .string()
  .min(1)
  .max(2_048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password;
    } catch {
      return false;
    }
  }, "Repository URL must use HTTPS without embedded credentials");

/** Reviewed-policy or role-pack ID to immutable revision. */
const VersionRecordSchema = z
  .record(z.string().min(1).max(200), z.string().min(1).max(200))
  .refine(
    (entries) => Object.keys(entries).length <= 50,
    "Version record must not exceed 50 entries",
  );

const PlatformSchema = z.enum(["ios", "android", "web"]);

const PackageIdentifiersSchema = z
  .object({
    iosBundleId: ReverseDnsIdentifierSchema.nullable().default(null),
    androidPackageName: ReverseDnsIdentifierSchema.nullable().default(null),
  })
  .strict();

const LocalesInputSchema = z
  .object({
    primary: LocaleTagSchema,
    supported: LocaleTagSchema.array().max(50).optional(),
  })
  .strict();

const HostsInputSchema = z
  .object({
    primary: HostnameSchema.nullable(),
    additional: HostnameSchema.array().max(50).default([]),
  })
  .strict();

const RepositorySchema = z
  .object({
    kind: z.enum(["source", "website", "ios", "android"]),
    url: RepositoryUrlSchema,
  })
  .strict();

const StoresSchema = z
  .object({
    appleAppId: OptionalIdentifierSchema.default(null),
    googlePlayPackage: OptionalIdentifierSchema.default(null),
    googlePlayOpenTestingTrack:
      GooglePlayOpenTestingTrackSchema.nullable().default(null),
  })
  .strict();

export const PosthogEventSchemaSchema = z
  .object({
    version: z.string().trim().min(1).max(80),
    events: z.array(z.string().trim().min(1).max(120)).min(1).max(100),
    funnels: z
      .array(
        z
          .object({
            key: z
              .string()
              .trim()
              .min(1)
              .max(80)
              .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/),
            steps: z.array(z.string().trim().min(1).max(120)).min(2).max(5),
          })
          .strict(),
      )
      .max(20)
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (new Set(value.events).size !== value.events.length)
      context.addIssue({
        code: "custom",
        path: ["events"],
        message: "Event names must be unique",
      });
    const keys = new Set<string>();
    const events = new Set(value.events);
    for (const [index, funnel] of (value.funnels ?? []).entries()) {
      if (keys.has(funnel.key))
        context.addIssue({
          code: "custom",
          path: ["funnels", index, "key"],
          message: "Funnel keys must be unique",
        });
      keys.add(funnel.key);
      if (
        new Set(funnel.steps).size !== funnel.steps.length ||
        funnel.steps.some((step) => !events.has(step))
      )
        context.addIssue({
          code: "custom",
          path: ["funnels", index, "steps"],
          message: "Funnel steps must be distinct declared events",
        });
    }
  });

const AnalyticsSchema = z
  .object({
    ga4PropertyId: OptionalIdentifierSchema.default(null),
    searchConsoleSiteUrl: OptionalIdentifierSchema.default(null),
    firstPartyAnalyticsId: OptionalIdentifierSchema.default(null),
    posthogEventSchema: PosthogEventSchemaSchema.optional(),
  })
  .strict();

const LifecycleStageSchema = z.enum([
  "idea",
  "prelaunch",
  "launched",
  "growth",
  "maintenance",
  "sunset",
]);

export const ApplicationConfigurationSchema = z
  .object({
    supportAutomation: SupportAutomationConfigurationSchema.default({
      enabled: false,
      endpointIds: [],
      maxAcknowledgementsPerDay: 20,
    }),
    growthMission: z
      .object({ requireStageApproval: z.boolean().default(true) })
      .strict()
      .optional(),
    publicHost: HostnameSchema.nullable().optional(),
    appTweakMonthlyCreditLimit: AppTweakMonthlyCreditLimitSchema.optional(),
    locale: LocaleTagSchema.optional(),
    productSummary: z.string().min(1).max(2_000),
    verifiedProductClaims: z
      .array(z.string().trim().min(1).max(300))
      .max(30)
      .optional(),
    analytics: AnalyticsSchema.default({
      ga4PropertyId: null,
      searchConsoleSiteUrl: null,
      firstPartyAnalyticsId: null,
    }),
    contentPolicy: z
      .object({
        allowedTopics: z.array(z.string().min(1).max(200)).max(100).default([]),
        forbiddenTopics: z
          .array(z.string().min(1).max(200))
          .max(100)
          .default([]),
      })
      .strict()
      .default({ allowedTopics: [], forbiddenTopics: [] }),
    contentReviewPolicy: ContentReviewPolicySchema.default({
      brandVoice: { requiredPhrases: [], prohibitedPhrases: [] },
      prohibitedClaims: [],
      claimSensitivePhrases: [],
      disclaimerRules: [],
      channelRules: [],
      requiredReviewers: { low: 1, medium: 1, high: 2 },
      modelReviewRequiredFor: ["high"],
    }),
    platforms: PlatformSchema.array().default([]),
    packageIdentifiers: PackageIdentifiersSchema.default({
      iosBundleId: null,
      androidPackageName: null,
    }),
    locales: LocalesInputSchema.optional(),
    hosts: HostsInputSchema.optional(),
    repositories: RepositorySchema.array().max(20).default([]),
    releaseArtifacts: z
      .object({
        allowedDownloadHosts: HostnameSchema.array().max(50).default([]),
      })
      .strict()
      .default({ allowedDownloadHosts: [] }),
    stores: StoresSchema.default({
      appleAppId: null,
      googlePlayPackage: null,
      googlePlayOpenTestingTrack: null,
    }),
    lifecycleStage: LifecycleStageSchema.default("idea"),
    goals: GoalSchema.array().max(20).default([]),
    policyVersions: VersionRecordSchema.default({}),
    rolePackVersions: VersionRecordSchema.default({}),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.locale !== undefined &&
      value.locales !== undefined &&
      value.locale !== value.locales.primary
    ) {
      context.addIssue({
        code: "custom",
        message: "locale conflicts with locales.primary",
        path: ["locale"],
      });
    }
    if (
      value.publicHost !== undefined &&
      value.hosts !== undefined &&
      value.publicHost !== value.hosts.primary
    ) {
      context.addIssue({
        code: "custom",
        message: "publicHost conflicts with hosts.primary",
        path: ["publicHost"],
      });
    }
    if (new Set(value.platforms).size !== value.platforms.length) {
      context.addIssue({
        code: "custom",
        message: "platforms must be unique",
        path: ["platforms"],
      });
    }
    const supported = value.locales?.supported;
    if (supported !== undefined) {
      if (new Set(supported).size !== supported.length) {
        context.addIssue({
          code: "custom",
          message: "locales.supported must be unique",
          path: ["locales", "supported"],
        });
      }
      if (
        value.locales !== undefined &&
        !supported.includes(value.locales.primary)
      ) {
        context.addIssue({
          code: "custom",
          message: "locales.supported must include locales.primary",
          path: ["locales", "supported"],
        });
      }
    }
    const additionalHosts = value.hosts?.additional;
    if (additionalHosts !== undefined) {
      if (new Set(additionalHosts).size !== additionalHosts.length) {
        context.addIssue({
          code: "custom",
          message: "hosts.additional must be unique",
          path: ["hosts", "additional"],
        });
      }
      const primaryHost = value.hosts?.primary;
      if (
        primaryHost !== null &&
        primaryHost !== undefined &&
        additionalHosts.includes(primaryHost)
      ) {
        context.addIssue({
          code: "custom",
          message: "hosts.additional must not contain hosts.primary",
          path: ["hosts", "additional"],
        });
      }
    }
    if (
      new Set(value.repositories.map((repository) => repository.kind)).size !==
      value.repositories.length
    ) {
      context.addIssue({
        code: "custom",
        message: "repository kinds must be unique",
        path: ["repositories"],
      });
    }
    if (
      new Set(value.releaseArtifacts.allowedDownloadHosts).size !==
      value.releaseArtifacts.allowedDownloadHosts.length
    ) {
      context.addIssue({
        code: "custom",
        message: "release artifact download hosts must be unique",
        path: ["releaseArtifacts", "allowedDownloadHosts"],
      });
    }
    if (
      new Set(value.goals.map((goal) => goal.slug)).size !== value.goals.length
    ) {
      context.addIssue({
        code: "custom",
        message: "goal slugs must be unique",
        path: ["goals"],
      });
    }
  })
  .transform((value) => {
    const primaryLocale = value.locales?.primary ?? value.locale ?? "en";
    const supported = value.locales?.supported ?? [primaryLocale];
    const primaryHost = value.hosts?.primary ?? value.publicHost ?? null;
    const additional = value.hosts?.additional ?? [];
    return {
      ...value,
      locale: primaryLocale,
      publicHost: primaryHost,
      locales: { primary: primaryLocale, supported },
      hosts: { primary: primaryHost, additional },
      releaseArtifacts: {
        allowedDownloadHosts: [
          ...value.releaseArtifacts.allowedDownloadHosts,
        ].sort((left, right) => left.localeCompare(right)),
      },
      platforms: [...value.platforms].sort((left, right) =>
        left.localeCompare(right),
      ),
    };
  });
export type ApplicationConfiguration = z.infer<
  typeof ApplicationConfigurationSchema
>;

export const OperatorApplicationSchema = ApplicationSchema.extend({
  controls: ApplicationControlsSchema,
  configuration: ApplicationConfigurationSchema,
}).strict();
export type OperatorApplication = z.infer<typeof OperatorApplicationSchema>;

export const CreateApplicationRequestSchema = z
  .object({
    slug: ApplicationSlugSchema,
    name: z.string().min(1).max(120),
    monthlyLimitMicros: MoneyMicrosSchema,
    timezone: z.string().min(1).max(100).default("UTC"),
    configuration: ApplicationConfigurationSchema,
  })
  .strict();
export type CreateApplicationRequest = z.infer<
  typeof CreateApplicationRequestSchema
>;

export const UpdateApplicationConfigurationRequestSchema = z
  .object({ configuration: ApplicationConfigurationSchema })
  .strict();

export const ApplicationControlsPatchSchema =
  ApplicationControlsSchema.partial()
    .strict()
    .refine(
      (value) => Object.keys(value).length > 0,
      "At least one control must be supplied",
    );
export type ApplicationControlsPatch = z.infer<
  typeof ApplicationControlsPatchSchema
>;

export const ApplicationBudgetPatchSchema = z
  .object({ monthlyLimitMicros: MoneyMicrosSchema })
  .strict();

export const ApplicationLifecycleActionSchema = z.enum([
  "activate",
  "pause",
  "archive",
]);
export type ApplicationLifecycleAction = z.infer<
  typeof ApplicationLifecycleActionSchema
>;

export const ApplicationLifecycleTransitionRequestSchema = z
  .object({ action: ApplicationLifecycleActionSchema })
  .strict();

export const BudgetSettlementRequestSchema = z
  .object({ actualCostMicros: MoneyMicrosSchema })
  .strict();

export const ApprovalResolutionSchema = z
  .object({
    status: z.enum(["approved", "rejected"]),
    reason: z.string().max(2_000).nullable().optional(),
  })
  .strict();

export const OneOffResearchRunInputSchema = z
  .object({
    objective: z.string().trim().min(20).max(1_000),
  })
  .strict();
export type OneOffResearchRunInput = z.infer<
  typeof OneOffResearchRunInputSchema
>;

export const PayloadOperatorCommandSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("play_listing_csv.preview"),
      applicationId: ApplicationIdSchema,
      input: PlayListingCsvPreviewInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("play_listing_csv.import"),
      applicationId: ApplicationIdSchema,
      input: PlayListingCsvImportInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("operational_alert.triage.read"),
      applicationId: ApplicationIdSchema,
      input: OperationalAlertTriageReadInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("operational_alert.recovery.resolve"),
      applicationId: ApplicationIdSchema,
      input: OperationalAlertRecoveryResolveInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("research.run_once"),
      applicationId: ApplicationIdSchema,
      requestId: z.uuid(),
      input: OneOffResearchRunInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("market_scouting.preview"),
      applicationId: ApplicationIdSchema,
      input: MarketScoutingPreviewInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("market_scouting.status"),
      applicationId: ApplicationIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("market_scouting.activate"),
      applicationId: ApplicationIdSchema,
      input: MarketScoutingActivationInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("market_scouting.pause"),
      applicationId: ApplicationIdSchema,
      input: MarketScoutingPauseInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("github_issue_create.propose"),
      applicationId: ApplicationIdSchema,
      input: GitHubIssueCreateProposalInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("apptweak.credits.reconcile"),
      applicationId: ApplicationIdSchema,
      input: AppTweakCreditReconciliationInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("billed_tool.recovery.preview"),
      applicationId: BilledToolRecoveryApplicationIdSchema,
      input: BilledToolRecoveryPreviewInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("billed_tool.recovery.release"),
      applicationId: BilledToolRecoveryApplicationIdSchema,
      input: BilledToolRecoveryReleaseInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("paid_media.draft.preview"),
      applicationId: ApplicationIdSchema,
      input: PaidMediaDraftPreviewRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("paid_media.draft.provider_preview"),
      applicationId: ApplicationIdSchema,
      draftId: z.uuid(),
      input: PaidMediaProviderPreviewRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("paid_media.draft.provider_preview_history"),
      applicationId: ApplicationIdSchema,
      draftId: z.uuid(),
    })
    .strict(),
  z
    .object({
      type: z.literal("paid_media.draft.create"),
      applicationId: ApplicationIdSchema,
      input: PaidMediaDraftCreateRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("paid_media.draft.revise"),
      applicationId: ApplicationIdSchema,
      draftId: z.uuid(),
      input: PaidMediaDraftAppendRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("paid_media.draft.withdraw"),
      applicationId: ApplicationIdSchema,
      draftId: z.uuid(),
      input: PaidMediaDraftWithdrawRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("paid_media.binding.create"),
      applicationId: ApplicationIdSchema,
      input: PaidMediaBindingInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("paid_media.collection.queue"),
      applicationId: ApplicationIdSchema,
      input: PaidMediaCollectionQueueRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("posthog_contract_schedules.preview"),
      applicationId: ApplicationIdSchema,
      input: PosthogContractScheduleOptionsSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("posthog_contract_schedules.apply"),
      applicationId: ApplicationIdSchema,
      input: PosthogContractScheduleApplySchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("application.create"),
      input: CreateApplicationRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("application.budget_limit.update"),
      applicationId: ApplicationIdSchema,
      input: ApplicationBudgetPatchSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("application.configuration.update"),
      applicationId: ApplicationIdSchema,
      input: UpdateApplicationConfigurationRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("application.controls.update"),
      applicationId: ApplicationIdSchema,
      input: ApplicationControlsPatchSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("application.lifecycle.transition"),
      applicationId: ApplicationIdSchema,
      input: ApplicationLifecycleTransitionRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("approval.resolve"),
      applicationId: ApplicationIdSchema,
      approvalId: z.uuid(),
      input: ApprovalResolutionSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("external_action.resolve"),
      applicationId: ApplicationIdSchema,
      actionId: z.uuid(),
      input: ApprovalResolutionSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("memory.projection.status"),
      applicationId: ApplicationIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("memory.projection.retry"),
      applicationId: ApplicationIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("memory.projection.rebuild"),
      applicationId: ApplicationIdSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("integration_connection.create"),
      applicationId: ApplicationIdSchema,
      input: IntegrationConnectionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("integration_connection.update"),
      applicationId: ApplicationIdSchema,
      connectionId: IntegrationConnectionIdSchema,
      input: IntegrationConnectionPatchSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("integration_connection.enabled"),
      applicationId: ApplicationIdSchema,
      connectionId: IntegrationConnectionIdSchema,
      input: IntegrationConnectionEnabledSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("integration_connection.check"),
      applicationId: ApplicationIdSchema,
      input: IntegrationConnectionCheckInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("ga4_collection.queue"),
      requestId: z.uuid(),
      applicationId: ApplicationIdSchema,
      input: Ga4CollectionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("search_console_collection.queue"),
      requestId: z.uuid(),
      applicationId: ApplicationIdSchema,
      input: SearchConsoleCollectionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("store_report_collection.queue"),
      applicationId: ApplicationIdSchema,
      input: StoreReportCollectionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("google_play_listing_collection.queue"),
      applicationId: ApplicationIdSchema,
      requestId: z.uuid(),
      input: GooglePlayListingCollectionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("apple_store_listing_collection.queue"),
      applicationId: ApplicationIdSchema,
      requestId: z.uuid(),
      input: AppleStoreListingCollectionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("customer_voice_collection.queue"),
      applicationId: ApplicationIdSchema,
      input: CustomerVoiceCollectionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("customer_voice.privacy_request"),
      applicationId: ApplicationIdSchema,
      input: CustomerVoicePrivacyRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("product_feedback.submit"),
      applicationId: ApplicationIdSchema,
      input: ProductFeedbackSubmissionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("product_feedback.triage"),
      applicationId: ApplicationIdSchema,
      feedbackId: z.uuid(),
      input: ProductFeedbackTriageInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("market_claim.queue"),
      applicationId: ApplicationIdSchema,
      input: MarketClaimInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("apptweak_keyword_metrics_collection.queue"),
      applicationId: ApplicationIdSchema,
      input: AppTweakKeywordMetricsCollectionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("app_market_collection.queue"),
      applicationId: ApplicationIdSchema,
      input: AppMarketCollectionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("aso_connect_inspection.queue"),
      applicationId: ApplicationIdSchema,
      input: AsoConnectInspectionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("aso_connect_publication.propose"),
      applicationId: ApplicationIdSchema,
      input: AsoConnectPublicationProposalInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("google_play_publication.propose"),
      applicationId: ApplicationIdSchema,
      input: GooglePlayPublicationProposalInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("social_publication.propose"),
      applicationId: ApplicationIdSchema,
      input: SocialPublicationProposalInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("social_publication.recovery.read"),
      applicationId: ApplicationIdSchema,
      input: MastodonRecoveryReadInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("social_publication.recovery.attribute"),
      applicationId: ApplicationIdSchema,
      input: MastodonRecoveryAttributionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("social_publication.recovery.accept"),
      applicationId: ApplicationIdSchema,
      input: MastodonRecoveryAcceptanceInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("social_publication.recovery.quarantine_gap"),
      applicationId: ApplicationIdSchema,
      input: MastodonDispatchGapInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("support.human_assist.propose"),
      applicationId: ApplicationIdSchema,
      input: SupportHumanAssistProposalInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("google_play_release_submission.propose"),
      applicationId: ApplicationIdSchema,
      input: GooglePlayReleaseSubmissionProposalInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("google_play_open_testing.propose"),
      applicationId: ApplicationIdSchema,
      input: GooglePlayOpenTestingProposalInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("google_play_release_lifecycle.observe"),
      applicationId: ApplicationIdSchema,
      input: GooglePlayReleaseLifecycleObservationRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("app_market_scan_plan.install"),
      applicationId: ApplicationIdSchema,
      input: AppMarketScanPlanInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("schedule.create"),
      applicationId: ApplicationIdSchema,
      input: RunScheduleInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("growth_mission.start"),
      applicationId: ApplicationIdSchema,
      input: z.object({ requestId: z.uuid() }).strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal("growth_stage.approve"),
      applicationId: ApplicationIdSchema,
      input: GrowthStageApprovalInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("opportunity_review_cadence.install"),
      applicationId: ApplicationIdSchema,
      input: z.object({ requestId: z.string().min(16).max(200) }).strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal("schedule.update"),
      applicationId: ApplicationIdSchema,
      scheduleId: RunScheduleIdSchema,
      expectedVersion: z.number().int().positive(),
      input: RunSchedulePatchSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("schedule.run_now"),
      applicationId: ApplicationIdSchema,
      scheduleId: RunScheduleIdSchema,
      input: ScheduleRunNowInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("opportunity_ranking.policy.configure"),
      applicationId: ApplicationIdSchema,
      input: OpportunityRankingPolicyRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("opportunity.evaluate"),
      applicationId: ApplicationIdSchema,
      opportunityId: OpportunityIdSchema,
      input: OpportunityRankingEvaluationRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("opportunity.disposition.record"),
      applicationId: ApplicationIdSchema,
      opportunityId: OpportunityIdSchema,
      input: OpportunityDispositionRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("experiment.listing_intent_plan.prepare"),
      applicationId: ApplicationIdSchema,
      experimentId: ExperimentIdSchema,
      input: z.object({ requestId: z.uuid() }).strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal("experiment.listing_intent_plan.bind"),
      applicationId: ApplicationIdSchema,
      experimentId: ExperimentIdSchema,
      input: z
        .object({
          requestId: z.uuid(),
          planSha256: z.string().regex(/^[a-f0-9]{64}$/),
          listingProposalId: StoreListingProposalIdSchema,
          targetContentSha256: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal("experiment.store_conversion_plan.bind"),
      applicationId: ApplicationIdSchema,
      experimentId: ExperimentIdSchema,
      input: z
        .object({
          requestId: z.uuid(),
          planSha256: z.string().regex(/^[a-f0-9]{64}$/),
          listingProposalId: StoreListingProposalIdSchema,
          targetContentSha256: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal("experiment.measurement.bind"),
      applicationId: ApplicationIdSchema,
      experimentId: ExperimentIdSchema,
      input: ExperimentMeasurementBindingRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("experiment.decision.record"),
      applicationId: ApplicationIdSchema,
      experimentId: ExperimentIdSchema,
      input: ExperimentDecisionRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("experiment.decision.materialize"),
      applicationId: ApplicationIdSchema,
      experimentId: ExperimentIdSchema,
      decisionId: z.uuid(),
      input: ExperimentDecisionMaterializationRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("repository_ci.binding.create"),
      applicationId: ApplicationIdSchema,
      input: RepositoryBindingCreateRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("repository_ci.binding.update"),
      applicationId: ApplicationIdSchema,
      bindingId: RepositoryBindingIdSchema,
      input: RepositoryBindingUpdateRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("repository_ci.binding.enabled"),
      applicationId: ApplicationIdSchema,
      bindingId: RepositoryBindingIdSchema,
      input: RepositoryBindingEnabledRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("repository_ci.collection.queue"),
      applicationId: ApplicationIdSchema,
      bindingId: RepositoryBindingIdSchema,
      input: RepositoryCiCollectionQueueRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("coding_sandbox.policy.create"),
      applicationId: ApplicationIdSchema,
      input: CodingSandboxPolicyCreateRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("coding_sandbox.job.create"),
      applicationId: ApplicationIdSchema,
      input: CodingSandboxJobRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("coding_sandbox.job.cancel"),
      applicationId: ApplicationIdSchema,
      jobId: CodingSandboxJobIdSchema,
      input: CodingSandboxJobCancelRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("capability_reliability.config.create"),
      applicationId: ApplicationIdSchema,
      input: CreateReliabilityConfigInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("capability_autonomy.preview"),
      applicationId: ApplicationIdSchema,
      input: CapabilityActionPreviewSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("capability_autonomy.external_action.preview"),
      applicationId: ApplicationIdSchema,
      actionId: z.uuid(),
      input: ExternalActionAutonomyPreviewInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("capability_autonomy.draft.create"),
      applicationId: ApplicationIdSchema,
      input: CreatePolicyDraftInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("capability_autonomy.draft.simulate"),
      applicationId: ApplicationIdSchema,
      revisionId: z.uuid(),
      input: DraftPolicySimulationInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("capability_autonomy.revision.activate"),
      applicationId: ApplicationIdSchema,
      revisionId: z.uuid(),
      input: ActivatePolicyRevisionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("capability_autonomy.revision.retire"),
      applicationId: ApplicationIdSchema,
      revisionId: z.uuid(),
      input: RetirePolicyRevisionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("capability_autonomy.kill.set"),
      applicationId: ApplicationIdSchema,
      capability: CapabilityNameSchema,
      input: SetCapabilityKillInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("capability_reliability.recompute"),
      applicationId: ApplicationIdSchema,
      input: RecomputeReliabilityInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("capability_reliability.decision.record"),
      applicationId: ApplicationIdSchema,
      input: RecordReliabilityDecisionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("agent.update"),
      key: EveFleetAgentKeySchema,
      input: EveFleetAgentPatchSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("agent.enable"),
      key: EveFleetAgentKeySchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("agent.disable"),
      key: EveFleetAgentKeySchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("agent.runtime.start"),
      key: EveFleetAgentKeySchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("agent.runtime.stop"),
      key: EveFleetAgentKeySchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("agent.runtime.restart"),
      key: EveFleetAgentKeySchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("agent.reconcile"),
    })
    .strict(),
  z
    .object({
      type: z.literal("product_roadmap_item.create"),
      applicationId: ApplicationIdSchema,
      input: RoadmapItemCreateInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("product_roadmap_decision.decide"),
      applicationId: ApplicationIdSchema,
      roadmapItemId: RoadmapItemIdSchema,
      input: RoadmapDecisionRequestSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("product_goal_commitment.create"),
      applicationId: ApplicationIdSchema,
      input: GoalCommitmentCreateInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("product_roadmap_item_goal_commitment_link.create"),
      applicationId: ApplicationIdSchema,
      roadmapItemId: RoadmapItemIdSchema,
      input: RoadmapItemGoalCommitmentLinkCreateInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("support_product_signal.extract_label"),
      applicationId: ApplicationIdSchema,
      input: SupportProductSignalExtractLabelInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("support_product_signal.extraction.queue"),
      applicationId: ApplicationIdSchema,
      requestId: z.uuid(),
      input: SupportProductSignalExtractLabelsInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("support_product_signal.propose"),
      applicationId: ApplicationIdSchema,
      input: SupportProductSignalProposeInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("support_product_signal.disposition"),
      applicationId: ApplicationIdSchema,
      signalId: z.uuid(),
      input: SupportProductSignalDispositionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("support_product_signal.supersede"),
      applicationId: ApplicationIdSchema,
      signalId: z.uuid(),
      input: SupportProductSignalSupersedeInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("support_product_cluster.propose"),
      applicationId: ApplicationIdSchema,
      input: SupportProductClusterProposeInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("support_product_cluster.disposition"),
      applicationId: ApplicationIdSchema,
      clusterId: z.uuid(),
      input: SupportProductClusterDispositionInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("support_product_cluster.materialize_feedback"),
      applicationId: ApplicationIdSchema,
      clusterId: z.uuid(),
      input: SupportProductMaterializeInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("growthbook_experiment.propose"),
      applicationId: ApplicationIdSchema,
      input: GrowthBookProposeCommandInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("lifecycle.opportunity.record"),
      applicationId: ApplicationIdSchema,
      input: OpportunityRecordInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("lifecycle.hypothesis.record"),
      applicationId: ApplicationIdSchema,
      input: HypothesisRecordInputSchema,
    })
    .strict(),
]);
export type PayloadOperatorCommand = z.infer<
  typeof PayloadOperatorCommandSchema
>;

export const PayloadOperatorCommandRequestSchema = z
  .object({
    actor: z
      .object({
        id: z.string().min(1).max(500),
      })
      .strict(),
    command: PayloadOperatorCommandSchema,
  })
  .strict();
export type PayloadOperatorCommandRequest = z.infer<
  typeof PayloadOperatorCommandRequestSchema
>;

export const ApplicationsResponseSchema = z
  .object({ applications: z.array(OperatorApplicationSchema) })
  .strict();

export const ApprovalsResponseSchema = z
  .object({ approvals: z.array(ApprovalSchema) })
  .strict();
