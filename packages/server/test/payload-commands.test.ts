import type { AuditRecorder } from "@lantern/observability";
import { sqlFixtureDatabase } from "../../../test-support/sql-fixture-database.js";
import { AssetIdSchema, ObservationIdSchema } from "@lantern/contracts";
import {
  RoadmapDecisionIdSchema,
  RoadmapItemIdSchema,
  IdempotencyKeySchema,
} from "@lantern/contracts";
import type { PlayListingMetricsService } from "../src/play-listing-metrics-service.js";
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import {
  ApprovalIdSchema,
  EvidenceIdSchema,
  StoreListingProposalIdSchema,
  StoreListingSnapshotIdSchema,
  ApplicationConfigurationSchema,
  ApplicationIdSchema,
  MoneyMicrosSchema,
  ProductFeedbackSchema,
  type StoreListingProposal,
  type OperatorApplication,
} from "@lantern/contracts";
import type {
  ApplicationStore,
  AssetApprovalStore,
  DatabaseClient,
  IntegrationConnectionStore,
  OpportunityPlanningStore,
  ProductFeedbackStore,
  ProductRoadmapDecisionStore,
} from "@lantern/db";
import { canonicalSha256 } from "@lantern/db";
import type {
  ExternalAction,
  IntegrationConnection,
  Run,
} from "@lantern/company-model";
import type { AuditStore } from "@lantern/observability";
import { createApp } from "../src/app.js";
import type {
  CustomerVoicePrivacyCommands,
  ExternalActionCommandStore,
} from "../src/operator-command-types.js";
import { testOperatorCommands } from "./helpers/command-services.js";
import { ProductFeedbackCommandService } from "../src/product-feedback-command-service.js";

const commandSecret = "payload-command-secret-at-least-32-characters";
const previousCommandSecret = "previous-command-secret-at-least-32-characters";
const serviceId = "payload-cms";
const applicationId = ApplicationIdSchema.parse(
  "a1111111-1111-4111-8111-111111111111",
);
const approvalId = ApprovalIdSchema.parse(
  "b1111111-1111-4111-8111-111111111111",
);
const actionId = "c1111111-1111-4111-8111-111111111111";
const integrationConnectionId = "e1111111-1111-4111-8111-111111111111";
const opportunityId = "f1111111-1111-4111-8111-111111111111";
const configuration = ApplicationConfigurationSchema.parse({
  productSummary: "A configurable application.",
  packageIdentifiers: {
    iosBundleId: "com.example.spore",
    androidPackageName: null,
  },
  stores: { appleAppId: "123456789", googlePlayPackage: null },
});

function operatorApplication(): OperatorApplication {
  return {
    id: applicationId,
    slug: "spore",
    name: "Spore",
    status: "draft",
    defaultMonthlyBudgetMicros: "1000000",
    timezone: "UTC",
    createdAt: "2026-09-02T00:00:00.000Z",
    updatedAt: "2026-09-02T00:00:00.000Z",
    controls: {
      modelActionsEnabled: false,
      externalActionsEnabled: false,
      publishingEnabled: false,
    },
    configuration,
  };
}

function database(): DatabaseClient {
  const sql = (async () => []) as unknown as DatabaseClient["sql"];
  return sqlFixtureDatabase(sql);
}

function stores() {
  const create = vi.fn(async () => operatorApplication());
  const updateControls = vi.fn(async () => ({
    modelActionsEnabled: true,
    externalActionsEnabled: false,
    publishingEnabled: false,
  }));
  const updateBudgetLimit = vi.fn(async () =>
    MoneyMicrosSchema.parse("2000000"),
  );
  const updateConfiguration = vi.fn(async () => configuration);
  const applications: ApplicationStore = {
    list: async () => [],
    companyId: async (id) =>
      id === applicationId ? integrationConnection.companyId : null,
    create,
    updateConfiguration,
    updateControls,
    updateBudgetLimit,
    transitionLifecycle: vi.fn(async () => operatorApplication()),
  };
  const resolveAssetApproval = vi.fn(
    async (
      _applicationId: string,
      _approvalId: string,
      status: "approved" | "rejected",
      actorId: string,
      reason: string | null,
    ) => ({
      id: approvalId,
      applicationId,
      assetId: AssetIdSchema.parse("d1111111-1111-4111-8111-111111111111"),
      status,
      requestedAt: "2026-09-02T00:00:00.000Z",
      resolvedAt: "2026-09-02T00:01:00.000Z",
      resolvedBy: actorId,
      reason,
    }),
  );
  const assetApprovals: AssetApprovalStore = {
    list: async () => [],
    resolve: resolveAssetApproval,
  };
  const proposeExternalAction = vi.fn(
    async (action: ExternalAction): Promise<ExternalAction> => action,
  );
  const externalActions: ExternalActionCommandStore = {
    findByIdempotencyKey: async () => null,
    propose: proposeExternalAction,
    list: async () => [],
    pendingApprovals: async () => [],
    resolve: vi.fn(
      async () =>
        ({
          id: actionId,
          applicationId,
          requestSha256: "a".repeat(64),
          status: "approved",
        }) as never,
    ),
  };
  const integrationConnection: IntegrationConnection = {
    id: integrationConnectionId,
    type: "integration_connection",
    schemaVersion: "1.0.0",
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId,
    createdAt: "2026-09-02T00:00:00.000Z",
    createdBy: { kind: "human", id: "payload-user:7" },
    traceId: "f1111111-1111-4111-8111-111111111111",
    causationId: null,
    correlationId: null,
    provenance: [],
    scope: "application",
    provider: "fake-provider",
    displayName: "Fake Provider",
    capabilities: ["marketing.analytics"],
    secretRef: "FAKE_PROVIDER_KEY",
    grantedScopes: ["read"],
    accountIdentity: "account-1",
    manifestRevision: "v1",
    enabled: true,
    health: { status: "unchecked", code: null, message: null, retryAt: null },
    lastCheckedAt: null,
    updatedAt: "2026-09-02T00:00:00.000Z",
  };
  const createIntegrationConnection = vi.fn(async () => integrationConnection);
  const updateIntegrationConnection = vi.fn(async () => integrationConnection);
  const setIntegrationConnectionEnabled = vi.fn(
    async () => integrationConnection,
  );
  const integrationConnections: IntegrationConnectionStore = {
    list: async () => [integrationConnection],
    get: async () => integrationConnection,
    create: createIntegrationConnection,
    update: updateIntegrationConnection,
    setEnabled: setIntegrationConnectionEnabled,
    markChecking: async () => integrationConnection,
    recordHealth: async () => integrationConnection,
  };
  const queuedRun = {
    type: "run" as const,
    schemaVersion: "1.0.0" as const,
    createdAt: "2026-10-01T00:00:00.000Z",
    createdBy: { kind: "human" as const, id: "test" },
    traceId: crypto.randomUUID(),
    causationId: null,
    correlationId: null,
    provenance: [],
    role: "analyst",
    input: {},
    status: "queued" as const,
    parentRunId: null,
    startedAt: null,
    completedAt: null,
    id: "12121212-1212-4212-8212-121212121212",
    companyId: integrationConnection.companyId,
    applicationId,
    capability: "integration.health.check",
  } as Run;
  const createRun = vi
    .fn<(input: Record<string, unknown>) => Promise<typeof queuedRun>>()
    .mockResolvedValue(queuedRun);
  const listingTargetContent: StoreListingProposal["targetContent"] = {
    defaultLocale: "en-US",
    localizations: [
      {
        locale: "en-US",
        name: "Spore",
        subtitle: "Mindful microdosing",
        shortDescription: null,
        fullDescription: "Private reflection.",
        promotionalText: null,
        keywords: ["microdose", "journal"],
        releaseNotes: null,
      },
    ],
    screenshots: [],
    rating: null,
    reviews: [],
  };
  const listingProposal: StoreListingProposal = {
    id: StoreListingProposalIdSchema.parse(
      "44444444-4444-4444-8444-444444444444",
    ),
    applicationId,
    platform: "apple_app_store",
    externalAppId: "123456789",
    baseSnapshotId: StoreListingSnapshotIdSchema.parse(
      "45454545-4545-4454-8454-454545454545",
    ),
    baseRevisionSha256: "a".repeat(64),
    targetContent: listingTargetContent,
    targetContentSha256: canonicalSha256(listingTargetContent),
    diff: [
      {
        type: "CHANGE",
        path: ["localizations", 0, "subtitle"],
        oldValue: "Journal",
        value: "Mindful microdosing",
      },
    ],
    evidenceIds: [
      EvidenceIdSchema.parse("46464646-4646-4464-8464-464646464646"),
    ],
    opportunityIds: [],
    status: "current",
    createdBy: "operator",
    createdAt: "2026-09-09T12:00:00Z",
  };
  const requireCurrentProposal = vi.fn(async () => listingProposal);
  const requestPrivacyAction: CustomerVoicePrivacyCommands["requestPrivacyAction"] =
    vi.fn(
      async (
        input: Parameters<
          CustomerVoicePrivacyCommands["requestPrivacyAction"]
        >[0],
      ) => ({
        ...input.request,
        companyId: input.companyId,
        applicationId: input.applicationId,
        provider: "google-play-console",
        stream: "customer_voice.app_reviews.fixture",
        externalKeySha256: "a".repeat(64),
        tombstoneEvidenceId: "91919191-9191-4191-8191-919191919191",
        requestedBy: input.requestedBy,
        requestedAt: "2026-09-05T09:00:00.000Z",
        invalidatedMemoryCount: 2,
      }),
    );
  const configurePolicy: OpportunityPlanningStore["configurePolicy"] = vi.fn(
    async (scopedApplicationId, weights, actor) => ({
      applicationId: ApplicationIdSchema.parse(scopedApplicationId),
      version: 2,
      weights,
      createdAt: "2026-09-05T10:00:00.000Z",
      createdBy: actor.id,
    }),
  );
  const evaluateOpportunity: OpportunityPlanningStore["evaluate"] = vi.fn(
    async (scopedApplicationId, scopedOpportunityId, assessment, actor) => ({
      id: "a2222222-2222-4222-8222-222222222222",
      applicationId: ApplicationIdSchema.parse(scopedApplicationId),
      opportunityId: scopedOpportunityId,
      policyVersion: 2,
      dimensions: {
        evidenceQuality: 0.8,
        confidence: 0.7,
        freshness: 0.9,
        risk: 0.8,
        ...assessment,
        effort: 1 - assessment.effort,
      },
      weights: {
        evidenceQuality: 2,
        impact: 3,
        confidence: 2,
        effort: 1,
        fit: 2,
        risk: 2,
        freshness: 1,
      },
      score: 0.77,
      observationIds: [
        ObservationIdSchema.parse("b2222222-2222-4222-8222-222222222222"),
      ],
      evidenceIds: [
        EvidenceIdSchema.parse("c2222222-2222-4222-8222-222222222222"),
      ],
      evaluatedAt: "2026-09-05T10:01:00.000Z",
      evaluatedBy: actor.id,
      requestId: actor.requestId,
    }),
  );
  const recordDisposition: OpportunityPlanningStore["recordDisposition"] =
    vi.fn(
      async (
        scopedApplicationId,
        scopedOpportunityId,
        status,
        reason,
        actor,
      ) => ({
        id: "d2222222-2222-4222-8222-222222222222",
        applicationId: ApplicationIdSchema.parse(scopedApplicationId),
        opportunityId: scopedOpportunityId,
        status,
        reason,
        actorId: actor.id,
        requestId: actor.requestId,
        decidedAt: "2026-09-05T10:02:00.000Z",
      }),
    );
  const opportunityPlanning: OpportunityPlanningStore = {
    snapshot: async () => ({ policy: null, rankings: [] }),
    configurePolicy,
    evaluate: evaluateOpportunity,
    recordDisposition,
  };
  const feedback = ProductFeedbackSchema.parse({
    id: "91919191-9191-4191-8191-919191919191",
    applicationId,
    currentEvidenceId: "92929292-9292-4292-8292-929292929292",
    category: "feature_request" as const,
    platform: "ios" as const,
    locale: "en-US",
    appVersion: "2.4.0",
    status: "new" as const,
    priority: "normal" as const,
    version: 1,
    triageReason: null,
    submittedBy: "payload-user:7",
    occurredAt: "2026-09-06T10:00:00.000Z",
    createdAt: "2026-09-06T10:00:01.000Z",
    updatedAt: "2026-09-06T10:00:01.000Z",
    lifecycle: "active" as const,
    text: "Please add calendar export",
    redactions: { email: 1 },
  });
  const submitProductFeedback: ProductFeedbackStore["submit"] = vi.fn(
    async () => feedback,
  );
  const triageProductFeedback: ProductFeedbackStore["triage"] = vi.fn(
    async () => ({
      ...feedback,
      status: "planned" as const,
      priority: "high" as const,
      version: 2,
      triageReason: "Validated need",
    }),
  );
  const productFeedback: ProductFeedbackStore = {
    list: async () => [],
    submit: submitProductFeedback,
    triage: triageProductFeedback,
  };
  const roadmapItem = {
    id: RoadmapItemIdSchema.parse("95959595-9595-4595-8595-959595959595"),
    applicationId,
    requestId: IdempotencyKeySchema.parse(
      "96969696-9696-4696-8696-969696969696",
    ),
    requestSha256:
      "0000000000000000000000000000000000000000000000000000000000000000".slice(
        0,
        64,
      ),
    title: "Reduce onboarding drop-off",
    problem: "Users abandon onboarding before activation",
    originEvidenceId: EvidenceIdSchema.parse(
      "97979797-9797-4797-8797-979797979797",
    ),
    originOpportunityId: null,
    createdBy: "payload-user:7",
    createdAt: "2026-09-06T10:00:00.000Z",
  };
  const createRoadmapItem: ProductRoadmapDecisionStore["createItem"] = vi.fn(
    async () => ({ item: roadmapItem, replayed: false }),
  );
  const createRoadmapDecision: ProductRoadmapDecisionStore["createDecision"] =
    vi.fn(async (input) => ({
      decision: {
        id: RoadmapDecisionIdSchema.parse(
          "98989898-9898-4898-8898-989898989898",
        ),
        applicationId: input.applicationId,
        roadmapItemId: input.roadmapItemId,
        requestId: input.requestId,
        requestSha256: input.requestSha256,
        action: input.action,
        citedEvidenceId: input.citedEvidenceId,
        supersedesDecisionId: input.supersedesDecisionId,
        rationale: input.rationale,
        verdict: "accepted" as const,
        reasonCodes: [],
        policyVersion: "1.0.0",
        createdBy: input.createdBy,
        createdAt: input.createdAt,
      },
      replayed: false,
    }));
  const productRoadmapStore: ProductRoadmapDecisionStore = {
    createItem: createRoadmapItem,
    getItem: async () => roadmapItem,
    createDecision: createRoadmapDecision,
    listDecisions: async () => [],
    listItems: async () => [],
  };
  return {
    applications,
    assetApprovals,
    externalActions,
    proposeExternalAction,
    create,
    updateControls,
    updateBudgetLimit,
    updateConfiguration,
    resolveAssetApproval,
    integrationConnections,
    createIntegrationConnection,
    updateIntegrationConnection,
    setIntegrationConnectionEnabled,
    createRun,
    listingProposal,
    requireCurrentProposal,
    requestPrivacyAction,
    opportunityPlanning,
    configurePolicy,
    evaluateOpportunity,
    recordDisposition,
    productFeedback,
    submitProductFeedback,
    triageProductFeedback,
    productRoadmapStore,
    createRoadmapItem,
    createRoadmapDecision,
  };
}

function application(options: {
  stores: ReturnType<typeof stores>;
  record?: AuditRecorder;
}) {
  const record = vi.fn(options.record ?? (async () => undefined));
  const audit: AuditStore = {
    record,
    search: async () => ({ events: [], nextCursor: null }),
    purgeOlderThan: async () => 0,
  };
  return {
    app: createApp({
      database: database(),
      applicationStore: options.stores.applications,
      assetApprovalStore: options.stores.assetApprovals,
      externalActionStore: options.stores.externalActions,
      integrationConnectionStore: options.stores.integrationConnections,
      runControl: {
        create: options.stores.createRun,
        get: async () => null,
        cancel: async () => ({ id: "unused" }) as Run,
      },
      customerVoicePrivacy: {
        requestPrivacyAction: options.stores.requestPrivacyAction,
      },
      opportunityPlanningStore: options.stores.opportunityPlanning,
      productFeedbackStore: options.stores.productFeedback,
      productRoadmapDecisionStore: options.stores.productRoadmapStore,
      storeListingStore: {
        requireCurrentProposal: options.stores.requireCurrentProposal,
      } as never,
      sessionResolver: async () => null,
      trustedOrigins: ["https://trusted.example"],
      audit,
      payloadCommandSecrets: [commandSecret, previousCommandSecret],
      payloadServiceId: serviceId,
    }),
    record,
  };
}

describe("Payload command boundary", () => {
  it("fails closed when privacy command storage is unavailable", async () => {
    const state = stores();
    const commands = testOperatorCommands({
      applicationStore: state.applications,
      productFeedback: new ProductFeedbackCommandService(
        state.applications,
        async () => undefined,
      ),
    });
    await expect(
      commands.execute(
        {
          type: "customer_voice.privacy_request",
          applicationId,
          input: {
            requestId: IdempotencyKeySchema.parse(
              "86868686-8686-4686-8686-868686868686",
            ),
            evidenceId: "87878787-8787-4787-8787-878787878787",
            action: "redact",
            reason: "Customer requested suppression",
          },
        },
        "payload-user:7",
      ),
    ).rejects.toThrow("Customer voice privacy actions are unavailable");
  });

  it("rejects absent and incorrect service credentials before mutation", async () => {
    const state = stores();
    const { app } = application({ stores: state });
    const command = {
      actor: { id: "payload-user:7" },
      command: {
        type: "application.controls.update",
        applicationId,
        input: { modelActionsEnabled: true },
      },
    };

    const absent = await request(app)
      .post("/internal/payload/commands")
      .send(command);
    const incorrect = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", "Bearer incorrect")
      .set("X-Lantern-Service-Id", serviceId)
      .send(command);
    const incorrectIdentity = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", "unknown-service")
      .send(command);

    expect(absent.status).toBe(401);
    expect(incorrect.status).toBe(401);
    expect(incorrectIdentity.status).toBe(401);
    expect(state.updateControls).not.toHaveBeenCalled();
  });

  it("creates applications and persists the asserted Payload actor in audit", async () => {
    const state = stores();
    const record = vi.fn(async () => undefined);
    const { app } = application({ stores: state, record });
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "application.create",
          input: {
            slug: "spore",
            name: "Spore",
            monthlyLimitMicros: "1000000",
            timezone: "UTC",
            configuration,
          },
        },
      });

    expect(response.status).toBe(200);
    expect(response.body.result).toMatchObject({
      id: applicationId,
      slug: "spore",
    });
    expect(state.create).toHaveBeenCalledWith(
      expect.objectContaining({ monthlyLimitMicros: "1000000" }),
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "application.created",
        actor: { kind: "human", id: "payload-user:7" },
      }),
    );
  });

  it("updates the generic application profile through the typed command", async () => {
    const state = stores();
    const { app } = application({ stores: state });
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "application.configuration.update",
          applicationId,
          input: { configuration },
        },
      });

    expect(response.status).toBe(200);
    expect(state.updateConfiguration).toHaveBeenCalledWith(
      applicationId,
      configuration,
    );
  });

  it("creates scoped connections and queues worker health checks through Payload", async () => {
    const state = stores();
    const { app } = application({ stores: state });
    const headers = {
      Authorization: `Bearer ${commandSecret}`,
      "X-Lantern-Service-Id": serviceId,
    };
    const created = await request(app)
      .post("/internal/payload/commands")
      .set(headers)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "integration_connection.create",
          applicationId,
          input: {
            scope: "application",
            provider: "fake-provider",
            displayName: "Fake Provider",
            capabilities: ["marketing.analytics"],
            secretRef: "FAKE_PROVIDER_KEY",
            grantedScopes: ["read"],
            accountIdentity: "account-1",
            manifestRevision: "v1",
          },
        },
      });
    expect(created.status).toBe(200);
    expect(state.createIntegrationConnection).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({
        scope: "application",
        secretRef: "FAKE_PROVIDER_KEY",
      }),
      "payload-user:7",
    );
    const updated = await request(app)
      .post("/internal/payload/commands")
      .set(headers)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "integration_connection.update",
          applicationId,
          connectionId: integrationConnectionId,
          input: { displayName: "Renamed Provider" },
        },
      });
    expect(updated.status).toBe(200);
    expect(state.updateIntegrationConnection).toHaveBeenCalledWith(
      applicationId,
      integrationConnectionId,
      { displayName: "Renamed Provider" },
    );
    const disabled = await request(app)
      .post("/internal/payload/commands")
      .set(headers)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "integration_connection.enabled",
          applicationId,
          connectionId: integrationConnectionId,
          input: { enabled: false },
        },
      });
    expect(disabled.status).toBe(200);
    expect(state.setIntegrationConnectionEnabled).toHaveBeenCalledWith(
      applicationId,
      integrationConnectionId,
      false,
    );
    const checked = await request(app)
      .post("/internal/payload/commands")
      .set(headers)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "integration_connection.check",
          applicationId,
          input: { connectionId: integrationConnectionId },
        },
      });
    expect(checked.status).toBe(200);
    expect(state.createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        capability: "integration.health.check",
        recipient: "worker",
      }),
    );
  });

  it("queues a validated GA4 collection run through the Payload boundary", async () => {
    const state = stores();
    state.integrationConnections.get = async () => ({
      ...(await state.integrationConnections.list(applicationId))[0]!,
      provider: "google-analytics-data",
      displayName: "Spore GA4",
      capabilities: ["measurement.collect.ga4"],
      grantedScopes: ["https://www.googleapis.com/auth/analytics.readonly"],
      accountIdentity: "properties/508823119",
      scope: "application",
      applicationId,
      enabled: true,
    });
    const { app, record } = application({ stores: state });
    const input = {
      connectionId: integrationConnectionId,
      stream: "traffic",
      metrics: ["activeUsers", "sessions"],
      dimensions: ["platform", "streamId"],
      dataStreamIds: ["12345"],
      conversionEvents: [],
      lookbackDays: 28,
      overlapDays: 3,
      freshnessHours: 48,
      rowLimit: 1000,
      identityCoverage: 0.8,
      attributionConfidence: 0.65,
      consentCaveat: "Only consented events are represented.",
      coverageCaveat: "Cross-device identity is incomplete.",
    };

    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "ga4_collection.queue",
          requestId: IdempotencyKeySchema.parse(
            "20202020-2020-4020-8020-202020202020",
          ),
          applicationId,
          input,
        },
      });

    expect(response.status).toBe(200);
    expect(state.createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        role: "analytics-collector",
        capability: "measurement.collect.ga4",
        input: expect.objectContaining({
          connectionId: integrationConnectionId,
          stream: "traffic",
          metrics: ["activeUsers", "sessions"],
        }),
        recipient: "worker",
      }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "measurement.ga4.queued",
        applicationId,
      }),
    );

    const scopedConnection = await state.integrationConnections.get(
      applicationId,
      integrationConnectionId,
    );
    state.integrationConnections.get = async () => ({
      ...scopedConnection!,
      grantedScopes: [],
    });
    const underScoped = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "ga4_collection.queue",
          requestId: IdempotencyKeySchema.parse(
            "20202020-2020-4020-8020-202020202020",
          ),
          applicationId,
          input,
        },
      });
    expect(underScoped.status).toBe(409);
    expect(state.createRun).toHaveBeenCalledTimes(1);
  });

  it("queues only an exactly bound Search Console collection", async () => {
    const state = stores();
    state.integrationConnections.get = async () => ({
      ...(await state.integrationConnections.list(applicationId))[0]!,
      provider: "google-search-console",
      displayName: "Spore Search Console",
      capabilities: ["measurement.collect.search_console"],
      grantedScopes: ["https://www.googleapis.com/auth/webmasters.readonly"],
      accountIdentity: "https://spore.example/",
      scope: "application",
      applicationId,
      enabled: true,
    });
    const { app, record } = application({ stores: state });
    const input = {
      connectionId: integrationConnectionId,
      stream: "queries",
      metrics: ["clicks", "impressions", "ctr", "position"],
      dimensions: ["query", "page", "country", "device"],
      searchType: "web",
      aggregationType: "auto",
      lookbackDays: 28,
      overlapDays: 5,
      reportingLagDays: 3,
      freshnessHours: 72,
      rowLimit: 1_000,
      coverageConfidence: 0.8,
      attributionConfidence: 0.9,
      privacyCaveat: "Queries are aggregate but potentially sensitive.",
      coverageCaveat: "Search Console exposes top rows only.",
      expectedSiteUrl: "https://spore.example/",
    };

    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "search_console_collection.queue",
          requestId: IdempotencyKeySchema.parse(
            "30303030-3030-4030-8030-303030303030",
          ),
          applicationId,
          input,
        },
      });

    expect(response.status).toBe(200);
    expect(state.createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        role: "analytics-collector",
        capability: "measurement.collect.search_console",
        input: expect.objectContaining({
          connectionId: integrationConnectionId,
          stream: "queries",
          expectedSiteUrl: "https://spore.example/",
        }),
        recipient: "worker",
      }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "measurement.search_console.queued",
        applicationId,
      }),
    );

    const mismatch = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "search_console_collection.queue",
          requestId: IdempotencyKeySchema.parse(
            "30303030-3030-4030-8030-303030303030",
          ),
          applicationId,
          input: { ...input, expectedSiteUrl: "https://other.example/" },
        },
      });
    expect(mismatch.status).toBe(409);
    expect(state.createRun).toHaveBeenCalledTimes(1);
  });

  it("queues only an exactly bound Apple store report collection", async () => {
    const state = stores();
    const accountIdentity =
      "apps/1234567890/analyticsReportRequests/01234567-89ab-cdef-0123-456789abcdef";
    state.integrationConnections.get = async () => ({
      ...(await state.integrationConnections.list(applicationId))[0]!,
      provider: "apple-app-store-connect",
      displayName: "Spore App Store",
      capabilities: ["measurement.collect.store_reports"],
      grantedScopes: ["appstoreconnect.analytics.read"],
      accountIdentity,
      scope: "application",
      applicationId,
      enabled: true,
    });
    const { app, record } = application({ stores: state });
    const input = {
      connectionId: integrationConnectionId,
      provider: "apple-app-store-connect",
      expectedAccountIdentity: accountIdentity,
      reportKind: "downloads",
      lookbackDays: 28,
      overlapDays: 5,
      reportingLagDays: 3,
      freshnessHours: 72,
      rowLimit: 1_250,
      segmentLimit: 20,
      compressedByteLimit: 320 * 1_024,
      decompressedByteLimit: 2 * 1_024 * 1_024,
      coverageConfidence: 0.85,
      attributionConfidence: 0.9,
      privacyCaveat: "Apple may apply privacy thresholds.",
      coverageCaveat: "Reports may arrive late or be corrected.",
    };
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "store_report_collection.queue",
          applicationId,
          input,
        },
      });
    expect(response.status).toBe(200);
    expect(state.createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        capability: "measurement.collect.store_reports",
        input: expect.objectContaining({
          reportKind: "downloads",
          expectedAccountIdentity: accountIdentity,
        }),
        recipient: "worker",
      }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "measurement.store_report.queued" }),
    );

    const mismatch = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "store_report_collection.queue",
          applicationId,
          input: {
            ...input,
            expectedAccountIdentity:
              "apps/999/analyticsReportRequests/01234567-89ab-cdef-0123-456789abcdef",
          },
        },
      });
    expect(mismatch.status).toBe(409);
    expect(state.createRun).toHaveBeenCalledTimes(1);
  });

  it("queues Google Play collection only with both required scopes", async () => {
    const state = stores();
    const accountIdentity = "applications/com.example.spore";
    const googleConnection = {
      ...(await state.integrationConnections.list(applicationId))[0]!,
      provider: "google-play-console",
      displayName: "Spore Google Play",
      capabilities: ["measurement.collect.store_reports"],
      grantedScopes: [
        "https://www.googleapis.com/auth/playdeveloperreporting",
        "https://www.googleapis.com/auth/androidpublisher",
      ],
      accountIdentity,
      scope: "application" as const,
      applicationId,
      enabled: true,
    };
    state.integrationConnections.get = async () => googleConnection;
    const { app } = application({ stores: state });
    const input = {
      connectionId: integrationConnectionId,
      provider: "google-play-console",
      expectedAccountIdentity: accountIdentity,
      reportKind: "quality",
      coverageConfidence: 0.8,
      attributionConfidence: 0.9,
      privacyCaveat: "Google can threshold data.",
      coverageCaveat: "Missing rows are unknown.",
    };
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "store_report_collection.queue",
          applicationId,
          input,
        },
      });
    expect(response.status).toBe(200);
    expect(state.createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          provider: "google-play-console",
          reportKind: "quality",
          expectedAccountIdentity: accountIdentity,
        }),
      }),
    );

    state.integrationConnections.get = async () => ({
      ...googleConnection,
      grantedScopes: ["https://www.googleapis.com/auth/playdeveloperreporting"],
    });
    const refused = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "store_report_collection.queue",
          applicationId,
          input,
        },
      });
    expect(refused.status).toBe(409);
    expect(state.createRun).toHaveBeenCalledTimes(1);
  });

  it("queues only an exactly bound Google Play MCP listing collection", async () => {
    const state = stores();
    const accountIdentity = "applications/com.example.spore";
    const configuredApplication = {
      ...operatorApplication(),
      configuration: ApplicationConfigurationSchema.parse({
        productSummary: "A configurable application.",
        stores: {
          appleAppId: null,
          googlePlayPackage: "com.example.spore",
        },
      }),
    };
    state.applications.list = async () => [configuredApplication];
    const connection: IntegrationConnection = {
      ...(await state.integrationConnections.list(applicationId))[0]!,
      provider: "google-play-mcp",
      displayName: "Spore Google Play MCP",
      capabilities: ["store_listing.collect.google_play"],
      grantedScopes: ["https://www.googleapis.com/auth/androidpublisher"],
      accountIdentity,
      scope: "application" as const,
      applicationId,
      secretRef: "SPORE_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
      manifestRevision:
        "mcp-factory-google-play@d26c72c69d22f404665e39bfff0296b30d9463db",
      enabled: true,
    };
    state.integrationConnections.get = async () => connection;
    const { app, record } = application({ stores: state });
    const input = {
      connectionId: integrationConnectionId,
      expectedAccountIdentity: accountIdentity,
      includeScreenshots: true,
    };
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "google_play_listing_collection.queue",
          applicationId,
          requestId: IdempotencyKeySchema.parse(
            "30303030-3030-4030-8030-303030303030",
          ),
          input,
        },
      });

    expect(response.status).toBe(200);
    expect(state.createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        role: "aso-release-manager",
        capability: "store_listing.collect.google_play",
        input,
      }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "store_listing.google_play.queued",
        applicationId,
        metadata: expect.objectContaining({
          requestId: IdempotencyKeySchema.parse(
            "30303030-3030-4030-8030-303030303030",
          ),
        }),
      }),
    );

    for (const requestId of [undefined, "invalid"]) {
      const invalid = await request(app)
        .post("/internal/payload/commands")
        .set("Authorization", `Bearer ${commandSecret}`)
        .set("X-Lantern-Service-Id", serviceId)
        .send({
          actor: { id: "payload-user:7" },
          command: {
            type: "google_play_listing_collection.queue",
            applicationId,
            input,
            requestId,
          },
        });
      expect(invalid.status).toBe(400);
    }

    const refusedConnections: IntegrationConnection[] = [
      { ...connection, provider: "google-play-console" },
      { ...connection, scope: "portfolio" },
      {
        ...connection,
        applicationId: ApplicationIdSchema.parse(
          "99999999-9999-4999-8999-999999999999",
        ),
      },
      { ...connection, enabled: false },
      { ...connection, capabilities: [] },
      { ...connection, grantedScopes: [] },
      {
        ...connection,
        accountIdentity: "applications/com.example.other",
      },
      { ...connection, secretRef: null },
    ];
    for (const refusedConnection of refusedConnections) {
      state.integrationConnections.get = async () => refusedConnection;
      const refused = await request(app)
        .post("/internal/payload/commands")
        .set("Authorization", `Bearer ${commandSecret}`)
        .set("X-Lantern-Service-Id", serviceId)
        .send({
          actor: { id: "payload-user:7" },
          command: {
            type: "google_play_listing_collection.queue",
            applicationId,
            requestId: IdempotencyKeySchema.parse(
              "30303030-3030-4030-8030-303030303030",
            ),
            input,
          },
        });
      expect(refused.status).toBe(409);
    }
    expect(state.createRun).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    "queues only an exactly bound App Store listing collection, screenshots=%s",
    async (includeScreenshots) => {
      const state = stores();
      const accountIdentity = "apps/123456789";
      const configuredApplication = {
        ...operatorApplication(),
        configuration: ApplicationConfigurationSchema.parse({
          productSummary: "A configurable application.",
          stores: { appleAppId: "123456789", googlePlayPackage: null },
        }),
      };
      state.applications.list = async () => [configuredApplication];
      const connection: IntegrationConnection = {
        ...(await state.integrationConnections.list(applicationId))[0]!,
        provider: "apple-app-store-connect",
        displayName: "Spore App Store Connect",
        capabilities: ["store_listing.collect.apple"],
        grantedScopes: ["appstoreconnect.app_metadata.read"],
        accountIdentity,
        scope: "application" as const,
        applicationId,
        secretRef: "SPORE_ASC_API_KEY_JSON",
        manifestRevision: "apple-store-listings-v1",
        enabled: true,
      };
      state.integrationConnections.get = async () => connection;
      const { app, record } = application({ stores: state });
      const input = {
        connectionId: integrationConnectionId,
        expectedAccountIdentity: accountIdentity,
        platform: "IOS" as const,
        ...(includeScreenshots ? { includeScreenshots: true } : {}),
      };

      const response = await request(app)
        .post("/internal/payload/commands")
        .set("Authorization", `Bearer ${commandSecret}`)
        .set("X-Lantern-Service-Id", serviceId)
        .send({
          actor: { id: "payload-user:7" },
          command: {
            type: "apple_store_listing_collection.queue",
            applicationId,
            requestId: IdempotencyKeySchema.parse(
              "40404040-4040-4040-8040-404040404040",
            ),
            input,
          },
        });

      expect(response.status).toBe(200);
      expect(state.createRun).toHaveBeenCalledWith(
        expect.objectContaining({
          applicationId,
          role: "aso-release-manager",
          capability: "store_listing.collect.apple",
          input,
        }),
      );
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "store_listing.apple.queued",
          applicationId,
        }),
      );

      state.integrationConnections.get = async () => ({
        ...connection,
        grantedScopes: [],
      });
      const refused = await request(app)
        .post("/internal/payload/commands")
        .set("Authorization", `Bearer ${commandSecret}`)
        .set("X-Lantern-Service-Id", serviceId)
        .send({
          actor: { id: "payload-user:7" },
          command: {
            type: "apple_store_listing_collection.queue",
            applicationId,
            requestId: IdempotencyKeySchema.parse(
              "40404040-4040-4040-8040-404040404040",
            ),
            input,
          },
        });
      expect(refused.status).toBe(409);
      expect(state.createRun).toHaveBeenCalledTimes(1);
    },
  );

  it("queues exactly scoped AppTweak keyword metrics with a stable credit ceiling", async () => {
    const state = stores();
    const connection: IntegrationConnection = {
      ...(await state.integrationConnections.list(applicationId))[0]!,
      provider: "apptweak",
      displayName: "Lantern AppTweak",
      capabilities: ["aso.keyword_metrics.collect.apptweak"],
      grantedScopes: ["apptweak.keyword_metrics.read"],
      accountIdentity: "accounts/lantern",
      scope: "application",
      applicationId,
      secretRef: "LANTERN_APPTWEAK_API_KEY",
      enabled: true,
      health: { status: "healthy", code: null, message: null, retryAt: null },
    };
    state.integrationConnections.get = async () => connection;
    const { app, record } = application({ stores: state });
    const input = {
      connectionId: integrationConnectionId,
      idempotencyKey: IdempotencyKeySchema.parse(
        "apptweak-keywords-2026-09-08",
      ),
      accountIdentity: "accounts/lantern",
      keywords: ["microdosing", "mushroom growing"],
      country: "us",
      language: "en",
      device: "iphone" as const,
      maxCreditCost: 100,
      freshnessDays: 14,
    };

    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "apptweak_keyword_metrics_collection.queue",
          applicationId,
          input,
        },
      });

    expect(response.status).toBe(200);
    expect(state.createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        role: "aso-release-manager",
        capability: "aso.keyword_metrics.collect.apptweak",
        idempotencyKey: IdempotencyKeySchema.parse(
          `apptweak-keyword-metrics:${applicationId}:${input.idempotencyKey}`,
        ),
        input: expect.objectContaining({ maxCreditCost: 100 }),
      }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "aso.apptweak.keyword_metrics.queued",
        metadata: expect.objectContaining({
          keywordCount: 2,
          maxCreditCost: 100,
        }),
      }),
    );

    state.integrationConnections.get = async () => ({
      ...connection,
      grantedScopes: [],
    });
    const refused = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "apptweak_keyword_metrics_collection.queue",
          applicationId,
          input,
        },
      });
    expect(refused.status).toBe(409);
    expect(state.createRun).toHaveBeenCalledTimes(1);
  });

  it("queues only revision-pinned application-scoped public market evidence", async () => {
    const state = stores();
    const connection: IntegrationConnection = {
      ...(await state.integrationConnections.list(applicationId))[0]!,
      provider: "app-market-mcp",
      displayName: "Public Apple market",
      capabilities: ["aso.market.collect.app_market"],
      grantedScopes: ["app_market.public.read"],
      accountIdentity: "apple-public-market",
      scope: "application",
      applicationId,
      secretRef: null,
      manifestRevision:
        "app-market-mcp@1ba0b15b2177228d0c86d1a330653316f2b1b50c",
      enabled: true,
      health: { status: "healthy", code: null, message: null, retryAt: null },
    };
    state.integrationConnections.get = async () => connection;
    const { app, record } = application({ stores: state });
    const input = {
      connectionId: integrationConnectionId,
      idempotencyKey: IdempotencyKeySchema.parse("market-map-2026-09-08"),
      country: "US",
      freshnessDays: 7,
      operation: { kind: "market_map", keyword: "mushroom growing" },
    };

    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "app_market_collection.queue",
          applicationId,
          input,
        },
      });

    expect(response.status).toBe(200);
    expect(state.createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        role: "growth-analyst",
        capability: "aso.market.collect.app_market",
        idempotencyKey: IdempotencyKeySchema.parse(
          `app-market:${applicationId}:${input.idempotencyKey}`,
        ),
        input,
      }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "aso.app_market.collection.queued",
        applicationId,
        metadata: expect.objectContaining({
          operation: "market_map",
          adapterRevision:
            "app-market-mcp@1ba0b15b2177228d0c86d1a330653316f2b1b50c",
        }),
      }),
    );

    state.integrationConnections.get = async () => ({
      ...connection,
      manifestRevision: "app-market-mcp@unreviewed",
    });
    const refused = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "app_market_collection.queue",
          applicationId,
          input,
        },
      });
    expect(refused.status).toBe(409);
    expect(state.createRun).toHaveBeenCalledTimes(1);
  });

  it("queues ASO Connect validation with a stable operator idempotency key", async () => {
    const state = stores();
    state.applications.list = async () => [operatorApplication()];
    const connection: IntegrationConnection = {
      ...(await state.integrationConnections.list(applicationId))[0]!,
      provider: "aso-connect",
      displayName: "Spore ASO Connect",
      capabilities: ["aso.listing.inspect.aso_connect"],
      grantedScopes: ["aso_connect.metadata.validate"],
      accountIdentity: "bundleIds/com.example.spore",
      scope: "application",
      applicationId,
      secretRef: null,
      manifestRevision: "aso-connect@7ecb8d977694e71e9cbd548415e78cf89307a946",
      enabled: true,
      health: { status: "healthy", code: null, message: null, retryAt: null },
    };
    state.integrationConnections.get = async () => connection;
    const { app } = application({ stores: state });
    const input = {
      connectionId: integrationConnectionId,
      idempotencyKey: IdempotencyKeySchema.parse(
        "aso-connect-validation-2026-09-09",
      ),
      operation: {
        kind: "validate_proposal",
        proposalId: "44444444-4444-4444-8444-444444444444",
      },
    };
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: { type: "aso_connect_inspection.queue", applicationId, input },
      });

    expect(response.status).toBe(200);
    expect(state.createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        role: "aso-release-manager",
        capability: "aso.listing.inspect.aso_connect",
        idempotencyKey: IdempotencyKeySchema.parse(
          `aso-connect:${applicationId}:${input.idempotencyKey}`,
        ),
        input: expect.objectContaining(input),
      }),
    );

    state.integrationConnections.get = async () => ({
      ...connection,
      manifestRevision: "main",
    });
    const refused = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: { type: "aso_connect_inspection.queue", applicationId, input },
      });
    expect(refused.status).toBe(409);
    expect(state.createRun).toHaveBeenCalledTimes(1);
  });

  it("stages the exact current Apple proposal behind a digest-bound approval", async () => {
    const state = stores();
    state.applications.list = async () => [
      {
        ...operatorApplication(),
        status: "active",
        controls: {
          modelActionsEnabled: true,
          externalActionsEnabled: true,
          publishingEnabled: true,
        },
      },
    ];
    const connection: IntegrationConnection = {
      ...(await state.integrationConnections.list(applicationId))[0]!,
      provider: "aso-connect",
      displayName: "Spore ASO Connect",
      capabilities: [
        "aso.listing.inspect.aso_connect",
        "aso.listing.publish.aso_connect",
      ],
      grantedScopes: [
        "aso_connect.metadata.validate",
        "appstoreconnect.app_metadata.read",
        "appstoreconnect.app_metadata.write",
      ],
      accountIdentity: "bundleIds/com.example.spore",
      scope: "application",
      applicationId,
      secretRef: "LANTERN_APP_STORE_CONNECT_API_KEY_JSON",
      manifestRevision: "aso-connect@7ecb8d977694e71e9cbd548415e78cf89307a946",
      enabled: true,
      health: { status: "healthy", code: null, message: null, retryAt: null },
    };
    state.integrationConnections.get = async () => connection;
    const { app, record } = application({ stores: state });
    const input = {
      connectionId: integrationConnectionId,
      proposalId: state.listingProposal.id,
      requestId: IdempotencyKeySchema.parse(
        "aso-connect-publication-2026-09-09",
      ),
    };
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "aso_connect_publication.propose",
          applicationId,
          input,
        },
      });

    expect(response.status).toBe(200);
    expect(state.proposeExternalAction).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        capability: "aso.listing.publish.aso_connect",
        riskClass: 2,
        status: "pending_approval",
        approvalId: expect.any(String),
        idempotencyKey: IdempotencyKeySchema.parse(
          `aso-connect-publication:${connection.id}:${input.requestId}`,
        ),
        request: expect.objectContaining({
          connectionId: integrationConnectionId,
          bundleId: "com.example.spore",
          proposal: state.listingProposal,
          previewDiff: state.listingProposal.diff,
        }),
      }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "aso_connect.publication_proposed",
        metadata: expect.objectContaining({
          proposalId: state.listingProposal.id,
          requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
      }),
    );

    state.applications.list = async () => [operatorApplication()];
    const refused = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "aso_connect_publication.propose",
          applicationId,
          input: { ...input, requestId: "disabled-publication-request" },
        },
      });
    expect(refused.status).toBe(409);
    expect(state.proposeExternalAction).toHaveBeenCalledTimes(1);
  });

  it("stages the exact current Google Play proposal behind digest-bound approval", async () => {
    const state = stores();
    const packageName = "com.example.spore";
    const targetContent: StoreListingProposal["targetContent"] = {
      ...state.listingProposal.targetContent,
      localizations: [
        {
          locale: "en-US",
          name: "Spore",
          subtitle: null,
          shortDescription: "A private microdosing journal",
          fullDescription: "Private reflection.",
          promotionalText: null,
          keywords: [],
          releaseNotes: null,
        },
      ],
    };
    const googleProposal: StoreListingProposal = {
      ...state.listingProposal,
      platform: "google_play",
      externalAppId: packageName,
      targetContent,
      targetContentSha256: canonicalSha256(targetContent),
      diff: [
        {
          type: "CHANGE",
          path: ["localizations", 0, "shortDescription"],
          oldValue: "A journal",
          value: "A private microdosing journal",
        },
      ],
    };
    state.requireCurrentProposal.mockResolvedValue(googleProposal);
    state.applications.list = async () => [
      {
        ...operatorApplication(),
        status: "active",
        controls: {
          modelActionsEnabled: true,
          externalActionsEnabled: true,
          publishingEnabled: true,
        },
        configuration: ApplicationConfigurationSchema.parse({
          productSummary: "A configurable application.",
          packageIdentifiers: {
            iosBundleId: null,
            androidPackageName: packageName,
          },
          stores: { appleAppId: null, googlePlayPackage: packageName },
        }),
      },
    ];
    const connection: IntegrationConnection = {
      ...(await state.integrationConnections.list(applicationId))[0]!,
      provider: "google-play-mcp",
      displayName: "Spore Google Play MCP",
      capabilities: [
        "store_listing.collect.google_play_mcp",
        "store_listing.publish.google_play",
      ],
      grantedScopes: [
        "https://www.googleapis.com/auth/androidpublisher",
        "googleplay.edits.listings.write",
        "googleplay.edits.commit",
      ],
      accountIdentity: `applications/${packageName}`,
      scope: "application",
      applicationId,
      secretRef: "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
      manifestRevision:
        "mcp-factory-google-play@d26c72c69d22f404665e39bfff0296b30d9463db",
      enabled: true,
      health: { status: "healthy", code: null, message: null, retryAt: null },
    };
    state.integrationConnections.get = async () => connection;
    const { app, record } = application({ stores: state });
    const input = {
      connectionId: integrationConnectionId,
      proposalId: googleProposal.id,
      requestId: IdempotencyKeySchema.parse(
        "google-play-publication-2026-09-09",
      ),
    };
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "google_play_publication.propose",
          applicationId,
          input,
        },
      });
    expect(response.status).toBe(200);
    expect(state.proposeExternalAction).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        capability: "store_listing.publish.google_play",
        riskClass: 2,
        status: "pending_approval",
        approvalId: expect.any(String),
        idempotencyKey: IdempotencyKeySchema.parse(
          `google-play-publication:${connection.id}:${input.requestId}`,
        ),
        request: expect.objectContaining({
          connectionId: integrationConnectionId,
          packageName,
          proposal: googleProposal,
          previewDiff: googleProposal.diff,
        }),
      }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "google_play.publication_proposed",
        metadata: expect.objectContaining({
          proposalId: googleProposal.id,
          requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
      }),
    );

    state.integrationConnections.get = async () => ({
      ...connection,
      manifestRevision: "main",
    });
    const refused = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "google_play_publication.propose",
          applicationId,
          input: { ...input, requestId: "unpinned-google-play-publication" },
        },
      });
    expect(refused.status).toBe(409);
    expect(state.proposeExternalAction).toHaveBeenCalledTimes(1);
  });

  it("queues customer voice only for an exactly scoped Google Play connection", async () => {
    const state = stores();
    const accountIdentity = "applications/com.example.spore";
    const connection = {
      ...(await state.integrationConnections.list(applicationId))[0]!,
      provider: "google-play-console",
      displayName: "Spore Google Play",
      capabilities: ["evidence.collect.customer_voice"],
      grantedScopes: ["https://www.googleapis.com/auth/androidpublisher"],
      accountIdentity,
      scope: "application" as const,
      applicationId,
      enabled: true,
    };
    state.integrationConnections.get = async () => connection;
    const { app, record } = application({ stores: state });
    const input = {
      connectionId: integrationConnectionId,
      provider: "google-play-console",
      expectedAccountIdentity: accountIdentity,
      pageSize: 100,
      pageLimit: 5,
      itemLimit: 500,
      freshnessHours: 24,
      sensitiveTerms: ["microdose"],
    };
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "customer_voice_collection.queue",
          applicationId,
          input,
        },
      });
    expect(response.status).toBe(200);
    expect(state.createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        capability: "evidence.collect.customer_voice",
        role: "customer-researcher",
        input: expect.objectContaining({ sensitiveTerms: ["microdose"] }),
      }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "evidence.customer_voice.queued",
      }),
    );

    state.integrationConnections.get = async () => ({
      ...connection,
      applicationId: ApplicationIdSchema.parse(
        "f1111111-1111-4111-8111-111111111111",
      ),
    });
    const rejected = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "customer_voice_collection.queue",
          applicationId,
          input,
        },
      });
    expect(rejected.status).toBe(409);
    expect(state.createRun).toHaveBeenCalledTimes(1);
  });

  it("queues a credentialed, exactly bound first-party customer voice feed", async () => {
    const state = stores();
    const accountIdentity =
      "https://feedback.example.com/lantern/v1/customer-voice";
    const connection = {
      ...(await state.integrationConnections.list(applicationId))[0]!,
      provider: "customer-voice-feed",
      displayName: "Spore feedback feed",
      capabilities: ["evidence.collect.customer_voice"],
      grantedScopes: ["customer_voice.feed.read"],
      accountIdentity,
      secretRef: "SPORE_FEEDBACK_FEED_TOKEN",
      scope: "application" as const,
      applicationId,
      enabled: true,
    };
    state.integrationConnections.get = async () => connection;
    const { app } = application({ stores: state });
    const input = {
      connectionId: integrationConnectionId,
      provider: "customer-voice-feed",
      expectedAccountIdentity: accountIdentity,
      sourceKind: "feedback",
      termsReference: "https://feedback.example.com/privacy",
    };
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "customer_voice_collection.queue",
          applicationId,
          input,
        },
      });
    expect(response.status).toBe(200);
    expect(state.createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        capability: "evidence.collect.customer_voice",
        input: expect.objectContaining({
          provider: "customer-voice-feed",
          sourceKind: "feedback",
          termsReference: "https://feedback.example.com/privacy",
        }),
      }),
    );

    for (const invalidConnection of [
      { ...connection, grantedScopes: [] },
      { ...connection, secretRef: null },
      { ...connection, accountIdentity: "https://other.example.com/feed" },
    ]) {
      state.integrationConnections.get = async () => invalidConnection;
      const refused = await request(app)
        .post("/internal/payload/commands")
        .set("Authorization", `Bearer ${commandSecret}`)
        .set("X-Lantern-Service-Id", serviceId)
        .send({
          actor: { id: "payload-user:7" },
          command: {
            type: "customer_voice_collection.queue",
            applicationId,
            input,
          },
        });
      expect(refused.status).toBe(409);
    }
    expect(state.createRun).toHaveBeenCalledTimes(1);
  });

  it("queues an exactly bound Chatwoot support-theme collection", async () => {
    const state = stores();
    const accountIdentity = "https://support.example.com/api/v1/accounts/42";
    const connection = {
      ...(await state.integrationConnections.list(applicationId))[0]!,
      provider: "chatwoot",
      displayName: "Spore support themes",
      capabilities: ["evidence.collect.customer_voice"],
      grantedScopes: ["chatwoot.conversations.read"],
      accountIdentity,
      secretRef: "SPORE_CHATWOOT_API_TOKEN",
      scope: "application" as const,
      applicationId,
      enabled: true,
    };
    state.integrationConnections.get = async () => connection;
    const { app } = application({ stores: state });
    const input = {
      connectionId: integrationConnectionId,
      provider: "chatwoot",
      expectedAccountIdentity: accountIdentity,
      conversationStatus: "open",
      themeLabels: ["billing", "app_crash"],
      termsReference: "https://support.example.com/privacy",
    };

    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "customer_voice_collection.queue",
          applicationId,
          input,
        },
      });

    expect(response.status).toBe(200);
    expect(state.createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        capability: "evidence.collect.customer_voice",
        input: expect.objectContaining({
          provider: "chatwoot",
          conversationStatus: "open",
          themeLabels: ["billing", "app_crash"],
        }),
      }),
    );

    state.integrationConnections.get = async () => ({
      ...connection,
      grantedScopes: [],
    });
    const refused = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "customer_voice_collection.queue",
          applicationId,
          input,
        },
      });
    expect(refused.status).toBe(409);
    expect(state.createRun).toHaveBeenCalledTimes(1);
  });

  it("applies project-scoped customer voice privacy requests and audits no reason text", async () => {
    const state = stores();
    const { app, record } = application({ stores: state });
    const input = {
      requestId: IdempotencyKeySchema.parse(
        "81818181-8181-4181-8181-818181818181",
      ),
      evidenceId: "82828282-8282-4282-8282-828282828282",
      action: "delete",
      reason: "Customer supplied private details in their request",
    } as const;
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "customer_voice.privacy_request",
          applicationId,
          input,
        },
      });
    expect(response.status).toBe(200);
    expect(state.requestPrivacyAction).toHaveBeenCalledWith({
      companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      applicationId,
      request: input,
      requestedBy: "payload-user:7",
    });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "evidence.customer_voice.privacy_applied",
        metadata: expect.objectContaining({
          requestId: input.requestId,
          action: "delete",
          invalidatedMemoryCount: 2,
        }),
      }),
    );
    expect(JSON.stringify(record.mock.calls)).not.toContain(input.reason);
  });

  it("refuses a privacy request when the application scope does not exist", async () => {
    const state = stores();
    state.applications.companyId = async () => null;
    const { app } = application({ stores: state });
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "customer_voice.privacy_request",
          applicationId,
          input: {
            requestId: IdempotencyKeySchema.parse(
              "83838383-8383-4383-8383-838383838383",
            ),
            evidenceId: "84848484-8484-4484-8484-848484848484",
            action: "redact",
            reason: "Requested by customer",
          },
        },
      });
    expect(response.status).toBe(404);
    expect(state.requestPrivacyAction).not.toHaveBeenCalled();
  });

  it("records and triages product feedback without leaking source text into audit", async () => {
    const state = stores();
    const { app, record } = application({ stores: state });
    const text = "Contact private@example.com and add calendar export";
    const submitted = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "product_feedback.submit",
          applicationId,
          input: {
            requestId: IdempotencyKeySchema.parse(
              "93939393-9393-4393-8393-939393939393",
            ),
            text,
            category: "feature_request",
            platform: "ios",
            locale: "en-US",
            appVersion: "2.4.0",
            occurredAt: "2026-09-06T10:00:00Z",
          },
        },
      });
    expect(submitted.status).toBe(200);
    expect(state.submitProductFeedback).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({ text }),
      "payload-user:7",
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "product_feedback.submitted",
        metadata: expect.objectContaining({
          feedbackId: "91919191-9191-4191-8191-919191919191",
          evidenceId: "92929292-9292-4292-8292-929292929292",
        }),
      }),
    );
    expect(JSON.stringify(record.mock.calls)).not.toContain(text);

    const reason = "Validated need with private@example.com";
    const triaged = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "product_feedback.triage",
          applicationId,
          feedbackId: "91919191-9191-4191-8191-919191919191",
          input: {
            requestId: IdempotencyKeySchema.parse(
              "94949494-9494-4494-8494-949494949494",
            ),
            expectedVersion: 1,
            status: "planned",
            priority: "high" as const,
            reason,
          },
        },
      });
    expect(triaged.status).toBe(200);
    expect(state.triageProductFeedback).toHaveBeenCalledWith(
      applicationId,
      "91919191-9191-4191-8191-919191919191",
      expect.objectContaining({ reason }),
      "payload-user:7",
    );
    expect(JSON.stringify(record.mock.calls)).not.toContain(reason);
  });

  it("creates a roadmap item and decides on it by delegating to the roadmap service", async () => {
    const state = stores();
    const { app, record } = application({ stores: state });
    const created = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "product_roadmap_item.create",
          applicationId,
          input: {
            requestId: IdempotencyKeySchema.parse(
              "96969696-9696-4696-8696-969696969696",
            ),
            title: "Reduce onboarding drop-off",
            problem: "Users abandon onboarding before activation",
            originEvidenceId: "97979797-9797-4797-8797-979797979797",
            originOpportunityId: null,
          },
        },
      });
    expect(created.status).toBe(200);
    expect(state.createRoadmapItem).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        title: "Reduce onboarding drop-off",
      }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "product.roadmap_item_created",
        companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        metadata: expect.objectContaining({
          roadmapItemId: RoadmapItemIdSchema.parse(
            "95959595-9595-4595-8595-959595959595",
          ),
          replayed: false,
        }),
      }),
    );

    const decided = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "product_roadmap_decision.decide",
          applicationId,
          roadmapItemId: RoadmapItemIdSchema.parse(
            "95959595-9595-4595-8595-959595959595",
          ),
          input: {
            requestId: IdempotencyKeySchema.parse(
              "99999999-9999-4999-8999-999999999999",
            ),
            action: "propose",
            citedEvidenceId: "97979797-9797-4797-8797-979797979797",
            supersedesDecisionId: null,
            rationale: "Backed by activation drop-off metric",
          },
        },
      });
    expect(decided.status).toBe(200);
    expect(state.createRoadmapDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        roadmapItemId: RoadmapItemIdSchema.parse(
          "95959595-9595-4595-8595-959595959595",
        ),
        action: "propose",
      }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "product.roadmap_decision_recorded",
        companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        metadata: expect.objectContaining({
          decisionId: RoadmapDecisionIdSchema.parse(
            "98989898-9898-4898-8898-989898989898",
          ),
          verdict: "accepted",
        }),
      }),
    );
  });

  it("refuses a roadmap command for an unknown application before the product store", async () => {
    const state = stores();
    const { app } = application({ stores: state });
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "product_roadmap_item.create",
          applicationId: ApplicationIdSchema.parse(
            "b2222222-2222-4222-8222-222222222222",
          ),
          input: {
            requestId: IdempotencyKeySchema.parse(
              "96969696-9696-4696-8696-969696969696",
            ),
            title: "Reduce onboarding drop-off",
            problem: "Users abandon onboarding before activation",
            originEvidenceId: "97979797-9797-4797-8797-979797979797",
            originOpportunityId: null,
          },
        },
      });
    expect(response.status).toBe(404);
    expect(response.body.error).toBe("ApplicationNotFoundError");
    expect(state.createRoadmapItem).not.toHaveBeenCalled();
  });

  it("fails closed when the roadmap store is unavailable", async () => {
    const state = stores();
    const commands = testOperatorCommands({
      applicationStore: state.applications,
      // Roadmap deliberately omitted so the dispatcher fails closed.
    });
    await expect(
      commands.execute(
        {
          type: "product_roadmap_item.create",
          applicationId,
          input: {
            requestId: IdempotencyKeySchema.parse(
              "96969696-9696-4696-8696-969696969696",
            ),
            title: "Reduce onboarding drop-off",
            problem: "Users abandon onboarding before activation",
            originEvidenceId: EvidenceIdSchema.parse(
              "97979797-9797-4797-8797-979797979797",
            ),
            originOpportunityId: null,
          },
        },
        "payload-user:7",
      ),
    ).rejects.toThrow("Product roadmap is unavailable");
  });

  it("queues a project-scoped competitor source claim with content idempotency", async () => {
    const state = stores();
    const { app, record } = application({ stores: state });
    const input = {
      competitorName: "Cap Club",
      productName: "Daily Dose",
      claim: "The source says users can track daily microdoses.",
      sourceUrl:
        "https://play.google.com/store/apps/details?id=com.demetermycolabs.hypha",
      sourceTitle: "Features",
      observedAt: "2026-09-05T08:00:00.000Z",
      sourcePublishedAt: "2026-09-04T08:00:00.000Z",
      confidence: 0.7,
      freshnessDays: 30,
    };
    const send = () =>
      request(app)
        .post("/internal/payload/commands")
        .set("Authorization", `Bearer ${commandSecret}`)
        .set("X-Lantern-Service-Id", serviceId)
        .send({
          actor: { id: "payload-user:7" },
          command: { type: "market_claim.queue", applicationId, input },
        });

    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(200);
    expect(state.createRun).toHaveBeenCalledTimes(2);
    const first = state.createRun.mock.calls[0]?.[0];
    const second = state.createRun.mock.calls[1]?.[0];
    expect(first).toMatchObject({
      companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      applicationId,
      capability: "evidence.record.market_claim",
      role: "customer-researcher",
      input,
      requestedBy: { kind: "human", id: "payload-user:7" },
    });
    expect(first?.idempotencyKey).toBe(second?.idempotencyKey);
    expect(first?.idempotencyKey).toMatch(/^market-claim:/);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "evidence.market_claim.queued" }),
    );
  });

  it("rejects unsafe competitor claim provenance before queueing", async () => {
    const state = stores();
    const { app } = application({ stores: state });
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "market_claim.queue",
          applicationId,
          input: {
            competitorName: "Cap Club",
            claim: "Claim",
            sourceUrl:
              "https://play.google.com/store/apps/details?id=com.demetermycolabs.hypha&token=secret",
            observedAt: "2026-09-05T08:00:00.000Z",
            confidence: 0.7,
          },
        },
      });
    expect(response.status).toBe(400);
    expect(state.createRun).not.toHaveBeenCalled();
  });

  it("queues Google Play exports only for the exact bucket, package, and storage scope", async () => {
    const state = stores();
    const accountIdentity =
      "buckets/pubsite_prod_rev_0123456789/applications/com.example.spore";
    const exportConnection = {
      ...(await state.integrationConnections.list(applicationId))[0]!,
      provider: "google-play-cloud-storage",
      displayName: "Spore Google Play exports",
      capabilities: ["measurement.collect.store_reports"],
      grantedScopes: ["https://www.googleapis.com/auth/devstorage.read_only"],
      accountIdentity,
      scope: "application" as const,
      applicationId,
      enabled: true,
    };
    state.integrationConnections.get = async () => exportConnection;
    const { app } = application({ stores: state });
    const input = {
      connectionId: integrationConnectionId,
      provider: "google-play-cloud-storage",
      expectedAccountIdentity: accountIdentity,
      reportKind: "purchases",
      coverageConfidence: 0.8,
      attributionConfidence: 0.9,
      privacyCaveat: "Financial exports are confidential.",
      coverageCaveat: "Missing reports are unknown.",
    };
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "store_report_collection.queue",
          applicationId,
          input,
        },
      });
    expect(response.status).toBe(200);
    expect(state.createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          provider: "google-play-cloud-storage",
          reportKind: "purchases",
          expectedAccountIdentity: accountIdentity,
        }),
      }),
    );

    state.integrationConnections.get = async () => ({
      ...exportConnection,
      grantedScopes: [],
    });
    const refused = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "store_report_collection.queue",
          applicationId,
          input,
        },
      });
    expect(refused.status).toBe(409);
    expect(state.createRun).toHaveBeenCalledTimes(1);
  });

  it("forwards approval decisions with the exact actor and reason", async () => {
    const state = stores();
    const { app } = application({ stores: state });
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${previousCommandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:9" },
        command: {
          type: "approval.resolve",
          applicationId,
          approvalId,
          input: { status: "rejected", reason: "Unsupported claim" },
        },
      });

    expect(response.status).toBe(200);
    expect(state.resolveAssetApproval).toHaveBeenCalledWith(
      applicationId,
      approvalId,
      "rejected",
      "payload-user:9",
      "Unsupported claim",
    );
  });

  it("forwards project-scoped planning commands with idempotency IDs and actor attribution", async () => {
    const state = stores();
    const record = vi.fn(async () => undefined);
    const { app } = application({ stores: state, record });
    const send = (command: unknown) =>
      request(app)
        .post("/internal/payload/commands")
        .set("Authorization", `Bearer ${commandSecret}`)
        .set("X-Lantern-Service-Id", serviceId)
        .send({ actor: { id: "payload-user:12" }, command });

    const policyRequestId = "e2222222-2222-4222-8222-222222222222";
    const evaluationRequestId = "f2222222-2222-4222-8222-222222222222";
    const dispositionRequestId = "a3333333-3333-4333-8333-333333333333";
    expect(
      (
        await send({
          type: "opportunity_ranking.policy.configure",
          applicationId,
          input: {
            requestId: policyRequestId,
            weights: {
              evidenceQuality: 2,
              impact: 4,
              confidence: 2,
              effort: 1,
              fit: 3,
              risk: 2,
              freshness: 1,
            },
          },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await send({
          type: "opportunity.evaluate",
          applicationId,
          opportunityId,
          input: {
            requestId: evaluationRequestId,
            impact: 0.9,
            effort: 0.3,
            fit: 0.8,
          },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await send({
          type: "opportunity.disposition.record",
          applicationId,
          opportunityId,
          input: {
            requestId: dispositionRequestId,
            status: "accepted",
            reason: "Strong evidence and product fit",
          },
        })
      ).status,
    ).toBe(200);

    expect(state.configurePolicy).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({ impact: 4, fit: 3 }),
      { id: "payload-user:12", requestId: policyRequestId },
    );
    expect(state.evaluateOpportunity).toHaveBeenCalledWith(
      applicationId,
      opportunityId,
      { impact: 0.9, effort: 0.3, fit: 0.8 },
      { id: "payload-user:12", requestId: evaluationRequestId },
    );
    expect(state.recordDisposition).toHaveBeenCalledWith(
      applicationId,
      opportunityId,
      "accepted",
      "Strong evidence and product fit",
      { id: "payload-user:12", requestId: dispositionRequestId },
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "opportunity.disposition_recorded",
        actor: { kind: "human", id: "payload-user:12" },
        applicationId,
      }),
    );
  });

  it("rejects malformed commands without invoking a store", async () => {
    const state = stores();
    const { app } = application({ stores: state });
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "application.budget_limit.update",
          applicationId,
          input: { monthlyLimitMicros: "-1" },
        },
      });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("invalid_request");
    expect(state.updateBudgetLimit).not.toHaveBeenCalled();
  });
});

describe("Play listing CSV authenticated command boundary", () => {
  it("requires service authentication and forwards the actor and application through the shared dispatcher", async () => {
    const { default: express } = await import("express");
    const { createPayloadCommandsRouter } =
      await import("../src/routes/payload-commands.js");

    const { createLogger } = await import("@lantern/observability");
    const preview = vi.fn(async () => ({ preview: true }));
    const status = vi.fn(async (requestedApplicationId: string) => ({
      applicationId: requestedApplicationId,
      state: "read_only",
    }));
    const ingest = vi.fn(async () => ({ imported: true }));
    const commands = testOperatorCommands({
      marketScouting: { status } as never,
      playListingMetrics: {
        preview,
        import: ingest,
      } as unknown as PlayListingMetricsService,
    });
    const app = express();
    app.use(express.json());
    app.use(
      "/commands",
      createPayloadCommandsRouter({
        secrets: [commandSecret],
        serviceId,
        commands,
        logger: createLogger({ service: "test", level: "silent" }),
      }),
    );
    const input = {
      csv: "Date\n",
      requestId: IdempotencyKeySchema.parse(
        "33333333-3333-4333-8333-333333333333",
      ),
      expectedPackageName: "org.example.app",
      previewSha256: "a".repeat(64),
      scopeConfirmed: true,
    };
    const body = {
      actor: { id: "payload-user:staff" },
      command: { type: "play_listing_csv.import", applicationId, input },
    };
    expect((await request(app).post("/commands").send(body)).status).toBe(401);
    expect(ingest).not.toHaveBeenCalled();
    const response = await request(app)
      .post("/commands")
      .set("authorization", `Bearer ${commandSecret}`)
      .set("x-lantern-service-id", serviceId)
      .send(body);
    expect(response.status).toBe(200);
    expect(response.body.result).toEqual({ imported: true });
    expect(ingest).toHaveBeenCalledWith(
      applicationId,
      input,
      "payload-user:staff",
    );
    const read = await request(app)
      .post("/commands")
      .set("authorization", `Bearer ${commandSecret}`)
      .set("x-lantern-service-id", serviceId)
      .send({
        actor: body.actor,
        command: {
          type: "play_listing_csv.preview",
          applicationId,
          input: { csv: "Date\n" },
        },
      });
    expect(read.status).toBe(200);
    expect(preview).toHaveBeenCalledWith(applicationId, { csv: "Date\n" });
    const scoutingStatus = await request(app)
      .post("/commands")
      .set("authorization", `Bearer ${commandSecret}`)
      .set("x-lantern-service-id", serviceId)
      .send({
        actor: body.actor,
        command: { type: "market_scouting.status", applicationId },
      });
    expect(scoutingStatus.status).toBe(200);
    expect(scoutingStatus.body.result).toEqual({
      applicationId,
      state: "read_only",
    });
    expect(status).toHaveBeenCalledWith(applicationId);
  });
});
