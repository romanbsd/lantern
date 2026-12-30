import type { JsonValue } from "@lantern/company-model";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { ExternalAction } from "@lantern/company-model";
import {
  CapabilityAutonomyPolicyBodySchema,
  RoadmapItemSchema,
  githubIssueCreateActionKind,
  githubIssueCreateCapability,
  githubIssueCreateAutonomyProfile,
  githubIssueWriteConnectionManifestRevision,
  githubIssueWriteConnectionProvider,
  githubIssueWriteScope,
  repositoryCiEvidenceCollectionCapability,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import {
  PostgresCapabilityAutonomyStore,
  PostgresExternalActionStore,
  PostgresGitHubIssueIntentStore,
  PostgresGitHubIssueReceiptStore,
  PostgresIntegrationConnectionStore,
  PostgresProductRoadmapDecisionStore,
  PostgresRepositoryCiEvidenceStore,
  guardApprovalInTransaction,
  type GitHubIssueDispatchStore,
} from "@lantern/db";
import { createLogger } from "@lantern/observability";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { createGitHubIssueCreateActionAdapter } from "../src/github-issue-actions.js";
import {
  ExternalActionAdapterRegistry,
  ExternalActionRuntime,
} from "../src/external-action-runtime.js";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("GitHub issue worker PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and the assigned disposable database", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  describe("GitHub issue worker PostgreSQL integration", () => {
    const schema = `lantern_github_issue_worker_${randomBytes(6).toString("hex")}`;
    const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
    const companyId = randomUUID();
    const applicationId = randomUUID();
    const foreignCompanyId = randomUUID();
    const foreignApplicationId = randomUUID();
    const bindingId = randomUUID();
    const readConnectionId = randomUUID();
    const writeConnectionId = randomUUID();
    const evidenceId = randomUUID();
    const actor = { kind: "human", id: "fixture-operator" } as const;
    const repositoryIdentity = "github://installations/71/repositories/1801";
    const secretRef = "GITHUB_ISSUE_WORKER_FIXTURE";
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" });
    const nowMs = Date.UTC(2026, 9, 20, 12, 0, 0);
    const logger = createLogger({
      service: "github-issue-worker-integration",
      level: "silent",
    });
    let setup: ReturnType<typeof postgres> | undefined;
    let sql: ReturnType<typeof postgres> | undefined;
    let actions: PostgresExternalActionStore;
    let roadmap: PostgresProductRoadmapDecisionStore;
    let autonomy: PostgresCapabilityAutonomyStore;
    let intents: PostgresGitHubIssueIntentStore;
    let receipts: PostgresGitHubIssueReceiptStore;
    let connections: PostgresIntegrationConnectionStore;
    let bindings: PostgresRepositoryCiEvidenceStore;

    beforeAll(async () => {
      setup = postgres(databaseUrl, { max: 1, prepare: false });
      await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
      await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
      await setup.unsafe("SELECT pg_advisory_lock(724651990)");
      try {
        const directory = new URL("../../db/migrations/", import.meta.url);
        const migrations = readdirSync(directory)
          .filter((name) => /^\d+.*\.sql$/.test(name))
          .sort()
          .map((name) => readFileSync(new URL(name, directory), "utf8"))
          .join("\n");
        await setup.unsafe(migrations);
      } finally {
        await setup.unsafe("SELECT pg_advisory_unlock(724651990)");
      }
      await setup`INSERT INTO companies (id, slug, name, status)
        VALUES (${companyId}, 'github-issue-worker', 'GitHub Issue Worker', 'active')`;
      await setup`INSERT INTO applications
        (id, company_id, slug, name, status, default_monthly_budget_micros)
        VALUES (${applicationId}, ${companyId}, 'github-issue-worker', 'GitHub Issue Worker', 'active', 1000000)`;
      await setup`INSERT INTO companies (id, slug, name, status)
        VALUES (${foreignCompanyId}, 'github-issue-worker-foreign', 'Foreign Fixture', 'active')`;
      await setup`INSERT INTO applications
        (id, company_id, slug, name, status, default_monthly_budget_micros)
        VALUES (${foreignApplicationId}, ${foreignCompanyId}, 'github-issue-worker-foreign', 'Foreign Fixture', 'active', 1000000)`;
      await setup`INSERT INTO application_controls
        (application_id, external_actions_enabled, publishing_enabled)
        VALUES (${applicationId}, true, true)`;
      const evidence = {
        kind: "product_metric",
        metric: "activation",
        value: 1,
      };
      await setup`INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content,
        content_sha256, confidence, sensitivity, trace_id,
        created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${evidenceId}, ${companyId}, 'metric', clock_timestamp(),
        ${setup.json(evidence)}, ${canonicalSha256(evidence)}, 0.9, 'public',
        ${randomUUID()}, 'service', 'github-issue-worker-fixture'
      )`;
      await setup`INSERT INTO integration_connections (
        id, company_id, application_id, scope, provider, display_name,
        capabilities, secret_ref, granted_scopes, account_identity,
        manifest_revision, enabled, created_by
      ) VALUES
        (${readConnectionId}, ${companyId}, ${applicationId}, 'application', 'github',
         'GitHub read', ${setup.json([repositoryCiEvidenceCollectionCapability])},
         'GITHUB_READ_FIXTURE', ${setup.json(["repo:read"])}, ${repositoryIdentity},
         'github@1.0.0', true, 'fixture'),
        (${writeConnectionId}, ${companyId}, ${applicationId}, 'application', ${githubIssueWriteConnectionProvider},
         'GitHub issue write', ${setup.json([githubIssueCreateCapability])},
         ${secretRef}, ${setup.json([githubIssueWriteScope])}, ${repositoryIdentity},
         ${githubIssueWriteConnectionManifestRevision}, true, 'fixture')`;
      await setup`INSERT INTO repository_bindings (
        id, company_id, application_id, provider, connection_id,
        repository_id, owner, name, allowed_base_branches, allowed_workflows,
        issue_project, capabilities, enabled, repository_identity,
        created_by, updated_by
      ) VALUES (
        ${bindingId}, ${companyId}, ${applicationId}, 'github', ${readConnectionId},
        '1801', 'lantern-test', 'issue-worker', ${setup.json(["main"])},
        ${setup.json([])}, NULL, ${setup.json([repositoryCiEvidenceCollectionCapability])},
        true, ${repositoryIdentity}, 'fixture', 'fixture'
      )`;

      sql = postgres(databaseUrl, {
        max: 1,
        prepare: false,
        connection: { search_path: `${schema},public` },
      });
      actions = new PostgresExternalActionStore(sql);
      roadmap = new PostgresProductRoadmapDecisionStore(sql);
      autonomy = new PostgresCapabilityAutonomyStore(sql);
      intents = new PostgresGitHubIssueIntentStore(sql);
      receipts = new PostgresGitHubIssueReceiptStore(sql);
      connections = new PostgresIntegrationConnectionStore(sql);
      bindings = new PostgresRepositoryCiEvidenceStore(sql);
      await createCurrentRoadmapItem(randomUUID());
      await activatePolicy();
    }, 120_000);

    afterAll(async () => {
      await sql?.end();
      try {
        await setup?.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
      } finally {
        await setup?.end();
      }
    });

    async function createCurrentRoadmapItem(itemId: string) {
      const item = RoadmapItemSchema.parse({
        id: itemId,
        applicationId,
        requestId: randomUUID(),
        requestSha256: "a".repeat(64),
        title: "Improve activation",
        problem: "Activation is below the expected target",
        originEvidenceId: evidenceId,
        originOpportunityId: null,
        createdBy: "fixture",
        createdAt: new Date().toISOString(),
      });
      await roadmap.createItem(item);
      const proposed = await roadmap.createDecision({
        id: randomUUID(),
        applicationId,
        roadmapItemId: itemId,
        requestId: randomUUID(),
        requestSha256: "b".repeat(64),
        action: "propose",
        citedEvidenceId: evidenceId,
        supersedesDecisionId: null,
        rationale: "Evidence supports a product improvement",
        createdBy: "fixture",
        createdAt: new Date().toISOString(),
      });
      return roadmap.createDecision({
        id: randomUUID(),
        applicationId,
        roadmapItemId: itemId,
        requestId: randomUUID(),
        requestSha256: "c".repeat(64),
        action: "commit",
        citedEvidenceId: evidenceId,
        supersedesDecisionId: proposed.decision.id,
        rationale: "Commit to the evidenced improvement",
        createdBy: "fixture",
        createdAt: new Date().toISOString(),
      });
    }

    async function activatePolicy() {
      const policy = CapabilityAutonomyPolicyBodySchema.parse({
        capability: githubIssueCreateCapability,
        actionType: githubIssueCreateActionKind,
        autonomyLevel: "propose",
        maxRiskClass: 3,
        reversibleOnly: false,
        permittedAudienceClasses: ["public"],
        maxAudienceSize: 0,
        timeWindows: null,
        maxSpendPerActionMicros: "0",
        rollingSpendCeiling: null,
        evidence: { minimumCount: 1, maxAgeSeconds: 31_622_400 },
        effectiveFrom: "2020-01-01T00:00:00.000Z",
        expiresAt: "2030-01-01T00:00:00.000Z",
      });
      const created = await autonomy.createDraft({
        applicationId,
        id: randomUUID(),
        requestId: randomUUID(),
        requestSha256: canonicalSha256({ policy, actor }),
        policy,
        policySha256: canonicalSha256(policy),
        actor,
        reason: "fixture approval policy",
        now: new Date().toISOString(),
      });
      await autonomy.activate({
        applicationId,
        revisionId: created.result.revision.id,
        expectedActiveRevisionId: null,
        requestId: randomUUID(),
        requestSha256: canonicalSha256({
          revisionId: created.result.revision.id,
        }),
        actor,
        reason: "activate fixture policy",
        now: new Date().toISOString(),
      });
    }

    async function proposeAndApprove() {
      const roadmapItemId = randomUUID();
      const committed = await createCurrentRoadmapItem(roadmapItemId);
      const input = {
        requestId: randomUUID(),
        bindingId,
        roadmapItemId,
        writeConnectionId,
        baseBranch: "main",
        title: "Activation improvement",
        body: "Describe the validated improvement.",
      };
      const action = await intents.propose(
        applicationId,
        input,
        (context) =>
          ({
            id: randomUUID(),
            type: "external_action",
            schemaVersion: "1.0.0",
            companyId: context.companyId,
            applicationId,
            createdAt: context.createdAt,
            createdBy: actor,
            traceId: randomUUID(),
            causationId: null,
            correlationId: null,
            provenance: [],
            runId: null,
            capability: githubIssueCreateCapability,
            riskClass: 3,
            status: "pending_approval",
            request: JSON.parse(JSON.stringify(context.request)) as Record<
              string,
              JsonValue
            >,
            requestSha256: context.requestSha256,
            idempotencyKey: context.idempotencyKey,
            approvalId: randomUUID(),
            providerReference: null,
          }) satisfies ExternalAction,
      );
      expect(committed.decision.action).toBe("commit");
      const approved = await actions.resolve(
        applicationId,
        action.id,
        "approved",
        actor.id,
        "verified roadmap intent and active policy",
        undefined,
        guardApprovalInTransaction,
      );
      expect(approved.status).toBe("approved");
      return action;
    }

    function transport(
      mode: "success" | "provider_failure",
      calls: string[],
      action: ExternalAction,
      hooks: {
        beforeReadback?: () => Promise<void>;
        afterPost?: () => Promise<void>;
      } = {},
    ) {
      const request = action.request as {
        content: { title: string; body: string };
      };
      const issue = {
        id: 9901,
        number: 42,
        title: request.content.title,
        body: request.content.body,
        repository_url:
          "https://api.github.com/repos/lantern-test/issue-worker",
        repository: { id: 1801 },
        performed_via_github_app: { id: 123 },
      };
      return async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        const url = new URL(String(input));
        expect(url.origin).toBe("https://api.github.com");
        const method = init?.method ?? "GET";
        calls.push(`${method} ${url.pathname}`);
        if (
          url.pathname === "/repos/lantern-test/issue-worker/installation" &&
          method === "GET"
        )
          return json({
            id: 71,
            app_id: 123,
            suspended_at: null,
            account: { login: "lantern-test" },
            permissions: { issues: "write", metadata: "read" },
          });
        if (
          url.pathname === "/app/installations/71/access_tokens" &&
          method === "POST"
        )
          return json(
            {
              token: "fixture-token",
              expires_at: new Date(nowMs + 3_600_000).toISOString(),
              repository_selection: "selected",
              permissions: { issues: "write", metadata: "read" },
              repositories: [
                {
                  id: 1801,
                  name: "issue-worker",
                  full_name: "lantern-test/issue-worker",
                  owner: { login: "lantern-test" },
                },
              ],
            },
            201,
          );
        if (
          url.pathname === "/repos/lantern-test/issue-worker" &&
          method === "GET"
        )
          return json({
            id: 1801,
            name: "issue-worker",
            full_name: "lantern-test/issue-worker",
            owner: { login: "lantern-test" },
            default_branch: "main",
          });
        if (
          url.pathname === "/repos/lantern-test/issue-worker/issues" &&
          method === "POST"
        ) {
          expect(JSON.parse(String(init?.body))).toEqual({
            title: issue.title,
            body: issue.body,
          });
          if (mode === "provider_failure")
            return json({ message: "private body" }, 502);
          await hooks.afterPost?.();
          return json(issue, 201);
        }
        if (
          url.pathname === "/repos/lantern-test/issue-worker/issues/42" &&
          method === "GET"
        ) {
          await hooks.beforeReadback?.();
          return json(issue);
        }
        throw new Error(
          `Unexpected closed integration request ${method} ${url.pathname}`,
        );
      };
    }

    function json(value: unknown, status = 200) {
      return new Response(JSON.stringify(value), {
        status,
        headers: { "content-type": "application/json" },
      });
    }

    async function execute(
      actionId: string,
      fetchImpl: typeof fetch,
      dispatch: GitHubIssueDispatchStore = intents,
    ): Promise<{ firstDrain: boolean; secondDrain: boolean }> {
      const adapter = createGitHubIssueCreateActionAdapter({
        bindings,
        connections,
        dispatch,
        environment: {
          [secretRef]: JSON.stringify({
            appId: "123",
            privateKey: privateKeyPem,
          }),
        },
        fetchImpl,
        now: () => nowMs,
        receipts,
        logger,
      });
      const registry = new ExternalActionAdapterRegistry();
      registry.register(githubIssueCreateCapability, adapter, {
        policyAdmission: githubIssueCreateAutonomyProfile,
        retryAfterExpiredLease: false,
        shutdownSafe: false,
      });
      const runtime = new ExternalActionRuntime(actions, registry, logger, {
        pollIntervalMs: 10_000,
        leaseDurationMs: 60_000,
        executionTimeoutMs: 15_000,
        maxAttempts: 3,
      });
      const [before] = await sql!<
        { status: string }[]
      >`SELECT status FROM external_actions WHERE application_id = ${applicationId} AND id = ${actionId}`;
      expect(before?.status).toBe("approved");
      const firstDrain = await runtime.drainOnce();
      const secondDrain = await runtime.drainOnce();
      runtime.stop();
      return { firstDrain, secondDrain };
    }

    it("executes one approved proposal through the worker, immutable receipt, and known-ID readback", async () => {
      const action = await proposeAndApprove();
      const calls: string[] = [];
      const request = action.request as {
        content: {
          bindingId: string;
          roadmapItemId: string;
          contentSha256: string;
          title: string;
          body: string;
        };
        repository: { repositoryIdentity: string };
      };
      const expectedEffect = {
        schemaVersion: "1.0.0",
        applicationId,
        bindingId: request.content.bindingId,
        roadmapItemId: request.content.roadmapItemId,
        repositoryIdentity: request.repository.repositoryIdentity,
        requestSha256: action.requestSha256,
        contentSha256: request.content.contentSha256,
        issueId: "9901",
        issueNumber: 42,
      };
      let receiptObservedAtReadback:
        | { evidence_id: string; dispatch_lease_id: string; recorded_at: Date }
        | undefined;
      let fenceObservedAtReadback:
        | {
            dispatch_started_at: Date | null;
            dispatch_action_id: string | null;
            dispatch_lease_id: string | null;
            dispatch_request_sha256: string | null;
            attempt_count: number;
          }
        | undefined;
      const beforeReadback = async () => {
        const [persisted] = await sql!<
          {
            application_id: string;
            action_id: string;
            company_id: string;
            binding_id: string;
            roadmap_item_id: string;
            dispatch_lease_id: string;
            request_sha256: string;
            evidence_id: string;
            recorded_at: Date;
            effect: unknown;
            evidence_company_id: string;
            evidence_content: unknown;
            evidence_content_sha256: string;
          }[]
        >`
          SELECT receipt.application_id::text, receipt.action_id::text,
                 receipt.company_id::text, receipt.binding_id::text,
                 receipt.roadmap_item_id::text, receipt.dispatch_lease_id::text,
                 receipt.request_sha256, receipt.evidence_id::text,
                 receipt.recorded_at, receipt.effect,
                 evidence.company_id::text AS evidence_company_id,
                 evidence.content AS evidence_content,
                 evidence.content_sha256 AS evidence_content_sha256
            FROM github_issue_receipts receipt
            JOIN evidence_records evidence
              ON evidence.application_id = receipt.application_id
             AND evidence.id = receipt.evidence_id
           WHERE receipt.application_id = ${applicationId}
             AND receipt.action_id = ${action.id}`;
        expect(persisted).toBeDefined();
        expect(persisted).toMatchObject({
          application_id: applicationId,
          action_id: action.id,
          company_id: companyId,
          binding_id: request.content.bindingId,
          roadmap_item_id: request.content.roadmapItemId,
          request_sha256: action.requestSha256,
          evidence_company_id: companyId,
          effect: expectedEffect,
        });
        const expectedEvidenceContent = {
          schemaVersion: "1.0.0",
          kind: "github_issue_confirmed_effect",
          actionId: action.id,
          dispatchLeaseId: persisted?.dispatch_lease_id,
          effect: expectedEffect,
        };
        expect(persisted?.evidence_content).toEqual(expectedEvidenceContent);
        expect(persisted?.evidence_content_sha256).toBe(
          canonicalSha256(expectedEvidenceContent),
        );
        receiptObservedAtReadback = persisted;
        const [fenceAtReadback] = await sql!<
          {
            dispatch_started_at: Date | null;
            dispatch_action_id: string | null;
            dispatch_lease_id: string | null;
            dispatch_request_sha256: string | null;
            attempt_count: number;
          }[]
        >`
          SELECT intent.dispatch_started_at, intent.dispatch_action_id::text,
                 intent.dispatch_lease_id::text, intent.dispatch_request_sha256,
                 action.execution_attempt_count AS attempt_count
            FROM github_issue_intents intent
            JOIN external_actions action
              ON action.application_id = intent.application_id
             AND action.id = intent.active_action_id
           WHERE intent.application_id = ${applicationId}
             AND intent.active_action_id = ${action.id}`;
        fenceObservedAtReadback = fenceAtReadback;
        expect(fenceAtReadback).toMatchObject({
          dispatch_started_at: expect.any(Date),
          dispatch_action_id: action.id,
          dispatch_request_sha256: action.requestSha256,
          attempt_count: 1,
        });
        expect(fenceAtReadback?.dispatch_lease_id).toBe(
          persisted?.dispatch_lease_id,
        );
        const dispatchEvents = await sql!<{ count: number }[]>`
          SELECT count(*)::int AS count FROM company_events
           WHERE application_id = ${applicationId} AND aggregate_id = ${action.id}
             AND event_type = 'github_issue.dispatch_started'`;
        expect(dispatchEvents).toEqual([{ count: 1 }]);
      };
      const drainOutcome = await execute(
        action.id,
        transport("success", calls, action, { beforeReadback }),
      );
      expect(drainOutcome).toEqual({ firstDrain: true, secondDrain: false });
      expect(receiptObservedAtReadback).toBeDefined();
      const [row] = await sql!<
        {
          status: string;
          provider_reference: string | null;
          request_sha256: string;
          approved_request_sha256: string;
          approval_id: string;
          request: unknown;
          response: unknown;
        }[]
      >`
        SELECT status, provider_reference, request_sha256, approved_request_sha256, approval_id::text, request, response FROM external_actions
         WHERE application_id = ${applicationId} AND id = ${action.id}`;
      expect(row).toEqual({
        status: "succeeded",
        provider_reference:
          "https://github.com/lantern-test/issue-worker/issues/42",
        request_sha256: action.requestSha256,
        approved_request_sha256: action.requestSha256,
        approval_id: action.approvalId,
        request: action.request,
        response: {
          confirmedEffect: expectedEffect,
          receipt: {
            evidenceId: receiptObservedAtReadback?.evidence_id,
            recordedAt: receiptObservedAtReadback?.recorded_at.toISOString(),
          },
        },
      });
      const receiptRows = await sql!<
        {
          issue_number: string;
          issue_id: string;
          evidence_id: string;
          dispatch_lease_id: string;
          request_sha256: string;
          recorded_at: Date;
          count: number;
        }[]
      >`
        SELECT effect->>'issueNumber' AS issue_number, effect->>'issueId' AS issue_id,
               evidence_id::text, dispatch_lease_id::text, request_sha256,
               recorded_at,
               count(*) OVER ()::int AS count
          FROM github_issue_receipts WHERE application_id = ${applicationId} AND action_id = ${action.id}`;
      expect(receiptRows).toHaveLength(1);
      expect(receiptRows[0]).toMatchObject({
        issue_number: "42",
        issue_id: "9901",
        request_sha256: action.requestSha256,
        count: 1,
      });
      expect(receiptRows[0]?.evidence_id).toBe(
        receiptObservedAtReadback?.evidence_id,
      );
      expect(receiptRows[0]?.dispatch_lease_id).toBe(
        receiptObservedAtReadback?.dispatch_lease_id,
      );
      expect(receiptRows[0]?.recorded_at.toISOString()).toBe(
        receiptObservedAtReadback?.recorded_at.toISOString(),
      );
      const [fence] = await sql!<
        {
          dispatch_started_at: Date | null;
          dispatch_action_id: string | null;
          dispatch_lease_id: string | null;
          dispatch_request_sha256: string | null;
          attempt_count: number;
        }[]
      >`
        SELECT intent.dispatch_started_at, intent.dispatch_action_id::text,
               intent.dispatch_lease_id::text, intent.dispatch_request_sha256,
               action.execution_attempt_count AS attempt_count
          FROM github_issue_intents intent
          JOIN external_actions action
            ON action.application_id = intent.application_id
           AND action.id = intent.active_action_id
         WHERE intent.application_id = ${applicationId}
           AND intent.active_action_id = ${action.id}`;
      expect(fence).toMatchObject({
        dispatch_action_id: action.id,
        dispatch_lease_id: receiptObservedAtReadback?.dispatch_lease_id,
        dispatch_request_sha256: action.requestSha256,
        dispatch_started_at: expect.any(Date),
      });
      expect(fence).toEqual(fenceObservedAtReadback);
      expect(
        calls.filter(
          (call) => call === "POST /repos/lantern-test/issue-worker/issues",
        ),
      ).toHaveLength(1);
      expect(
        calls.filter(
          (call) => call === "GET /repos/lantern-test/issue-worker/issues/42",
        ),
      ).toHaveLength(1);
      const eventRows = await sql!<
        { event_type: string; payload: Record<string, unknown> }[]
      >`
        SELECT event_type, payload FROM company_events WHERE application_id = ${applicationId}
          AND aggregate_id = ${action.id} ORDER BY event_type`;
      const approvalEvent = eventRows.filter(
        (row) => row.event_type === "github_issue.approval_admitted",
      );
      const dispatchEvent = eventRows.filter(
        (row) => row.event_type === "github_issue.dispatch_started",
      );
      const receiptEvent = eventRows.filter(
        (row) => row.event_type === "github_issue.confirmed_effect_recorded",
      );
      expect(approvalEvent).toHaveLength(1);
      expect(dispatchEvent).toHaveLength(1);
      expect(receiptEvent).toHaveLength(1);
      expect(dispatchEvent[0]?.payload).toMatchObject({
        actionId: action.id,
        requestSha256: action.requestSha256,
        dispatchLeaseId: receiptObservedAtReadback?.dispatch_lease_id,
        attempt: 1,
        evidenceIds: expect.arrayContaining([evidenceId]),
      });
      expect(receiptEvent[0]?.payload).toMatchObject({
        actionId: action.id,
        dispatchLeaseId: receiptObservedAtReadback?.dispatch_lease_id,
        requestSha256: action.requestSha256,
        evidenceId: receiptRows[0]?.evidence_id,
        effectSha256: canonicalSha256(expectedEffect),
      });
      expect(approvalEvent[0]?.payload).toMatchObject({
        actionId: action.id,
        requestSha256: action.requestSha256,
        evidenceIds: expect.arrayContaining([evidenceId]),
      });
      const approvalRows = await sql!<
        { status: string; request_sha256: string; external_action_id: string }[]
      >`
        SELECT status, request_sha256, external_action_id::text
          FROM external_action_approvals
         WHERE application_id = ${applicationId} AND id = ${action.approvalId}`;
      expect(approvalRows).toEqual([
        {
          status: "approved",
          request_sha256: action.requestSha256,
          external_action_id: action.id,
        },
      ]);
      expect(await receipts.get(foreignApplicationId, action.id)).toBeNull();
      const foreignCount = await sql!<{ receipts: number; evidence: number }[]>`
        SELECT
          (SELECT count(*)::int FROM github_issue_receipts WHERE application_id = ${foreignApplicationId}) AS receipts,
          (SELECT count(*)::int FROM evidence_records WHERE application_id = ${foreignApplicationId}) AS evidence`;
      expect(foreignCount).toEqual([{ receipts: 0, evidence: 0 }]);
      expect(calls.filter((call) => call.includes("/issues/"))).toEqual([
        "GET /repos/lantern-test/issue-worker/issues/42",
      ]);
      expect(
        await sql!`SELECT count(*)::int AS count FROM github_issue_receipts WHERE application_id = ${applicationId} AND action_id = ${action.id}`,
      ).toMatchObject([{ count: 1 }]);
      expect(
        await sql!`SELECT count(*)::int AS count FROM evidence_records WHERE application_id = ${applicationId} AND id = ${receiptRows[0]!.evidence_id}`,
      ).toMatchObject([{ count: 1 }]);
    });

    it("retains the confirmed receipt and refuses broadened current write authorization", async () => {
      const action = await proposeAndApprove();
      const calls: string[] = [];
      const request = action.request as {
        content: {
          bindingId: string;
          roadmapItemId: string;
          contentSha256: string;
        };
        repository: { repositoryIdentity: string };
      };
      const expectedEffect = {
        schemaVersion: "1.0.0",
        applicationId,
        bindingId: request.content.bindingId,
        roadmapItemId: request.content.roadmapItemId,
        repositoryIdentity: request.repository.repositoryIdentity,
        requestSha256: action.requestSha256,
        contentSha256: request.content.contentSha256,
        issueId: "9901",
        issueNumber: 42,
      };
      let drainOutcome:
        { firstDrain: boolean; secondDrain: boolean } | undefined;
      try {
        drainOutcome = await execute(
          action.id,
          transport("success", calls, action, {
            afterPost: async () => {
              const [broadened] = await sql!<
                { capabilities: string[]; granted_scopes: string[] }[]
              >`
                UPDATE integration_connections
                   SET capabilities = capabilities || ${sql!.json(["repository:admin"])},
                       granted_scopes = granted_scopes || ${sql!.json(["issues:read"])}
                 WHERE application_id = ${applicationId}
                   AND id = ${writeConnectionId}
                RETURNING capabilities, granted_scopes`;
              expect(broadened).toEqual({
                capabilities: [githubIssueCreateCapability, "repository:admin"],
                granted_scopes: [githubIssueWriteScope, "issues:read"],
              });
            },
          }),
        );
      } finally {
        await sql!`
          UPDATE integration_connections
             SET capabilities = ${sql!.json([githubIssueCreateCapability])},
                 granted_scopes = ${sql!.json([githubIssueWriteScope])}
           WHERE application_id = ${applicationId}
             AND id = ${writeConnectionId}`;
      }
      expect(drainOutcome).toEqual({ firstDrain: true, secondDrain: false });
      expect(
        calls.filter(
          (call) => call === "POST /repos/lantern-test/issue-worker/issues",
        ),
      ).toHaveLength(1);
      expect(
        calls.filter(
          (call) => call === "POST /app/installations/71/access_tokens",
        ),
      ).toHaveLength(1);
      expect(
        calls.some(
          (call) => call === "GET /repos/lantern-test/issue-worker/issues/42",
        ),
      ).toBe(false);

      const [row] = await sql!<
        {
          status: string;
          last_error_code: string | null;
          request_sha256: string;
          approved_request_sha256: string;
          approval_id: string;
          request: unknown;
        }[]
      >`
        SELECT status, last_error_code, request_sha256, approved_request_sha256,
               approval_id::text, request
          FROM external_actions
         WHERE application_id = ${applicationId} AND id = ${action.id}`;
      expect(row).toEqual({
        status: "reconciling",
        last_error_code: "readback_authorization_failed",
        request_sha256: action.requestSha256,
        approved_request_sha256: action.requestSha256,
        approval_id: action.approvalId,
        request: action.request,
      });

      const receiptRows = await sql!<
        {
          evidence_id: string;
          dispatch_lease_id: string;
          request_sha256: string;
          effect: unknown;
          evidence_content: unknown;
          evidence_content_sha256: string;
        }[]
      >`
        SELECT receipt.evidence_id::text, receipt.dispatch_lease_id::text,
               receipt.request_sha256, receipt.effect,
               evidence.content AS evidence_content,
               evidence.content_sha256 AS evidence_content_sha256
          FROM github_issue_receipts receipt
          JOIN evidence_records evidence
            ON evidence.application_id = receipt.application_id
           AND evidence.id = receipt.evidence_id
         WHERE receipt.application_id = ${applicationId}
           AND receipt.action_id = ${action.id}`;
      expect(receiptRows).toHaveLength(1);
      const evidenceContent = {
        schemaVersion: "1.0.0",
        kind: "github_issue_confirmed_effect",
        actionId: action.id,
        dispatchLeaseId: receiptRows[0]?.dispatch_lease_id,
        effect: expectedEffect,
      };
      expect(receiptRows[0]).toMatchObject({
        request_sha256: action.requestSha256,
        effect: expectedEffect,
        evidence_content: evidenceContent,
        evidence_content_sha256: canonicalSha256(evidenceContent),
      });

      const [fence] = await sql!<
        {
          dispatch_started_at: Date | null;
          dispatch_action_id: string | null;
          dispatch_lease_id: string | null;
          dispatch_request_sha256: string | null;
          attempt_count: number;
        }[]
      >`
        SELECT intent.dispatch_started_at, intent.dispatch_action_id::text,
               intent.dispatch_lease_id::text, intent.dispatch_request_sha256,
               action.execution_attempt_count AS attempt_count
          FROM github_issue_intents intent
          JOIN external_actions action
            ON action.application_id = intent.application_id
           AND action.id = intent.active_action_id
         WHERE intent.application_id = ${applicationId}
           AND intent.active_action_id = ${action.id}`;
      expect(fence).toMatchObject({
        dispatch_started_at: expect.any(Date),
        dispatch_action_id: action.id,
        dispatch_lease_id: receiptRows[0]?.dispatch_lease_id,
        dispatch_request_sha256: action.requestSha256,
        attempt_count: 1,
      });
      const events = await sql!<{ event_type: string }[]>`
        SELECT event_type FROM company_events
         WHERE application_id = ${applicationId} AND aggregate_id = ${action.id}`;
      expect(
        events.filter(
          (event) => event.event_type === "github_issue.dispatch_started",
        ),
      ).toHaveLength(1);
      expect(
        events.filter(
          (event) =>
            event.event_type === "github_issue.confirmed_effect_recorded",
        ),
      ).toHaveLength(1);
      expect(
        await sql!`SELECT count(*)::int AS count FROM github_issue_receipts WHERE application_id = ${applicationId} AND action_id = ${action.id}`,
      ).toEqual([{ count: 1 }]);
    });

    it("rechecks the actual dispatch guard after a valid worker claim and does not POST when revoked", async () => {
      const action = await proposeAndApprove();
      const calls: string[] = [];
      let drainOutcome:
        { firstDrain: boolean; secondDrain: boolean } | undefined;
      const guardedDispatch: GitHubIssueDispatchStore = {
        async beginDispatch(input) {
          await sql!`UPDATE application_controls SET publishing_enabled = false WHERE application_id = ${applicationId}`;
          return intents.beginDispatch(input);
        },
      };
      try {
        drainOutcome = await execute(
          action.id,
          transport("success", calls, action),
          guardedDispatch,
        );
        const [row] = await sql!<
          { status: string; last_error_code: string | null }[]
        >`
          SELECT status, last_error_code FROM external_actions WHERE application_id = ${applicationId} AND id = ${action.id}`;
        expect(row).toEqual({
          status: "failed",
          last_error_code: "dispatch_not_authorized",
        });
        expect(drainOutcome).toEqual({ firstDrain: true, secondDrain: false });
        expect(
          calls.filter(
            (call) => call === "POST /repos/lantern-test/issue-worker/issues",
          ),
        ).toHaveLength(0);
        expect(
          await sql!`SELECT 1 FROM github_issue_receipts WHERE application_id = ${applicationId} AND action_id = ${action.id}`,
        ).toHaveLength(0);
        expect(
          await sql!`SELECT 1 FROM evidence_records WHERE application_id = ${applicationId} AND source = 'github:issue_confirmed_effect' AND content->>'actionId' = ${action.id}`,
        ).toHaveLength(0);
        const [fence] = await sql!<
          {
            dispatch_started_at: Date | null;
            dispatch_action_id: string | null;
            dispatch_lease_id: string | null;
            dispatch_request_sha256: string | null;
          }[]
        >`
          SELECT dispatch_started_at, dispatch_action_id::text,
                 dispatch_lease_id::text, dispatch_request_sha256
            FROM github_issue_intents
           WHERE application_id = ${applicationId} AND active_action_id = ${action.id}`;
        expect(fence).toEqual({
          dispatch_started_at: null,
          dispatch_action_id: null,
          dispatch_lease_id: null,
          dispatch_request_sha256: null,
        });
        expect(
          await sql!`SELECT count(*)::int AS count FROM company_events WHERE application_id = ${applicationId} AND aggregate_id = ${action.id} AND event_type = 'github_issue.dispatch_started'`,
        ).toMatchObject([{ count: 0 }]);
        expect(
          await sql!`SELECT count(*)::int AS count FROM company_events WHERE application_id = ${applicationId} AND aggregate_id = ${action.id} AND event_type = 'github_issue.confirmed_effect_recorded'`,
        ).toMatchObject([{ count: 0 }]);
      } finally {
        await sql!`UPDATE application_controls SET publishing_enabled = true WHERE application_id = ${applicationId}`;
      }
    });

    it("persists reconciling state and makes exactly one POST when provider outcome is ambiguous", async () => {
      const action = await proposeAndApprove();
      const calls: string[] = [];
      const drainOutcome = await execute(
        action.id,
        transport("provider_failure", calls, action),
      );
      expect(drainOutcome).toEqual({ firstDrain: true, secondDrain: false });
      const [row] = await sql!<
        { status: string; last_error_code: string | null }[]
      >`
        SELECT status, last_error_code FROM external_actions WHERE application_id = ${applicationId} AND id = ${action.id}`;
      expect(row).toEqual({
        status: "reconciling",
        last_error_code: "github_write_provider_rejected",
      });
      expect(
        calls.filter(
          (call) => call === "POST /repos/lantern-test/issue-worker/issues",
        ),
      ).toHaveLength(1);
      expect(calls.some((call) => call.includes("/issues/42"))).toBe(false);
      expect(
        await sql!`SELECT 1 FROM github_issue_receipts WHERE application_id = ${applicationId} AND action_id = ${action.id}`,
      ).toHaveLength(0);
      expect(
        await sql!`SELECT 1 FROM evidence_records WHERE application_id = ${applicationId} AND source = 'github:issue_confirmed_effect' AND content->>'actionId' = ${action.id}`,
      ).toHaveLength(0);
      const [fence] = await sql!<
        {
          dispatch_started_at: Date | null;
          dispatch_action_id: string | null;
          dispatch_lease_id: string | null;
          dispatch_request_sha256: string | null;
        }[]
      >`
        SELECT dispatch_started_at, dispatch_action_id::text,
               dispatch_lease_id::text, dispatch_request_sha256
          FROM github_issue_intents
         WHERE application_id = ${applicationId} AND active_action_id = ${action.id}`;
      expect(fence).toMatchObject({
        dispatch_started_at: expect.any(Date),
        dispatch_action_id: action.id,
        dispatch_request_sha256: action.requestSha256,
      });
      expect(fence?.dispatch_lease_id).toMatch(/^[0-9a-f-]{36}$/);
      const [attempt] = await sql!<{ execution_attempt_count: number }[]>`
        SELECT execution_attempt_count FROM external_actions
         WHERE application_id = ${applicationId} AND id = ${action.id}`;
      expect(attempt?.execution_attempt_count).toBe(1);
      expect(
        await sql!`SELECT count(*)::int AS count FROM company_events WHERE application_id = ${applicationId} AND aggregate_id = ${action.id} AND event_type = 'github_issue.dispatch_started'`,
      ).toMatchObject([{ count: 1 }]);
      const events = await sql!<{ event_type: string }[]>`
        SELECT event_type FROM company_events WHERE application_id = ${applicationId} AND aggregate_id = ${action.id}`;
      expect(events.map((row) => row.event_type)).toContain(
        "external_action.reconciling",
      );
    });
  });
}
