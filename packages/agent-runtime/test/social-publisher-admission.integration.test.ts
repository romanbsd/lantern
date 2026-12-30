import { EvidenceIdSchema } from "@lantern/contracts";
import type { Evidence, JsonValue } from "@lantern/company-model";
import {
  CampaignDeliverableIdSchema,
  ApplicationIdSchema,
  MoneyMicrosSchema,
  ExternalActionAdmissionHistorySchema,
  ExternalActionAdmissionSchema,
  ExternalActionTriageSchema,
  MastodonReconciliationInputSchema,
  MastodonRecoveryAcceptanceReceiptSchema,
  MastodonDispatchGapReceiptSchema,
  MastodonDispatchStartedSchema,
  MastodonInvocationSettlementSchema,
  SocialPublicationActionRequestSchema,
  mastodonPublicationCapability,
  mastodonAutonomyProfile,
  mastodonProvider,
} from "@lantern/contracts";
import {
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
import { databaseUrlForTests } from "./../../../test-support/database-url.js";
import { once } from "node:events";
import { createApp } from "./../../server/src/app.js";
import { CapabilityAutonomyService } from "./../src/capability-autonomy-service.js";
import { createMastodonAdmissionGate } from "./../src/mastodon-admission.js";
import { createMastodonDispatchRecorder } from "./../src/mastodon-dispatch.js";
import { createMastodonReconciler } from "./../src/mastodon-reconciliation.js";
import { createMastodonRecoveryReadHandler } from "./../src/mastodon-recovery-read.js";
import { MastodonRecoveryReadService } from "./../../server/src/mastodon-recovery-read-service.js";
import { mastodonRecoveryReadCapability } from "@lantern/contracts";
import { AgentRunCoordinator } from "./../src/coordinator.js";
import { AgentWorkerRuntime } from "./../src/worker-runtime.js";
import type { AgentJobHandler, AgentTransport } from "./../src/transport.js";
import { PostgresRunStore } from "@lantern/db";
import { PostgresMastodonDispatchStore } from "@lantern/db";
import {
  PostgresMastodonRecoveryAcceptanceStore,
  PostgresMastodonDispatchGapStore,
  isMastodonDispatchGapLeaseExpiredAt,
  PostgresIntegrationConnectionStore,
} from "@lantern/db";
import { MastodonRecoveryAcceptanceService } from "./../../server/src/mastodon-recovery-acceptance-service.js";
import { MastodonDispatchGapService } from "./../../server/src/mastodon-dispatch-gap-service.js";
import { MastodonClient } from "@lantern/adapters";
import { normalizeMastodonRecoveryCandidate } from "./../../adapters/src/mastodon.js";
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
import { type MastodonClientLike } from "./../src/social-publisher-actions.js";
import {
  ExternalActionAdapterRegistry,
  ExternalActionRuntime,
} from "./../src/external-action-runtime.js";
import {
  companyId,
  connectionId,
  campaignId,
  deliverableId,
  accountIdentity,
  secretToken,
  revision,
  headPackage,
  buildCampaign,
  campaign,
  connection,
  buildAction,
  harness,
} from "./social-publisher-harness.js";

const admissionDatabaseUrl = databaseUrlForTests();
if (!admissionDatabaseUrl) {
  describe.skip("Mastodon dispatch admission PostgreSQL", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(admissionDatabaseUrl).toBeUndefined());
  });
} else {
  describe("Mastodon dispatch admission PostgreSQL", () => {
    const applicationId = ApplicationIdSchema.parse(randomUUID());
    const schema = `lantern_mastodon_admission_${randomBytes(6).toString("hex")}`;
    const otherApplicationId = ApplicationIdSchema.parse(randomUUID());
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
            maxSpendPerActionMicros: MoneyMicrosSchema.parse("0"),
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
        deliverableId: CampaignDeliverableIdSchema.parse(randomUUID()),
        packageId: randomUUID(),
        sourceEvidenceIds: [EvidenceIdSchema.parse(randomUUID())],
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
        ${saved.accountRef},${saved.locale},${saved.copy},'[]','[]','[]',${saved.sourceEvidenceIds}::uuid[],${randomUUID()},${"b".repeat(64)},'operator',${saved.createdAt})`;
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
      registry.register(mastodonPublicationCapability, test.adapter, {
        policyAdmission: mastodonAutonomyProfile,
      });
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
    async function verifyLocalInvocationSettlement() {
      const dispatches = new PostgresMastodonDispatchStore(sql);
      const logger = createLogger({
        service: "settlement-test",
        level: "silent",
      });
      const t = await prepared("public", {
        dispatchPublication: createMastodonDispatchRecorder(
          {
            begin: dispatches.begin.bind(dispatches),
            finish: async () => {
              throw new Error("result confirmation unavailable");
            },
            recordInvocationSettlement:
              dispatches.recordInvocationSettlement.bind(dispatches),
          },
          logger,
        ),
      });
      expect(await t.runtime.drainOnce()).toBe(true);
      expect(t.postStatus).toHaveBeenCalledTimes(1);
      const checkpoints = await t.checkpoints();
      expect(checkpoints).toHaveLength(2);
      const started = checkpoints.find((r) => r.phase === "dispatch_started")!;
      const settled = MastodonInvocationSettlementSchema.parse(
        checkpoints.find((r) => r.phase === "invocation_settled"),
      );
      expect(settled).toMatchObject({
        startedId: started.id,
        admissionId: started.admissionId,
        invocationState: "settled",
        scope: "local_invocation_only",
        providerResultConfirmation: "unconfirmed",
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      });
      const before = await actions.get(applicationId, t.action.id);
      expect(before).toMatchObject({
        status: "reconciling",
        providerReference: null,
      });
      expect(
        await sql`SELECT id FROM evidence_records WHERE application_id=${applicationId} AND causation_id=${t.action.id}`,
      ).toHaveLength(0);
      const parsedStart = MastodonDispatchStartedSchema.parse(started);
      const replays = await Promise.all([
        dispatches.recordInvocationSettlement(parsedStart),
        dispatches.recordInvocationSettlement(parsedStart),
      ]);
      expect(replays).toEqual([settled, settled]);
      expect(await actions.get(applicationId, t.action.id)).toEqual(before);
      expect(await t.runtime.drainOnce()).toBe(false);
      expect(t.postStatus).toHaveBeenCalledTimes(1);
      expect(
        await dispatches.hasUnresolvedPublication(
          companyId,
          accountIdentity,
          randomUUID(),
        ),
      ).toBe("unresolved");
      const triage = await new PostgresExternalActionAdmissionReadStore(
        sql,
      ).diagnose(applicationId, t.action.id);
      expect(triage.currentAttemptDispatches).toContainEqual(settled);
      await expect(
        dispatches.recordInvocationSettlement({
          ...parsedStart,
          applicationId: ApplicationIdSchema.parse(randomUUID()),
        }),
      ).rejects.toThrow("intent unavailable");
      await expect(
        dispatches.recordInvocationSettlement({
          ...parsedStart,
          requestSha256: "f".repeat(64),
        }),
      ).rejects.toThrow("identity mismatch");
      for (const change of [
        { startedId: randomUUID() },
        { scope: "provider" },
        { dispatchPermissionGranted: true },
        { replayPermissionGranted: true },
        { outcome: "response_recorded", responseSha256: "a".repeat(64) },
        { recordedAt: "2000-01-01T00:00:00.000Z" },
      ]) {
        const forged = { ...settled, ...change, id: randomUUID() };
        await expect(sql`INSERT INTO mastodon_dispatch_checkpoints(application_id,id,action_id,admission_id,phase,record,recorded_at)
          VALUES (${applicationId},${forged.id},${t.action.id},${settled.admissionId},'invocation_settled',${sql.json(forged)},${forged.recordedAt})`).rejects.toMatchObject(
          {
            code: "23514",
            ...("startedId" in change || "recordedAt" in change
              ? { message: "Dispatch checkpoint lacks scoped preceding intent" }
              : {}),
          },
        );
      }
      await expect(
        sql`UPDATE mastodon_dispatch_checkpoints SET record=record WHERE application_id=${applicationId} AND id=${settled.id}`,
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        sql`DELETE FROM mastodon_dispatch_checkpoints WHERE application_id=${applicationId} AND id=${settled.id}`,
      ).rejects.toMatchObject({ code: "23514" });
      expect(await t.checkpoints()).toEqual(checkpoints);
      // A later confirmed result is additive; it never rewrites local history
      // or materializes the action/publication by itself.
      const providerResponse = await vi.mocked(t.postStatus).mock.results[0]!
        .value;
      await dispatches.finish({
        applicationId: parsedStart.applicationId,
        startedId: parsedStart.id,
        outcome: "response_recorded",
        failureKind: null,
        statusCode: null,
        responseSha256: canonicalSha256(providerResponse),
      });
      expect(await dispatches.recordInvocationSettlement(parsedStart)).toEqual(
        settled,
      );
      expect(await actions.get(applicationId, t.action.id)).toEqual(before);
      expect(t.postStatus).toHaveBeenCalledTimes(1);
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
    // The first publication case above verifies a clean account. Subsequent
    // cases retain immutable account history, including this quarantine.
    it(
      "persists local invocation settlement through the real runtime without accepting or replaying publication",
      verifyLocalInvocationSettlement,
    );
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
              { idempotencyKey: "test-status-probe", status: revision.copy },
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
            return {
              id: "42",
              username: "fixture",
              acct: "fixture",
              url: "https://mastodon.social/@fixture",
            };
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
        maxSpendPerActionMicros: MoneyMicrosSchema.parse("1"),
        rollingSpendCeiling: {
          periodDays: 1,
          ceilingMicros: MoneyMicrosSchema.parse("100"),
        },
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
              { idempotencyKey: "test-status-probe", status: revision.copy },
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
            { idempotencyKey: "test-status-probe", status: revision.copy },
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
              { idempotencyKey: "test-status-probe", status: revision.copy },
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
              { idempotencyKey: "test-status-probe", status: revision.copy },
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
      const forgedId = EvidenceIdSchema.parse(randomUUID());
      const forgedContent = {
        ...a,
        evidenceId: forgedId,
        replayPermissionGranted: true,
      };
      await expect(
        new PostgresEvidenceStore(sql).record({
          ...evidence!,
          id: forgedId,
          content: JSON.parse(
            JSON.stringify(forgedContent),
          ) as Evidence["content"],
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
    const recoverySources = [
      "uncertain",
      "gap",
      "gap_late",
      "gap_candidate",
      "gap_candidate_late",
    ];
    it.each(recoverySources)(
      "queues a source-bound GET-only recovery run: %s",
      async (source) => {
        const t = await prepared("public", {
          postStatus: vi.fn(async () => {
            throw new MastodonError("fixture uncertain", "network", true, null);
          }),
        });
        const store = new PostgresMastodonDispatchStore(sql);
        let dispatchGapId: string | null = null;
        if (source === "uncertain") await t.runtime.drainOnce();
        else {
          const claim = await actions.claimNextApproved([
            "social.publication.publish.mastodon",
          ]);
          if (!claim) throw new Error("Missing gap claim");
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
          const start = await store.begin({
            applicationId: applicationId as Parameters<
              typeof store.begin
            >[0]["applicationId"],
            companyId,
            actionId: t.action.id,
            requestSha256: t.action.requestSha256,
            leaseId: claim.leaseId,
            attempt: claim.attempt,
            dispatchSequence: 1,
          });
          await sql`UPDATE external_actions SET execution_lease_expires_at=clock_timestamp()-interval '1 second' WHERE application_id=${applicationId} AND id=${t.action.id}`;
          const gap = await new PostgresMastodonDispatchGapStore(
            sql,
          ).quarantine(
            applicationId,
            {
              requestId: randomUUID(),
              actionId: t.action.id,
              dispatchStartedId: start.id,
              expectedStartedSha256: canonicalSha256(start),
              reason: "Investigate unanswered dispatch",
              uncertaintyAcknowledged: true,
            },
            "operator",
          );
          dispatchGapId = gap.evidenceId;
          expect(t.postStatus).not.toHaveBeenCalled();
        }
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
          dispatchGapId,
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
                  command: {
                    ...body.command,
                    applicationId: otherApplicationId,
                  },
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
        if (source !== "uncertain") {
          const before = enqueue.mock.calls.length;
          await expect(
            service.queue(
              applicationId,
              {
                ...input,
                requestId: randomUUID(),
                dispatchGapId: randomUUID(),
              },
              "operator",
            ),
          ).rejects.toThrow("gap unavailable");
          expect(enqueue.mock.calls).toHaveLength(before);
        }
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
        vi.mocked<MastodonClientLike["recentStatuses"]>(
          client.recentStatuses,
        ).mockImplementation(async () => {
          if (source.endsWith("_late"))
            await store.finish({
              applicationId,
              startedId: String(checkpoint.id),
              outcome: "uncertain",
              failureKind: "network",
              statusCode: null,
              responseSha256: null,
            });
          return source.includes("candidate")
            ? [
                {
                  id: "diagnostic-gap-candidate",
                  uri: "https://mastodon.social/@spore/diagnostic-gap-candidate",
                  content: `<p>${revision.copy}</p>`,
                  created_at: new Date().toISOString(),
                  account: {
                    id: "42",
                    username: "spore",
                    acct: "spore",
                    url: "https://mastodon.social/@spore",
                  },
                },
              ]
            : [];
        });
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
            outcome: source.includes("candidate")
              ? "unique_candidate"
              : "no_match",
            dispatchGapId,
            providerResultId:
              source === "uncertain" ? expect.any(String) : null,
            version:
              source === "uncertain"
                ? "mastodon_reconciliation_observation_v1"
                : "mastodon_reconciliation_observation_v2",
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
          if (source !== "uncertain") {
            await expect(
              sql`UPDATE mastodon_reconciliation_observations SET record=record WHERE application_id=${applicationId} AND id=${run.id}`,
            ).rejects.toMatchObject({ code: "23514" });
            const observed = await store.getReconciliation(
              applicationId,
              run.id,
            );
            if (!observed) throw new Error("Missing persisted gap observation");
            if (source.includes("candidate")) {
              const attributionInput = {
                requestId: randomUUID(),
                actionId: t.action.id,
                observationId: observed.id,
                dispatchGapId: dispatchGapId!,
                expectedObservationSha256: canonicalSha256(observed),
                reason: "Diagnostic human judgment only",
                attributionAcknowledged: true as const,
              };
              for (const invalid of [
                { ...attributionInput, dispatchGapId: randomUUID() },
                {
                  ...attributionInput,
                  expectedObservationSha256: "f".repeat(64),
                },
              ])
                await expect(
                  store.recordAttribution(applicationId, invalid, "operator"),
                ).rejects.toThrow();
              await expect(
                store.recordAttribution(
                  otherApplicationId,
                  attributionInput,
                  "operator",
                ),
              ).rejects.toThrow();
              const receipt = await store.recordAttribution(
                applicationId,
                attributionInput,
                "operator",
              );
              expect(receipt).toMatchObject({
                gapProvenance: {
                  kind: "local_dispatch_gap",
                  dispatchGapId,
                  providerResultId: null,
                },
                actionMaterialized: false,
                dispatchPermissionGranted: false,
                replayPermissionGranted: false,
              });
              expect(
                await store.recordAttribution(
                  applicationId,
                  attributionInput,
                  "operator",
                ),
              ).toEqual(receipt);
              const relayUrl = new URL(admissionDatabaseUrl);
              relayUrl.searchParams.set(
                "options",
                `-c search_path=${schema},public`,
              );
              const relayDatabase = createDatabaseClient(relayUrl.toString());
              const relay = createApp({
                database: relayDatabase,
                logger,
                trustedOrigins: ["https://operator.example"],
                sessionResolver: async () => null,
                payloadCommandSecrets: ["fixture-gap-attribution-secret"],
              }).listen(0, "127.0.0.1");
              try {
                await once(relay, "listening");
                const address = relay.address();
                if (!address || typeof address === "string")
                  throw new Error("Gap relay unavailable");
                const response = await fetch(
                  `http://127.0.0.1:${String(address.port)}/internal/payload/commands`,
                  {
                    method: "POST",
                    headers: {
                      "content-type": "application/json",
                      authorization: "Bearer fixture-gap-attribution-secret",
                      "x-lantern-service-id": "payload-cms",
                    },
                    body: JSON.stringify({
                      actor: { id: "operator" },
                      command: {
                        type: "social_publication.recovery.attribute",
                        applicationId,
                        input: attributionInput,
                      },
                    }),
                  },
                );
                expect(response.status).toBe(200);
                expect(
                  ((await response.json()) as { result: unknown }).result,
                ).toEqual(receipt);
              } finally {
                await new Promise<void>((resolve, reject) =>
                  relay.close((error) => (error ? reject(error) : resolve())),
                );
                await relayDatabase.close();
              }
              await expect(
                store.recordAttribution(
                  applicationId,
                  attributionInput,
                  "foreign-actor",
                ),
              ).rejects.toThrow("conflicts");
              await expect(
                new PostgresMastodonRecoveryAcceptanceStore(sql).prepare(
                  applicationId,
                  {
                    requestId: randomUUID(),
                    actionId: t.action.id,
                    attributionEvidenceId: receipt.evidenceId,
                    expectedAttributionSha256: canonicalSha256(receipt),
                    reason: "Must stay diagnostic",
                    publicationAcceptanceAcknowledged: true,
                  },
                  "operator",
                ),
              ).rejects.toThrow("Recovery observation or action changed");
              const events =
                await sql`SELECT id FROM company_events WHERE application_id=${applicationId} AND aggregate_id=${receipt.evidenceId} AND event_type='evidence.recorded'`;
              expect(events).toHaveLength(1);
              const witness = await new PostgresEvidenceStore(sql).get(
                applicationId,
                receipt.evidenceId,
              );
              expect(witness?.causationId).toBe(observed.id);
              if (!witness) throw new Error("Attribution witness missing");
              for (const content of [
                {
                  ...receipt,
                  gapProvenance: {
                    ...receipt.gapProvenance,
                    providerResultId: randomUUID(),
                  },
                },
                { ...receipt, gapProvenance: undefined },
              ]) {
                const id = randomUUID();
                const forged = JSON.parse(
                  JSON.stringify({ ...content, evidenceId: id }),
                );
                await expect(
                  new PostgresEvidenceStore(sql).record({
                    ...witness,
                    id,
                    content: forged,
                    contentSha256: canonicalSha256(forged),
                  }),
                ).rejects.toMatchObject({ code: "23514" });
                expect(
                  await new PostgresEvidenceStore(sql).get(applicationId, id),
                ).toBeNull();
              }
            }
            if (source.includes("candidate")) {
              // Recorded judgments replay across mutable attempt changes; fresh ones do not.
              const prior = await sql<
                { content: unknown }[]
              >`SELECT content FROM evidence_records WHERE application_id=${applicationId} AND source='mastodon:recovery_attribution' AND causation_id=${observed.id}`;
              const receipt = prior[0]!.content as { input: unknown };
              await sql`UPDATE external_actions SET execution_attempt_count=execution_attempt_count+1 WHERE application_id=${applicationId} AND id=${t.action.id}`;
              try {
                expect(
                  await store.recordAttribution(
                    applicationId,
                    receipt.input,
                    "operator",
                  ),
                ).toEqual(receipt);
                await expect(
                  store.recordAttribution(
                    applicationId,
                    { ...(receipt.input as object), requestId: randomUUID() },
                    "operator",
                  ),
                ).rejects.toThrow("does not match");
              } finally {
                await sql`UPDATE external_actions SET execution_attempt_count=execution_attempt_count-1 WHERE application_id=${applicationId} AND id=${t.action.id}`;
              }
            }
            if (source === "gap_late") {
              const lateResult = (await t.checkpoints()).find(
                (d) => d.phase === "provider_result",
              );
              if (!lateResult) throw new Error("Missing late provider result");
              const providerSource = {
                ...observed,
                id: randomUUID(),
                providerResultId: lateResult.id,
                dispatchGapId: null,
              };
              const providerInput = MastodonReconciliationInputSchema.parse(
                Object.fromEntries(
                  Object.keys(MastodonReconciliationInputSchema.shape).map(
                    (key) => [
                      key,
                      providerSource[key as keyof typeof providerSource],
                    ],
                  ),
                ),
              );
              const providerObservation =
                await store.recordReconciliation(providerInput);
              const gapEvidence = await new PostgresEvidenceStore(sql).get(
                applicationId,
                observed.dispatchGapId!,
              );
              if (!gapEvidence) throw new Error("Missing gap evidence");
              for (const [judgmentSource, content] of [
                [
                  "mastodon:recovery_attribution",
                  {
                    observationId: providerObservation.id,
                    input: { observationId: observed.id },
                  },
                ],
                [
                  "mastodon:recovery_acceptance",
                  {
                    observationId: observed.id,
                    input: { observationId: providerObservation.id },
                  },
                ],
                ["mastodon:recovery_attribution", {}],
              ] as const) {
                const judgmentId = randomUUID();
                await expect(
                  new PostgresEvidenceStore(sql).record({
                    ...gapEvidence,
                    id: judgmentId,
                    source: judgmentSource,
                    causationId: observed.id,
                    content,
                    contentSha256: canonicalSha256(content),
                    createdBy: { kind: "human", id: "operator" },
                  }),
                ).rejects.toMatchObject({
                  code: "23514",
                  message: expect.stringContaining(
                    "Publication judgments require a scoped provider-result observation",
                  ),
                });
                expect(
                  await new PostgresEvidenceStore(sql).get(
                    applicationId,
                    judgmentId,
                  ),
                ).toBeNull();
              }
            }
            const wrongGap = {
              ...observed,
              id: randomUUID(),
              dispatchGapId: randomUUID(),
            };
            await expect(sql`INSERT INTO mastodon_reconciliation_observations
            (application_id,id,action_id,dispatch_started_id,provider_result_id,dispatch_gap_id,record,recorded_at)
            VALUES (${applicationId},${wrongGap.id},${t.action.id},${wrongGap.dispatchStartedId},NULL,${wrongGap.dispatchGapId},${sql.json(wrongGap)},${wrongGap.recordedAt})`).rejects.toMatchObject(
              { code: "23514" },
            );
            await expect(
              sql`DELETE FROM mastodon_reconciliation_observations WHERE application_id=${applicationId} AND id=${run.id}`,
            ).rejects.toMatchObject({ code: "23514" });
          }
          expect(
            (await t.checkpoints()).filter(
              (d) => d.phase === "provider_result",
            ),
          ).toHaveLength(
            source === "uncertain" || source.endsWith("_late") ? 1 : 0,
          );
          if (source !== "uncertain")
            expect(t.postStatus).not.toHaveBeenCalled();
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
          expect(t.postStatus).toHaveBeenCalledTimes(
            source === "uncertain" ? 1 : 0,
          );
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
      },
    );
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
      const forgedId = EvidenceIdSchema.parse(randomUUID());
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
