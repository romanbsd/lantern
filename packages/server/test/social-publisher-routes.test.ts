import { sqlFixtureDatabase } from "../../../test-support/sql-fixture-database.js";
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import type {
  ExternalAction,
  IntegrationConnection,
} from "@lantern/company-model";
import {
  ApplicationIdSchema,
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
  DatabaseClient,
  IntegrationConnectionStore,
  SocialExportStore,
  SocialPublisherReservationStore,
} from "@lantern/db";
import type { AuditStore } from "@lantern/observability";
import type { ExternalActionCommandStore } from "../src/operator-command-types.js";
import { createApp } from "../src/app.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const companyId = "22222222-2222-4222-8222-222222222222";
const connectionId = "33333333-3333-4333-8333-333333333333";
const packageId = "44444444-4444-4444-8444-444444444444";
const campaignId = "55555555-5555-4555-8555-555555555555";
const deliverableId = "66666666-6666-4666-8666-666666666666";
const evidenceId = "77777777-7777-4777-8777-777777777777";
const accountIdentity = mastodonAccountIdentity("mastodon.social", "42");
const actor = {
  session: { id: "session-1", userId: "operator-1" },
  user: { id: "operator-1", email: "operator@example.com", name: "Operator" },
};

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
};

function buildAction(overrides: Partial<ExternalAction> = {}): ExternalAction {
  return {
    id: "99999999-9999-4999-8999-999999999999",
    type: "external_action",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-09T12:01:00.000Z",
    createdBy: { kind: "human", id: "operator-1" },
    traceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    causationId: null,
    correlationId: null,
    provenance: [],
    runId: null,
    capability: mastodonPublicationCapability,
    riskClass: 2,
    status: "pending_approval",
    request: {
      connectionId,
      accountIdentity,
      packageId,
      revision,
      revisionSha256: revision.sha256,
      scheduledAt: null,
    },
    requestSha256: "c".repeat(64),
    idempotencyKey: `social-publication:${connectionId}:route-request-1`,
    approvalId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    providerReference: null,
    ...overrides,
  };
}

function harness(existing: readonly ExternalAction[] = []) {
  const propose = vi.fn(async (action: ExternalAction) => action);
  const externalActionStore = {
    propose,
    findByIdempotencyKey: vi.fn(async () => null),
    list: vi.fn(async () => existing),
    pendingApprovals: vi.fn(async () => []),
    resolve: vi.fn(),
  } as unknown as ExternalActionCommandStore;
  const applicationStore = {
    list: vi.fn(async () => [application]),
    companyId: vi.fn(async () => companyId),
  } as unknown as ApplicationStore;
  const integrationConnectionStore = {
    get: vi.fn(async () => connection),
    list: vi.fn(async () => [connection]),
  } as unknown as IntegrationConnectionStore;
  const socialExportStore = {
    getRevision: vi.fn(async () => revision),
  } as unknown as SocialExportStore;
  const socialPublisherReservationStore = {
    recentReservations: vi.fn(async () =>
      existing.map((action) => ({
        request: action.request,
        createdAt: action.createdAt,
        status: action.status,
        completedAt: null,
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
  const audit = {
    record: vi.fn(async () => {}),
    search: vi.fn(),
    purgeOlderThan: vi.fn(),
  } satisfies AuditStore;
  const sql = (async () => []) as unknown as DatabaseClient["sql"];

  return {
    propose,
    externalActionStore,
    app: createApp({
      database: sqlFixtureDatabase(sql),
      applicationStore,
      externalActionStore,
      integrationConnectionStore,
      socialExportStore,
      socialPublisherReservationStore,
      audit,
      sessionResolver: async () => actor,
      trustedOrigins: ["https://trusted.example"],
    }),
  };
}

describe("social publisher routes", () => {
  it("proposes a Mastodon publication as the authenticated operator", async () => {
    const test = harness();

    const response = await request(test.app)
      .post(`/api/applications/${applicationId}/social-publications`)
      .set("Origin", "https://trusted.example")
      .send({
        connectionId,
        packageId,
        revision: 1,
        requestId: "route-propose-request-1",
      });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      capability: mastodonPublicationCapability,
      riskClass: 2,
      status: "pending_approval",
    });
    expect(test.propose).toHaveBeenCalledOnce();
    expect(test.propose.mock.calls[0]![0]).toMatchObject({
      createdBy: { kind: "human", id: actor.user.id },
      idempotencyKey: expect.stringMatching(
        /^social-publication:[a-f0-9]{64}$/,
      ),
    });
  });

  it("rejects a proposal with a malformed body", async () => {
    const test = harness();

    const response = await request(test.app)
      .post(`/api/applications/${applicationId}/social-publications`)
      .set("Origin", "https://trusted.example")
      .send({ connectionId, packageId });

    expect(response.status).toBe(400);
    expect(test.propose).not.toHaveBeenCalled();
  });

  it("lists Mastodon publications for the application, filtered by capability", async () => {
    const mastodonAction = buildAction();
    const otherCapabilityAction = buildAction({
      id: "11111111-2222-4222-8222-222222222222",
      capability: "aso_connect.publication.publish",
      idempotencyKey: "aso-connect:other:route-request-1",
    });
    const test = harness([mastodonAction, otherCapabilityAction]);

    const response = await request(test.app).get(
      `/api/applications/${applicationId}/social-publications`,
    );

    expect(response.status).toBe(200);
    expect(response.body.publications).toHaveLength(1);
    expect(response.body.publications[0].id).toBe(mastodonAction.id);
  });

  it("filters listed publications by packageId query parameter", async () => {
    const matching = buildAction();
    const otherPackage = buildAction({
      id: "22222222-3333-4333-8333-333333333333",
      request: {
        connectionId,
        accountIdentity,
        packageId: "99999999-9999-4999-8999-999999999999",
        revision,
        revisionSha256: revision.sha256,
        scheduledAt: null,
      },
      idempotencyKey: "social-publication:conn:other-package-request-1",
    });
    const test = harness([matching, otherPackage]);

    const response = await request(test.app).get(
      `/api/applications/${applicationId}/social-publications?packageId=${packageId}`,
    );

    expect(response.status).toBe(200);
    expect(response.body.publications).toHaveLength(1);
    expect(response.body.publications[0].id).toBe(matching.id);
  });
});
