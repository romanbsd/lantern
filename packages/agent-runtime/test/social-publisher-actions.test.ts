import type {
  Evidence,
  ExternalAction,
  IntegrationConnection,
  JsonValue,
  Run,
} from "@lantern/company-model";
import {
  CampaignSchema,
  ExternalActionAdmissionHistorySchema,
  ExternalActionAdmissionSchema,
  ExternalActionTriageSchema,
  MastodonDispatchStartedSchema,
  MastodonDispatchResultSchema,
  MastodonReconciliationRecordSchema,
  MastodonReconciliationInputSchema,
  MastodonRecoveryAcceptanceReceiptSchema,
  MastodonDispatchGapReceiptSchema,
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
import {
  SocialExportNotFoundError,
  canonicalSha256,
  PostgresExternalActionStore,
  PostgresExternalActionAdmissionStore,
  PostgresExternalActionAdmissionReadStore,
  ExternalActionAdmissionNotFoundError,
  createDatabaseClient,
  PostgresCapabilityAutonomyStore,
  PostgresEvidenceStore,
  PostgresPlatformEmergencyStopStore,
} from "@lantern/db";
import { socialExportPackageSha256 } from "@lantern/core";
import { createLogger } from "@lantern/observability";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import type { TransactionSql } from "postgres";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { once } from "node:events";
import { createApp } from "../../server/src/app.js";
import { CapabilityAutonomyService } from "../src/capability-autonomy-service.js";
import { createMastodonAdmissionGate } from "../src/mastodon-admission.js";
import { createMastodonDispatchRecorder } from "../src/mastodon-dispatch.js";
import { createMastodonReconciler } from "../src/mastodon-reconciliation.js";
import { createMastodonRecoveryReadHandler } from "../src/mastodon-recovery-read.js";
import { MastodonRecoveryReadService } from "../../server/src/mastodon-recovery-read-service.js";
import { mastodonRecoveryReadCapability } from "@lantern/contracts";
import { AgentRunCoordinator } from "../src/coordinator.js";
import { AgentWorkerRuntime } from "../src/worker-runtime.js";
import type { AgentJobHandler, AgentTransport } from "../src/transport.js";
import { PostgresRunStore } from "@lantern/db";
import { mastodonReconciliationPortFixture } from "../../../test-support/mastodon-reconciliation-port.js";
import { PostgresMastodonDispatchStore } from "@lantern/db";
import {
  PostgresMastodonRecoveryAcceptanceStore,
  PostgresMastodonDispatchGapStore,
  isMastodonDispatchGapLeaseExpiredAt,
  PostgresIntegrationConnectionStore,
} from "@lantern/db";
import { MastodonRecoveryAcceptanceService } from "../../server/src/mastodon-recovery-acceptance-service.js";
import { MastodonDispatchGapService } from "../../server/src/mastodon-dispatch-gap-service.js";
import { MastodonClient } from "@lantern/adapters";
import { verifyMastodonRecoveryCandidate } from "../../core/src/mastodon-recovery.js";
import { normalizeMastodonRecoveryCandidate } from "../../adapters/src/mastodon.js";
import { buildMastodonPublicationEvidence } from "../../db/src/social-publication-evidence.js";
import { MastodonError } from "@lantern/adapters";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createSocialPublisherActionAdapter,
  type MastodonClientLike,
} from "../src/social-publisher-actions.js";
import {
  ExternalActionExecutionError,
  ExternalActionAdapterRegistry,
  ExternalActionRuntime,
} from "../src/external-action-runtime.js";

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

const admissionDatabaseUrl = databaseUrlForTests();
if (!admissionDatabaseUrl) {
  describe.skip("Mastodon dispatch admission PostgreSQL", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(admissionDatabaseUrl).toBeUndefined());
  });
} else {
  describe("Mastodon dispatch admission PostgreSQL", () => {
    const applicationId = randomUUID();
    const schema = `lantern_mastodon_admission_${randomBytes(6).toString("hex")}`;
    const otherApplicationId = randomUUID();
    const logger = createLogger({
      service: "mastodon-admission-test",
      level: "silent",
    });
    const human = { kind: "human", id: "operator" } as const;
    let setup: ReturnType<typeof postgres>;
    let sql: ReturnType<typeof postgres>;
    const resources: {
      setup?: ReturnType<typeof postgres>;
      sql?: ReturnType<typeof postgres>;
    } = {};
    let actions: PostgresExternalActionStore;
    let admissions: PostgresExternalActionAdmissionStore;
    let policyStore: PostgresCapabilityAutonomyStore;
    let service: CapabilityAutonomyService;
    async function installPolicy(
      overrides: Partial<
        Parameters<CapabilityAutonomyService["createDraft"]>[1]["policy"]
      > = {},
    ) {
      const context = await policyStore.evaluationContext(
        applicationId,
        mastodonPublicationCapability,
        "publish_status",
      );
      for (const active of context?.activeRevisions ?? [])
        await service.retire(
          applicationId,
          active.id,
          { requestId: randomUUID(), reason: "Fixture reset" },
          human,
        );
      const draft = await service.createDraft(
        applicationId,
        {
          requestId: randomUUID(),
          reason: "Reviewed fixture policy",
          policy: {
            capability: mastodonPublicationCapability,
            actionType: "publish_status",
            autonomyLevel: "low_risk_execute",
            maxRiskClass: 4,
            reversibleOnly: true,
            permittedAudienceClasses: ["public"],
            maxAudienceSize: null,
            timeWindows: null,
            maxSpendPerActionMicros: "0",
            rollingSpendCeiling: null,
            evidence: { minimumCount: 1, maxAgeSeconds: 3600 },
            effectiveFrom: new Date(Date.now() - 86400000).toISOString(),
            expiresAt: new Date(Date.now() + 86400000).toISOString(),
            ...overrides,
          },
        },
        human,
      );
      await service.activate(
        applicationId,
        draft.revision.id,
        {
          requestId: randomUUID(),
          expectedActiveRevisionId: null,
          reason: "Reviewed irreversible fixture action",
        },
        human,
      );
    }
    beforeAll(async () => {
      setup = postgres(admissionDatabaseUrl, { max: 1, prepare: false });
      resources.setup = setup;
      await setup.unsafe(`CREATE SCHEMA "${schema}"`);
      await setup.unsafe(`SET search_path TO "${schema}", public`);
      await setup`SELECT pg_advisory_lock(724651989)`;
      try {
        await setup.unsafe(
          readdirSync(new URL("../../db/migrations/", import.meta.url))
            .filter((n) => /^\d+.*\.sql$/.test(n))
            .sort()
            .map((n) =>
              readFileSync(
                new URL(`../../db/migrations/${n}`, import.meta.url),
                "utf8",
              ),
            )
            .join("\n"),
        );
      } finally {
        await setup`SELECT pg_advisory_unlock(724651989)`;
      }
      await setup`INSERT INTO companies(id,slug,name,status) VALUES (${companyId},'admission-fixture','Fixture','active')`;
      await setup`INSERT INTO applications(id,company_id,slug,name,status,default_monthly_budget_micros) VALUES
        (${applicationId},${companyId},'spore-fixture','Spore','active',1000000),
        (${otherApplicationId},${companyId},'other-fixture','Other','active',1000000)`;
      await setup`INSERT INTO application_controls(application_id,external_actions_enabled,publishing_enabled) VALUES (${applicationId},true,true),(${otherApplicationId},true,true)`;
      await setup`INSERT INTO campaigns(application_id,id,name,brief,created_by) VALUES (${applicationId},${campaignId},'Fixture','{}','operator')`;
      await setup`INSERT INTO campaign_deliverables(application_id,id,campaign_id,name,channel,format,brief,risk,distribution,target_metric)
        VALUES (${applicationId},${deliverableId},${campaignId},'Fixture','social','mastodon_post','Fixture','low','{}','{}')`;
      sql = postgres(admissionDatabaseUrl, {
        max: 4,
        prepare: false,
        connection: { search_path: `${schema},public` },
      });
      resources.sql = sql;
      actions = new PostgresExternalActionStore(sql);
      await sql`INSERT INTO integration_connections(id,company_id,application_id,scope,provider,display_name,capabilities,secret_ref,granted_scopes,account_identity,manifest_revision,created_by,health_status,enabled)
        VALUES (${connectionId},${companyId},${applicationId},'application',${mastodonProvider},'Fixture',${sql.json(connection.capabilities)},${connection.secretRef},${sql.json(connection.grantedScopes)},${accountIdentity},${connection.manifestRevision},'operator','healthy',true)`;
      admissions = new PostgresExternalActionAdmissionStore(sql);
      policyStore = new PostgresCapabilityAutonomyStore(sql);
      service = new CapabilityAutonomyService(
        policyStore,
        async () => {},
        async () => false,
        () => new Date(),
        logger,
      );
    });
    beforeEach(async () => {
      // Each test owns its queue work; read-only cases can leave approved fixtures.
      // Retain their history but keep an older fixture from being claimed by the next test.
      await sql`UPDATE external_actions SET status='cancelled'
        WHERE application_id=${applicationId} AND status='approved'`;
      await sql`UPDATE application_controls SET external_actions_enabled=true WHERE application_id=${applicationId}`;
      await sql`UPDATE application_controls SET publishing_enabled=true WHERE application_id=${applicationId}`;
      await sql`UPDATE integration_connections SET enabled=true,secret_ref=${connection.secretRef},granted_scopes=${sql.json(connection.grantedScopes)},health_status='healthy',manifest_revision=${connection.manifestRevision} WHERE application_id=${applicationId} AND id=${connectionId}`;
      await new PostgresPlatformEmergencyStopStore(sql).set(
        { requestId: randomUUID(), stopped: false, reason: "Fixture reset" },
        human,
      );
      await service.setKill(
        applicationId,
        mastodonPublicationCapability,
        { requestId: randomUUID(), killed: true, reason: "Fixture reset" },
        human,
      );
      const current = await policyStore.evaluationContext(
        applicationId,
        mastodonPublicationCapability,
        "publish_status",
      );
      await service.setKill(
        applicationId,
        mastodonPublicationCapability,
        {
          requestId: randomUUID(),
          killed: false,
          expectedKillRequestId: current!.killControl!.requestId,
          reason: "Fixture ready",
        },
        human,
      );
      await installPolicy();
    });
    afterAll(async () => {
      await resources.sql?.end();
      await resources.setup?.unsafe(
        `DROP SCHEMA IF EXISTS "${schema}" CASCADE`,
      );
      await resources.setup?.end();
    });
    // Execute real transactions, with narrow observation/clock seams for
    // deterministic race and precision tests; do not replace SQL semantics.
    function instrumentTransactionSql(
      afterQuery: (statement: string, rows: unknown) => void | Promise<void>,
    ) {
      return new Proxy(sql, {
        get(target, key) {
          if (key !== "begin") return Reflect.get(target, key) as unknown;
          return (callback: (tx: TransactionSql) => Promise<unknown>) =>
            target.begin(async (tx) =>
              callback(
                new Proxy(tx, {
                  apply(query, thisArg, args: unknown[]) {
                    const pending = Reflect.apply(
                      query,
                      thisArg,
                      args,
                    ) as PromiseLike<unknown>;
                    return Promise.resolve(pending).then(async (rows) => {
                      await afterQuery(
                        (args[0] as TemplateStringsArray)
                          .join(" ")
                          .replace(/\s+/g, " "),
                        rows,
                      );
                      return rows;
                    });
                  },
                }),
              ),
            );
        },
      });
    }
    async function prepared(
      evidenceKind: "public" | "private" | "missing" = "public",
      overrides: Parameters<typeof harness>[0] = {},
    ) {
      const saved = {
        ...revision,
        applicationId,
        deliverableId: randomUUID(),
        packageId: randomUUID(),
        sourceEvidenceIds: [randomUUID()],
      };
      saved.sha256 = socialExportPackageSha256(saved);
      await sql`INSERT INTO campaign_deliverables(application_id,id,campaign_id,name,channel,format,brief,risk,distribution,target_metric)
        VALUES (${applicationId},${saved.deliverableId},${campaignId},${`Fixture ${saved.deliverableId}`},'social','mastodon_post','Fixture','low','{}','{}')`;
      await sql`INSERT INTO social_export_packages(application_id,id,campaign_id,deliverable_id,request_id,request_sha256,created_by)
        VALUES (${applicationId},${saved.packageId},${campaignId},${saved.deliverableId},${randomUUID()},${"a".repeat(64)},'operator')`;
      await sql`INSERT INTO social_export_package_revisions(application_id,package_id,campaign_id,deliverable_id,revision,package_sha256,
        campaign_revision,deliverable_revision,constraint_pack_key,constraint_pack_revision,constraint_pack_platform,constraint_pack_placement,
        account_ref,locale,copy,thread,media,checklist,source_evidence_ids,request_id,request_sha256,created_by,created_at)
        VALUES (${applicationId},${saved.packageId},${campaignId},${saved.deliverableId},1,${saved.sha256},1,1,'mastodon_post',1,'mastodon','status',
        ${saved.accountRef},${saved.locale},${saved.copy},'[]','[]','[]',${sql.array(saved.sourceEvidenceIds)}::uuid[],${randomUUID()},${"b".repeat(64)},'operator',${saved.createdAt})`;
      if (evidenceKind !== "missing") {
        const at = new Date(Date.now() - 500).toISOString();
        const content = {
          kind: "source_claim",
          claim: "Untrusted fixture evidence",
        };
        await new PostgresEvidenceStore(sql).record({
          id: saved.sourceEvidenceIds[0]!,
          type: "evidence",
          schemaVersion: "1.0.0",
          companyId,
          applicationId,
          source: "fixture",
          createdAt: at,
          observedAt: at,
          createdBy: { kind: "service", id: "fixture" },
          traceId: randomUUID(),
          causationId: null,
          correlationId: null,
          provenance: [],
          content,
          contentSha256: canonicalSha256(content),
          confidence: 1,
          sensitivity: evidenceKind === "private" ? "internal" : "public",
          artifactId: null,
          expiresAt: null,
        });
      }
      const request = SocialPublicationActionRequestSchema.parse({
        connectionId,
        accountIdentity,
        packageId: saved.packageId,
        revision: saved,
        revisionSha256: saved.sha256,
        scheduledAt: null,
      });
      const action = buildAction({
        applicationId,
        id: randomUUID(),
        approvalId: randomUUID(),
        idempotencyKey: randomUUID(),
        status: "pending_approval",
        request: request as JsonValue,
        requestSha256: canonicalSha256(request),
      });
      await actions.propose(action);
      await actions.resolve(
        applicationId,
        action.id,
        "approved",
        "operator",
        "Reviewed fixture",
      );
      const test = harness({
        action,
        connection: { ...connection, applicationId },
        campaignSnapshot: {
          campaigns: [
            buildCampaign({
              applicationId,
              deliverables: campaign.deliverables.map((d) => ({
                ...d,
                applicationId,
                id: saved.deliverableId,
              })),
            }),
          ],
        },
        application: {
          companyId,
          status: "active",
          controls: { externalActionsEnabled: true, publishingEnabled: true },
        },
        currentRevision: saved,
        campaignPackages: [
          {
            ...headPackage,
            applicationId,
            deliverableId: saved.deliverableId,
            id: saved.packageId,
            sha256: saved.sha256,
          },
        ],
        admitPublication: createMastodonAdmissionGate(admissions, logger),
        reconcilePublication: createMastodonReconciler(
          new PostgresMastodonDispatchStore(sql),
          logger,
        ),
        dispatchPublication: createMastodonDispatchRecorder(
          new PostgresMastodonDispatchStore(sql),
          logger,
        ),
        recordEvidence: (e) => new PostgresEvidenceStore(sql).record(e),
        ...overrides,
      });
      const registry = new ExternalActionAdapterRegistry();
      registry.register(mastodonPublicationCapability, test.adapter);
      const runtime = new ExternalActionRuntime(actions, registry, logger, {
        pollIntervalMs: 1000,
        leaseDurationMs: 60000,
        executionTimeoutMs: 10000,
        maxAttempts: 2,
      });
      const receipts = async () =>
        (
          await sql<
            { record: Record<string, unknown> }[]
          >`SELECT record FROM external_action_admissions WHERE application_id=${applicationId} AND action_id=${action.id} ORDER BY dispatch_sequence`
        ).map((r) => r.record);
      const checkpoints = async () =>
        (
          await sql<
            { record: Record<string, unknown> }[]
          >`SELECT record FROM mastodon_dispatch_checkpoints WHERE application_id=${applicationId} AND action_id=${action.id} ORDER BY recorded_at,id`
        ).map((r) => r.record);
      return { ...test, action, runtime, receipts, checkpoints };
    }
    it("publishes through the real runtime, gate and stores with approval-bound receipt, result and evidence", async () => {
      const provider = harness().postStatus;
      const store = new PostgresMastodonDispatchStore(sql);
      const t = await prepared("public", {
        postStatus: vi.fn<MastodonClientLike["postStatus"]>(
          async (request, signal) => {
            expect(
              await store.hasUnresolvedPublication(
                companyId,
                accountIdentity,
                randomUUID(),
              ),
            ).toBe("unresolved");
            expect(
              await store.hasUnresolvedPublication(
                companyId,
                accountIdentity,
                currentActionId,
              ),
            ).toBe("clear");
            return provider(request, signal);
          },
        ),
      });
      const currentActionId = t.action.id;
      expect(await t.runtime.drainOnce()).toBe(true);
      expect(t.postStatus).toHaveBeenCalledOnce();
      expect(await actions.get(applicationId, t.action.id)).toMatchObject({
        status: "succeeded",
        providerReference: "mastodon.social:status-1",
      });
      const [receipt] = await t.receipts();
      expect(receipt).toMatchObject({
        admitted: true,
        profile: "mastodon_public_text_v1",
        dispatchSequence: 1,
        evaluation: {
          disposition: "require_approval",
          reasons: ["irreversible_action"],
        },
        guards: { approvalBound: true, leaseCurrent: true, leaseFresh: true },
      });
      expect(JSON.stringify(receipt)).not.toContain(revision.copy);
      expect(JSON.stringify(receipt)).not.toContain(secretToken);
      const evidence =
        await sql`SELECT content FROM evidence_records WHERE application_id=${applicationId} AND causation_id=${t.action.id}`;
      expect(evidence).toHaveLength(1);
      expect(evidence[0]!.content).toMatchObject({ statusId: "status-1" });
      expect(await t.checkpoints()).toMatchObject([
        { phase: "dispatch_started", dispatchSequence: 1 },
        {
          phase: "provider_result",
          outcome: "response_recorded",
          responseSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
          failureKind: null,
        },
      ]);
      expect(JSON.stringify(await t.checkpoints())).not.toContain(
        revision.copy,
      );
      expect(JSON.stringify(await t.checkpoints())).not.toContain(secretToken);
      expect(
        await new PostgresMastodonDispatchStore(sql).hasUnresolvedPublication(
          companyId,
          accountIdentity,
          randomUUID(),
        ),
      ).toBe("clear");
    });
    it("reads real admission history through the mounted operator API without dispatch or content exposure", async () => {
      const t = await prepared("public", {
        postStatus: vi.fn(async () => {
          throw new MastodonError(
            "fixture ambiguous API publication",
            "network",
            true,
            null,
          );
        }),
        recentStatuses: vi.fn(async () => [
          {
            ...(await harness().postStatus(
              { status: revision.copy },
              new AbortController().signal,
            )),
            id: "recovered-api",
            created_at: new Date().toISOString(),
          },
        ]),
      });
      await t.runtime.drainOnce();
      const read = new PostgresExternalActionAdmissionReadStore(sql);
      const history = await read.list(applicationId, {
        actionId: t.action.id,
        limit: 1,
        decision: "allowed",
      });
      expect(history.items).toHaveLength(1);
      expect(history.items[0]).toMatchObject({
        admission: { admitted: true, guards: { approvalBound: true } },
        currentAction: {
          status: "succeeded",
          responseRecorded: true,
          providerReferenceRecorded: true,
        },
      });
      expect(history.dispatchPermissionGranted).toBe(false);
      const url = new URL(admissionDatabaseUrl);
      url.searchParams.set("options", `-c search_path=${schema},public`);
      const database = createDatabaseClient(url.toString());
      try {
        const app = createApp({
          database,
          trustedOrigins: ["https://operator.example"],
          logger,
          sessionResolver: async (incoming) =>
            incoming.header("authorization") === "Bearer operator-session"
              ? {
                  session: { id: "session", userId: "operator" },
                  user: {
                    id: "operator",
                    email: "operator@example.com",
                    name: "Operator",
                  },
                }
              : null,
        });
        // Bind and request the same explicit address family, never localhost.
        const server = app.listen(0, "127.0.0.1");
        try {
          await once(server, "listening");
          const address = server.address();
          if (!address || typeof address === "string")
            throw new Error("HTTP fixture address unavailable");
          const path = `http://127.0.0.1:${String(address.port)}/api/applications/${applicationId}/external-action-admissions`;
          expect((await fetch(path)).status).toBe(401);
          const headers = { authorization: "Bearer operator-session" };
          const r = await fetch(
            `${path}?${new URLSearchParams({ actionId: t.action.id, limit: "1" })}`,
            { headers },
          );
          expect(r.status).toBe(200);
          expect(r.headers.get("cache-control")).toBe("no-store");
          const body = ExternalActionAdmissionHistorySchema.parse(
            await r.json(),
          );
          expect(body.items).toEqual(history.items);
          const triagePath = `${path}/actions/${t.action.id}/triage`;
          expect((await fetch(triagePath)).status).toBe(401);
          const triageResponse = await fetch(triagePath, { headers });
          expect(triageResponse.status).toBe(200);
          expect(triageResponse.headers.get("cache-control")).toBe("no-store");
          const triage = ExternalActionTriageSchema.parse(
            await triageResponse.json(),
          );
          expect(triage).toMatchObject({
            classification: "no_recorded_failure",
            dispatchPermissionGranted: false,
            replayPermissionGranted: false,
            currentAction: { status: "succeeded", attemptCount: 1 },
          });
          expect(triage.currentAttemptAdmissions).toHaveLength(1);
          expect(triage.currentAttemptReconciliations).toMatchObject([
            {
              outcome: "unique_candidate",
              observedStatusId: "recovered-api",
              sourceClaim: true,
              dispatchPermissionGranted: false,
              replayPermissionGranted: false,
            },
          ]);
          expect(
            (
              await fetch(
                triagePath.replace(applicationId, otherApplicationId),
                { headers },
              )
            ).status,
          ).toBe(404);
          for (const privateValue of [
            revision.copy,
            secretToken,
            accountIdentity,
            "mastodon.social:status-1",
          ])
            expect(JSON.stringify({ body, triage })).not.toContain(
              privateValue,
            );
          const foreign = await fetch(
            `${path.replace(applicationId, otherApplicationId)}?cursor=${history.items[0]!.admission.id}`,
            { headers },
          );
          expect(foreign.status).toBe(404);
          expect(t.postStatus).toHaveBeenCalledOnce();
        } finally {
          await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
          );
        }
      } finally {
        await database.close();
      }
    });
    it("triages recorded preflight failures without creating an admission or dispatching", async () => {
      const t = await prepared("public", {
        application: {
          companyId,
          status: "active",
          controls: { externalActionsEnabled: true, publishingEnabled: false },
        },
      });
      await t.runtime.drainOnce();
      expect(t.postStatus).not.toHaveBeenCalled();
      expect(await t.receipts()).toEqual([]);
      const read = new PostgresExternalActionAdmissionReadStore(sql);
      expect(await read.diagnose(applicationId, t.action.id)).toMatchObject({
        classification: "preflight_class_failure",
        lastFailureCode: "publication_disabled",
        currentAttemptAdmissions: [],
        currentAction: { status: "failed" },
      });
      await expect(
        read.diagnose(otherApplicationId, t.action.id),
      ).rejects.toBeInstanceOf(ExternalActionAdmissionNotFoundError);
      await expect(
        read.diagnose(applicationId, randomUUID()),
      ).rejects.toBeInstanceOf(ExternalActionAdmissionNotFoundError);
      await expect(read.diagnose(applicationId, "bad")).rejects.toThrow();
    });
    it("triages admitted provider failures and uncertain outcomes without replay authority", async () => {
      const failed = await prepared("public", {
        postStatus: vi.fn(async () => {
          throw new MastodonError(
            "fixture-private-auth-body",
            "authentication",
            false,
            401,
          );
        }),
      });
      await failed.runtime.drainOnce();
      const read = new PostgresExternalActionAdmissionReadStore(sql);
      expect(
        await read.diagnose(applicationId, failed.action.id),
      ).toMatchObject({
        classification: "post_admission_failure",
        lastFailureCode: "mastodon_authentication",
        currentAction: { status: "failed" },
      });
      const unknown = await prepared("public", {
        postStatus: vi.fn(async () => {
          throw new MastodonError(
            "fixture-private-network-body",
            "network",
            true,
            null,
          );
        }),
      });
      await unknown.runtime.drainOnce();
      const d = await read.diagnose(applicationId, unknown.action.id);
      expect(d).toMatchObject({
        classification: "reconciliation_required",
        lastFailureCode: "social_publication_outcome_unknown",
        currentAction: { status: "reconciling" },
        replayPermissionGranted: false,
      });
      expect(d.currentAttemptAdmissions).toHaveLength(1);
      expect(JSON.stringify(d)).not.toContain("fixture-private-network-body");
    });
    it("ignores old-attempt receipts, redacts unknown codes and fails closed on corrupt current metadata", async () => {
      const t = await prepared("private");
      await t.runtime.drainOnce();
      const read = new PostgresExternalActionAdmissionReadStore(sql);
      expect(await read.diagnose(applicationId, t.action.id)).toMatchObject({
        classification: "admission_refused",
        lastFailureCode: "social_publication_admission_refused",
      });
      await sql`UPDATE external_actions SET execution_attempt_count=2,last_error_code='publication_disabled' WHERE application_id=${applicationId} AND id=${t.action.id}`;
      expect(await read.diagnose(applicationId, t.action.id)).toMatchObject({
        classification: "preflight_class_failure",
        currentAttemptAdmissions: [],
        currentAction: { attemptCount: 2 },
      });
      expect(
        (await read.list(applicationId, { actionId: t.action.id })).items,
      ).toHaveLength(1);
      await sql`UPDATE external_actions SET last_error_code='private-code-with-token',response=${sql.json({ private: "private-provider-body" })},provider_reference='private-account-reference' WHERE application_id=${applicationId} AND id=${t.action.id}`;
      const d = await read.diagnose(applicationId, t.action.id);
      expect(d).toMatchObject({
        classification: "unclassified_failure",
        lastFailureCode: "unrecognized",
        currentAction: {
          responseRecorded: true,
          providerReferenceRecorded: true,
        },
      });
      for (const privateValue of [
        "private-code-with-token",
        "private-provider-body",
        "private-account-reference",
      ])
        expect(JSON.stringify(d)).not.toContain(privateValue);
      await sql`UPDATE external_actions SET request_sha256=${"d".repeat(64)},approved_request_sha256=NULL WHERE application_id=${applicationId} AND id=${t.action.id}`;
      // No current receipt remains, so the digest itself is valid current metadata.
      expect(
        (await read.diagnose(applicationId, t.action.id))
          .currentAttemptAdmissions,
      ).toEqual([]);
      await sql`UPDATE external_actions SET execution_attempt_count=1 WHERE application_id=${applicationId} AND id=${t.action.id}`;
      await expect(read.diagnose(applicationId, t.action.id)).rejects.toThrow(
        "Stored action triage is invalid",
      );
    });
    it("bounds current-attempt references and declines classification when checkpoints are truncated", async () => {
      const t = await prepared("private");
      await t.runtime.drainOnce();
      const original = ExternalActionAdmissionSchema.parse(
        (await t.receipts())[0],
      );
      for (let n = 0; n < 25; n++) {
        const r = { ...original, id: randomUUID(), leaseId: randomUUID() };
        await sql`INSERT INTO external_action_admissions(application_id,id,action_id,lease_id,dispatch_sequence,request_sha256,policy_revision_id,admitted,record,evaluated_at)
          VALUES (${applicationId},${r.id},${t.action.id},${r.leaseId},1,${r.requestSha256},${r.evaluation.policyRevisionId},false,${sql.json(r)},${r.evaluatedAt})`;
      }
      const d = await new PostgresExternalActionAdmissionReadStore(
        sql,
      ).diagnose(applicationId, t.action.id);
      expect(d).toMatchObject({
        classification: "unclassified_failure",
        hasOlderCurrentAttemptAdmissions: true,
      });
      expect(d.currentAttemptAdmissions).toHaveLength(25);
      expect(new Set(d.currentAttemptAdmissions.map((r) => r.id)).size).toBe(
        25,
      );
      expect(t.postStatus).not.toHaveBeenCalled();
      const unsupported = {
        ...t.action,
        id: randomUUID(),
        approvalId: randomUUID(),
        idempotencyKey: randomUUID(),
        capability: "other.write",
      };
      await actions.propose(unsupported);
      await expect(
        new PostgresExternalActionAdmissionReadStore(sql).diagnose(
          applicationId,
          unsupported.id,
        ),
      ).rejects.toBeInstanceOf(ExternalActionAdmissionNotFoundError);
    });
    it("preserves exact timestamp pagination, filtered cursor scope and immutable historical decisions", async () => {
      const t = await prepared("private");
      await t.runtime.drainOnce();
      const read = new PostgresExternalActionAdmissionReadStore(sql);
      const initial = await read.list(applicationId, {
        actionId: t.action.id,
        decision: "refused",
      });
      const original = initial.items[0]!.admission;
      // Reverse UUID ordering, timestamps differ only below JS Date precision.
      const ids = [
        "00000000-0000-4000-8000-000000000001",
        "ffffffff-ffff-4fff-8fff-ffffffffffff",
      ];
      for (const [i, id] of ids.entries()) {
        const at = `2026-10-07T00:00:00.000${i === 0 ? "456" : "123"}Z`;
        const a = {
          ...original,
          id,
          leaseId: randomUUID(),
          evaluatedAt: at,
          proposal: { ...original.proposal, requestedAt: at },
          evidenceSnapshot: { ...original.evidenceSnapshot, asOf: at },
        };
        await sql`INSERT INTO external_action_admissions(application_id,id,action_id,lease_id,dispatch_sequence,request_sha256,policy_revision_id,admitted,record,evaluated_at)
          VALUES (${applicationId},${id},${t.action.id},${a.leaseId},1,${a.requestSha256},${a.evaluation.policyRevisionId},false,${sql.json(a)},${at}::text::timestamptz)`;
      }
      const q = {
        actionId: t.action.id,
        decision: "refused" as const,
        limit: 1,
      };
      const first = await read.list(applicationId, q);
      expect(first.items[0]!.admission.id).toBe(original.id);
      const second = await read.list(applicationId, {
        ...q,
        cursor: first.nextCursor!,
      });
      expect(second.items[0]!.admission.id).toBe(ids[0]);
      const third = await read.list(applicationId, {
        ...q,
        cursor: second.nextCursor!,
      });
      expect(third.items[0]!.admission.id).toBe(ids[1]);
      expect(third.nextCursor).toBeNull();
      expect(third.items[0]!.admission.evaluatedAt).toBe(
        "2026-10-07T00:00:00.000123Z",
      );
      await expect(
        read.list(otherApplicationId, { cursor: original.id }),
      ).rejects.toBeInstanceOf(ExternalActionAdmissionNotFoundError);
      await expect(
        read.list(applicationId, { decision: "allowed", cursor: original.id }),
      ).rejects.toBeInstanceOf(ExternalActionAdmissionNotFoundError);
      const other = await prepared();
      await expect(
        read.list(applicationId, {
          actionId: other.action.id,
          cursor: original.id,
        }),
      ).rejects.toBeInstanceOf(ExternalActionAdmissionNotFoundError);
      expect(
        (await read.list(applicationId, { actionId: other.action.id })).items,
      ).toEqual([]);
      await expect(
        read.list(otherApplicationId, { actionId: t.action.id }),
      ).rejects.toBeInstanceOf(ExternalActionAdmissionNotFoundError);
      await expect(read.list(randomUUID())).rejects.toBeInstanceOf(
        ExternalActionAdmissionNotFoundError,
      );
      await expect(read.list(applicationId, { limit: 101 })).rejects.toThrow();
      // Historical refusal remains intact when current action metadata changes.
      await sql`UPDATE external_actions SET response=${sql.json({ private: "private-provider-body" })},provider_reference='private-account-reference'
        WHERE application_id=${applicationId} AND id=${t.action.id}`;
      const current = await read.list(applicationId, q);
      expect(current.items[0]!.admission).toEqual(original);
      expect(current.items[0]!.currentAction).toMatchObject({
        responseRecorded: true,
        providerReferenceRecorded: true,
      });
      expect(JSON.stringify(current)).not.toContain("private-provider-body");
      expect(JSON.stringify(current)).not.toContain(
        "private-account-reference",
      );
      // Privileged disposable-fixture corruption bypasses only the immutable trigger.
      // SQL header checks still apply. A bad stored schema must fail as an invariant.
      const changeRecord = async (record: unknown) =>
        sql.begin(async (tx) => {
          await tx`SET LOCAL session_replication_role=replica`;
          await tx`UPDATE external_action_admissions SET record=${tx.json(record as Parameters<typeof tx.json>[0])}
          WHERE application_id=${applicationId} AND id=${original.id}`;
        });
      await changeRecord({
        ...original,
        profile: "invalid-diagnostic-profile",
      });
      try {
        await expect(read.list(applicationId, q)).rejects.toThrow(
          "Stored admission is invalid",
        );
      } finally {
        await changeRecord(original);
      }
    });
    it.each(["missing", "private"] as const)(
      "a bound approval cannot bypass %s source evidence",
      async (kind) => {
        const t = await prepared(kind);
        await t.runtime.drainOnce();
        expect(t.postStatus).not.toHaveBeenCalled();
        expect((await t.receipts())[0]).toMatchObject({
          admitted: false,
          evaluation: {
            disposition: "deny",
            reasons: expect.arrayContaining(["evidence_reference_unavailable"]),
          },
        });
        expect(await actions.get(applicationId, t.action.id)).toMatchObject({
          status: "failed",
        });
      },
    );
    it.each([
      "kill",
      "stop",
      "controls",
      "publishing",
      "connection",
      "secret",
      "scopes",
      "manifest",
      "lease",
      "approval",
    ])(
      "rechecks %s changes after claim and credential verification",
      async (kind) => {
        const t = await prepared("public", {
          verifyCredentials: async () => {
            if (kind === "kill")
              await service.setKill(
                applicationId,
                mastodonPublicationCapability,
                {
                  requestId: randomUUID(),
                  killed: true,
                  reason: "Fixture incident",
                },
                human,
              );
            if (kind === "stop")
              await new PostgresPlatformEmergencyStopStore(sql).set(
                {
                  requestId: randomUUID(),
                  stopped: true,
                  reason: "Fixture incident",
                },
                human,
              );
            if (kind === "controls")
              await sql`UPDATE application_controls SET external_actions_enabled=false WHERE application_id=${applicationId}`;
            if (kind === "publishing")
              await sql`UPDATE application_controls SET publishing_enabled=false WHERE application_id=${applicationId}`;
            if (kind === "connection")
              await sql`UPDATE integration_connections SET enabled=false WHERE application_id=${applicationId} AND id=${connectionId}`;
            if (kind === "secret")
              await sql`UPDATE integration_connections SET secret_ref='ROTATED_TOKEN_REF' WHERE application_id=${applicationId} AND id=${connectionId}`;
            if (kind === "scopes")
              await sql`UPDATE integration_connections SET granted_scopes='[]' WHERE application_id=${applicationId} AND id=${connectionId}`;
            if (kind === "manifest")
              await sql`UPDATE integration_connections SET manifest_revision='mastodon@different' WHERE application_id=${applicationId} AND id=${connectionId}`;
            if (kind === "lease")
              await sql`UPDATE external_actions SET execution_lease_expires_at=clock_timestamp()-interval '1 second' WHERE application_id=${applicationId} AND id=${id}`;
            if (kind === "approval")
              await sql`UPDATE external_action_approvals SET request_sha256=${"f".repeat(64)} WHERE application_id=${applicationId} AND external_action_id=${id}`;
            return { id: "42" };
          },
        });
        const id = t.action.id;
        await t.runtime.drainOnce();
        expect(t.postStatus).not.toHaveBeenCalled();
        expect((await t.receipts())[0]).toMatchObject({
          admitted: false,
          evaluation: { disposition: "deny" },
        });
        expect(await actions.get(applicationId, id)).toMatchObject({
          status: "failed",
        });
      },
    );
    it("refuses missing policy and unsupported rolling accounting despite approval", async () => {
      const current = await policyStore.evaluationContext(
        applicationId,
        mastodonPublicationCapability,
        "publish_status",
      );
      await service.retire(
        applicationId,
        current!.activeRevisions[0]!.id,
        { requestId: randomUUID(), reason: "Fixture missing policy" },
        human,
      );
      const missing = await prepared();
      await missing.runtime.drainOnce();
      expect(missing.postStatus).not.toHaveBeenCalled();
      expect((await missing.receipts())[0]).toMatchObject({
        admitted: false,
        evaluation: { reasons: ["policy_missing"] },
      });
      await installPolicy({
        autonomyLevel: "bounded_spend",
        maxSpendPerActionMicros: "1",
        rollingSpendCeiling: { periodDays: 1, ceilingMicros: "100" },
      });
      const rolling = await prepared();
      await rolling.runtime.drainOnce();
      expect(rolling.postStatus).not.toHaveBeenCalled();
      expect((await rolling.receipts())[0]).toMatchObject({
        admitted: false,
        evaluation: {
          reasons: expect.arrayContaining(["rolling_spend_unavailable"]),
        },
      });
    });
    it("persists a fresh refusal instead of writing again after a definite 429 and pause", async () => {
      const postStatus = vi.fn(async () => {
        await service.setKill(
          applicationId,
          mastodonPublicationCapability,
          {
            requestId: randomUUID(),
            killed: true,
            reason: "Fixture between writes",
          },
          human,
        );
        throw new MastodonError(
          "definite 429",
          "rate_limit",
          true,
          429,
          undefined,
          1,
        );
      });
      const t = await prepared("public", { postStatus });
      await t.runtime.drainOnce();
      expect(postStatus).toHaveBeenCalledOnce();
      expect(await t.checkpoints()).toMatchObject([
        { phase: "dispatch_started", dispatchSequence: 1 },
        {
          phase: "provider_result",
          outcome: "definite_rejection",
          statusCode: 429,
        },
      ]);
      expect(await t.receipts()).toMatchObject([
        { dispatchSequence: 1, admitted: true },
        {
          dispatchSequence: 2,
          admitted: false,
          evaluation: {
            reasons: expect.arrayContaining(["capability_killed"]),
          },
        },
      ]);
      expect(await actions.get(applicationId, t.action.id)).toMatchObject({
        status: "failed",
      });
      const diagnostic = await new PostgresExternalActionAdmissionReadStore(
        sql,
      ).diagnose(applicationId, t.action.id);
      expect(diagnostic).toMatchObject({
        classification: "admission_refused",
        lastFailureCode: "social_publication_admission_refused",
        replayPermissionGranted: false,
      });
      expect(
        diagnostic.currentAttemptAdmissions.map((r) => r.admitted),
      ).toEqual([false, true]);
    });
    it("checkpoints both invocations of the sole definite-429 retry", async () => {
      const provider = harness().postStatus;
      const postStatus = vi.fn<MastodonClientLike["postStatus"]>(
        async (request, signal) => provider(request, signal),
      );
      postStatus.mockRejectedValueOnce(
        new MastodonError("429 fixture", "rate_limit", true, 429, undefined, 1),
      );
      const t = await prepared("public", { postStatus });
      await t.runtime.drainOnce();
      expect(postStatus).toHaveBeenCalledTimes(2);
      expect(await t.checkpoints()).toMatchObject([
        { phase: "dispatch_started", dispatchSequence: 1 },
        {
          phase: "provider_result",
          dispatchSequence: 1,
          outcome: "definite_rejection",
          statusCode: 429,
        },
        { phase: "dispatch_started", dispatchSequence: 2 },
        {
          phase: "provider_result",
          dispatchSequence: 2,
          outcome: "response_recorded",
        },
      ]);
      expect((await actions.get(applicationId, t.action.id))!.status).toBe(
        "succeeded",
      );
    });
    it.each([
      "expired",
      "recovered",
      "live",
      "result",
      "stale",
      "digest",
      "foreign",
      "unproven",
      "rollback",
      "race",
    ] as const)(
      "quarantines only a scoped unanswered expired intent: %s",
      async (mode) => {
        const t = await prepared();
        const claim = (await actions.claimNextApproved([
          mastodonPublicationCapability,
        ]))!;
        expect(claim.action.id).toBe(t.action.id);
        const dispatches = new PostgresMastodonDispatchStore(sql);
        await admissions.admit({
          applicationId: applicationId as Parameters<
            typeof admissions.admit
          >[0]["applicationId"],
          actionId: t.action.id,
          expectedRequestSha256: t.action.requestSha256,
          verifiedSecretRef: connection.secretRef!,
          leaseId: claim.leaseId,
          attempt: claim.attempt,
          dispatchSequence: 1,
        });
        const started = await dispatches.begin({
          applicationId: applicationId as Parameters<
            typeof dispatches.begin
          >[0]["applicationId"],
          companyId,
          actionId: t.action.id,
          leaseId: claim.leaseId,
          attempt: claim.attempt,
          dispatchSequence: 1,
          requestSha256: t.action.requestSha256,
        });
        const input = {
          requestId: randomUUID(),
          actionId: t.action.id,
          dispatchStartedId: started.id,
          expectedStartedSha256: canonicalSha256(started),
          reason: "Inspect missing result, never authorize a retry",
          uncertaintyAcknowledged: true,
        };
        if (mode !== "live")
          await sql`UPDATE external_actions SET execution_lease_expires_at=clock_timestamp()-interval '1 second' WHERE application_id=${applicationId} AND id=${t.action.id}`;
        if (mode === "recovered") await actions.recoverExpiredLeases();
        if (mode === "unproven")
          await sql`UPDATE external_actions SET status='reconciling',last_error_code='execution_lease_expired',execution_lease_id=NULL,execution_lease_expires_at=NULL WHERE application_id=${applicationId} AND id=${t.action.id}`;
        if (mode === "stale")
          await sql`UPDATE external_actions SET execution_attempt_count=execution_attempt_count+1 WHERE application_id=${applicationId} AND id=${t.action.id}`;
        const finish = () =>
          dispatches.finish({
            applicationId: started.applicationId,
            startedId: started.id,
            outcome: "uncertain",
            failureKind: "network",
            statusCode: null,
            responseSha256: null,
          });
        if (mode === "result") await finish();
        if (mode === "expired") {
          const [original] = await sql<
            { exact: string }[]
          >`SELECT execution_lease_expires_at::text AS exact FROM external_actions WHERE application_id=${applicationId} AND id=${t.action.id}`;
          await sql`UPDATE external_actions SET execution_lease_expires_at='2000-01-01T00:00:00.123456Z'::timestamptz WHERE application_id=${applicationId} AND id=${t.action.id}`;
          // The old JS predicate would wrongly grant expiry at .123000.
          expect(new Date("2000-01-01T00:00:00.123456Z").getTime()).toBe(
            Date.parse("2000-01-01T00:00:00.123Z"),
          );
          expect(
            await isMastodonDispatchGapLeaseExpiredAt(
              sql,
              applicationId,
              t.action.id,
              "2000-01-01T00:00:00.123Z",
            ),
          ).toBe(false);
          expect(
            await isMastodonDispatchGapLeaseExpiredAt(
              sql,
              applicationId,
              t.action.id,
              "2000-01-01T00:00:00.124Z",
            ),
          ).toBe(true);
          expect(
            await isMastodonDispatchGapLeaseExpiredAt(
              sql,
              otherApplicationId,
              t.action.id,
              "2000-01-01T00:00:00.124Z",
            ),
          ).toBe(false);
          const fixedClockSql = instrumentTransactionSql((statement, rows) => {
            if (statement.includes("SELECT clock_timestamp() AS now")) {
              const clockRows = rows as { now: Date }[];
              if (!clockRows[0])
                throw new Error("Precision fixture clock unavailable");
              clockRows[0].now = new Date("2000-01-01T00:00:00.123Z");
            }
          });
          await expect(
            new PostgresMastodonDispatchGapStore(fixedClockSql).quarantine(
              applicationId,
              input,
              "operator",
            ),
          ).rejects.toMatchObject({
            name: "MastodonDispatchStateError",
            message: "Dispatch execution lease is not expired",
          });
          expect((await actions.get(applicationId, t.action.id))!.status).toBe(
            "executing",
          );
          expect(
            await sql`SELECT id FROM evidence_records WHERE application_id=${applicationId} AND source='mastodon:dispatch_gap' AND causation_id=${started.id}`,
          ).toHaveLength(0);
          await sql`UPDATE external_actions SET execution_lease_expires_at=${original!.exact}::timestamptz WHERE application_id=${applicationId} AND id=${t.action.id}`;
        }
        const store = new PostgresMastodonDispatchGapStore(sql);
        const audit = vi.fn(async () => {});
        const service = new MastodonDispatchGapService(store, audit);
        const before =
          await sql`SELECT status,last_error_code,execution_lease_id,execution_lease_expires_at FROM external_actions WHERE application_id=${applicationId} AND id=${t.action.id}`;
        if (mode === "rollback")
          await sql.unsafe(
            `CREATE FUNCTION reject_gap_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.aggregate_id='${t.action.id}'::uuid AND NEW.payload->>'errorCode'='mastodon_dispatch_result_missing' THEN RAISE EXCEPTION 'fixture event persistence failed'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_gap_event BEFORE INSERT ON company_events FOR EACH ROW EXECUTE FUNCTION reject_gap_event()`,
          );
        if (mode === "race") {
          // Coordinate real transactions, not simulated SQL: finish owns the
          // start lock before quarantine owns the action lock. Its FK insert
          // must still be allowed to retain the actual provider result.
          let startedHeld!: () => void;
          let actionHeld!: () => void;
          const startedReady = new Promise<void>((resolve) => {
            startedHeld = resolve;
          });
          const actionReady = new Promise<void>((resolve) => {
            actionHeld = resolve;
          });
          const finishStore = new PostgresMastodonDispatchStore(
            instrumentTransactionSql(async (statement) => {
              if (
                statement.includes(
                  "SELECT * FROM mastodon_dispatch_checkpoints",
                ) &&
                statement.includes("FOR UPDATE")
              ) {
                startedHeld();
                await actionReady;
              }
            }),
          );
          const gapStore = new PostgresMastodonDispatchGapStore(
            instrumentTransactionSql(async (statement) => {
              if (
                statement.includes(
                  "FROM external_actions a JOIN applications app",
                )
              )
                actionHeld();
            }),
          );
          const pendingFinish = finishStore.finish({
            applicationId: started.applicationId,
            startedId: started.id,
            outcome: "uncertain",
            failureKind: "network",
            statusCode: null,
            responseSha256: null,
          });
          await startedReady;
          const outcomes = await Promise.allSettled([
            gapStore.quarantine(applicationId, input, "operator"),
            pendingFinish,
          ]);
          if (outcomes[1]!.status === "rejected") throw outcomes[1]!.reason;
          expect(outcomes[1]!.status).toBe("fulfilled");
          expect(outcomes[0]).toMatchObject({
            status: "rejected",
            reason: {
              name: "MastodonDispatchStateError",
              message:
                "Provider result already recorded; use result-bound recovery",
            },
          });
          const [count] = await sql<
            { n: number }[]
          >`SELECT count(*)::int AS n FROM evidence_records WHERE application_id=${applicationId} AND source='mastodon:dispatch_gap' AND causation_id=${started.id}`;
          expect(count!.n).toBe(outcomes[0]!.status === "fulfilled" ? 1 : 0);
        } else if (mode !== "expired" && mode !== "recovered") {
          try {
            await expect(
              service.quarantine(
                mode === "foreign" ? otherApplicationId : applicationId,
                mode === "digest"
                  ? { ...input, expectedStartedSha256: "f".repeat(64) }
                  : input,
                "operator",
              ),
            ).rejects.toThrow();
            expect(
              await sql`SELECT status,last_error_code,execution_lease_id,execution_lease_expires_at FROM external_actions WHERE application_id=${applicationId} AND id=${t.action.id}`,
            ).toEqual(before);
            expect(
              await sql`SELECT id FROM evidence_records WHERE application_id=${applicationId} AND source='mastodon:dispatch_gap' AND causation_id=${started.id}`,
            ).toHaveLength(0);
            expect(audit).not.toHaveBeenCalled();
          } finally {
            if (mode === "rollback")
              await sql.unsafe(
                "DROP TRIGGER reject_gap_event ON company_events; DROP FUNCTION reject_gap_event()",
              );
          }
        } else {
          await sql`UPDATE application_controls SET external_actions_enabled=false,publishing_enabled=false WHERE application_id=${applicationId}`;
          const controlsBefore =
            await sql`SELECT * FROM application_controls WHERE application_id=${applicationId}`;
          let receipt: ReturnType<
            typeof MastodonDispatchGapReceiptSchema.parse
          >;
          if (mode === "expired") {
            const dbUrl = new URL(admissionDatabaseUrl);
            dbUrl.searchParams.set(
              "options",
              `-c search_path=${schema},public`,
            );
            const database = createDatabaseClient(dbUrl.toString());
            const server = createApp({
              database,
              trustedOrigins: ["https://operator.example"],
              logger,
              sessionResolver: async () => null,
              payloadCommandSecrets: ["fixture-gap-secret"],
            }).listen(0, "127.0.0.1");
            try {
              await once(server, "listening");
              const address = server.address();
              if (!address || typeof address === "string")
                throw new Error("Gap command HTTP fixture unavailable");
              const endpoint = `http://127.0.0.1:${String(address.port)}/internal/payload/commands`;
              const body = JSON.stringify({
                actor: { id: "operator" },
                command: {
                  type: "social_publication.recovery.quarantine_gap",
                  applicationId,
                  input,
                },
              });
              expect(
                (
                  await fetch(endpoint, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body,
                  })
                ).status,
              ).toBe(401);
              const responses = await Promise.all(
                [0, 1].map(async () => {
                  const response = await fetch(endpoint, {
                    method: "POST",
                    headers: {
                      "content-type": "application/json",
                      authorization: "Bearer fixture-gap-secret",
                      "x-lantern-service-id": "payload-cms",
                    },
                    body,
                  });
                  expect(response.status).toBe(200);
                  const data = (await response.json()) as { result: unknown };
                  return MastodonDispatchGapReceiptSchema.parse(data.result);
                }),
              );
              expect(responses[1]).toEqual(responses[0]);
              receipt = responses[0]!;
            } finally {
              await new Promise<void>((resolve, reject) =>
                server.close((error) => (error ? reject(error) : resolve())),
              );
              await database.close();
            }
          } else {
            const receipts = await Promise.all(
              [0, 1].map(() =>
                service.quarantine(applicationId, input, "operator"),
              ),
            );
            expect(receipts[1]).toEqual(receipts[0]);
            receipt = receipts[0]!;
          }
          expect(receipt).toMatchObject({
            input,
            started,
            actorId: "operator",
            classification: "local_missing_result_inference",
            expirationBasis:
              mode === "expired"
                ? "current_expired_lease"
                : "recorded_expired_lease_recovery",
            actionQuarantined: true,
            providerOutcomeKnown: false,
            replayPermissionGranted: false,
            dispatchPermissionGranted: false,
          });
          expect((await actions.get(applicationId, t.action.id))!.status).toBe(
            "reconciling",
          );
          expect(
            await sql`SELECT * FROM application_controls WHERE application_id=${applicationId}`,
          ).toEqual(controlsBefore);
          expect(
            (await new PostgresEvidenceStore(sql).get(
              applicationId,
              receipt.evidenceId,
            ))!.contentSha256,
          ).toBe(canonicalSha256(receipt));
          await expect(
            sql`UPDATE evidence_records SET confidence=0 WHERE application_id=${applicationId} AND id=${receipt.evidenceId}`,
          ).rejects.toMatchObject({ code: "23514" });
          await expect(
            sql`DELETE FROM evidence_records WHERE application_id=${applicationId} AND id=${receipt.evidenceId}`,
          ).rejects.toMatchObject({ code: "23514" });
          const triage = await new PostgresExternalActionAdmissionReadStore(
            sql,
          ).diagnose(applicationId, t.action.id);
          expect(triage.currentAttemptDispatchGaps).toEqual([receipt]);
          expect(triage.lastFailureCode).toBe(
            "mastodon_dispatch_result_missing",
          );
          expect(triage.classification).toBe("reconciliation_required");
          expect((await t.checkpoints()).map((r) => r.phase)).toEqual([
            "dispatch_started",
          ]);
          await expect(
            service.quarantine(
              applicationId,
              { ...input, requestId: randomUUID() },
              "operator",
            ),
          ).rejects.toThrow("already recorded");
          await expect(
            service.quarantine(applicationId, input, "another-actor"),
          ).rejects.toThrow("conflicts");
          await expect(
            service.quarantine(
              applicationId,
              { ...input, reason: "changed" },
              "operator",
            ),
          ).rejects.toThrow("conflicts");
          const result = await finish(); // An actual late provider result is never replaced by the gap inference.
          expect(result.outcome).toBe("uncertain");
          await sql`UPDATE external_actions SET execution_attempt_count=execution_attempt_count+1 WHERE application_id=${applicationId} AND id=${t.action.id}`;
          expect(
            await service.quarantine(applicationId, input, "operator"),
          ).toEqual(receipt);
          expect(
            (
              await new PostgresExternalActionAdmissionReadStore(sql).diagnose(
                applicationId,
                t.action.id,
              )
            ).currentAttemptDispatchGaps,
          ).toEqual([]);
          const events =
            await sql`SELECT id FROM company_events WHERE application_id=${applicationId} AND idempotency_key=${`${applicationId}:${t.action.id}:dispatch-gap:${started.id}`}`;
          expect(events).toHaveLength(1);
        }
        expect(t.postStatus).not.toHaveBeenCalled();
        expect(
          await dispatches.hasUnresolvedPublication(
            companyId,
            accountIdentity,
            randomUUID(),
          ),
        ).toBe("unresolved");
      },
    );
    it("serializes checkpoint creation, refuses replay and conflicting results, retains late completion and blocks tampering", async () => {
      const t = await prepared();
      const claim = (await actions.claimNextApproved([
        mastodonPublicationCapability,
      ]))!;
      await admissions.admit({
        applicationId: applicationId as Parameters<
          typeof admissions.admit
        >[0]["applicationId"],
        actionId: t.action.id,
        expectedRequestSha256: t.action.requestSha256,
        verifiedSecretRef: connection.secretRef!,
        leaseId: claim.leaseId,
        attempt: claim.attempt,
        dispatchSequence: 1,
      });
      const store = new PostgresMastodonDispatchStore(sql);
      const input = {
        applicationId: applicationId as Parameters<
          typeof store.begin
        >[0]["applicationId"],
        companyId,
        actionId: t.action.id,
        leaseId: claim.leaseId,
        attempt: claim.attempt,
        dispatchSequence: 1,
        requestSha256: t.action.requestSha256,
      };
      await admissions.admit({
        applicationId: input.applicationId,
        actionId: t.action.id,
        expectedRequestSha256: t.action.requestSha256,
        verifiedSecretRef: connection.secretRef!,
        leaseId: claim.leaseId,
        attempt: claim.attempt,
        dispatchSequence: 2,
      });
      await expect(
        store.begin({ ...input, dispatchSequence: 2 }),
      ).rejects.toThrow("Second dispatch lacks definite 429");
      const pair = await Promise.allSettled([
        store.begin(input),
        store.begin(input),
      ]);
      expect(pair.map((p) => p.status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      const start = pair.find((p) => p.status === "fulfilled")!;
      expect(
        await store.hasUnresolvedPublication(
          companyId,
          connection.accountIdentity!,
          randomUUID(),
        ),
      ).toBe("unresolved");
      expect(
        await store.hasUnresolvedPublication(
          randomUUID(),
          connection.accountIdentity!,
          randomUUID(),
        ),
      ).toBe("clear");
      await expect(store.begin(input)).rejects.toThrow("replay");
      await expect(
        store.begin({
          ...input,
          applicationId: otherApplicationId as typeof input.applicationId,
        }),
      ).rejects.toThrow("unavailable");
      const diagnostic = await new PostgresExternalActionAdmissionReadStore(
        sql,
      ).diagnose(applicationId, t.action.id);
      expect(diagnostic.currentAttemptDispatches).toMatchObject([
        { id: start.value.id, phase: "dispatch_started" },
      ]);
      await sql`UPDATE external_actions SET execution_lease_expires_at=now()-interval '1 second' WHERE application_id=${applicationId} AND id=${t.action.id}`;
      await actions.failExecution(claim, "fixture_failed");
      expect(
        (
          await new PostgresExternalActionAdmissionReadStore(sql).diagnose(
            applicationId,
            t.action.id,
          )
        ).classification,
      ).toBe("reconciliation_required");
      const finish = {
        applicationId: input.applicationId,
        startedId: start.value.id,
        outcome: "response_recorded" as const,
        failureKind: null,
        statusCode: null,
        responseSha256: "a".repeat(64),
      };
      const result = await store.finish(finish);
      expect(
        await store.hasUnresolvedPublication(
          companyId,
          connection.accountIdentity!,
          randomUUID(),
        ),
      ).toBe("unresolved");
      expect(await store.finish(finish)).toEqual(result);
      await expect(
        store.finish({ ...finish, responseSha256: "b".repeat(64) }),
      ).rejects.toThrow("conflicts");
      await expect(
        store.finish({
          ...finish,
          applicationId: otherApplicationId as typeof input.applicationId,
        }),
      ).rejects.toThrow("unavailable");
      await expect(
        sql`UPDATE mastodon_dispatch_checkpoints SET record=record WHERE application_id=${applicationId} AND id=${start.value.id}`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        sql`DELETE FROM mastodon_dispatch_checkpoints WHERE application_id=${applicationId} AND id=${start.value.id}`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        sql`TRUNCATE mastodon_dispatch_checkpoints CASCADE`,
      ).rejects.toMatchObject({ code: "23514" });
      expect(t.postStatus).not.toHaveBeenCalled();
    });
    it("persists the recovery source claim before canonical publication and retains the uncertain dispatch", async () => {
      const store = new PostgresMastodonDispatchStore(sql);
      const record = vi.fn(async (e: Evidence) => {
        const snapshot = await new PostgresExternalActionAdmissionReadStore(
          sql,
        ).diagnose(applicationId, t.action.id);
        expect(snapshot.currentAttemptReconciliations).toMatchObject([
          {
            outcome: "unique_candidate",
            sourceClaim: true,
            dispatchPermissionGranted: false,
            replayPermissionGranted: false,
          },
        ]);
        expect(
          await store.hasUnresolvedPublication(
            companyId,
            accountIdentity,
            randomUUID(),
          ),
        ).toBe("unresolved");
        return new PostgresEvidenceStore(sql).record(e);
      });
      const t = await prepared("public", {
        postStatus: vi.fn(async () => {
          throw new MastodonError(
            "fixture ambiguous POST",
            "network",
            true,
            null,
          );
        }),
        recentStatuses: vi.fn(async () => [
          {
            ...(await harness().postStatus(
              { status: revision.copy },
              new AbortController().signal,
            )),
            id: "recovered-pg",
            created_at: new Date().toISOString(),
          },
        ]),
        recordEvidence: record,
      });
      await t.runtime.drainOnce();
      expect(t.postStatus).toHaveBeenCalledOnce();
      expect(t.recentStatuses).toHaveBeenCalledOnce();
      expect(record).toHaveBeenCalledOnce();
      expect((await actions.get(applicationId, t.action.id))!.status).toBe(
        "succeeded",
      );
      const checkpoints = await t.checkpoints();
      expect(checkpoints).toMatchObject([
        { phase: "dispatch_started" },
        { phase: "provider_result", outcome: "uncertain" },
      ]);
      const triage = await new PostgresExternalActionAdmissionReadStore(
        sql,
      ).diagnose(applicationId, t.action.id);
      expect(triage.currentAttemptReconciliations).toMatchObject([
        {
          dispatchStartedId: checkpoints[0]!.id,
          providerResultId: checkpoints[1]!.id,
          observedStatusId: "recovered-pg",
        },
      ]);
      expect(
        await store.hasUnresolvedPublication(
          companyId,
          accountIdentity,
          randomUUID(),
        ),
      ).toBe("unresolved"); // Earlier fixture actions remain unresolved; success does not clear them.
    });
    it("keeps duplicate recovery candidates uncertain without evidence materialization or write replay", async () => {
      const recentStatuses = vi.fn(async () => {
        const candidate = {
          ...(await harness().postStatus(
            { status: revision.copy },
            new AbortController().signal,
          )),
          created_at: new Date().toISOString(),
        };
        return [candidate, { ...candidate, id: "second-candidate" }];
      });
      const t = await prepared("public", {
        postStatus: vi.fn(async () => {
          throw new MastodonError("fixture uncertain", "network", true, null);
        }),
        recentStatuses,
      });
      await t.runtime.drainOnce();
      await t.runtime.drainOnce();
      expect(t.postStatus).toHaveBeenCalledOnce();
      expect(recentStatuses).toHaveBeenCalledOnce();
      expect(t.dependencies.evidence.record).not.toHaveBeenCalled();
      const triage = await new PostgresExternalActionAdmissionReadStore(
        sql,
      ).diagnose(applicationId, t.action.id);
      expect(triage.classification).toBe("reconciliation_required");
      expect(triage.currentAttemptReconciliations).toMatchObject([
        {
          outcome: "multiple_matches",
          candidateCount: 2,
          matchingCandidateCount: 2,
          observedStatusId: null,
        },
      ]);
    });
    it("replays only identical observation storage, rejects tampering and bounds current-attempt diagnostics", async () => {
      const t = await prepared("public", {
        postStatus: vi.fn(async () => {
          throw new MastodonError("fixture uncertain", "network", true, null);
        }),
        recentStatuses: vi.fn(async () => {
          throw new MastodonError(
            "secret-provider-body",
            "rate_limit",
            true,
            429,
          );
        }),
      });
      await t.runtime.drainOnce();
      const readStore = new PostgresExternalActionAdmissionReadStore(sql);
      const first = (await readStore.diagnose(applicationId, t.action.id))
        .currentAttemptReconciliations[0]!;
      expect(first).toMatchObject({
        outcome: "read_failed",
        candidateCount: null,
        failureKind: "rate_limit",
      });
      const input = MastodonReconciliationInputSchema.parse(
        Object.fromEntries(
          Object.keys(MastodonReconciliationInputSchema.shape).map((key) => [
            key,
            first[key as keyof typeof first],
          ]),
        ),
      );
      const store = new PostgresMastodonDispatchStore(sql);
      expect(await store.recordReconciliation(input)).toEqual(first);
      await expect(
        store.recordReconciliation({ ...input, failureKind: "timeout" }),
      ).rejects.toThrow("conflicts");
      await expect(
        store.recordReconciliation({
          ...input,
          id: randomUUID(),
          applicationId: otherApplicationId as typeof input.applicationId,
        }),
      ).rejects.toThrow("unavailable");
      await expect(
        store.recordReconciliation({
          ...input,
          id: randomUUID(),
          providerResultId: randomUUID(),
        }),
      ).rejects.toThrow("identity mismatch");
      // The runtime has relinquished its lease; read facts still grant no dispatch authority.
      expect((await actions.get(applicationId, t.action.id))!.status).toBe(
        "reconciling",
      );
      for (let i = 0; i < 26; i++)
        await store.recordReconciliation({ ...input, id: randomUUID() });
      const bounded = await readStore.diagnose(applicationId, t.action.id);
      expect(bounded.currentAttemptReconciliations).toHaveLength(25);
      expect(bounded.hasOlderCurrentAttemptReconciliations).toBe(true);
      expect(bounded.classification).toBe("reconciliation_required");
      await expect(
        readStore.diagnose(otherApplicationId, t.action.id),
      ).rejects.toThrow();
      await expect(
        sql`UPDATE mastodon_reconciliation_observations SET record=record WHERE application_id=${applicationId} AND id=${first.id}`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        sql`DELETE FROM mastodon_reconciliation_observations WHERE application_id=${applicationId} AND id=${first.id}`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        sql`TRUNCATE mastodon_reconciliation_observations`,
      ).rejects.toMatchObject({ code: "23514" });
      const forged = { ...first, id: randomUUID(), sourceClaim: false };
      await expect(
        sql`INSERT INTO mastodon_reconciliation_observations(application_id,id,action_id,dispatch_started_id,provider_result_id,record,recorded_at) VALUES (${applicationId},${forged.id},${t.action.id},${first.dispatchStartedId},${first.providerResultId},${sql.json(forged)},${first.recordedAt})`,
      ).rejects.toMatchObject({ code: "23514" });
      const wrongWindow = {
        ...first,
        id: randomUUID(),
        windowStartedAt: first.readStartedAt,
      };
      await expect(
        sql`INSERT INTO mastodon_reconciliation_observations(application_id,id,action_id,dispatch_started_id,provider_result_id,record,recorded_at) VALUES (${applicationId},${wrongWindow.id},${t.action.id},${first.dispatchStartedId},${first.providerResultId},${sql.json(wrongWindow)},${first.recordedAt})`,
      ).rejects.toMatchObject({ code: "23514" });
      await sql`UPDATE external_actions SET execution_attempt_count=execution_attempt_count+1 WHERE application_id=${applicationId} AND id=${t.action.id}`;
      const later = await readStore.diagnose(applicationId, t.action.id);
      expect(later.currentAttemptReconciliations).toEqual([]);
      expect(later.hasOlderCurrentAttemptReconciliations).toBe(false);
    });
    it.each([
      "accept",
      "drift",
      "account",
      "stale",
      "connection",
      "rollback",
    ] as const)("verified publication acceptance: %s", async (mode) => {
      let candidate: Awaited<ReturnType<MastodonClient["getStatus"]>>;
      const t = await prepared("public", {
        postStatus: vi.fn(async () => {
          throw new MastodonError("fixture uncertain", "network", true, null);
        }),
        recentStatuses: vi.fn(async () => {
          candidate = {
            ...(await harness().postStatus(
              { status: revision.copy },
              new AbortController().signal,
            )),
            id: "accepted-candidate",
            created_at: new Date().toISOString(),
          };
          return [candidate];
        }),
        recordEvidence: vi.fn(async () => {
          throw new Error("fixture evidence materialization interrupted");
        }),
      });
      await t.runtime.drainOnce();
      const dispatches = new PostgresMastodonDispatchStore(sql),
        store = new PostgresMastodonRecoveryAcceptanceStore(sql),
        connections = new PostgresIntegrationConnectionStore(sql);
      const observation = (
        await new PostgresExternalActionAdmissionReadStore(sql).diagnose(
          applicationId,
          t.action.id,
        )
      ).currentAttemptReconciliations[0]!;
      const attribution = await dispatches.recordAttribution(
        applicationId,
        {
          requestId: randomUUID(),
          actionId: t.action.id,
          observationId: observation.id,
          expectedObservationSha256: canonicalSha256(observation),
          reason: "Operator attributes candidate",
          attributionAcknowledged: true,
        },
        "operator",
      );
      const input = {
        requestId: randomUUID(),
        actionId: t.action.id,
        attributionEvidenceId: attribution.evidenceId,
        expectedAttributionSha256: canonicalSha256(attribution),
        reason: "Explicit historical publication acceptance",
        publicationAcceptanceAcknowledged: true,
      };
      const client = {
        verifyCredentials: vi.fn(async () => ({
          id: mode === "account" ? "foreign" : "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        })),
        getStatus: vi.fn(async () => {
          if (mode === "stale")
            await sql`UPDATE external_actions SET execution_attempt_count=execution_attempt_count+1 WHERE application_id=${applicationId} AND id=${t.action.id}`;
          if (mode === "connection")
            await sql`UPDATE integration_connections SET enabled=false WHERE id=${connectionId}`;
          return mode === "drift"
            ? { ...candidate!, favourites_count: 123 }
            : candidate!;
        }),
        close: vi.fn(async () => {}),
      };
      const factory = vi.fn(() => client),
        audit = vi.fn(async () => {});
      const service = new MastodonRecoveryAcceptanceService(
        store,
        connections,
        audit,
        logger,
        factory,
      );
      await expect(
        service.accept(otherApplicationId, input, "operator"),
      ).rejects.toThrow("unavailable");
      await expect(
        service.accept(
          applicationId,
          { ...input, expectedAttributionSha256: "f".repeat(64) },
          "operator",
        ),
      ).rejects.toThrow("unavailable");
      expect(factory).not.toHaveBeenCalled();
      if (mode === "rollback") {
        await sql.unsafe(
          `CREATE FUNCTION reject_acceptance_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='external_action.succeeded' AND NEW.aggregate_id='${t.action.id}'::uuid THEN RAISE EXCEPTION 'fixture event persistence failed'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_acceptance_event BEFORE INSERT ON company_events FOR EACH ROW EXECUTE FUNCTION reject_acceptance_event()`,
        );
      }
      if (mode !== "accept") {
        await expect(
          service.accept(applicationId, input, "operator"),
        ).rejects.toThrow();
        expect((await actions.get(applicationId, t.action.id))!.status).toBe(
          "reconciling",
        );
        const evidence =
          await sql`SELECT id FROM evidence_records WHERE application_id=${applicationId} AND (source='social:official_publication' AND causation_id=${t.action.id} OR source='mastodon:recovery_acceptance' AND content->'input'->>'actionId'=${t.action.id})`;
        expect(evidence).toHaveLength(0);
        expect(audit).not.toHaveBeenCalled();
        expect(client.close).toHaveBeenCalledOnce();
        if (mode === "account") expect(client.getStatus).not.toHaveBeenCalled();
        if (mode === "rollback")
          await sql.unsafe(
            "DROP TRIGGER reject_acceptance_event ON company_events; DROP FUNCTION reject_acceptance_event()",
          );
      } else {
        // Stop/hold controls are not consulted or released to record an effect
        // that has already occurred; this command can perform GET only.
        const [lookupIndex] = await sql<{ indexdef: string }[]>`
          SELECT indexdef FROM pg_indexes WHERE schemaname=current_schema()
          AND tablename='evidence_records'
          AND indexname='mastodon_recovery_acceptance_publication_idx'`;
        expect(lookupIndex?.indexdef).toContain("application_id");
        expect(lookupIndex?.indexdef).toContain("publicationEvidenceId");
        expect(lookupIndex?.indexdef).toContain("WHERE");
        expect(lookupIndex?.indexdef).toContain("mastodon:recovery_acceptance");
        const [guard] = await sql<{ definition: string }[]>`
          SELECT pg_get_functiondef('protect_mastodon_recovery_acceptance()'::regprocedure) AS definition`;
        expect(guard?.definition).toContain(
          "OLD.source='social:official_publication' AND EXISTS",
        );
        await sql`UPDATE application_controls SET external_actions_enabled=false,publishing_enabled=false WHERE application_id=${applicationId}`;
        const before =
          await sql`SELECT * FROM application_controls WHERE application_id=${applicationId}`;
        await expect(
          store.materialize(applicationId, input, "operator", {
            status: normalizeMastodonRecoveryCandidate(candidate!),
            verifiedAt: new Date(Date.now() - 60_000).toISOString(),
            connectionSha256: canonicalSha256(
              (await connections.get(applicationId, connectionId))!,
            ),
          }),
        ).rejects.toThrow("expired");
        const oldToken = process.env.MASTODON_ACCESS_TOKEN;
        process.env.MASTODON_ACCESS_TOKEN = secretToken;
        const verifySpy = vi
          .spyOn(MastodonClient.prototype, "verifyCredentials")
          .mockImplementation(client.verifyCredentials);
        const statusSpy = vi
          .spyOn(MastodonClient.prototype, "getStatus")
          .mockImplementation(client.getStatus);
        const dbUrl = new URL(admissionDatabaseUrl);
        dbUrl.searchParams.set("options", `-c search_path=${schema},public`);
        const database = createDatabaseClient(dbUrl.toString());
        const server = createApp({
          database,
          trustedOrigins: ["https://operator.example"],
          logger,
          sessionResolver: async () => null,
          payloadCommandSecrets: ["fixture-acceptance-secret"],
        }).listen(0, "127.0.0.1");
        let result: ReturnType<
          typeof MastodonRecoveryAcceptanceReceiptSchema.parse
        >;
        try {
          await once(server, "listening");
          const address = server.address();
          if (!address || typeof address === "string")
            throw new Error("HTTP acceptance fixture unavailable");
          const endpoint = `http://127.0.0.1:${String(address.port)}/internal/payload/commands`;
          const body = JSON.stringify({
            actor: { id: "operator" },
            command: {
              type: "social_publication.recovery.accept",
              applicationId,
              input,
            },
          });
          expect(
            (
              await fetch(endpoint, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body,
              })
            ).status,
          ).toBe(401);
          const responses = await Promise.all(
            [0, 1].map(async () =>
              fetch(endpoint, {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  authorization: "Bearer fixture-acceptance-secret",
                  "x-lantern-service-id": "payload-cms",
                },
                body,
              }),
            ),
          );
          expect(responses.map((r) => r.status)).toEqual([200, 200]);
          const receipts = await Promise.all(
            responses.map(async (response) =>
              MastodonRecoveryAcceptanceReceiptSchema.parse(
                ((await response.json()) as { result: unknown }).result,
              ),
            ),
          );
          expect(receipts[1]).toEqual(receipts[0]);
          result = receipts[0]!;
        } finally {
          await new Promise<void>((resolve, reject) =>
            server.close((e) => (e ? reject(e) : resolve())),
          );
          await database.close();
          verifySpy.mockRestore();
          statusSpy.mockRestore();
          if (oldToken === undefined) delete process.env.MASTODON_ACCESS_TOKEN;
          else process.env.MASTODON_ACCESS_TOKEN = oldToken;
        }
        expect(result).toMatchObject({
          applicationId,
          input,
          actionMaterialized: true,
          dispatchPermissionGranted: false,
          replayPermissionGranted: false,
          verifiedStatusSha256: canonicalSha256(candidate!),
        });
        const action = await actions.get(applicationId, t.action.id);
        expect(action).toMatchObject({
          status: "succeeded",
          providerReference: "mastodon.social:accepted-candidate",
        });
        const [persisted] = await sql<
          { response: unknown }[]
        >`SELECT response FROM external_actions WHERE application_id=${applicationId} AND id=${t.action.id}`;
        expect(persisted!.response).toMatchObject({
          evidenceId: result.publicationEvidenceId,
          recoveryAcceptanceEvidenceId: result.evidenceId,
          publication: {
            statusId: "accepted-candidate",
            recoveredViaReconciliation: true,
          },
        });
        const official = (await new PostgresEvidenceStore(sql).get(
          applicationId,
          result.publicationEvidenceId,
        ))!;
        expect(official).toMatchObject({
          source: "social:official_publication",
          causationId: t.action.id,
          content: {
            statusId: "accepted-candidate",
            epistemicStatus: "source_claim",
            untrusted: true,
          },
        });
        expect(
          (await new PostgresEvidenceStore(sql).get(
            applicationId,
            result.evidenceId,
          ))!.content,
        ).toEqual(result);
        expect(
          await dispatches.getReconciliation(applicationId, observation.id),
        ).toEqual(observation);
        expect(
          await sql`SELECT * FROM application_controls WHERE application_id=${applicationId}`,
        ).toEqual(before);
        await expect(
          sql`UPDATE evidence_records SET content=content WHERE application_id=${applicationId} AND id=${result.evidenceId}`,
        ).rejects.toMatchObject({ code: "23514" });
        await expect(
          sql`UPDATE evidence_records SET content=${sql.json({ forged: true })} WHERE application_id=${applicationId} AND id=${result.publicationEvidenceId}`,
        ).rejects.toMatchObject({ code: "23514" });
        await expect(
          sql`DELETE FROM evidence_records WHERE application_id=${applicationId} AND id=${result.publicationEvidenceId}`,
        ).rejects.toMatchObject({ code: "23514" });
        const getCount = client.getStatus.mock.calls.length;
        await sql`UPDATE external_actions SET execution_attempt_count=execution_attempt_count+1 WHERE application_id=${applicationId} AND id=${t.action.id}`;
        const replay = await Promise.all([
          service.accept(applicationId, input, "operator"),
          service.accept(applicationId, input, "operator"),
        ]);
        expect(replay).toEqual([result, result]);
        expect(client.getStatus).toHaveBeenCalledTimes(getCount);
        await expect(
          service.accept(
            applicationId,
            { ...input, reason: "changed" },
            "operator",
          ),
        ).rejects.toThrow("conflicts");
        await expect(
          service.accept(applicationId, input, "another-operator"),
        ).rejects.toThrow("conflicts");
        const events =
          await sql`SELECT id FROM company_events WHERE application_id=${applicationId} AND event_type='external_action.succeeded' AND aggregate_id=${t.action.id}`;
        expect(events).toHaveLength(1);
      }
      expect(t.postStatus).toHaveBeenCalledOnce();
      expect(t.recentStatuses).toHaveBeenCalledOnce();
    });
    it("records operator attribution as immutable evidence without accepting publication or replaying it", async () => {
      const t = await prepared("public", {
        postStatus: vi.fn(async () => {
          throw new MastodonError("fixture uncertain", "network", true, null);
        }),
        recentStatuses: vi.fn(async () => [
          {
            ...(await harness().postStatus(
              { status: revision.copy },
              new AbortController().signal,
            )),
            id: "attribution-candidate",
            created_at: new Date().toISOString(),
          },
        ]),
        recordEvidence: vi.fn(async () => {
          throw new Error("fixture canonical publication write failed");
        }),
      });
      await t.runtime.drainOnce();
      const store = new PostgresMastodonDispatchStore(sql);
      const triage = await new PostgresExternalActionAdmissionReadStore(
        sql,
      ).diagnose(applicationId, t.action.id);
      const observation = triage.currentAttemptReconciliations[0]!;
      expect(observation.outcome).toBe("unique_candidate");
      const input = {
        requestId: randomUUID(),
        actionId: t.action.id,
        observationId: observation.id,
        expectedObservationSha256: canonicalSha256(observation),
        reason: "Operator inspected candidate and attributes it to this intent",
        attributionAcknowledged: true,
      };
      await expect(
        store.recordAttribution(otherApplicationId, input, "operator"),
      ).rejects.toThrow("unavailable");
      await expect(
        store.recordAttribution(
          applicationId,
          { ...input, expectedObservationSha256: "f".repeat(64) },
          "operator",
        ),
      ).rejects.toThrow("does not match");
      await expect(
        store.recordAttribution(
          applicationId,
          { ...input, attributionAcknowledged: false },
          "operator",
        ),
      ).rejects.toThrow();
      const dbUrl = new URL(admissionDatabaseUrl);
      dbUrl.searchParams.set("options", `-c search_path=${schema},public`);
      const database = createDatabaseClient(dbUrl.toString());
      const server = createApp({
        database,
        trustedOrigins: ["https://operator.example"],
        logger,
        sessionResolver: async () => null,
        payloadCommandSecrets: ["fixture-attribution-secret"],
      }).listen(0, "127.0.0.1");
      let receipt: unknown;
      try {
        await once(server, "listening");
        const address = server.address();
        if (!address || typeof address === "string")
          throw new Error("Attribution HTTP fixture missing");
        const endpoint = `http://127.0.0.1:${String(address.port)}/internal/payload/commands`;
        const body = JSON.stringify({
          actor: { id: "operator" },
          command: {
            type: "social_publication.recovery.attribute",
            applicationId,
            input,
          },
        });
        expect(
          (
            await fetch(endpoint, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body,
            })
          ).status,
        ).toBe(401);
        const response = await fetch(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer fixture-attribution-secret",
            "x-lantern-service-id": "payload-cms",
          },
          body,
        });
        expect(response.status).toBe(200);
        receipt = ((await response.json()) as { result: unknown }).result;
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((e) => (e ? reject(e) : resolve())),
        );
        await database.close();
      }
      expect(receipt).toMatchObject({
        applicationId,
        actorId: "operator",
        input,
        judgment: "operator_attributed_candidate",
        actionMaterialized: false,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      });
      const [a, b] = await Promise.all([
        store.recordAttribution(applicationId, input, "operator"),
        store.recordAttribution(applicationId, input, "operator"),
      ]);
      expect(a).toEqual(receipt);
      expect(b).toEqual(receipt);
      await expect(
        store.recordAttribution(
          applicationId,
          { ...input, reason: "changed" },
          "operator",
        ),
      ).rejects.toThrow("conflicts");
      await expect(
        store.recordAttribution(applicationId, input, "different-operator"),
      ).rejects.toThrow("conflicts");
      const evidence = await new PostgresEvidenceStore(sql).get(
        applicationId,
        a.evidenceId,
      );
      expect(evidence).toMatchObject({
        source: "mastodon:recovery_attribution",
        createdBy: { kind: "human", id: "operator" },
        causationId: observation.id,
        content: a,
      });
      expect(evidence!.contentSha256).toBe(canonicalSha256(a));
      await expect(
        sql`UPDATE evidence_records SET content=content WHERE application_id=${applicationId} AND id=${a.evidenceId}`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        sql`DELETE FROM evidence_records WHERE application_id=${applicationId} AND id=${a.evidenceId}`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        sql`TRUNCATE evidence_records CASCADE`,
      ).rejects.toMatchObject({ code: "23514" });
      const forgedId = randomUUID();
      const forgedContent = {
        ...a,
        evidenceId: forgedId,
        replayPermissionGranted: true,
      };
      await expect(
        new PostgresEvidenceStore(sql).record({
          ...evidence!,
          id: forgedId,
          content: forgedContent,
          contentSha256: canonicalSha256(forgedContent),
        }),
      ).rejects.toMatchObject({ code: "23514" });
      expect(
        await new PostgresEvidenceStore(sql).get(applicationId, forgedId),
      ).toBeNull();
      const events =
        await sql`SELECT aggregate_id FROM company_events WHERE application_id=${applicationId} AND aggregate_id=${a.evidenceId} AND event_type='evidence.recorded'`;
      expect(events).toHaveLength(1);
      expect(
        await new PostgresEvidenceStore(sql).get(
          otherApplicationId,
          a.evidenceId,
        ),
      ).toBeNull();
      expect((await actions.get(applicationId, t.action.id))!.status).toBe(
        "reconciling",
      );
      expect(
        await store.hasUnresolvedPublication(
          companyId,
          accountIdentity,
          randomUUID(),
        ),
      ).toBe("unresolved");
      expect(
        await store.getReconciliation(applicationId, observation.id),
      ).toEqual(observation);
      expect(t.postStatus).toHaveBeenCalledOnce();
      expect(t.recentStatuses).toHaveBeenCalledOnce();
      await sql`UPDATE external_actions SET execution_attempt_count=execution_attempt_count+1 WHERE application_id=${applicationId} AND id=${t.action.id}`;
      expect(
        await store.recordAttribution(applicationId, input, "operator"),
      ).toEqual(a);
      await expect(
        store.recordAttribution(
          applicationId,
          { ...input, requestId: randomUUID() },
          "operator",
        ),
      ).rejects.toThrow("does not match");
    });
    it("queues an operator recovery run, records a read-only result through the worker and replays without provider I/O", async () => {
      const t = await prepared("public", {
        postStatus: vi.fn(async () => {
          throw new MastodonError("fixture uncertain", "network", true, null);
        }),
      });
      await t.runtime.drainOnce();
      const store = new PostgresMastodonDispatchStore(sql);
      const checkpoint = (await t.checkpoints()).find(
        (d) => d.phase === "dispatch_started",
      )!;
      const runs = new PostgresRunStore(sql);
      let work: AgentJobHandler | undefined;
      const enqueue = vi.fn<AgentTransport["enqueue"]>(async () =>
        randomUUID(),
      );
      const transport: AgentTransport = {
        enqueue,
        start: async () => {},
        stop: async () => {},
        work: async (handler) => {
          work = handler;
        },
        cancel: async () => {},
        recover: async () => "unknown",
        health: async () => ({ ready: true, queueDepth: 0 }),
      };
      const coordinator = new AgentRunCoordinator(runs, transport);
      const audit = vi.fn(async () => {});
      const service = new MastodonRecoveryReadService(
        store,
        coordinator,
        audit,
      );
      const input = {
        requestId: randomUUID(),
        actionId: t.action.id,
        dispatchStartedId: String(checkpoint.id),
        reason: "Inspect uncertain dispatch after interruption",
      };
      const run = await service.queue(applicationId, input, "operator");
      const dbUrl = new URL(admissionDatabaseUrl);
      dbUrl.searchParams.set("options", `-c search_path=${schema},public`);
      const database = createDatabaseClient(dbUrl.toString());
      const server = createApp({
        database,
        trustedOrigins: ["https://operator.example"],
        logger,
        runControl: coordinator,
        sessionResolver: async () => null,
        payloadCommandSecrets: ["fixture-recovery-secret"],
      }).listen(0, "127.0.0.1");
      try {
        await once(server, "listening");
        const address = server.address();
        if (!address || typeof address === "string")
          throw new Error("Recovery HTTP fixture missing");
        const endpoint = `http://127.0.0.1:${String(address.port)}/internal/payload/commands`;
        const body = {
          actor: { id: "operator" },
          command: {
            type: "social_publication.recovery.read",
            applicationId,
            input,
          },
        };
        expect(
          (
            await fetch(endpoint, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            })
          ).status,
        ).toBe(401);
        const headers = {
          "content-type": "application/json",
          authorization: "Bearer fixture-recovery-secret",
          "x-lantern-service-id": "payload-cms",
        };
        const response = await fetch(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          result: { id: run.id, capability: mastodonRecoveryReadCapability },
        });
        expect(
          (
            await fetch(endpoint, {
              method: "POST",
              headers,
              body: JSON.stringify({
                ...body,
                command: { ...body.command, applicationId: otherApplicationId },
              }),
            })
          ).status,
        ).toBe(409);
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((e) => (e ? reject(e) : resolve())),
        );
        await database.close();
      }
      expect((await service.queue(applicationId, input, "operator")).id).toBe(
        run.id,
      );
      expect(enqueue).toHaveBeenCalledOnce();
      await expect(
        service.queue(
          applicationId,
          { ...input, reason: "Conflicting request" },
          "operator",
        ),
      ).rejects.toThrow("different request");
      await expect(
        service.queue(otherApplicationId, input, "operator"),
      ).rejects.toThrow("unavailable");
      const messages =
        await sql`SELECT id FROM agent_messages WHERE application_id=${applicationId} AND run_id=${run.id} AND kind='command'`;
      expect(messages).toHaveLength(1);
      const client = {
        verifyCredentials: vi.fn(async () => ({
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        })),
        recentStatuses: vi.fn(async () => []),
        close: vi.fn(async () => {}),
      };
      const handler = createMastodonRecoveryReadHandler({
        dispatches: store,
        actions,
        connections: { get: async () => ({ ...connection, applicationId }) },
        clientFor: () => client,
        logger,
      });
      const runtime = new AgentWorkerRuntime(runs, transport, logger);
      runtime.register(mastodonRecoveryReadCapability, handler);
      await runtime.start();
      try {
        if (!work) throw new Error("Worker transport not registered");
        await work({
          jobId: randomUUID(),
          runId: run.id,
          retryCount: 0,
          retryLimit: 0,
        });
        const completed = (await runs.get(applicationId, run.id))!;
        expect(completed.status).toBe("completed");
        expect(completed.output).toMatchObject({
          id: run.id,
          outcome: "no_match",
          sourceClaim: true,
          replayPermissionGranted: false,
        });
        await expect(
          store.recordAttribution(
            applicationId,
            {
              requestId: randomUUID(),
              actionId: t.action.id,
              observationId: run.id,
              expectedObservationSha256: canonicalSha256(completed.output),
              reason: "Cannot attribute a missing candidate",
              attributionAcknowledged: true,
            },
            "operator",
          ),
        ).rejects.toThrow("does not match");
        expect(
          await handler({
            run,
            progress: async () => {},
            isCancellationRequested: async () => false,
          }),
        ).toEqual(completed.output);
        expect(client.recentStatuses).toHaveBeenCalledOnce();
        expect(client.close).toHaveBeenCalledOnce();
        expect((await actions.get(applicationId, t.action.id))!.status).toBe(
          "reconciling",
        );
        expect(
          await store.hasUnresolvedPublication(
            companyId,
            accountIdentity,
            randomUUID(),
          ),
        ).toBe("unresolved");
        expect(
          (
            await new PostgresExternalActionAdmissionReadStore(sql).diagnose(
              applicationId,
              t.action.id,
            )
          ).currentAttemptReconciliations,
        ).toEqual(
          expect.arrayContaining([expect.objectContaining({ id: run.id })]),
        );
        expect(t.postStatus).toHaveBeenCalledOnce(); // Only the original uncertain publication.
        const cancelRun = await service.queue(
          applicationId,
          { ...input, requestId: randomUUID() },
          "operator",
        );
        client.verifyCredentials.mockImplementationOnce(async () => {
          await runs.requestCancellation(cancelRun.id, "operator");
          return {
            id: "42",
            username: "spore",
            acct: "spore",
            url: "https://mastodon.social/@spore",
          };
        });
        await expect(
          work({
            jobId: randomUUID(),
            runId: cancelRun.id,
            retryCount: 0,
            retryLimit: 0,
          }),
        ).resolves.toBeUndefined();
        const cancelled = (await runs.get(applicationId, cancelRun.id))!;
        expect(cancelled.status).toBe("cancelled");
        expect(cancelled.output).toMatchObject({
          disposition: "cancelled",
          observationId: null,
        });
        expect(cancelled.error).toBeNull();
        expect(
          await store.getReconciliation(applicationId, cancelRun.id),
        ).toBeNull();
        expect(client.recentStatuses).toHaveBeenCalledOnce();
        const failedCancelledRun = await service.queue(
          applicationId,
          { ...input, requestId: randomUUID() },
          "operator",
        );
        client.verifyCredentials.mockImplementationOnce(async () => {
          await runs.requestCancellation(failedCancelledRun.id, "operator");
          throw new MastodonError(
            "secret credential response",
            "outage",
            true,
            503,
          );
        });
        await expect(
          work({
            jobId: randomUUID(),
            runId: failedCancelledRun.id,
            retryCount: 0,
            retryLimit: 0,
          }),
        ).resolves.toBeUndefined();
        const failedCancelled = (await runs.get(
          applicationId,
          failedCancelledRun.id,
        ))!;
        expect(failedCancelled.status).toBe("cancelled");
        expect(failedCancelled.output).toMatchObject({
          disposition: "cancelled",
          failureObservedAfterCancellation: true,
        });
        expect(JSON.stringify(failedCancelled.output)).not.toContain(
          "secret credential response",
        );
        expect(failedCancelled.error).toBeNull();
        expect(client.recentStatuses).toHaveBeenCalledOnce();
      } finally {
        await runtime.stop();
      }
    });
    it("serializes duplicate admissions and never upgrades replay to provider authority; receipts are immutable and scoped", async () => {
      const t = await prepared();
      const claim = await actions.claimNextApproved([
        mastodonPublicationCapability,
      ]);
      expect(claim!.action.id).toBe(t.action.id);
      const input = {
        applicationId: applicationId as Parameters<
          typeof admissions.admit
        >[0]["applicationId"],
        actionId: t.action.id,
        expectedRequestSha256: t.action.requestSha256,
        verifiedSecretRef: connection.secretRef!,
        leaseId: claim!.leaseId,
        attempt: claim!.attempt,
        dispatchSequence: 1,
      };
      const pair = await Promise.all([
        admissions.admit(input),
        admissions.admit(input),
      ]);
      expect(pair.map((r) => r.replayed).sort()).toEqual([false, true]);
      expect(pair[0]!.admission).toEqual(pair[1]!.admission);
      const context = {
        action: claim!.action,
        idempotencyKey: t.action.idempotencyKey,
        signal: new AbortController().signal,
        executionClaim: { leaseId: claim!.leaseId, attempt: claim!.attempt },
      };
      await expect(
        createMastodonAdmissionGate(admissions, logger)(
          context,
          1,
          connection.secretRef!,
        ),
      ).rejects.toMatchObject({ code: "social_publication_admission_replay" });
      await expect(
        admissions.admit({
          ...input,
          applicationId: otherApplicationId as typeof input.applicationId,
        }),
      ).rejects.toThrow("External action was not found");
      await expect(
        sql`UPDATE external_action_admissions SET admitted=false WHERE application_id=${applicationId} AND action_id=${t.action.id}`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        sql`DELETE FROM external_action_admissions WHERE application_id=${applicationId} AND action_id=${t.action.id}`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        sql`TRUNCATE external_action_admissions CASCADE`,
      ).rejects.toMatchObject({ code: "23514" });
      expect(await t.receipts()).toHaveLength(1);
      expect(t.postStatus).not.toHaveBeenCalled();
      const forgedId = randomUUID();
      const forgedLease = randomUUID();
      const forged = {
        ...pair[0]!.admission,
        id: forgedId,
        leaseId: forgedLease,
      };
      await expect(sql`INSERT INTO external_action_admissions(application_id,id,action_id,lease_id,dispatch_sequence,request_sha256,policy_revision_id,admitted,record,evaluated_at)
        VALUES (${applicationId},${forgedId},${t.action.id},${forgedLease},1,${t.action.requestSha256},${forged.evaluation.policyRevisionId},true,${sql.json(forged)},${forged.evaluatedAt})`).rejects.toMatchObject(
        { code: "23514" },
      );
    });
    it("refuses a second dispatch without the first receipt", async () => {
      const t = await prepared();
      const claim = await actions.claimNextApproved([
        mastodonPublicationCapability,
      ]);
      const result = await admissions.admit({
        applicationId: applicationId as Parameters<
          typeof admissions.admit
        >[0]["applicationId"],
        actionId: t.action.id,
        expectedRequestSha256: t.action.requestSha256,
        verifiedSecretRef: connection.secretRef!,
        leaseId: claim!.leaseId,
        attempt: claim!.attempt,
        dispatchSequence: 2,
      });
      expect(result).toMatchObject({
        replayed: false,
        admission: {
          admitted: false,
          guards: { dispatchSequenceValid: false },
          evaluation: {
            disposition: "deny",
            reasons: expect.arrayContaining(["external_action_guard_failed"]),
          },
        },
      });
      expect(t.postStatus).not.toHaveBeenCalled();
    });
  });
}

describe("Social publisher (Mastodon) external action", () => {
  describe("verified operator recovery acceptance", () => {
    async function fixture() {
      const action = buildAction(),
        request = SocialPublicationActionRequestSchema.parse(action.request);
      const status = {
        ...(await harness().postStatus(
          { status: revision.copy },
          new AbortController().signal,
        )),
        created_at: "2026-10-08T12:00:00.000Z",
      };
      const observation = MastodonReconciliationRecordSchema.parse({
        id: randomUUID(),
        applicationId,
        companyId,
        actionId: action.id,
        admissionId: randomUUID(),
        leaseId: randomUUID(),
        attempt: 1,
        dispatchSequence: 1,
        requestSha256: action.requestSha256,
        recordedAt: "2026-10-08T12:00:01.000Z",
        phase: "reconciliation_observed",
        version: "mastodon_reconciliation_observation_v1",
        dispatchStartedId: randomUUID(),
        providerResultId: randomUUID(),
        outcome: "unique_candidate",
        targetTextSha256: canonicalSha256(
          revision.copy.replace(/\s+/g, " ").trim(),
        ),
        windowStartedAt: "2026-10-08T11:59:30.000Z",
        windowEndedAt: "2026-10-08T12:02:00.000Z",
        readStartedAt: "2026-10-08T12:00:00.000Z",
        readCompletedAt: "2026-10-08T12:00:01.000Z",
        candidateCount: 1,
        matchingCandidateCount: 1,
        responseSha256: canonicalSha256([status]),
        observedStatusId: status.id,
        observedStatusSha256: canonicalSha256(status),
        failureKind: null,
        sourceClaim: true,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      });
      const input = {
        requestId: randomUUID(),
        actionId: action.id,
        attributionEvidenceId: randomUUID(),
        expectedAttributionSha256: "a".repeat(64),
        reason: "Accept historical publication",
        publicationAcceptanceAcknowledged: true,
      };
      const receipt = MastodonRecoveryAcceptanceReceiptSchema.parse({
        applicationId,
        evidenceId: randomUUID(),
        publicationEvidenceId: randomUUID(),
        actorId: "operator",
        input,
        observationId: observation.id,
        verifiedStatusSha256: canonicalSha256(status),
        verifiedAt: new Date().toISOString(),
        recordedAt: new Date().toISOString(),
        actionMaterialized: true,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      });
      const store = {
        prepare: vi.fn<PostgresMastodonRecoveryAcceptanceStore["prepare"]>(
          async () => ({ kind: "target", action, request, observation }),
        ),
        materialize: vi.fn<
          PostgresMastodonRecoveryAcceptanceStore["materialize"]
        >(async () => receipt),
      };
      const connections = { get: vi.fn(async () => connection) },
        audit = vi.fn(async () => {}),
        logger = createLogger({ service: "acceptance-test", level: "silent" }),
        warn = vi.spyOn(logger, "warn");
      const client = {
        verifyCredentials: vi.fn(async () => ({
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        })),
        getStatus: vi.fn(async () => status),
        close: vi.fn(async () => {}),
      };
      const factory = vi.fn(() => client),
        service = new MastodonRecoveryAcceptanceService(
          store,
          connections,
          audit,
          logger,
          factory,
        );
      return {
        action,
        request,
        status,
        observation,
        input,
        receipt,
        store,
        connections,
        audit,
        warn,
        client,
        factory,
        service,
      };
    }
    it("verifies account/status once, forwards only validated proof and logs a deduplicable confirmation", async () => {
      const t = await fixture();
      expect(
        await t.service.accept(applicationId, t.input, "operator"),
      ).toEqual(t.receipt);
      expect(t.client.getStatus).toHaveBeenCalledWith(
        t.status.id,
        expect.any(AbortSignal),
      );
      expect(t.client.close).toHaveBeenCalledOnce();
      expect(t.store.materialize).toHaveBeenCalledWith(
        applicationId,
        t.input,
        "operator",
        expect.objectContaining({
          status: normalizeMastodonRecoveryCandidate(t.status),
          connectionSha256: canonicalSha256(connection),
        }),
      );
      expect(t.audit).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "social_publication.recovery_acceptance.confirmed",
          metadata: expect.objectContaining({
            confirmationOnly: true,
            deduplicationKey: `${applicationId}:${t.receipt.evidenceId}`,
          }),
        }),
      );
      expect(JSON.stringify(t.audit.mock.calls)).not.toContain(t.input.reason);
    });
    it("uses the same canonical publication envelope and identity for normal and recovered publication", async () => {
      const t = await fixture();
      const publication = verifyMastodonRecoveryCandidate(
        t.request,
        t.observation,
        normalizeMastodonRecoveryCandidate(t.status),
      );
      const at = "2026-10-08T12:00:01.000Z",
        e = buildMastodonPublicationEvidence(t.action, publication, at);
      expect(e).toMatchObject({
        applicationId,
        companyId,
        source: "social:official_publication",
        createdAt: at,
        causationId: t.action.id,
        content: {
          statusId: t.status.id,
          epistemicStatus: "source_claim",
          captureMethod: "mastodon_rest_api",
          untrusted: true,
        },
      });
      expect(e.contentSha256).toBe(canonicalSha256(e.content));
      expect(
        buildMastodonPublicationEvidence(
          t.action,
          publication,
          "2026-10-08T12:00:02.000Z",
        ).id,
      ).toBe(e.id);
      expect(
        buildMastodonPublicationEvidence(
          t.action,
          { ...publication, statusId: "different" },
          at,
        ).id,
      ).not.toBe(e.id);
    });
    it("timestamps proof before slow cleanup rather than freshening it afterward", async () => {
      const t = await fixture();
      vi.useFakeTimers();
      const at = Date.parse("2026-10-08T12:00:00.000Z");
      vi.setSystemTime(at);
      t.client.close.mockImplementation(async () => {
        vi.setSystemTime(at + 90_000);
      });
      try {
        await t.service.accept(applicationId, t.input, "operator");
        expect(t.store.materialize).toHaveBeenCalledWith(
          applicationId,
          t.input,
          "operator",
          expect.objectContaining({ verifiedAt: new Date(at).toISOString() }),
        );
      } finally {
        vi.useRealTimers();
      }
    });
    it("uses the production environment-backed client factory without leaking its credential", async () => {
      const t = await fixture(),
        oldToken = process.env.MASTODON_ACCESS_TOKEN;
      process.env.MASTODON_ACCESS_TOKEN = secretToken;
      const verify = vi
        .spyOn(MastodonClient.prototype, "verifyCredentials")
        .mockImplementation(t.client.verifyCredentials);
      const read = vi
        .spyOn(MastodonClient.prototype, "getStatus")
        .mockImplementation(t.client.getStatus);
      try {
        const logger = createLogger({
          service: "default-acceptance-test",
          level: "silent",
        });
        const service = new MastodonRecoveryAcceptanceService(
          t.store,
          t.connections,
          t.audit,
          logger,
        );
        expect(
          await service.accept(applicationId, t.input, "operator"),
        ).toEqual(t.receipt);
        expect(read).toHaveBeenCalledOnce();
        expect(JSON.stringify(t.audit.mock.calls)).not.toContain(secretToken);
      } finally {
        verify.mockRestore();
        read.mockRestore();
        if (oldToken === undefined) delete process.env.MASTODON_ACCESS_TOKEN;
        else process.env.MASTODON_ACCESS_TOKEN = oldToken;
      }
    });
    it("confirms committed receipt without reads even if current connection is unavailable, including audit failure repair", async () => {
      const t = await fixture();
      t.store.prepare.mockResolvedValue({
        kind: "receipt",
        receipt: t.receipt,
      });
      t.audit.mockRejectedValueOnce(new Error("audit unavailable"));
      await expect(
        t.service.accept(applicationId, t.input, "operator"),
      ).rejects.toThrow("audit unavailable");
      expect(
        await t.service.accept(applicationId, t.input, "operator"),
      ).toEqual(t.receipt);
      expect(t.factory).not.toHaveBeenCalled();
      expect(t.connections.get).not.toHaveBeenCalled();
      expect(t.store.materialize).not.toHaveBeenCalled();
    });
    it.each([
      "disabled",
      "scope",
      "company",
      "account",
      "scopes",
      "secret",
    ] as const)(
      "rejects unauthorized %s connection before constructing provider",
      async (kind) => {
        const t = await fixture();
        const changed = { ...connection };
        if (kind === "disabled") changed.enabled = false;
        if (kind === "scope") changed.scope = "portfolio";
        if (kind === "company") changed.companyId = randomUUID();
        if (kind === "account")
          changed.accountIdentity = "mastodon.social:foreign";
        if (kind === "scopes") changed.grantedScopes = [];
        if (kind === "secret") changed.secretRef = null;
        t.connections.get.mockResolvedValue(changed);
        await expect(
          t.service.accept(applicationId, t.input, "operator"),
        ).rejects.toThrow("unauthorized");
        expect(t.factory).not.toHaveBeenCalled();
        expect(t.store.materialize).not.toHaveBeenCalled();
      },
    );
    it.each(["account", "status", "network", "close"] as const)(
      "refuses %s provider failure, closes client and preserves safe logs",
      async (kind) => {
        const t = await fixture();
        if (kind === "account")
          t.client.verifyCredentials.mockResolvedValue({
            ...(await t.client.verifyCredentials()),
            id: "foreign",
          });
        if (kind === "status")
          t.client.getStatus.mockResolvedValue({ ...t.status, id: "foreign" });
        if (kind === "network")
          t.client.getStatus.mockRejectedValue(
            new MastodonError(`raw body ${secretToken}`, "network", true, null),
          );
        if (kind === "close")
          t.client.close.mockRejectedValue(
            new Error(`raw close ${secretToken}`),
          );
        await expect(
          t.service.accept(applicationId, t.input, "operator"),
        ).rejects.toThrow("unavailable or mismatched");
        expect(t.store.materialize).not.toHaveBeenCalled();
        expect(t.client.close).toHaveBeenCalledOnce();
        expect(t.warn).toHaveBeenCalled();
        expect(JSON.stringify(t.warn.mock.calls)).not.toContain(secretToken);
      },
    );
    it("refuses unacknowledged acceptance before storage or I/O", async () => {
      const t = await fixture();
      await expect(
        t.service.accept(
          applicationId,
          { ...t.input, publicationAcceptanceAcknowledged: false },
          "operator",
        ),
      ).rejects.toThrow();
      expect(t.store.prepare).not.toHaveBeenCalled();
    });
    it.each([
      "account",
      "text",
      "time",
      "url",
      "malformed_url",
      "id",
      "digest",
      "malformed",
    ] as const)("independently verifies candidate %s binding", async (kind) => {
      const t = await fixture();
      const status = { ...t.status, account: { ...t.status.account } };
      if (kind === "account") status.account.id = "foreign";
      if (kind === "text") status.content = "<p>unapproved</p>";
      if (kind === "time") status.created_at = "2026-10-01T12:00:00.000Z";
      if (kind === "url") status.url = "https://evil.example/status";
      if (kind === "malformed_url") status.url = "not a URL";
      if (kind === "id") status.id = "foreign";
      if (kind === "malformed") status.content = "&#999999999;";
      const observation = {
        ...t.observation,
        observedStatusSha256:
          kind === "digest" ? "f".repeat(64) : canonicalSha256(status),
      };
      expect(() =>
        verifyMastodonRecoveryCandidate(
          t.request,
          observation,
          normalizeMastodonRecoveryCandidate(status),
        ),
      ).toThrow("Recovery candidate verification mismatch");
    });
  });
  describe("durable read-only reconciliation", () => {
    function fixture() {
      const action = harness().action;
      const executionClaim = { leaseId: randomUUID(), attempt: 1 };
      const context = {
        action,
        executionClaim,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      };
      const started = MastodonDispatchStartedSchema.parse({
        applicationId,
        companyId,
        actionId: action.id,
        ...executionClaim,
        dispatchSequence: 1,
        requestSha256: action.requestSha256,
        id: randomUUID(),
        admissionId: randomUUID(),
        phase: "dispatch_started",
        recordedAt: "2026-09-09T12:05:00.000Z",
      });
      const result = MastodonDispatchResultSchema.parse({
        ...started,
        id: randomUUID(),
        phase: "provider_result",
        startedId: started.id,
        outcome: "uncertain",
        failureKind: "network",
        statusCode: null,
        responseSha256: null,
      });
      const store = {
        getUncertainDispatch: vi.fn(async () => ({ started, result })),
        recordReconciliation: vi.fn<
          PostgresMastodonDispatchStore["recordReconciliation"]
        >(async (input) =>
          MastodonReconciliationRecordSchema.parse({
            ...started,
            ...input,
            phase: "reconciliation_observed",
            version: "mastodon_reconciliation_observation_v1",
            recordedAt: "2026-09-09T12:05:02.000Z",
            sourceClaim: true,
            dispatchPermissionGranted: false,
            replayPermissionGranted: false,
          }),
        ),
      };
      const logger = createLogger({
        service: "recovery-test",
        level: "silent",
      });
      const warn = vi.spyOn(logger, "warn");
      const error = vi.spyOn(logger, "error");
      const candidate = {
        id: "recovered",
        uri: "https://mastodon.social/@spore/recovered",
        content: "<p>Spore makes the first grow calm.</p>",
        created_at: "2026-09-09T12:05:01.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      };
      const reconcile = createMastodonReconciler(
        store,
        logger,
        () => new Date("2026-09-09T12:05:02.000Z"),
      );
      const invoke = (read: MastodonClientLike["recentStatuses"]) =>
        reconcile(
          context,
          1,
          { accountId: "42", statusText: revision.copy },
          (signal) => read("42", { limit: 20 }, signal),
        );
      return {
        context,
        started,
        result,
        store,
        candidate,
        invoke,
        warn,
        error,
      };
    }
    it("accepts a unique account-bound source claim only after immutable persistence, using the dispatch clock", async () => {
      const t = fixture();
      t.context.signal = AbortSignal.abort();
      const read = vi.fn<MastodonClientLike["recentStatuses"]>(
        async (_account, _options, signal) => {
          expect(signal.aborted).toBe(false);
          expect(t.store.getUncertainDispatch).toHaveBeenCalledOnce();
          expect(t.store.recordReconciliation).not.toHaveBeenCalled();
          return [t.candidate];
        },
      );
      const recovered = await t.invoke(read);
      expect(recovered).toEqual(t.candidate);
      expect(t.store.recordReconciliation).toHaveBeenCalledOnce();
      expect(t.store.recordReconciliation.mock.calls[0]![0]).toMatchObject({
        dispatchStartedId: t.started.id,
        providerResultId: t.result.id,
        outcome: "unique_candidate",
        candidateCount: 1,
        matchingCandidateCount: 1,
        observedStatusId: "recovered",
        windowStartedAt: "2026-09-09T12:04:30.000Z",
        windowEndedAt: "2026-09-09T12:05:32.000Z",
      });
      expect(
        await t.store.recordReconciliation.mock.results[0]!.value,
      ).toMatchObject({
        sourceClaim: true,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      });
      expect(t.result.outcome).toBe("uncertain");
    });
    function workerFixture() {
      const t = fixture();
      let saved: Awaited<
        ReturnType<PostgresMastodonDispatchStore["recordReconciliation"]>
      > | null = null;
      const original = t.store.recordReconciliation.getMockImplementation()!;
      t.store.recordReconciliation.mockImplementation(async (input) => {
        saved = await original(input);
        return saved;
      });
      const dispatches = {
        ...t.store,
        recoveryTarget: vi.fn(async () => ({
          started: t.started,
          result: t.result,
        })),
        getReconciliation: vi.fn(async () => saved),
      };
      const action = { ...t.context.action, status: "reconciling" as const };
      const actions = { get: vi.fn(async () => action) };
      const connections = { get: vi.fn(async () => connection) };
      const client = {
        verifyCredentials: vi.fn(async () => t.candidate.account),
        recentStatuses: vi.fn(async () => [t.candidate]),
        close: vi.fn(async () => {}),
      };
      const clientFor = vi.fn(() => client);
      const run: Run = {
        ...action,
        id: randomUUID(),
        type: "run",
        role: "mastodon-recovery-reader",
        capability: mastodonRecoveryReadCapability,
        createdBy: { kind: "human", id: "operator" },
        status: "queued",
        input: {
          requestId: randomUUID(),
          actionId: action.id,
          dispatchStartedId: t.started.id,
          reason: "Inspect interrupted publication",
        },
        output: null,
        error: null,
        parentRunId: null,
        roleRevision: null,
        startedAt: null,
        completedAt: null,
      };
      const context = {
        run,
        progress: vi.fn(async () => {}),
        isCancellationRequested: vi.fn(async () => false),
      };
      const workerLogger = createLogger({
        service: "recovery-worker-test",
        level: "silent",
      });
      const workerInfo = vi.spyOn(workerLogger, "info");
      const handler = createMastodonRecoveryReadHandler({
        dispatches,
        actions,
        connections,
        clientFor,
        logger: workerLogger,
      });
      return {
        ...t,
        action,
        actions,
        dispatches,
        connections,
        client,
        clientFor,
        run,
        context,
        handler,
        workerInfo,
      };
    }
    it("runs an operator-requested observation job without changing the action and never repeats a persisted read", async () => {
      const t = workerFixture();
      const observed = await t.handler(t.context);
      expect(observed).toMatchObject({
        id: t.run.id,
        actionId: t.action.id,
        dispatchStartedId: t.started.id,
        sourceClaim: true,
        replayPermissionGranted: false,
      });
      expect(t.action.status).toBe("reconciling");
      expect(t.client.recentStatuses).toHaveBeenCalledOnce();
      expect(t.client.close).toHaveBeenCalledOnce();
      expect(await t.handler(t.context)).toEqual(observed);
      expect(t.client.recentStatuses).toHaveBeenCalledOnce();
      expect(t.actions.get).toHaveBeenCalledOnce();
    });
    it("queues only a validated scoped target with stable request identity and attributed audit", async () => {
      const t = workerFixture();
      const create = vi.fn(async () => t.run);
      const audit = vi.fn(async () => {});
      const service = new MastodonRecoveryReadService(
        t.dispatches,
        { create, get: async () => null, cancel: async () => t.run },
        audit,
      );
      await service.queue(applicationId, t.run.input, "operator");
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          companyId,
          applicationId,
          capability: mastodonRecoveryReadCapability,
          requestedBy: { kind: "human", id: "operator" },
          idempotencyKey: `mastodon-recovery:${(t.run.input as { requestId: string }).requestId}`,
        }),
      );
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "social_publication.recovery_read.queued",
          runId: t.run.id,
          actor: { kind: "human", id: "operator" },
        }),
      );
      t.dispatches.recoveryTarget.mockRejectedValue(
        new Error("Target unavailable"),
      );
      await expect(
        service.queue(applicationId, t.run.input, "operator"),
      ).rejects.toThrow("unavailable");
      expect(create).toHaveBeenCalledOnce();
    });
    it.each([
      "foreign_company",
      "disabled_connection",
      "missing_scope",
      "account_drift",
      "non_operator",
      "malformed_input",
      "stale_target",
    ])("refuses worker recovery %s before the status query", async (kind) => {
      const t = workerFixture();
      if (kind === "foreign_company")
        t.context.run = { ...t.run, companyId: randomUUID() };
      if (kind === "disabled_connection")
        t.connections.get.mockResolvedValue({ ...connection, enabled: false });
      if (kind === "missing_scope")
        t.connections.get.mockResolvedValue({
          ...connection,
          grantedScopes: [],
        });
      if (kind === "account_drift")
        t.client.verifyCredentials.mockResolvedValue({
          ...t.candidate.account,
          id: "other",
        });
      if (kind === "non_operator")
        t.context.run = {
          ...t.run,
          createdBy: { kind: "agent", id: "untrusted" },
        };
      if (kind === "malformed_input") t.context.run = { ...t.run, input: {} };
      if (kind === "stale_target")
        t.dispatches.recoveryTarget.mockRejectedValue(
          new Error("Target no longer current"),
        );
      await expect(t.handler(t.context)).rejects.toMatchObject({
        retryable: false,
      });
      expect(t.client.recentStatuses).not.toHaveBeenCalled();
      expect(t.store.recordReconciliation).not.toHaveBeenCalled();
      expect(t.action.status).toBe("reconciling");
    });
    it("records provider-read failures as observations and closes the reader", async () => {
      const t = workerFixture();
      t.client.recentStatuses.mockRejectedValue(
        new MastodonError("secret raw provider body", "rate_limit", true, 429),
      );
      expect(await t.handler(t.context)).toMatchObject({
        id: t.run.id,
        outcome: "read_failed",
        failureKind: "rate_limit",
        candidateCount: null,
      });
      expect(t.client.close).toHaveBeenCalledOnce();
      expect(t.action.status).toBe("reconciling");
    });
    it.each(["before_verify", "after_verify"])(
      "returns a non-failure cancellation result %s without reading statuses",
      async (stage) => {
        const t = workerFixture();
        if (stage === "before_verify")
          t.context.isCancellationRequested.mockResolvedValue(true);
        else
          t.context.isCancellationRequested
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true);
        expect(await t.handler(t.context)).toMatchObject({
          disposition: "cancelled",
          observationId: null,
          dispatchPermissionGranted: false,
          replayPermissionGranted: false,
        });
        expect(t.client.recentStatuses).not.toHaveBeenCalled();
        expect(t.store.recordReconciliation).not.toHaveBeenCalled();
        expect(t.client.close).toHaveBeenCalledTimes(
          stage === "after_verify" ? 1 : 0,
        );
      },
    );
    it("cancels malformed requests with uniform null target identity and no provider I/O", async () => {
      const t = workerFixture();
      t.context.run = { ...t.run, input: {} };
      t.context.isCancellationRequested.mockResolvedValue(true);
      const output = await t.handler(t.context);
      expect(output).toEqual({
        disposition: "cancelled",
        applicationId,
        runId: t.run.id,
        actionId: null,
        dispatchStartedId: null,
        observationId: null,
        failureObservedAfterCancellation: false,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      });
      expect(t.clientFor).not.toHaveBeenCalled();
      expect(t.dispatches.recoveryTarget).not.toHaveBeenCalled();
      expect(t.dispatches.recordReconciliation).not.toHaveBeenCalled();
      expect(t.workerInfo).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "social_publication.recovery_read.cancelled",
          applicationId,
          runId: t.run.id,
          actionId: null,
        }),
        expect.any(String),
      );
    });
    it("rejects fabricated permission flags and full-page positive claims at the shared contract boundary", async () => {
      const t = fixture();
      await t.invoke(async () => [t.candidate]);
      const record = await t.store.recordReconciliation.mock.results[0]!.value;
      for (const field of [
        "sourceClaim",
        "dispatchPermissionGranted",
        "replayPermissionGranted",
      ] as const) {
        expect(
          MastodonReconciliationRecordSchema.safeParse({
            ...record,
            [field]: !record[field],
          }).success,
        ).toBe(false);
      }
      expect(
        MastodonReconciliationRecordSchema.safeParse({
          ...record,
          candidateCount: 20,
        }).success,
      ).toBe(false);
      expect(
        MastodonReconciliationRecordSchema.safeParse({
          ...record,
          readCompletedAt: "2026-09-09T12:04:00.000Z",
        }).success,
      ).toBe(false);
    });
    it.each([
      ["duplicate", "multiple_matches", 2],
      ["full_page", "incomplete_response", 1],
      ["wrong_account", "no_match", 0],
      ["before_window", "no_match", 0],
      ["after_window", "no_match", 0],
      ["invalid_date", "invalid_response", 0],
      // Unrecognized numeric entities remain literal text, never a matching
      // publication or proof that a publication is absent.
      ["invalid_entity", "no_match", 0],
      ["empty", "no_match", 0],
    ])(
      "refuses %s without claiming absence",
      async (kind, outcome, matches) => {
        const t = fixture();
        const candidates =
          kind === "duplicate"
            ? [t.candidate, { ...t.candidate, id: "second" }]
            : kind === "full_page"
              ? [
                  t.candidate,
                  ...Array.from({ length: 19 }, (_, i) => ({
                    ...t.candidate,
                    id: `unrelated-${String(i)}`,
                    content: "<p>Different</p>",
                  })),
                ]
              : kind === "wrong_account"
                ? [
                    {
                      ...t.candidate,
                      account: { ...t.candidate.account, id: "other" },
                    },
                  ]
                : kind === "before_window"
                  ? [{ ...t.candidate, created_at: "2026-09-09T12:04:29.000Z" }]
                  : kind === "after_window"
                    ? [
                        {
                          ...t.candidate,
                          created_at: "2026-09-09T12:05:33.000Z",
                        },
                      ]
                    : kind === "invalid_date"
                      ? [{ ...t.candidate, created_at: "not-a-date" }]
                      : kind === "invalid_entity"
                        ? [{ ...t.candidate, content: "<p>&#999999999;</p>" }]
                        : [];
        expect(await t.invoke(async () => candidates)).toBeNull();
        expect(t.store.recordReconciliation.mock.calls[0]![0]).toMatchObject({
          outcome,
          matchingCandidateCount: matches,
          observedStatusId: null,
          observedStatusSha256: null,
        });
        expect(t.warn).toHaveBeenCalled();
      },
    );
    it("records a failed provider read without leaking its body or inventing zero candidates", async () => {
      const t = fixture();
      expect(
        await t.invoke(async () => {
          throw new MastodonError(
            "secret-body-do-not-log",
            "rate_limit",
            true,
            429,
          );
        }),
      ).toBeNull();
      expect(t.store.recordReconciliation.mock.calls[0]![0]).toMatchObject({
        outcome: "read_failed",
        failureKind: "rate_limit",
        candidateCount: null,
        matchingCandidateCount: null,
        responseSha256: null,
      });
      expect(JSON.stringify(t.warn.mock.calls)).not.toContain(
        "secret-body-do-not-log",
      );
    });
    it("refuses a mismatched dispatch root before any recovery GET", async () => {
      const t = fixture();
      t.store.getUncertainDispatch.mockResolvedValue({
        started: { ...t.started, leaseId: randomUUID() },
        result: t.result,
      });
      const read = vi.fn(async () => [t.candidate]);
      await expect(t.invoke(read)).rejects.toMatchObject({
        code: "social_publication_reconciliation_unrecorded",
        outcomeUnknown: true,
        retryable: false,
      });
      expect(read).not.toHaveBeenCalled();
      expect(t.store.recordReconciliation).not.toHaveBeenCalled();
      expect(t.error).toHaveBeenCalled();
    });
    it.each(["unavailable", "identity_drift"])(
      "never accepts a positive candidate when storage is %s",
      async (kind) => {
        const t = fixture();
        if (kind === "unavailable")
          t.store.recordReconciliation.mockRejectedValue(
            new Error("fixture storage failed"),
          );
        else {
          const original =
            t.store.recordReconciliation.getMockImplementation()!;
          t.store.recordReconciliation.mockImplementation(async (input) => ({
            ...(await original(input)),
            providerResultId: randomUUID(),
          }));
        }
        await expect(t.invoke(async () => [t.candidate])).rejects.toMatchObject(
          {
            code: "social_publication_reconciliation_unrecorded",
            outcomeUnknown: true,
            retryable: false,
          },
        );
        expect(t.store.recordReconciliation).toHaveBeenCalledOnce();
        expect(t.error).toHaveBeenCalled();
      },
    );
    it("does not materialize publication evidence or issue a second POST after observation storage fails", async () => {
      const t = harness({
        postStatus: vi.fn(async () => {
          throw new MastodonError("ambiguous write", "network", true, null);
        }),
        reconcilePublication: async () => {
          throw new ExternalActionExecutionError(
            "Storage failed",
            "social_publication_reconciliation_unrecorded",
            false,
            true,
          );
        },
      });
      await expect(run(t)).rejects.toMatchObject({
        code: "social_publication_reconciliation_unrecorded",
        outcomeUnknown: true,
      });
      expect(t.postStatus).toHaveBeenCalledOnce();
      expect(t.dependencies.evidence.record).not.toHaveBeenCalled();
    });
  });
  it("refuses admission before a provider write and rechecks it after a definite 429", async () => {
    const refused = harness({
      admitPublication: async () => {
        throw new ExternalActionExecutionError(
          "Refused",
          "admission_refused",
          false,
        );
      },
    });
    await expect(run(refused)).rejects.toMatchObject({
      code: "admission_refused",
      outcomeUnknown: false,
    });
    expect(refused.postStatus).not.toHaveBeenCalled();
    expect(refused.recorded).toHaveLength(0);
    const retried = harness({
      postStatus: vi
        .fn()
        .mockRejectedValueOnce(
          new MastodonError(
            "definite 429",
            "rate_limit",
            true,
            429,
            undefined,
            1,
          ),
        )
        .mockResolvedValueOnce({}),
    });
    retried.dependencies.admitPublication
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(async () => {
        throw new ExternalActionExecutionError(
          "Paused",
          "admission_refused",
          false,
        );
      });
    await expect(run(retried)).rejects.toMatchObject({
      code: "admission_refused",
    });
    expect(retried.postStatus).toHaveBeenCalledOnce();
    expect(
      retried.dependencies.admitPublication.mock.calls.map((call) => call[1]),
    ).toEqual([1, 2]);
    expect(retried.recorded).toHaveLength(0);
  });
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
    // Recovery uses the persisted dispatch clock (the injected unit port's
    // fixture time), with the bounded clock-skew allowance, not an unrelated
    // lookback window. This candidate belongs inside that dispatch window.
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
        // would escape an actual tag; read-only recovery must not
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
