import { describe, expect, it, vi } from "vitest";
import type {
  ExternalAction,
  IntegrationConnection,
} from "@lantern/company-model";
import {
  ApplicationIdSchema,
  IdempotencyKeySchema,
  IntegrationConnectionIdSchema,
  ApplicationConfigurationSchema,
  SocialExportPackageRevisionSchema,
  mastodonAccountIdentity,
  mastodonAccountsReadScope,
  mastodonPublicationCapability,
  mastodonProvider,
  mastodonStatusesReadScope,
  mastodonStatusesWriteScope,
  type OperatorApplication,
} from "@lantern/contracts";
import type {
  ApplicationStore,
  CampaignStore,
  IntegrationConnectionStore,
  SocialExportStore,
  SocialPublisherReservationStore,
} from "@lantern/db";
import {
  IntegrationConnectionNotFoundError,
  IntegrationConnectionStateError,
} from "@lantern/db";
import type { ExternalActionCommandStore } from "../src/operator-command-service.js";
import { ExternalActionProposalService } from "../src/external-action-proposal-service.js";

const companyId = "11111111-1111-4111-8111-111111111111";
const applicationId = ApplicationIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const connectionId = IntegrationConnectionIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);
const packageId = "44444444-4444-4444-8444-444444444444";
const campaignId = "55555555-5555-4555-8555-555555555555";
const deliverableId = "66666666-6666-4666-8666-666666666666";
const evidenceId = "77777777-7777-4777-8777-777777777777";
const accountIdentity = mastodonAccountIdentity("mastodon.social", "42");

const configuration = ApplicationConfigurationSchema.parse({
  productSummary: "Private journal",
  platforms: ["android"],
  packageIdentifiers: {
    iosBundleId: null,
    androidPackageName: "com.example.spore",
  },
  stores: {
    appleAppId: null,
    googlePlayPackage: "com.example.spore",
    googlePlayOpenTestingTrack: "beta",
  },
  releaseArtifacts: { allowedDownloadHosts: ["ci.example"] },
});

function buildApplication(
  overrides: Partial<OperatorApplication["controls"]> = {},
): OperatorApplication {
  return {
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
      ...overrides,
    },
    configuration,
  };
}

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

function buildConnection(
  overrides: Partial<IntegrationConnection> = {},
): IntegrationConnection {
  return {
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
    displayName: "spore-mastodon-main",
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
    ...overrides,
  };
}

// Permissive by default (no startsAt/endsAt/dueAt restriction) so tests that
// don't care about the campaign-window check aren't forced to configure one.
const defaultCampaignSnapshot = {
  campaigns: [
    {
      id: campaignId,
      startsAt: null as string | null,
      endsAt: null as string | null,
      deliverables: [{ id: deliverableId, dueAt: null as string | null }],
    },
  ],
};

function service(
  options: {
    application?: OperatorApplication | null;
    connection?: IntegrationConnection | null;
    existingActions?: readonly (ExternalAction & {
      completedAt?: string | null;
    })[];
    revision?: typeof revision;
    campaignSnapshot?: typeof defaultCampaignSnapshot;
  } = {},
) {
  const application = options.application ?? buildApplication();
  const connection =
    options.connection === undefined ? buildConnection() : options.connection;
  const existingActions = options.existingActions ?? [];
  const packageRevision = options.revision ?? revision;
  const campaignSnapshot = options.campaignSnapshot ?? defaultCampaignSnapshot;

  const propose = vi.fn(async (action: ExternalAction) => action);
  const findByIdempotencyKey = vi.fn(
    async (): Promise<ExternalAction | null> => null,
  );
  const externalActions = {
    propose,
    findByIdempotencyKey,
    list: vi.fn(async () => existingActions),
  } as unknown as ExternalActionCommandStore;
  const applications = {
    list: vi.fn(async () => [application]),
    companyId: vi.fn(async () => companyId),
  } as unknown as ApplicationStore;
  const connections = {
    get: vi.fn(async () => connection),
    list: vi.fn(async () => (connection ? [connection] : [])),
  } as unknown as IntegrationConnectionStore;
  const packages = {
    getRevision: vi.fn(async () => packageRevision),
  } as unknown as SocialExportStore;
  const campaigns = {
    snapshot: vi.fn(async () => campaignSnapshot),
  } as unknown as CampaignStore;
  const socialPublisherReservations = {
    recentReservations: vi.fn(async () =>
      existingActions.map((action) => ({
        request: action.request,
        createdAt: action.createdAt,
        status: action.status,
        completedAt: action.completedAt ?? null,
      })),
    ),
    withAccountReservationLock: vi.fn(
      async <T>(
        _companyId: string,
        _accountIdentity: string,
        fn: () => Promise<T>,
      ) => fn(),
    ),
  } as unknown as SocialPublisherReservationStore;

  const audit = vi.fn(async () => undefined);
  return {
    propose,
    findByIdempotencyKey,
    audit,
    commands: new ExternalActionProposalService(
      applications,
      externalActions,
      audit,
      connections,
      undefined,
      packages,
      socialPublisherReservations,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      campaigns,
    ),
  };
}

describe("Social publication propose command", () => {
  it("stages a pending-approval risk-class-2 action bound to the pinned revision", async () => {
    const test = service();
    await expect(
      test.commands.proposeSocialPublication(
        applicationId,
        {
          scheduledAt: null,
          connectionId,
          packageId,
          revision: 1,
          requestId: IdempotencyKeySchema.parse("propose-request-1"),
        },
        "operator",
      ),
    ).resolves.toMatchObject({
      capability: mastodonPublicationCapability,
      riskClass: 2,
      status: "pending_approval",
      request: {
        connectionId,
        accountIdentity,
        packageId,
        revisionSha256: revision.sha256,
      },
    });
    expect(test.propose).toHaveBeenCalledOnce();
    expect(test.propose.mock.calls[0]![0]).toMatchObject({
      idempotencyKey: expect.stringMatching(
        /^social-publication:[a-f0-9]{64}$/,
      ),
      requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });

  it("pins execution to the requested schedule so approval cannot post early", async () => {
    const test = service();
    await test.commands.proposeSocialPublication(
      applicationId,
      {
        connectionId,
        packageId,
        revision: 1,
        scheduledAt: "2026-10-01T09:00:00.000Z",
        requestId: IdempotencyKeySchema.parse("scheduled-request-1"),
      },
      "operator",
    );
    expect(test.propose).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      "2026-10-01T09:00:00.000Z",
    );
  });

  it("rejects a schedule outside the campaign window for an unscheduled package", async () => {
    const test = service({
      campaignSnapshot: {
        campaigns: [
          {
            id: campaignId,
            startsAt: "2026-10-01T00:00:00.000Z",
            endsAt: "2026-10-31T00:00:00.000Z",
            deliverables: [{ id: deliverableId, dueAt: null }],
          },
        ],
      },
    });
    await expect(
      test.commands.proposeSocialPublication(
        applicationId,
        {
          connectionId,
          packageId,
          revision: 1,
          scheduledAt: "2026-11-15T09:00:00.000Z",
          requestId: IdempotencyKeySchema.parse("unscheduled-window-request-1"),
        },
        "operator",
      ),
    ).rejects.toThrow(
      "Requested schedule is outside the campaign window or before the deliverable is due",
    );
    expect(test.propose).not.toHaveBeenCalled();
  });

  it("rejects a schedule before the deliverable's due date for an unscheduled package", async () => {
    const test = service({
      campaignSnapshot: {
        campaigns: [
          {
            id: campaignId,
            startsAt: null,
            endsAt: null,
            deliverables: [
              { id: deliverableId, dueAt: "2026-11-01T00:00:00.000Z" },
            ],
          },
        ],
      },
    });
    await expect(
      test.commands.proposeSocialPublication(
        applicationId,
        {
          connectionId,
          packageId,
          revision: 1,
          scheduledAt: "2026-10-15T09:00:00.000Z",
          requestId: IdempotencyKeySchema.parse("unscheduled-due-request-1"),
        },
        "operator",
      ),
    ).rejects.toThrow(
      "Requested schedule is outside the campaign window or before the deliverable is due",
    );
    expect(test.propose).not.toHaveBeenCalled();
  });

  it("rejects a proposal whose schedule does not match the package's approved schedule", async () => {
    const scheduledRevision = {
      ...revision,
      scheduledAt: "2026-10-01T09:00:00.000Z",
    };
    const test = service({ revision: scheduledRevision });
    await expect(
      test.commands.proposeSocialPublication(
        applicationId,
        {
          scheduledAt: null,
          connectionId,
          packageId,
          revision: 1,
          requestId: IdempotencyKeySchema.parse("scheduled-request-2"),
        },
        "operator",
      ),
    ).rejects.toThrow(
      "Requested schedule does not match the package's approved schedule",
    );
    expect(test.propose).not.toHaveBeenCalled();
  });

  it("refuses a proposal whose rendered status (copy plus destination URL) exceeds the constraint pack's limit", async () => {
    // 490 chars of copy alone is within mastodon_post's 500-char limit, but
    // the destination URL adds a fixed 23-character weight plus a blank-line
    // separator when rendered — enough to push the actual status Mastodon
    // would receive past the limit, which package validation (checking only
    // raw copy length) never catches.
    const almostMaxCopy = "x".repeat(490);
    const overLongRevision = {
      ...revision,
      copy: almostMaxCopy,
      destination: {
        url: "https://example.com/x",
        canonicalUrl: "https://example.com/x",
        utm: {
          source: "mastodon",
          medium: "social",
          campaign: "launch",
          content: null,
          term: null,
        },
      },
    };
    const test = service({ revision: overLongRevision });
    await expect(
      test.commands.proposeSocialPublication(
        applicationId,
        {
          scheduledAt: null,
          connectionId,
          packageId,
          revision: 1,
          requestId: IdempotencyKeySchema.parse(
            "over-length-rendered-status-request",
          ),
        },
        "operator",
      ),
    ).rejects.toThrow(/Rendered status exceeds/);
    expect(test.propose).not.toHaveBeenCalled();
  });

  it("does not defer execution when no schedule is requested", async () => {
    const test = service();
    await test.commands.proposeSocialPublication(
      applicationId,
      {
        scheduledAt: null,
        connectionId,
        packageId,
        revision: 1,
        requestId: IdempotencyKeySchema.parse("unscheduled-request-1"),
      },
      "operator",
    );
    expect(test.propose).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      null,
    );
  });

  it("generates a stable idempotency key for a repeated requestId", async () => {
    const first = await service().commands.proposeSocialPublication(
      applicationId,
      {
        scheduledAt: null,
        connectionId,
        packageId,
        revision: 1,
        requestId: IdempotencyKeySchema.parse("stable-request-1"),
      },
      "operator",
    );
    const second = await service().commands.proposeSocialPublication(
      applicationId,
      {
        scheduledAt: null,
        connectionId,
        packageId,
        revision: 1,
        requestId: IdempotencyKeySchema.parse("stable-request-1"),
      },
      "operator",
    );
    expect(first.idempotencyKey).toBe(second.idempotencyKey);
    expect(first.requestSha256).toBe(second.requestSha256);
  });

  it("short-circuits a genuine retry to the stored action even if the connection became unhealthy since the original proposal", async () => {
    const first = await service().commands.proposeSocialPublication(
      applicationId,
      {
        scheduledAt: null,
        connectionId,
        packageId,
        revision: 1,
        requestId: IdempotencyKeySchema.parse("retry-after-state-change-1"),
      },
      "operator",
    );

    const test = service({
      connection: buildConnection({
        health: {
          status: "expired",
          code: null,
          message: null,
          retryAt: null,
        },
      }),
    });
    test.findByIdempotencyKey.mockResolvedValueOnce({
      ...first,
      requestSha256: first.requestSha256,
    } as ExternalAction);

    const retried = await test.commands.proposeSocialPublication(
      applicationId,
      {
        scheduledAt: null,
        connectionId,
        packageId,
        revision: 1,
        requestId: IdempotencyKeySchema.parse("retry-after-state-change-1"),
      },
      "operator",
    );

    expect(retried).toEqual({ ...first, requestSha256: first.requestSha256 });
    expect(test.propose).not.toHaveBeenCalled();
  });

  it("short-circuits a genuine retry even if the connection's accountIdentity has since changed", async () => {
    const first = await service().commands.proposeSocialPublication(
      applicationId,
      {
        scheduledAt: null,
        connectionId,
        packageId,
        revision: 1,
        requestId: IdempotencyKeySchema.parse(
          "retry-after-account-identity-change-1",
        ),
      },
      "operator",
    );

    const test = service({
      connection: buildConnection({
        accountIdentity: mastodonAccountIdentity("mastodon.social", "99"),
      }),
    });
    test.findByIdempotencyKey.mockResolvedValueOnce({
      ...first,
      requestSha256: first.requestSha256,
    } as ExternalAction);

    const retried = await test.commands.proposeSocialPublication(
      applicationId,
      {
        scheduledAt: null,
        connectionId,
        packageId,
        revision: 1,
        requestId: IdempotencyKeySchema.parse(
          "retry-after-account-identity-change-1",
        ),
      },
      "operator",
    );

    expect(retried).toEqual({ ...first, requestSha256: first.requestSha256 });
    expect(test.propose).not.toHaveBeenCalled();
  });

  it("returns the winning concurrent proposal instead of inserting a duplicate when both miss the pre-lock idempotency check", async () => {
    const first = await service().commands.proposeSocialPublication(
      applicationId,
      {
        scheduledAt: null,
        connectionId,
        packageId,
        revision: 1,
        requestId: IdempotencyKeySchema.parse("race-request-1-stable"),
      },
      "operator",
    );

    const test = service();
    // The pre-lock lookup misses (as it would for a genuine racing caller
    // that reads before the winner commits); the in-lock re-check, now
    // serialized by the account lock, sees the winner's already-stored
    // action.
    test.findByIdempotencyKey
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        ...first,
        requestSha256: first.requestSha256,
      } as ExternalAction);

    const loser = await test.commands.proposeSocialPublication(
      applicationId,
      {
        scheduledAt: null,
        connectionId,
        packageId,
        revision: 1,
        requestId: IdempotencyKeySchema.parse("race-request-1-stable"),
      },
      "operator",
    );

    expect(loser).toEqual({ ...first, requestSha256: first.requestSha256 });
    expect(test.propose).not.toHaveBeenCalled();
    expect(test.audit).not.toHaveBeenCalled();
  });

  it("audits a proposal exactly once even when a concurrent racer loses to it", async () => {
    const winner = service();
    const first = await winner.commands.proposeSocialPublication(
      applicationId,
      {
        scheduledAt: null,
        connectionId,
        packageId,
        revision: 1,
        requestId: IdempotencyKeySchema.parse("race-audit-request-1-stable"),
      },
      "operator",
    );
    expect(winner.audit).toHaveBeenCalledOnce();

    const loser = service();
    loser.findByIdempotencyKey
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        ...first,
        requestSha256: first.requestSha256,
      } as ExternalAction);

    await loser.commands.proposeSocialPublication(
      applicationId,
      {
        scheduledAt: null,
        connectionId,
        packageId,
        revision: 1,
        requestId: IdempotencyKeySchema.parse("race-audit-request-1-stable"),
      },
      "operator",
    );

    expect(loser.audit).not.toHaveBeenCalled();
  });

  it("refuses a missing connection", async () => {
    const test = service({ connection: null });
    await expect(
      test.commands.proposeSocialPublication(
        applicationId,
        {
          scheduledAt: null,
          connectionId,
          packageId,
          revision: 1,
          requestId: IdempotencyKeySchema.parse("missing-connection-1"),
        },
        "operator",
      ),
    ).rejects.toThrow(IntegrationConnectionNotFoundError);
    expect(test.propose).not.toHaveBeenCalled();
  });

  it.each([
    ["wrong provider", { provider: "x" }],
    ["portfolio-scoped connection", { scope: "portfolio" as const }],
    [
      "connection bound to a different application",
      {
        applicationId: ApplicationIdSchema.parse(
          "99999999-9999-4999-8999-999999999999",
        ),
      },
    ],
    [
      "connection owned by a different company",
      { companyId: "99999999-9999-4999-8999-999999999999" },
    ],
    ["disabled connection", { enabled: false }],
    [
      "unhealthy connection",
      {
        health: {
          status: "expired" as const,
          code: null,
          message: null,
          retryAt: null,
        },
      },
    ],
    ["connection missing its secret reference", { secretRef: null }],
    ["connection missing the publication capability", { capabilities: [] }],
    [
      "connection missing a required granted scope",
      { grantedScopes: [mastodonAccountsReadScope] },
    ],
    [
      "connection whose account label doesn't match the package's approved account",
      { displayName: "someone-elses-account" },
    ],
  ])("refuses %s", async (_label, override) => {
    const test = service({ connection: buildConnection(override) });
    await expect(
      test.commands.proposeSocialPublication(
        applicationId,
        {
          scheduledAt: null,
          connectionId,
          packageId,
          revision: 1,
          requestId: IdempotencyKeySchema.parse("refused-request-1"),
        },
        "operator",
      ),
    ).rejects.toThrow(IntegrationConnectionStateError);
    expect(test.propose).not.toHaveBeenCalled();
  });

  it.each([
    ["application not active", { status: "paused" as const }],
    [
      "external actions kill switch off",
      { controls: { externalActionsEnabled: false } },
    ],
    ["publishing disabled", { controls: { publishingEnabled: false } }],
  ] as const)("refuses when %s", async (_label, override) => {
    const application = {
      ...buildApplication(),
      ...override,
      controls: {
        ...buildApplication().controls,
        ...(override as { controls?: object }).controls,
      },
    } as OperatorApplication;
    const test = service({ application });
    await expect(
      test.commands.proposeSocialPublication(
        applicationId,
        {
          scheduledAt: null,
          connectionId,
          packageId,
          revision: 1,
          requestId: IdempotencyKeySchema.parse("kill-switch-request"),
        },
        "operator",
      ),
    ).rejects.toThrow(IntegrationConnectionStateError);
    expect(test.propose).not.toHaveBeenCalled();
  });

  it("refuses when the frequency policy denies (rate limit)", async () => {
    const now = new Date().toISOString();
    const succeededAction = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: now,
      createdBy: { kind: "human", id: "operator" },
      traceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      causationId: null,
      correlationId: null,
      provenance: [],
      runId: null,
      capability: mastodonPublicationCapability,
      riskClass: 2,
      status: "succeeded" as const,
      request: {
        connectionId,
        accountIdentity,
        packageId,
        revision,
        revisionSha256: revision.sha256,
        scheduledAt: null,
      },
      requestSha256: "b".repeat(64),
      idempotencyKey: IdempotencyKeySchema.parse(
        `social-publication:${connectionId}:already-published`,
      ),
      approvalId: null,
      providerReference: "mastodon.social:status-1",
    } satisfies ExternalAction;
    const test = service({ existingActions: [succeededAction] });
    await expect(
      test.commands.proposeSocialPublication(
        applicationId,
        {
          scheduledAt: null,
          connectionId,
          packageId,
          revision: 1,
          requestId: IdempotencyKeySchema.parse("rate-limited-request"),
        },
        "operator",
      ),
    ).rejects.toThrow(/frequency policy/i);
    expect(test.propose).not.toHaveBeenCalled();
  });

  it("anchors a succeeded publish's frequency slot to its actual completion time, not its stale proposal time", async () => {
    // The proposal sat in pending_approval/approved for a long time before it
    // actually executed and published: createdAt is well outside minGapMs,
    // but the real publish (completedAt) only just happened. A check that
    // used createdAt here would wrongly consider the account clear.
    const proposedLongAgo = new Date(
      Date.now() - 2 * 60 * 60 * 1_000,
    ).toISOString();
    const justPublished = new Date(Date.now() - 60_000).toISOString();
    const succeededAction = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: proposedLongAgo,
      createdBy: { kind: "human", id: "operator" },
      traceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      causationId: null,
      correlationId: null,
      provenance: [],
      runId: null,
      capability: mastodonPublicationCapability,
      riskClass: 2,
      status: "succeeded" as const,
      request: {
        connectionId,
        accountIdentity,
        packageId,
        revision,
        revisionSha256: revision.sha256,
        scheduledAt: null,
      },
      requestSha256: "b".repeat(64),
      idempotencyKey: IdempotencyKeySchema.parse(
        `social-publication:${connectionId}:completed-late`,
      ),
      approvalId: null,
      providerReference: "mastodon.social:status-1",
      completedAt: justPublished,
    } satisfies ExternalAction & { completedAt: string };
    const test = service({ existingActions: [succeededAction] });
    await expect(
      test.commands.proposeSocialPublication(
        applicationId,
        {
          scheduledAt: null,
          connectionId,
          packageId,
          revision: 1,
          requestId: IdempotencyKeySchema.parse(
            "rate-limited-by-completion-time-request",
          ),
        },
        "operator",
      ),
    ).rejects.toThrow(/frequency policy/i);
    expect(test.propose).not.toHaveBeenCalled();
  });

  it("refuses when a not-yet-executed proposal for the same connection already holds the frequency slot", async () => {
    // The prior action hasn't published yet (still pending_approval), so a
    // check that only counts "succeeded" actions would let this second
    // proposal through, and both would later collide at execute-time where
    // the shared runtime's short retry backoff cannot honor the policy's
    // much longer minimum-gap duration.
    const now = new Date().toISOString();
    const pendingAction = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: now,
      createdBy: { kind: "human", id: "operator" },
      traceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      causationId: null,
      correlationId: null,
      provenance: [],
      runId: null,
      capability: mastodonPublicationCapability,
      riskClass: 2,
      status: "pending_approval" as const,
      request: {
        connectionId,
        accountIdentity,
        packageId,
        revision,
        revisionSha256: revision.sha256,
        scheduledAt: null,
      },
      requestSha256: "b".repeat(64),
      idempotencyKey: IdempotencyKeySchema.parse(
        `social-publication:${connectionId}:not-yet-executed`,
      ),
      approvalId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      providerReference: null,
    } satisfies ExternalAction;
    const test = service({ existingActions: [pendingAction] });
    await expect(
      test.commands.proposeSocialPublication(
        applicationId,
        {
          scheduledAt: null,
          connectionId,
          packageId,
          revision: 1,
          requestId: IdempotencyKeySchema.parse(
            "second-request-while-first-pending",
          ),
        },
        "operator",
      ),
    ).rejects.toThrow(/frequency policy/i);
    expect(test.propose).not.toHaveBeenCalled();
  });
});
