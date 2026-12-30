import type {
  Evidence,
  ExternalAction,
  IntegrationConnection,
  JsonValue,
} from "@lantern/company-model";
import {
  CampaignSchema,
  SocialExportPackageRevisionSchema,
  SocialExportPackageSchema,
  SocialPublicationActionRequestSchema,
  mastodonAccountIdentity,
  mastodonAccountsReadScope,
  mastodonPublicationCapability,
  mastodonProvider,
  mastodonStatusesReadScope,
  mastodonStatusesWriteScope,
  type Campaign,
  type CampaignSnapshot,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/db";
import type { SocialPublishFrequencyPolicy } from "@lantern/core";
import type { createMastodonReconciler } from "./../src/mastodon-reconciliation.js";
import { mastodonReconciliationPortFixture } from "./../../../test-support/mastodon-reconciliation-port.js";
import { vi } from "vitest";
import {
  createSocialPublisherActionAdapter,
  type MastodonClientLike,
} from "./../src/social-publisher-actions.js";

export const applicationId = "11111111-1111-4111-8111-111111111111";

export const companyId = "22222222-2222-4222-8222-222222222222";

export const connectionId = "33333333-3333-4333-8333-333333333333";

export const packageId = "44444444-4444-4444-8444-444444444444";

export const campaignId = "55555555-5555-4555-8555-555555555555";

export const deliverableId = "66666666-6666-4666-8666-666666666666";

const evidenceId = "77777777-7777-4777-8777-777777777777";

export const accountIdentity = mastodonAccountIdentity("mastodon.social", "42");

export const secretToken = "mastodon-secret-token-do-not-leak";

export const revision = SocialExportPackageRevisionSchema.parse({
  packageId,
  applicationId,
  revision: 1,
  sha256: "a".repeat(64),
  campaignId,
  campaignRevision: 1,
  deliverableId,
  deliverableRevision: 1,
  constraintPack: {
    key: "mastodon_post",
    revision: 1,
    platform: "mastodon",
    placement: "status",
  },
  accountRef: "spore-mastodon-main",
  locale: "en-US",
  copy: "Spore makes the first grow calm.",
  thread: [],
  media: [],
  destination: null,
  scheduledAt: null,
  checklist: [],
  sourceEvidenceIds: [evidenceId],
  createdBy: "operator",
  createdAt: "2026-09-09T12:00:00.000Z",
});

export const headPackage = SocialExportPackageSchema.parse({
  id: packageId,
  applicationId,
  campaignId,
  deliverableId,
  revision: 1,
  sha256: revision.sha256,
  createdBy: "operator",
  createdAt: "2026-09-09T12:00:00.000Z",
  updatedAt: "2026-09-09T12:00:00.000Z",
});

export function buildCampaign(overrides: Partial<Campaign> = {}): Campaign {
  return CampaignSchema.parse({
    id: campaignId,
    applicationId,
    name: "Spore growth campaign",
    status: "active",
    version: 1,
    brief: {
      objective: "Grow spore installs",
      audience: "Indoor gardeners",
      message: "Spore makes the first grow calm.",
      offer: null,
      constraints: [],
    },
    opportunityIds: ["cccccccc-cccc-4ccc-8ccc-cccccccccccc"],
    hypothesisIds: ["dddddddd-dddd-4ddd-8ddd-dddddddddddd"],
    experimentIds: [],
    startsAt: null,
    endsAt: null,
    deliverables: [
      {
        id: deliverableId,
        applicationId,
        campaignId,
        name: "Launch post",
        channel: "social",
        format: "mastodon_post",
        brief: "Announce the launch",
        risk: "low",
        distribution: {
          destination: "mastodon",
          locale: "en-US",
          scheduledAt: null,
          notes: "",
        },
        targetMetric: {
          metricKey: "installs",
          direction: "increase",
          baseline: null,
          target: 100,
          unit: "installs",
        },
        dueAt: null,
        assetId: null,
        assetRevisionId: null,
        runId: null,
        externalActionId: null,
        version: 1,
        readiness: {
          state: "distributed",
          issues: [],
          assetStatus: null,
          currentContentSha256: null,
          linkedContentSha256: null,
          approvalStatus: "approved",
          externalActionStatus: null,
        },
        createdAt: "2026-09-09T12:00:00.000Z",
        updatedAt: "2026-09-09T12:00:00.000Z",
      },
    ],
    templateSource: null,
    createdBy: "operator",
    createdAt: "2026-09-09T12:00:00.000Z",
    updatedAt: "2026-09-09T12:00:00.000Z",
    ...overrides,
  });
}

export const campaign = buildCampaign();

export const connection: IntegrationConnection = {
  id: connectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-09T12:00:00.000Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "88888888-8888-4888-8888-888888888888",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: mastodonProvider,
  displayName: "Mastodon",
  capabilities: [mastodonPublicationCapability],
  secretRef: "MASTODON_ACCESS_TOKEN",
  grantedScopes: [
    mastodonAccountsReadScope,
    mastodonStatusesReadScope,
    mastodonStatusesWriteScope,
  ],
  accountIdentity,
  manifestRevision: "mastodon@1.0.0",
  enabled: true,
  health: { status: "healthy", code: null, message: null, retryAt: null },
  lastCheckedAt: "2026-09-09T12:00:00.000Z",
  updatedAt: "2026-09-09T12:00:00.000Z",
};

export function buildAction(
  overrides: Partial<ExternalAction> = {},
): ExternalAction {
  const request = SocialPublicationActionRequestSchema.parse({
    connectionId,
    accountIdentity,
    packageId,
    revision,
    revisionSha256: revision.sha256,
    scheduledAt: null,
  });
  return {
    id: "99999999-9999-4999-8999-999999999999",
    type: "external_action",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-09T12:01:00.000Z",
    createdBy: { kind: "human", id: "operator" },
    traceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    causationId: null,
    correlationId: null,
    provenance: [],
    runId: null,
    capability: mastodonPublicationCapability,
    riskClass: 2,
    status: "executing",
    request: request as JsonValue,
    requestSha256: canonicalSha256(request),
    idempotencyKey: "social-publication:conn:request-1",
    approvalId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    providerReference: null,
    ...overrides,
  };
}

export function harness(
  overrides: {
    action?: ExternalAction;
    currentRevision?: typeof revision;
    campaignPackages?: readonly (typeof headPackage)[];
    campaignSnapshot?: CampaignSnapshot;
    application?: Awaited<
      ReturnType<
        Parameters<
          typeof createSocialPublisherActionAdapter
        >[0]["loadApplication"]
      >
    >;
    connection?: IntegrationConnection | null;
    verifyCredentials?: MastodonClientLike["verifyCredentials"];
    postStatus?: MastodonClientLike["postStatus"];
    admitPublication?: (
      context: Parameters<
        ReturnType<typeof createSocialPublisherActionAdapter>["execute"]
      >[0],
      sequence: number,
      verifiedSecretRef: string,
    ) => Promise<void>;
    dispatchPublication?: Parameters<
      typeof createSocialPublisherActionAdapter
    >[0]["dispatchPublication"];
    reconcilePublication?: ReturnType<typeof createMastodonReconciler>;
    recentStatuses?: MastodonClientLike["recentStatuses"];
    loadSecret?: (reference: string) => string;
    loadRecentPublishTimestamps?: () => Promise<readonly string[]>;
    policy?: SocialPublishFrequencyPolicy;
    hasUnresolvedPublication?: () => Promise<"clear" | "unresolved">;
    recordEvidence?: (evidence: Evidence) => Promise<Evidence>;
    withPublicationLock?: <T>(
      companyId: string,
      accountIdentity: string,
      fn: () => Promise<T>,
    ) => Promise<T>;
    now?: () => Date;
  } = {},
) {
  const recorded: unknown[] = [];
  const verifiedAccount = {
    id: "42",
    username: "spore",
    acct: "spore",
    url: "https://mastodon.social/@spore",
  };
  const verifyCredentials =
    overrides.verifyCredentials ?? vi.fn(async () => verifiedAccount);
  const postStatus =
    overrides.postStatus ??
    vi.fn(async () => ({
      id: "status-1",
      url: "https://mastodon.social/@spore/status-1",
      uri: "https://mastodon.social/@spore/status-1",
      content: "<p>Spore makes the first grow calm.</p>",
      created_at: "2026-09-09T12:05:00.000Z",
      account: {
        id: "42",
        username: "spore",
        acct: "spore",
        url: "https://mastodon.social/@spore",
      },
    }));
  const recentStatuses = overrides.recentStatuses ?? vi.fn(async () => []);
  const client: MastodonClientLike = {
    verifyCredentials,
    postStatus,
    recentStatuses,
  };
  const lock: {
    withPublicationLock: NonNullable<typeof overrides.withPublicationLock>;
  } = {
    withPublicationLock:
      overrides.withPublicationLock ?? (async (...[, , fn]) => fn()),
  };
  const lockScope = vi.spyOn(lock, "withPublicationLock");
  const dependencies = {
    reconcilePublication: vi.fn(
      overrides.reconcilePublication ??
        mastodonReconciliationPortFixture(
          overrides.now ?? (() => new Date("2026-09-09T12:05:01.000Z")),
        ),
    ),
    admitPublication: vi.fn(overrides.admitPublication ?? (async () => {})),
    dispatchPublication: vi.fn(
      overrides.dispatchPublication ??
        (async (_context, _sequence, invoke) => invoke()),
    ),
    connections: {
      get: vi.fn(async () =>
        overrides.connection === undefined ? connection : overrides.connection,
      ),
    },
    packages: {
      getRevision: vi.fn(async () => overrides.currentRevision ?? revision),
      listByCampaign: vi.fn(
        async () => overrides.campaignPackages ?? [headPackage],
      ),
    },
    campaigns: {
      snapshot: vi.fn(
        async () => overrides.campaignSnapshot ?? { campaigns: [campaign] },
      ),
    },
    evidence: {
      record: vi.fn(
        overrides.recordEvidence ??
          (async (evidence: Evidence) => {
            recorded.push(evidence);
            return evidence;
          }),
      ),
    },
    loadApplication: vi.fn(async () =>
      overrides.application === undefined
        ? {
            companyId,
            status: "active",
            controls: { externalActionsEnabled: true, publishingEnabled: true },
          }
        : overrides.application,
    ),
    loadSecret: vi.fn(overrides.loadSecret ?? (() => secretToken)),
    loadRecentPublishTimestamps: vi.fn(
      overrides.loadRecentPublishTimestamps ?? (async () => []),
    ),
    ...(overrides.policy ? { policy: overrides.policy } : {}),
    hasUnresolvedPublication: vi.fn(
      overrides.hasUnresolvedPublication ?? (async () => "clear" as const),
    ),
    withPublicationLock: lock.withPublicationLock,
    createClient: vi.fn(() => client),
    now: overrides.now ?? (() => new Date("2026-09-09T12:05:01.000Z")),
  };
  return {
    action: overrides.action ?? buildAction(),
    adapter: createSocialPublisherActionAdapter(dependencies),
    dependencies,
    lockScope,
    recorded,
    verifyCredentials,
    postStatus,
    recentStatuses,
  };
}

export function run(test: ReturnType<typeof harness>) {
  return test.adapter.execute({
    action: test.action,
    idempotencyKey: test.action.idempotencyKey,
    signal: new AbortController().signal,
  });
}
