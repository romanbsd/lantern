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
import { SecretResolutionError } from "@lantern/config";
import { SocialExportNotFoundError, canonicalSha256 } from "@lantern/db";
import { MastodonError } from "@lantern/adapters";
import { describe, expect, it, vi } from "vitest";
import {
  createSocialPublisherActionAdapter,
  type MastodonClientLike,
} from "../src/social-publisher-actions.js";
import { ExternalActionExecutionError } from "../src/external-action-runtime.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "22222222-2222-4222-8222-222222222222";
const connectionId = "33333333-3333-4333-8333-333333333333";
const packageId = "44444444-4444-4444-8444-444444444444";
const campaignId = "55555555-5555-4555-8555-555555555555";
const deliverableId = "66666666-6666-4666-8666-666666666666";
const evidenceId = "77777777-7777-4777-8777-777777777777";
const accountIdentity = mastodonAccountIdentity("mastodon.social", "42");
const secretToken = "mastodon-secret-token-do-not-leak";

const revision = SocialExportPackageRevisionSchema.parse({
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

const headPackage = SocialExportPackageSchema.parse({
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

function buildCampaign(overrides: Partial<Campaign> = {}): Campaign {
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

const campaign = buildCampaign();

const connection: IntegrationConnection = {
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

function buildAction(overrides: Partial<ExternalAction> = {}): ExternalAction {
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

function harness(
  overrides: {
    action?: ExternalAction;
    currentRevision?: typeof revision;
    campaignPackages?: readonly (typeof headPackage)[];
    campaignSnapshot?: CampaignSnapshot;
    application?: null | {
      companyId: string;
      status: string;
      controls: { externalActionsEnabled: boolean; publishingEnabled: boolean };
    };
    connection?: IntegrationConnection | null;
    verifyCredentials?: MastodonClientLike["verifyCredentials"];
    postStatus?: MastodonClientLike["postStatus"];
    recentStatuses?: MastodonClientLike["recentStatuses"];
    loadSecret?: (reference: string) => string;
    loadRecentPublishTimestamps?: () => Promise<readonly string[]>;
    policy?: {
      maxPostsPerWindow: number;
      windowMs: number;
      minGapMs: number;
    };
    hasUnresolvedPublication?: () => Promise<"clear" | "unresolved">;
    recordEvidence?: (evidence: Evidence) => Promise<Evidence>;
    withPublicationLock?: (
      companyId: string,
      accountIdentity: string,
      fn: () => Promise<unknown>,
    ) => Promise<unknown>;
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
  const dependencies = {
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
    policy: overrides.policy,
    hasUnresolvedPublication: vi.fn(
      overrides.hasUnresolvedPublication ?? (async () => "clear" as const),
    ),
    withPublicationLock: vi.fn(
      overrides.withPublicationLock ??
        (async (
          _companyId: string,
          _accountIdentity: string,
          fn: () => Promise<unknown>,
        ) => fn()),
    ),
    createClient: vi.fn(() => client),
    now: overrides.now ?? (() => new Date("2026-09-09T12:05:01.000Z")),
  };
  return {
    action: overrides.action ?? buildAction(),
    adapter: createSocialPublisherActionAdapter(dependencies),
    dependencies,
    recorded,
    verifyCredentials,
    postStatus,
    recentStatuses,
  };
}

function run(test: ReturnType<typeof harness>) {
  return test.adapter.execute({
    action: test.action,
    idempotencyKey: test.action.idempotencyKey,
    signal: new AbortController().signal,
  });
}

describe("Social publisher (Mastodon) external action", () => {
  it("publishes the pinned copy, records evidence, and passes the idempotency key through", async () => {
    const test = harness();
    await expect(run(test)).resolves.toMatchObject({
      providerReference: "mastodon.social:status-1",
      response: {
        publication: {
          kind: "status_publication",
          statusId: "status-1",
          recoveredViaReconciliation: false,
        },
        evidenceId: expect.any(String),
      },
    });
    expect(test.postStatus).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: "Spore makes the first grow calm.",
        idempotencyKey: test.action.idempotencyKey,
      }),
      expect.anything(),
    );
    expect(test.recorded).toHaveLength(1);
    expect(test.recorded[0]).toMatchObject({
      applicationId,
      source: "social:official_publication",
      sensitivity: "internal",
      content: expect.objectContaining({ statusId: "status-1" }),
    });
  });

  it("uses Mastodon's own created_at as observedAt instead of the local pre-publish clock", async () => {
    // The harness's postStatus response carries created_at one second before
    // the injected now() (publishAt) fixture — standing in for the drift
    // caused by credential-verification retries or a bounded rate-limit wait.
    // observedAt must reflect the provider's timestamp, since it feeds the
    // next proposal's frequency-policy check.
    const test = harness();
    const result = await run(test);
    expect(result.response.publication.observedAt).toBe(
      "2026-09-09T12:05:00.000Z",
    );
    expect(test.recorded[0]).toMatchObject({
      observedAt: "2026-09-09T12:05:00.000Z",
      provenance: [
        expect.objectContaining({ observedAt: "2026-09-09T12:05:00.000Z" }),
      ],
    });
  });

  it("records createdAt from the local clock read after the provider call resolves, not the pre-publish clock", async () => {
    // now() is called many times before publishing (fail-fast binding load,
    // the frequency pre-check, and the authority-stabilization loop) and
    // once more right after the provider call resolves. Flip the mock's
    // return value the moment postStatus resolves, standing in for
    // credential-retry/rate-limit delay between those two reads, so any
    // regression back to the pre-publish clock is caught.
    const prePublish = new Date("2026-09-09T12:00:00.000Z");
    const postPublish = new Date("2026-09-09T12:10:00.000Z");
    let published = false;
    const test = harness({
      now: () => (published ? postPublish : prePublish),
      postStatus: vi.fn(async () => {
        published = true;
        return {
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
        };
      }),
    });
    await run(test);
    expect(test.recorded[0]).toMatchObject({
      createdAt: postPublish.toISOString(),
    });
  });

  it("refuses a connection bound to a different Mastodon account", async () => {
    const test = harness({
      connection: {
        ...connection,
        accountIdentity: mastodonAccountIdentity("mastodon.social", "999"),
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "publication_connection_unauthorized",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses a connection scoped to a different application", async () => {
    const test = harness({
      connection: {
        ...connection,
        applicationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "publication_connection_unauthorized",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses when the pinned revision digest no longer matches the store", async () => {
    const test = harness({
      currentRevision: { ...revision, sha256: "f".repeat(64) },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_digest_mismatch",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses a stale package whose head revision has since advanced", async () => {
    const test = harness({
      campaignPackages: [{ ...headPackage, revision: 2 }],
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_stale_revision",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses a stale campaign whose version has since advanced", async () => {
    const test = harness({
      campaignSnapshot: {
        campaigns: [buildCampaign({ version: 2 })],
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_stale_campaign",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it.each(["cancelled", "paused", "completed"] as const)(
    "refuses to publish when the campaign is %s",
    async (status) => {
      const test = harness({
        campaignSnapshot: {
          campaigns: [buildCampaign({ status })],
        },
      });
      await expect(run(test)).rejects.toMatchObject({
        code: "social_publication_campaign_unavailable",
      });
      expect(test.postStatus).not.toHaveBeenCalled();
    },
  );

  it("refuses to publish when the campaign is no longer present", async () => {
    const test = harness({ campaignSnapshot: { campaigns: [] } });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_campaign_unavailable",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses to publish when the deliverable has been revised since the package was built", async () => {
    const test = harness({
      campaignSnapshot: {
        campaigns: [
          buildCampaign({
            deliverables: [{ ...campaign.deliverables[0]!, version: 2 }],
          }),
        ],
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_stale_deliverable",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses when the package is no longer available", async () => {
    const test = harness();
    test.dependencies.packages.getRevision.mockRejectedValueOnce(
      new SocialExportNotFoundError("gone"),
    );
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_package_unavailable",
    });
  });

  it("refuses a schedule that has drifted beyond tolerance", async () => {
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision,
      revisionSha256: revision.sha256,
      scheduledAt: "2026-09-09T09:00:00.000Z",
    });
    const action = buildAction({
      request: request as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const test = harness({ action });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_schedule_drift",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses a publish-now action executing after the campaign window has closed", async () => {
    const test = harness({
      campaignSnapshot: {
        campaigns: [buildCampaign({ endsAt: "2026-09-09T10:00:00.000Z" })],
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_outside_campaign_schedule",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses a publish-now action executing before the deliverable is due", async () => {
    const test = harness({
      campaignSnapshot: {
        campaigns: [
          buildCampaign({
            deliverables: [
              {
                ...campaign.deliverables[0]!,
                dueAt: "2026-09-10T00:00:00.000Z",
              },
            ],
          }),
        ],
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_outside_campaign_schedule",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses a scheduled action executing outside the campaign window, even within its own schedule drift tolerance", async () => {
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision,
      revisionSha256: revision.sha256,
      scheduledAt: "2026-09-09T11:00:00.000Z",
    });
    const action = buildAction({
      request: request as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const test = harness({
      action,
      campaignSnapshot: {
        campaigns: [buildCampaign({ endsAt: "2026-09-09T10:00:00.000Z" })],
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_outside_campaign_schedule",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses a request whose digest was tampered with", async () => {
    const test = harness({
      action: buildAction({ requestSha256: "0".repeat(64) }),
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "invalid_publication_request",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses a request whose pinned revision carries media", async () => {
    const rawRequest = {
      connectionId,
      accountIdentity,
      packageId,
      revision: { ...revision, media: [{ key: "cover" }] },
      revisionSha256: revision.sha256,
      scheduledAt: null,
    };
    const action = buildAction({
      request: rawRequest as unknown as JsonValue,
      requestSha256: canonicalSha256(rawRequest),
    });
    const test = harness({ action });
    await expect(run(test)).rejects.toMatchObject({
      code: "invalid_publication_request",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses when the application external-actions kill switch is off", async () => {
    const test = harness({
      application: {
        companyId,
        status: "active",
        controls: { externalActionsEnabled: false, publishingEnabled: true },
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "publication_disabled",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses when publishing is disabled for the application", async () => {
    const test = harness({
      application: {
        companyId,
        status: "active",
        controls: { externalActionsEnabled: true, publishingEnabled: false },
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "publication_disabled",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses when the credential secret cannot be resolved", async () => {
    const test = harness({
      loadSecret: () => {
        throw new SecretResolutionError("missing secret");
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "credential_unavailable",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("denies at execute-time when the frequency policy window is exceeded", async () => {
    const test = harness({
      loadRecentPublishTimestamps: async () => [
        "2026-09-09T01:00:00.000Z",
        "2026-09-09T03:00:00.000Z",
        "2026-09-09T05:00:00.000Z",
        "2026-09-09T07:00:00.000Z",
        "2026-09-09T09:00:00.000Z",
      ],
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_rate_limited_window_limit",
      retryable: true,
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("honors the frequency policy's own minimum-gap wait and publishes once it clears", async () => {
    const test = harness({
      policy: {
        maxPostsPerWindow: 5,
        windowMs: 24 * 60 * 60 * 1_000,
        minGapMs: 50,
      },
    });
    test.dependencies.loadRecentPublishTimestamps
      .mockResolvedValueOnce(["2026-09-09T12:05:00.970Z"])
      .mockResolvedValueOnce([]);
    await expect(run(test)).resolves.toMatchObject({
      response: { publication: { statusId: "status-1" } },
    });
    expect(test.postStatus).toHaveBeenCalledOnce();
    expect(test.dependencies.loadRecentPublishTimestamps).toHaveBeenCalledTimes(
      2,
    );
  });

  it("still denies once the minimum-gap wait elapses if the account is still not clear", async () => {
    const test = harness({
      policy: {
        maxPostsPerWindow: 5,
        windowMs: 24 * 60 * 60 * 1_000,
        minGapMs: 50,
      },
    });
    test.dependencies.loadRecentPublishTimestamps
      .mockResolvedValueOnce(["2026-09-09T12:05:00.970Z"])
      .mockResolvedValueOnce(["2026-09-09T12:05:00.990Z"]);
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_rate_limited_min_gap",
      retryable: true,
    });
    expect(test.postStatus).not.toHaveBeenCalled();
    expect(test.dependencies.loadRecentPublishTimestamps).toHaveBeenCalledTimes(
      2,
    );
  });

  it("honors a bounded Retry-After window and retries the same publish once", async () => {
    const postStatus = vi
      .fn()
      .mockRejectedValueOnce(
        new MastodonError(
          "rate limited",
          "rate_limit",
          true,
          429,
          undefined,
          10,
        ),
      )
      .mockResolvedValueOnce({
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
      });
    const test = harness({ postStatus });
    await expect(run(test)).resolves.toMatchObject({
      response: { publication: { statusId: "status-1" } },
    });
    expect(postStatus).toHaveBeenCalledTimes(2);
    const [firstCall, secondCall] = postStatus.mock.calls as [
      [{ idempotencyKey: string }],
      [{ idempotencyKey: string }],
    ];
    expect(secondCall[0].idempotencyKey).toBe(firstCall[0].idempotencyKey);
  });

  it("re-checks authority before retrying the honored Retry-After write and refuses if disabled during the wait", async () => {
    const postStatus = vi.fn(async () => {
      throw new MastodonError(
        "rate limited",
        "rate_limit",
        true,
        429,
        undefined,
        10,
      );
    });
    const test = harness({ postStatus });
    // Three stable reads get the pre-lock check, the post-lock check, and
    // the authority-stabilization loop's single reload through cleanly; the
    // fourth is the revalidation the retry itself must perform.
    test.dependencies.connections.get
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce({ ...connection, enabled: false });
    await expect(run(test)).rejects.toMatchObject({
      code: "publication_connection_unauthorized",
    });
    expect(postStatus).toHaveBeenCalledOnce();
  });

  it("does not honor a Retry-After window beyond the bounded ceiling", async () => {
    const postStatus = vi.fn(async () => {
      throw new MastodonError(
        "rate limited",
        "rate_limit",
        true,
        429,
        undefined,
        60_000,
      );
    });
    const test = harness({ postStatus });
    await expect(run(test)).rejects.toMatchObject({
      code: "mastodon_rate_limit",
    });
    expect(postStatus).toHaveBeenCalledOnce();
  });

  it("treats an abort during the honored Retry-After wait as the original rate-limit rejection, not an ambiguous outcome", async () => {
    const controller = new AbortController();
    const postStatus = vi.fn(async () => {
      // Simulates the execution lease's own timeout firing at the same
      // moment as the 429: the wait is aborted before it can even start, so
      // no second request was ever sent.
      controller.abort();
      throw new MastodonError(
        "rate limited",
        "rate_limit",
        true,
        429,
        undefined,
        5_000,
      );
    });
    const test = harness({ postStatus });
    await expect(
      test.adapter.execute({
        action: test.action,
        idempotencyKey: test.action.idempotencyKey,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({
      code: "mastodon_rate_limit",
      outcomeUnknown: false,
    });
    expect(postStatus).toHaveBeenCalledOnce();
  });

  it("forces reconciliation instead of a plain failure when the publication evidence envelope fails to build after a successful post", async () => {
    const postStatus = vi.fn(async () => ({
      id: "status-1",
      // Empty strings are neither url nor uri, so statusUrl resolves to "",
      // which fails MastodonPublicationResultSchema's min(1) after the post
      // already succeeded.
      url: "",
      uri: "",
      content: "<p>Spore makes the first grow calm.</p>",
      created_at: "2026-09-09T12:05:00.000Z",
      account: {
        id: "42",
        username: "spore",
        acct: "spore",
        url: "https://mastodon.social/@spore",
      },
    }));
    const test = harness({ postStatus });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_evidence_unrecorded",
      retryable: false,
      outcomeUnknown: true,
    });
  });

  it("forces reconciliation when the publication lock's transaction fails to commit after a successful publish", async () => {
    const test = harness({
      withPublicationLock: async (_companyId, _accountIdentity, fn) => {
        await fn();
        throw new Error("connection terminated unexpectedly");
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_commit_unresolved",
      retryable: false,
      outcomeUnknown: true,
    });
    expect(test.postStatus).toHaveBeenCalledOnce();
    expect(test.recorded).toHaveLength(1);
  });

  it("recovers via reconciliation when the publish call times out but actually landed", async () => {
    const postStatus = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    // recoverViaReconciliation bounds candidates to the current publish
    // attempt's own start time (the injected `now()` fixture), not an
    // unrelated lookback window, so the candidate's created_at must fall
    // at or after that fixture time.
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-recovered",
        url: "https://mastodon.social/@spore/status-recovered",
        uri: "https://mastodon.social/@spore/status-recovered",
        content: "<p>Spore makes the first grow calm.</p>",
        created_at: "2026-09-09T12:05:01.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({ postStatus, recentStatuses });
    await expect(run(test)).resolves.toMatchObject({
      response: {
        publication: {
          statusId: "status-recovered",
          recoveredViaReconciliation: true,
        },
      },
    });
  });

  it("uses the recovered status's created_at as observedAt, not the local pre-publish clock, when reconciling", async () => {
    const postStatus = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    // Landed a few seconds after the harness's fixed now() (publishAt) —
    // standing in for the provider-side delay a reconciled publish can have.
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-recovered",
        url: "https://mastodon.social/@spore/status-recovered",
        uri: "https://mastodon.social/@spore/status-recovered",
        content: "<p>Spore makes the first grow calm.</p>",
        created_at: "2026-09-09T12:05:06.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({ postStatus, recentStatuses });
    const result = await run(test);
    expect(result.response.publication.observedAt).toBe(
      "2026-09-09T12:05:06.000Z",
    );
    expect(test.recorded[0]).toMatchObject({
      observedAt: "2026-09-09T12:05:06.000Z",
    });
  });

  it("reconciles with a fresh signal even when the execution signal is already aborted", async () => {
    const controller = new AbortController();
    const postStatus = vi.fn(async () => {
      // Simulates the overall execution timeout firing at the same moment
      // the publish call fails ambiguously: the signal passed to execute()
      // is already aborted by the time reconciliation needs to run.
      controller.abort();
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-recovered",
        url: "https://mastodon.social/@spore/status-recovered",
        uri: "https://mastodon.social/@spore/status-recovered",
        content: "<p>Spore makes the first grow calm.</p>",
        created_at: "2026-09-09T12:05:01.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({ postStatus, recentStatuses });
    const result = await test.adapter.execute({
      action: test.action,
      idempotencyKey: test.action.idempotencyKey,
      signal: controller.signal,
    });
    expect(result.response).toMatchObject({
      publication: { recoveredViaReconciliation: true },
    });
    const reconciliationSignal = recentStatuses.mock.calls[0]?.[2] as
      AbortSignal | undefined;
    expect(reconciliationSignal).not.toBe(controller.signal);
    expect(reconciliationSignal?.aborted).toBe(false);
  });

  it("does not reconcile against a matching status posted before this publish attempt started", async () => {
    const postStatus = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-stale",
        url: "https://mastodon.social/@spore/status-stale",
        uri: "https://mastodon.social/@spore/status-stale",
        content: "<p>Spore makes the first grow calm.</p>",
        // Well before the harness's fixed `now()` (2026-09-09T12:05:01Z)
        // and outside the clock-skew tolerance: this is an unrelated prior
        // status, not the outcome of this attempt.
        created_at: "2026-09-09T11:00:00.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({ postStatus, recentStatuses });
    await expect(run(test)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ExternalActionExecutionError &&
        error.code === "social_publication_outcome_unknown" &&
        error.outcomeUnknown &&
        !error.retryable,
    );
  });

  it("reconciles a timeout against HTML-escaped provider content", async () => {
    const entityRevision = {
      ...revision,
      copy: "Spore & Friends now! \"great\" 'day' > big launch",
    };
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision: entityRevision,
      revisionSha256: entityRevision.sha256,
      scheduledAt: null,
    });
    const action = buildAction({
      request: request as unknown as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const postStatus = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-recovered",
        url: "https://mastodon.social/@spore/status-recovered",
        uri: "https://mastodon.social/@spore/status-recovered",
        content:
          "<p>Spore &amp; Friends now! &quot;great&quot; &#39;day&#39; &gt; big launch</p>",
        created_at: "2026-09-09T12:05:01.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({
      action,
      currentRevision: entityRevision,
      postStatus,
      recentStatuses,
    });
    await expect(run(test)).resolves.toMatchObject({
      response: {
        publication: {
          statusId: "status-recovered",
          recoveredViaReconciliation: true,
        },
      },
    });
  });

  it("reconciles a timeout against a custom emoji rendered as an <img alt> instead of stripping it away", async () => {
    const emojiRevision = {
      ...revision,
      copy: "Big launch :party: today",
    };
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision: emojiRevision,
      revisionSha256: emojiRevision.sha256,
      scheduledAt: null,
    });
    const action = buildAction({
      request: request as unknown as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const postStatus = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-recovered",
        url: "https://mastodon.social/@spore/status-recovered",
        uri: "https://mastodon.social/@spore/status-recovered",
        // Mastodon renders a custom emoji shortcode as an <img> with no
        // text node; the alt text is the only place the submitted plaintext
        // survives, so it must be restored, not dropped with the tag.
        content:
          '<p>Big launch <img class="custom-emoji" alt=":party:"> today</p>',
        created_at: "2026-09-09T12:05:01.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({
      action,
      currentRevision: emojiRevision,
      postStatus,
      recentStatuses,
    });
    await expect(run(test)).resolves.toMatchObject({
      response: {
        publication: {
          statusId: "status-recovered",
          recoveredViaReconciliation: true,
        },
      },
    });
  });

  it("reconciles a timeout against literal angle-bracket text instead of stripping it as a tag", async () => {
    const angleBracketRevision = {
      ...revision,
      copy: "Announcing <launch> day",
    };
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision: angleBracketRevision,
      revisionSha256: angleBracketRevision.sha256,
      scheduledAt: null,
    });
    const action = buildAction({
      request: request as unknown as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const postStatus = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-recovered",
        url: "https://mastodon.social/@spore/status-recovered",
        uri: "https://mastodon.social/@spore/status-recovered",
        // Mastodon HTML-escapes the literal "<launch>" the same way it
        // would escape an actual tag; recoverViaReconciliation must not
        // strip the submitted plaintext's literal angle brackets as though
        // they were HTML, or this would never match.
        content: "<p>Announcing &lt;launch&gt; day</p>",
        created_at: "2026-09-09T12:05:01.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({
      action,
      currentRevision: angleBracketRevision,
      postStatus,
      recentStatuses,
    });
    await expect(run(test)).resolves.toMatchObject({
      response: {
        publication: {
          statusId: "status-recovered",
          recoveredViaReconciliation: true,
        },
      },
    });
  });

  it("reconciles a timeout against a URL rendered as adjacent inline spans", async () => {
    const destinationRevision = {
      ...revision,
      destination: {
        url: "https://example.com/x",
        canonicalUrl: "https://example.com/x",
        utm: { source: "mastodon", medium: "social", campaign: "launch" },
      },
    };
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision: destinationRevision,
      revisionSha256: destinationRevision.sha256,
      scheduledAt: null,
    });
    const action = buildAction({
      request: request as unknown as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const postStatus = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-recovered",
        url: "https://mastodon.social/@spore/status-recovered",
        uri: "https://mastodon.social/@spore/status-recovered",
        // Mastodon renders links as adjacent inline <span> nodes rather
        // than a single text run; a tag-strip that inserts a space per
        // tag would wrongly split "https://" from "example.com/x".
        content:
          '<p>Spore makes the first grow calm.</p><p><a href="https://example.com/x"><span class="invisible">https://</span><span class="">example.com/x</span></a></p>',
        created_at: "2026-09-09T12:05:01.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({
      action,
      currentRevision: destinationRevision,
      postStatus,
      recentStatuses,
    });
    await expect(run(test)).resolves.toMatchObject({
      response: {
        publication: {
          statusId: "status-recovered",
          recoveredViaReconciliation: true,
        },
      },
    });
  });

  it("publishes the destination's canonical UTM-tagged URL, not the plain destination url", async () => {
    const destinationRevision = {
      ...revision,
      destination: {
        url: "https://example.com/x",
        canonicalUrl: "https://example.com/x?utm_source=mastodon",
        utm: { source: "mastodon", medium: "social", campaign: "launch" },
      },
    };
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision: destinationRevision,
      revisionSha256: destinationRevision.sha256,
      scheduledAt: null,
    });
    const action = buildAction({
      request: request as unknown as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const test = harness({ action, currentRevision: destinationRevision });
    await run(test);
    const [[posted]] = test.postStatus.mock.calls;
    expect((posted as { status: string }).status).toContain(
      "https://example.com/x?utm_source=mastodon",
    );
  });

  it("refuses to publish when the rendered status (copy + destination URL) exceeds the constraint pack limit", async () => {
    const destinationRevision = {
      ...revision,
      copy: "x".repeat(490),
      destination: {
        url: "https://example.com/x",
        canonicalUrl: "https://example.com/x",
        utm: { source: "mastodon", medium: "social", campaign: "launch" },
      },
    };
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision: destinationRevision,
      revisionSha256: destinationRevision.sha256,
      scheduledAt: null,
    });
    const action = buildAction({
      request: request as unknown as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const test = harness({ action, currentRevision: destinationRevision });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_status_too_long",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("counts a URL at Mastodon's fixed weighted length, not its literal length, so a short URL can't undercount toward the limit", async () => {
    // 480 + "\n\n" (2) + literal "https://a.co/x" (14) = 496: under 500 by a
    // raw code-point count. Mastodon counts every URL as a fixed 23 chars
    // regardless of its real length, so the true count is 480 + 2 + 23 =
    // 505 — over the limit, and this must be rejected before publishing.
    const destinationRevision = {
      ...revision,
      copy: "x".repeat(480),
      destination: {
        url: "https://a.co/x",
        canonicalUrl: "https://a.co/x",
        utm: { source: "mastodon", medium: "social", campaign: "launch" },
      },
    };
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision: destinationRevision,
      revisionSha256: destinationRevision.sha256,
      scheduledAt: null,
    });
    const action = buildAction({
      request: request as unknown as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const test = harness({ action, currentRevision: destinationRevision });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_status_too_long",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("counts a URL's trailing punctuation as ordinary text, not folded into the fixed URL weight", async () => {
    // The greedy URL match absorbs trailing punctuation ("x)."), so without
    // carving it back out as ordinary text, a URL immediately followed by
    // punctuation weighs 2 characters too little and an over-limit status is
    // wrongly allowed through to the provider.
    const destinationRevision = {
      ...revision,
      copy: `${"x".repeat(476)} https://a.co/x).`,
      destination: null,
    };
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision: destinationRevision,
      revisionSha256: destinationRevision.sha256,
      scheduledAt: null,
    });
    const action = buildAction({
      request: request as unknown as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const test = harness({ action, currentRevision: destinationRevision });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_status_too_long",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("fails closed as outcome-unknown when a timeout cannot be reconciled", async () => {
    const postStatus = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    const recentStatuses = vi.fn(async () => []);
    const test = harness({ postStatus, recentStatuses });
    await expect(run(test)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ExternalActionExecutionError &&
        error.code === "social_publication_outcome_unknown" &&
        error.outcomeUnknown &&
        !error.retryable,
    );
  });

  it("never retries blindly when a network error is also inconclusive on reconciliation", async () => {
    const postStatus = vi.fn(async () => {
      throw new MastodonError("connection reset", "network", true, null);
    });
    const recentStatuses = vi.fn(async () => []);
    const test = harness({ postStatus, recentStatuses });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_outcome_unknown",
      outcomeUnknown: true,
    });
    expect(recentStatuses).toHaveBeenCalledOnce();
  });

  it("reconciles instead of failing when the response was 2xx but the body was unparsable", async () => {
    const postStatus = vi.fn(async () => {
      throw new MastodonError(
        "response did not match the expected schema",
        "integrity",
        false,
        200,
      );
    });
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-recovered",
        url: "https://mastodon.social/@spore/status-recovered",
        uri: "https://mastodon.social/@spore/status-recovered",
        content: "<p>Spore makes the first grow calm.</p>",
        created_at: "2026-09-09T12:05:01.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({ postStatus, recentStatuses });
    await expect(run(test)).resolves.toMatchObject({
      response: {
        publication: {
          statusId: "status-recovered",
          recoveredViaReconciliation: true,
        },
      },
    });
  });

  it("does not treat a non-2xx integrity rejection as ambiguous", async () => {
    const postStatus = vi.fn(async () => {
      throw new MastodonError("unprocessable entity", "integrity", false, 422);
    });
    const recentStatuses = vi.fn(async () => []);
    const test = harness({ postStatus, recentStatuses });
    await expect(run(test)).rejects.toMatchObject({
      code: "mastodon_integrity",
      retryable: false,
      outcomeUnknown: false,
    });
    expect(recentStatuses).not.toHaveBeenCalled();
  });

  it("maps a non-retryable provider rejection (4xx) straight through", async () => {
    const postStatus = vi.fn(async () => {
      throw new MastodonError("forbidden", "authorization_scope", false, 403);
    });
    const test = harness({ postStatus });
    await expect(run(test)).rejects.toMatchObject({
      code: "mastodon_authorization_scope",
      retryable: false,
      outcomeUnknown: false,
    });
  });

  it("maps a provider rate limit (429) to a retryable error", async () => {
    const postStatus = vi.fn(async () => {
      throw new MastodonError("slow down", "rate_limit", true, 429);
    });
    const test = harness({ postStatus });
    await expect(run(test)).rejects.toMatchObject({
      code: "mastodon_rate_limit",
      retryable: true,
      outcomeUnknown: false,
    });
  });

  it("never leaks the resolved secret into thrown errors or recorded evidence", async () => {
    const postStatus = vi.fn(async () => {
      throw new MastodonError(
        `request failed with token ${secretToken}`,
        "authorization_scope",
        false,
        401,
      );
    });
    const test = harness({ postStatus });
    let caught: unknown;
    try {
      await run(test);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ExternalActionExecutionError);
    expect(JSON.stringify(caught)).not.toContain(secretToken);
    // The provider can echo arbitrary (possibly sensitive) request/response
    // content into its error text; the wrapped error's own .message must
    // never forward that raw text, since it flows into logs/alerts
    // unchanged.
    expect((caught as Error).message).not.toContain(secretToken);
    expect(
      test.recorded.every(
        (entry) => !JSON.stringify(entry).includes(secretToken),
      ),
    ).toBe(true);
  });

  it("re-verifies the credential before publishing and refuses on account mismatch", async () => {
    const verifyCredentials = vi.fn(async () => ({
      id: "999",
      username: "someone-else",
      acct: "someone-else",
      url: "https://mastodon.social/@someone-else",
    }));
    const test = harness({ verifyCredentials });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_account_mismatch",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses to publish while a prior outcome on the connection is unresolved", async () => {
    const test = harness({
      hasUnresolvedPublication: async () => "unresolved",
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_unresolved_prior_outcome",
      retryable: false,
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("proceeds when another action on the connection is executing with a still-live lease", async () => {
    // Not a conflict: this call only runs after acquiring the per-account
    // lock, which already guarantees no other worker can be concurrently
    // inside its own critical section for this account.
    const test = harness({
      hasUnresolvedPublication: async () => "clear",
    });
    await run(test);
    expect(test.postStatus).toHaveBeenCalledOnce();
  });

  it("excludes the current action's own id when checking for unresolved publications", async () => {
    const test = harness();
    await run(test);
    expect(
      test.dependencies.hasUnresolvedPublication,
    ).toHaveBeenCalledExactlyOnceWith(
      companyId,
      accountIdentity,
      test.action.id,
    );
  });

  it("re-checks kill switches inside the lock and fails closed if the connection was disabled while queued", async () => {
    const test = harness();
    test.dependencies.connections.get
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce({ ...connection, enabled: false });
    await expect(run(test)).rejects.toMatchObject({
      code: "publication_connection_unauthorized",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("re-checks application kill switches inside the lock and fails closed if publishing was disabled while queued", async () => {
    const test = harness();
    test.dependencies.loadApplication
      .mockResolvedValueOnce({
        companyId,
        status: "active",
        controls: { externalActionsEnabled: true, publishingEnabled: true },
      })
      .mockResolvedValueOnce({
        companyId,
        status: "active",
        controls: { externalActionsEnabled: true, publishingEnabled: false },
      });
    await expect(run(test)).rejects.toMatchObject({
      code: "publication_disabled",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("re-checks the package revision inside the lock and refuses a revision that advanced while queued", async () => {
    const test = harness();
    test.dependencies.packages.listByCampaign
      .mockResolvedValueOnce([headPackage])
      .mockResolvedValueOnce([{ ...headPackage, revision: 2 }]);
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_stale_revision",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("re-checks the campaign inside the lock and refuses one cancelled while queued", async () => {
    const test = harness();
    test.dependencies.campaigns.snapshot
      .mockResolvedValueOnce({ campaigns: [campaign] })
      .mockResolvedValueOnce({
        campaigns: [buildCampaign({ status: "cancelled" })],
      });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_campaign_unavailable",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("re-checks authority one final time after credential verification and refuses if disabled during the wait", async () => {
    const test = harness();
    test.dependencies.connections.get
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce({ ...connection, enabled: false });
    await expect(run(test)).rejects.toMatchObject({
      code: "publication_connection_unauthorized",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("reloads and re-verifies the credential if secretRef rotates while the prior one was being verified", async () => {
    const rotatedSecretRef = "MASTODON_ACCESS_TOKEN_V2";
    const test = harness({
      loadSecret: (reference: string) =>
        reference === rotatedSecretRef ? "rotated-secret-token" : secretToken,
    });
    test.dependencies.connections.get
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce({ ...connection, secretRef: rotatedSecretRef })
      // The authority-stabilization loop reloads once more after rebuilding
      // the client with the rotated secret, to confirm it didn't rotate
      // again mid-reverification; this second read must agree for the loop
      // to stop.
      .mockResolvedValueOnce({ ...connection, secretRef: rotatedSecretRef });
    await run(test);
    expect(test.dependencies.createClient).toHaveBeenCalledTimes(2);
    expect(test.dependencies.createClient).toHaveBeenLastCalledWith(
      "mastodon.social",
      "rotated-secret-token",
    );
    expect(test.postStatus).toHaveBeenCalledTimes(1);
  });

  it("fails closed instead of publishing if the secretRef keeps rotating and authority never stabilizes", async () => {
    let rotation = 0;
    const test = harness({
      loadSecret: () => `rotating-secret-token-${String(rotation)}`,
    });
    test.dependencies.connections.get.mockImplementation(async () => {
      rotation += 1;
      return {
        ...connection,
        secretRef: `MASTODON_ACCESS_TOKEN_V${String(rotation)}`,
      };
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_authority_unstable",
      retryable: true,
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("loads the credential only once, inside the lock, so a rotated secret is used", async () => {
    const test = harness();
    test.dependencies.loadSecret.mockImplementationOnce(
      () => "rotated-secret-token",
    );
    await run(test);
    expect(test.dependencies.loadSecret).toHaveBeenCalledTimes(1);
    expect(test.dependencies.createClient).toHaveBeenCalledWith(
      "mastodon.social",
      "rotated-secret-token",
    );
  });

  it("runs the frequency check and publish under the per-account lock", async () => {
    const test = harness();
    await run(test);
    expect(
      test.dependencies.withPublicationLock,
    ).toHaveBeenCalledExactlyOnceWith(
      companyId,
      accountIdentity,
      expect.any(Function),
    );
    const lockCall =
      test.dependencies.withPublicationLock.mock.invocationCallOrder[0]!;
    const loadTimestampsCall =
      test.dependencies.loadRecentPublishTimestamps.mock
        .invocationCallOrder[0]!;
    const postStatusCall = (
      test.postStatus as unknown as { mock: { invocationCallOrder: number[] } }
    ).mock.invocationCallOrder[0]!;
    expect(loadTimestampsCall).toBeGreaterThan(lockCall);
    expect(postStatusCall).toBeGreaterThan(loadTimestampsCall);
  });

  it("records evidence before the publication lock releases", async () => {
    const test = harness();
    await run(test);
    const postStatusCall = (
      test.postStatus as unknown as { mock: { invocationCallOrder: number[] } }
    ).mock.invocationCallOrder[0]!;
    const recordEvidenceCall = (
      test.dependencies.evidence.record as unknown as {
        mock: { invocationCallOrder: number[] };
      }
    ).mock.invocationCallOrder[0]!;
    expect(recordEvidenceCall).toBeGreaterThan(postStatusCall);
    expect(test.recorded).toHaveLength(1);
  });

  it("forces reconciliation instead of a normal failure when evidence recording fails after a successful post", async () => {
    const test = harness({
      recordEvidence: async () => {
        throw new Error("database unavailable");
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_evidence_unrecorded",
      retryable: false,
      outcomeUnknown: true,
    });
    expect(test.postStatus).toHaveBeenCalledOnce();
  });
});
