import { sqlFixtureDatabase } from "../../../test-support/sql-fixture-database.js";
import { ApplicationIdSchema, IdempotencyKeySchema } from "@lantern/contracts";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { Writable } from "node:stream";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ExternalAction } from "@lantern/company-model";
import {
  CapabilityAutonomyPolicyBodySchema,
  RoadmapItemSchema,
  githubIssueCreateActionKind,
  githubIssueCreateCapability,
  repositoryCiEvidenceCollectionCapability,
} from "@lantern/contracts";
import {
  ExternalActionApprovalStateError,
  PostgresApplicationStore,
  PostgresAssetApprovalStore,
  PostgresAuditStore,
  PostgresCapabilityAutonomyStore,
  PostgresExternalActionStore,
  PostgresGitHubIssueIntentStore,
  PostgresGitHubIssueReceiptStore,
  PostgresProductRoadmapDecisionStore,
  GitHubIssueDispatchStateError,
  GitHubIssueReceiptConflictError,
  canonicalSha256,
  type DatabaseClient,
} from "@lantern/db";
import {
  buildGitHubIssueContent,
  buildGitHubIssueCreateActionRequest,
  gitHubIssueCreateRequestSha256,
} from "@lantern/core";
import { ApprovalCommandService } from "../src/approval-command-service.js";
import { createApp } from "../src/app.js";
import type { ExternalActionCommandStore } from "../src/operator-command-types.js";
import { createLogger } from "@lantern/observability";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("GitHub issue server consumer PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_github_server_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
  const companyId = randomUUID();
  const applicationId = ApplicationIdSchema.parse(randomUUID());
  const foreignCompanyId = randomUUID();
  const foreignApplicationId = ApplicationIdSchema.parse(randomUUID());
  const evidenceId = randomUUID();
  const bindingId = randomUUID();
  const readConnectionId = randomUUID();
  const writeConnectionId = randomUUID();
  const roadmapItemId = randomUUID();
  const secondRoadmapItemId = randomUUID();
  const databaseFaultRoadmapItemId = randomUUID();
  const repositoryIdentity = "github://installations/920/repositories/1801";
  const serviceSecret = "github-server-integration-secret-32-characters";
  const serviceId = "github-server-integration";
  const operator = {
    session: { id: "session-integration", userId: "operator-integration" },
    user: {
      id: "operator-integration",
      email: "operator@example.test",
      name: "Integration Operator",
    },
  };
  const input = (itemId: string, requestId: string) => ({
    requestId,
    bindingId,
    roadmapItemId: itemId,
    writeConnectionId,
    baseBranch: "main",
    title: "Improve activation guidance",
    body: "Clarify the first activation step for new users.",
  });

  let setup: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;
  let application: ReturnType<typeof createApp>;
  let externalActions: PostgresExternalActionStore;
  const logLines: string[] = [];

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

    await setup`
      INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, 'github-server', 'GitHub Server', 'active')
    `;
    await setup`
      INSERT INTO applications
        (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
        (${applicationId}, ${companyId}, 'github-server', 'GitHub Server', 'active', 1000000)
    `;
    await setup`
      INSERT INTO application_controls
        (application_id, external_actions_enabled, publishing_enabled)
      VALUES (${applicationId}, true, true)
    `;
    await setup`
      INSERT INTO companies (id, slug, name, status)
      VALUES (${foreignCompanyId}, 'github-server-foreign', 'Foreign GitHub Server', 'active')
    `;
    await setup`
      INSERT INTO applications
        (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
        (${foreignApplicationId}, ${foreignCompanyId}, 'github-server-foreign', 'Foreign GitHub Server', 'active', 1000000)
    `;
    await setup`
      INSERT INTO application_controls
        (application_id, external_actions_enabled, publishing_enabled)
      VALUES (${foreignApplicationId}, true, true)
    `;
    const evidence = { kind: "product_metric", metric: "activation", value: 1 };
    await setup`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content,
        content_sha256, confidence, sensitivity, trace_id,
        created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${evidenceId}, ${companyId}, 'metric',
        clock_timestamp(), ${setup.json(evidence)}, ${canonicalSha256(evidence)},
        0.9, 'public', ${randomUUID()}, 'service', 'github-server-fixture'
      )
    `;
    await setup`
      INSERT INTO integration_connections (
        id, company_id, application_id, scope, provider, display_name,
        capabilities, secret_ref, granted_scopes, account_identity,
        manifest_revision, enabled, created_by
      ) VALUES
        (${readConnectionId}, ${companyId}, ${applicationId}, 'application',
         'github', 'GitHub read', ${setup.json([repositoryCiEvidenceCollectionCapability])},
         'GITHUB_READ_TOKEN', ${setup.json(["repo:read"])}, ${repositoryIdentity},
         'github@1.0.0', true, 'fixture'),
        (${writeConnectionId}, ${companyId}, ${applicationId}, 'application',
         'github_issue_write', 'GitHub issue write', ${setup.json([githubIssueCreateCapability])},
         'GITHUB_WRITE_TOKEN', ${setup.json(["issues:write"])}, ${repositoryIdentity},
         'github-issue-write.v1', true, 'fixture')
    `;
    await setup`
      INSERT INTO repository_bindings (
        id, company_id, application_id, provider, connection_id,
        repository_id, owner, name, allowed_base_branches, allowed_workflows,
        issue_project, capabilities, enabled, repository_identity,
        created_by, updated_by
      ) VALUES (
        ${bindingId}, ${companyId}, ${applicationId}, 'github', ${readConnectionId},
        '1801', 'lantern-test', 'issue-server', ${setup.json(["main"])},
        ${setup.json([])}, NULL, ${setup.json([repositoryCiEvidenceCollectionCapability])},
        true, ${repositoryIdentity}, 'fixture', 'fixture'
      )
    `;

    sql = postgres(databaseUrl, {
      max: 12,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    const roadmap = new PostgresProductRoadmapDecisionStore(sql);
    await createCommittedRoadmapItem(roadmap, roadmapItemId);
    await createCommittedRoadmapItem(roadmap, secondRoadmapItemId);
    await createCommittedRoadmapItem(roadmap, databaseFaultRoadmapItemId);
    await activatePolicy(new PostgresCapabilityAutonomyStore(sql));
    externalActions = new PostgresExternalActionStore(sql);

    const database: DatabaseClient = sqlFixtureDatabase(sql);
    const logger = createLogger({
      service: "github-server-integration",
      level: "debug",
      destination: new Writable({
        write(
          chunk: Buffer,
          _encoding: BufferEncoding,
          callback: (error?: Error | null) => void,
        ) {
          logLines.push(chunk.toString());
          callback();
        },
      }),
    });
    application = createApp({
      database,
      audit: new PostgresAuditStore(sql),
      logger,
      payloadCommandSecrets: [serviceSecret],
      payloadServiceId: serviceId,
      sessionResolver: async () => operator,
      trustedOrigins: ["https://trusted.example"],
    });
  }, 30_000);

  afterAll(async () => {
    // beforeAll can fail during staged database setup, so clean up whichever
    // connections were successfully established.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (sql) await sql.end();
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (setup) {
      await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
      await setup.end();
    }
  });

  async function createCommittedRoadmapItem(
    roadmap: PostgresProductRoadmapDecisionStore,
    itemId: string,
  ) {
    const item = RoadmapItemSchema.parse({
      id: itemId,
      applicationId,
      requestId: IdempotencyKeySchema.parse(randomUUID()),
      requestSha256: "a".repeat(64),
      title: "Improve activation guidance",
      problem: "New users miss the first activation step",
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
      requestId: IdempotencyKeySchema.parse(randomUUID()),
      requestSha256: "b".repeat(64),
      action: "propose",
      citedEvidenceId: evidenceId,
      supersedesDecisionId: null,
      rationale: "Evidence supports a bounded improvement",
      createdBy: "fixture",
      createdAt: new Date().toISOString(),
    });
    await roadmap.createDecision({
      id: randomUUID(),
      applicationId,
      roadmapItemId: itemId,
      requestId: IdempotencyKeySchema.parse(randomUUID()),
      requestSha256: "c".repeat(64),
      action: "commit",
      citedEvidenceId: evidenceId,
      supersedesDecisionId: proposed.decision.id,
      rationale: "Commit to the evidenced improvement",
      createdBy: "fixture",
      createdAt: new Date().toISOString(),
    });
  }

  async function activatePolicy(autonomy: PostgresCapabilityAutonomyStore) {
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
    const actor = { kind: "human" as const, id: "fixture-operator" };
    const reason = "fixture policy for human-approved GitHub proposals";
    const draft = await autonomy.createDraft({
      applicationId,
      id: randomUUID(),
      requestId: IdempotencyKeySchema.parse(randomUUID()),
      requestSha256: canonicalSha256({ policy, actor, reason }),
      policy,
      policySha256: canonicalSha256(policy),
      actor,
      reason,
      now: new Date().toISOString(),
    });
    await autonomy.activate({
      applicationId,
      revisionId: draft.result.revision.id,
      expectedActiveRevisionId: null,
      requestId: IdempotencyKeySchema.parse(randomUUID()),
      requestSha256: canonicalSha256({
        revisionId: draft.result.revision.id,
      }),
      actor,
      reason,
      now: new Date().toISOString(),
    });
  }

  async function relay(
    targetApplicationId: string,
    proposal: ReturnType<typeof input>,
  ) {
    return request(application)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${serviceSecret}`)
      .set("x-lantern-service-id", serviceId)
      .send({
        actor: { id: "payload-operator:72" },
        command: {
          type: "github_issue_create.propose",
          applicationId: targetApplicationId,
          input: proposal,
        },
      });
  }

  async function counts(scopedApplicationId: string = applicationId) {
    const [row] = await sql<
      {
        actions: number;
        approvals: number;
        intents: number;
        admitted: number;
        audits: number;
      }[]
    >`
      SELECT
        (SELECT count(*)::int FROM external_actions WHERE application_id = ${scopedApplicationId}) AS actions,
        (SELECT count(*)::int FROM external_action_approvals WHERE application_id = ${scopedApplicationId}) AS approvals,
        (SELECT count(*)::int FROM github_issue_intents WHERE application_id = ${scopedApplicationId}) AS intents,
        (SELECT count(*)::int FROM company_events WHERE application_id = ${scopedApplicationId} AND event_type = 'github_issue.proposal_admitted') AS admitted,
        (SELECT count(*)::int FROM audit_events WHERE application_id = ${scopedApplicationId} AND event_type = 'github_issue.proposed') AS audits
    `;
    return row;
  }

  describe("authoritative GitHub issue server consumers", () => {
    it("relays and approves one proposal, records its local dispatch receipt, replays history, and refuses conflicts", async () => {
      const proposal = input(roadmapItemId, "github-proposal-request-001");
      const first = await relay(applicationId.toUpperCase(), proposal);
      expect(first.status).toBe(200);
      const action = first.body.result as ExternalAction;
      expect(action).toMatchObject({
        applicationId,
        companyId,
        createdBy: { kind: "human", id: "payload-operator:72" },
        riskClass: 3,
        runId: null,
        status: "pending_approval",
      });
      const [fixtureSnapshot] = await sql<
        {
          decision_id: string;
          decision_request_sha256: string;
          cited_evidence_id: string;
          policy_version: string;
          binding_version: number;
          read_connection_id: string;
          repository_identity: string;
          owner: string;
          name: string;
          write_connection_version: number;
          account_identity: string;
        }[]
      >`
        SELECT decision.id::text AS decision_id,
               decision.request_sha256 AS decision_request_sha256,
               decision.cited_evidence_id::text AS cited_evidence_id,
               decision.specification->>'policyVersion' AS policy_version,
               binding.version AS binding_version,
               binding.connection_id::text AS read_connection_id,
               binding.repository_identity,
               binding.owner,
               binding.name,
               write_connection.version AS write_connection_version,
               write_connection.account_identity
          FROM product_roadmap_decisions decision
          JOIN repository_bindings binding
            ON binding.application_id = decision.application_id
           AND binding.id = ${bindingId}
          JOIN integration_connections write_connection
            ON write_connection.application_id = decision.application_id
           AND write_connection.id = ${writeConnectionId}
         WHERE decision.application_id = ${applicationId}
           AND decision.roadmap_item_id = ${roadmapItemId}
           AND decision.action = 'commit'
           AND decision.verdict = 'accepted'
           AND NOT EXISTS (
             SELECT 1
               FROM product_roadmap_decisions newer
              WHERE newer.application_id = decision.application_id
                AND newer.supersedes_decision_id = decision.id
                AND newer.verdict = 'accepted'
           )
      `;
      expect(fixtureSnapshot).toBeDefined();
      const expectedRequest = buildGitHubIssueCreateActionRequest({
        schemaVersion: "1.0.0",
        kind: "github_issue_create",
        provider: "github",
        adapterRevision: "github-issue-create.v1",
        applicationId,
        content: buildGitHubIssueContent({
          applicationId,
          bindingId,
          roadmapItemId,
          title: proposal.title,
          body: proposal.body,
        }),
        repository: {
          bindingId,
          version: fixtureSnapshot!.binding_version,
          readConnectionId: fixtureSnapshot!.read_connection_id,
          repositoryIdentity: fixtureSnapshot!.repository_identity,
          owner: fixtureSnapshot!.owner,
          name: fixtureSnapshot!.name,
          baseBranch: proposal.baseBranch,
        },
        decision: {
          id: fixtureSnapshot!.decision_id,
          requestSha256: fixtureSnapshot!.decision_request_sha256,
          citedEvidenceId: fixtureSnapshot!.cited_evidence_id,
          policyVersion: fixtureSnapshot!.policy_version,
        },
        writeConnection: {
          id: writeConnectionId,
          version: fixtureSnapshot!.write_connection_version,
          manifestRevision: "github-issue-write.v1",
          accountIdentity: fixtureSnapshot!.account_identity,
        },
      });
      expect(action.request).toEqual(expectedRequest);
      expect(expectedRequest.previewDiff).toHaveLength(8);
      expect(expectedRequest.previewDiff).toEqual([
        { type: "CREATE", path: ["title"], value: proposal.title },
        {
          type: "CREATE",
          path: ["body"],
          value: `${proposal.body}\n\n<!-- lantern:github-issue:v1:${applicationId}:${bindingId}:${roadmapItemId} -->`,
        },
        {
          type: "CREATE",
          path: ["repository"],
          value: `${fixtureSnapshot!.owner}/${fixtureSnapshot!.name}`,
        },
        {
          type: "CREATE",
          path: ["baseBranch"],
          value: proposal.baseBranch,
        },
        { type: "CREATE", path: ["roadmapItemId"], value: roadmapItemId },
        {
          type: "CREATE",
          path: ["decisionId"],
          value: fixtureSnapshot!.decision_id,
        },
        {
          type: "CREATE",
          path: ["citedEvidenceId"],
          value: fixtureSnapshot!.cited_evidence_id,
        },
        {
          type: "CREATE",
          path: ["writeConnectionId"],
          value: writeConnectionId,
        },
      ]);
      expect(action.requestSha256).toBe(
        gitHubIssueCreateRequestSha256(expectedRequest),
      );
      expect(action.request).toMatchObject({
        applicationId,
        content: {
          bindingId,
          roadmapItemId,
          title: proposal.title,
        },
        writeConnection: { id: writeConnectionId },
      });
      expect(await counts()).toEqual({
        actions: 1,
        approvals: 1,
        intents: 1,
        admitted: 1,
        audits: 1,
      });

      const [audit] = await sql<
        { actor_id: string; metadata: Record<string, unknown> }[]
      >`
        SELECT actor_id, metadata FROM audit_events
         WHERE application_id = ${applicationId} AND event_type = 'github_issue.proposed'
      `;
      expect(audit?.actor_id).toBe("payload-operator:72");
      expect(audit?.metadata).toEqual({
        actionId: action.id,
        approvalId: action.approvalId,
        bindingId,
        capability: githubIssueCreateCapability,
        idempotencyKey: action.idempotencyKey,
        itemId: roadmapItemId,
        requestSha256: action.requestSha256,
        requestId: proposal.requestId,
      });
      expect(JSON.stringify(audit?.metadata)).not.toContain(proposal.body);

      const approved = await request(application)
        .post(
          `/api/applications/${applicationId}/external-actions/${action.id}/resolve`,
        )
        .set("Origin", "https://trusted.example")
        .send({ status: "approved" });
      expect(approved.status).toBe(200);
      expect(approved.body.status).toBe("approved");
      expect(approved.body.requestSha256).toBe(action.requestSha256);
      const [approvedState] = await sql<
        {
          action_status: string;
          approved_request_sha256: string;
          approval_status: string;
          approval_admitted: number;
          approved_events: number;
        }[]
      >`
        SELECT action.status AS action_status,
               action.approved_request_sha256,
               approval.status AS approval_status,
               (SELECT count(*)::int FROM company_events
                 WHERE application_id = ${applicationId}
                   AND event_type = 'github_issue.approval_admitted') AS approval_admitted,
               (SELECT count(*)::int FROM company_events
                 WHERE application_id = ${applicationId}
                   AND event_type = 'external_action.approved') AS approved_events
          FROM external_actions action
          JOIN external_action_approvals approval ON approval.id = action.approval_id
         WHERE action.application_id = ${applicationId} AND action.id = ${action.id}
      `;
      expect(approvedState).toEqual({
        action_status: "approved",
        approved_request_sha256: action.requestSha256,
        approval_status: "approved",
        approval_admitted: 1,
        approved_events: 1,
      });

      // Compose the actual stores after authenticated proposal and trusted-origin
      // approval. This normalized effect is a deterministic receipt fixture, not
      // a provider response or proof that an issue exists remotely.
      const claimed = await externalActions.claimNextApproved(
        [githubIssueCreateCapability],
        10 * 60 * 1000,
      );
      expect(claimed?.action.id).toBe(action.id);
      expect(claimed?.action.request).toEqual(expectedRequest);
      expect(claimed?.action.requestSha256).toBe(action.requestSha256);
      if (!claimed)
        throw new Error("The approved fixture action was not claimed");

      const [activePolicy] = await sql<
        { id: string; status: string; expires_at: Date }[]
      >`
        SELECT id::text, status, expires_at
          FROM capability_autonomy_policy_revisions
         WHERE application_id = ${applicationId}
           AND capability = ${githubIssueCreateCapability}
           AND action_type = ${githubIssueCreateActionKind}
           AND status = 'active'
      `;
      expect(activePolicy).toBeDefined();
      expect(activePolicy?.expires_at.getTime()).toBeGreaterThan(Date.now());
      const [enabledControls] = await sql<
        { external_actions_enabled: boolean; publishing_enabled: boolean }[]
      >`
        SELECT external_actions_enabled, publishing_enabled
          FROM application_controls WHERE application_id = ${applicationId}
      `;
      expect(enabledControls).toEqual({
        external_actions_enabled: true,
        publishing_enabled: true,
      });

      const intentStore = new PostgresGitHubIssueIntentStore(sql);
      const dispatchSignal = AbortSignal.timeout(30_000);
      const dispatch = await intentStore.beginDispatch({
        applicationId,
        actionId: action.id,
        requestSha256: action.requestSha256,
        dispatchLeaseId: claimed.leaseId,
        attempt: claimed.attempt,
        preparedWriteSecretRef: "GITHUB_WRITE_TOKEN",
        beforeDispatch: dispatchSignal,
      });
      expect(dispatch).toMatchObject({
        applicationId,
        actionId: action.id,
        requestSha256: action.requestSha256,
        dispatchLeaseId: claimed.leaseId,
        attempt: claimed.attempt,
      });
      expect(Date.parse(dispatch.dispatchStartedAt)).toBeGreaterThan(0);

      const [dispatchState] = await sql<
        {
          company_id: string;
          action_status: string;
          action_lease_id: string;
          lease_expires_at: Date;
          attempt: number;
          approved_request_sha256: string;
          approval_status: string;
          approval_request_sha256: string;
          fence_at: Date;
          fence_action_id: string;
          fence_lease_id: string;
          fence_request_sha256: string;
          dispatch_events: number;
          dispatch_payload: unknown;
          dispatch_event_company_id: string;
          dispatch_event_application_id: string;
          dispatch_event_type: string;
          dispatch_aggregate_type: string;
          dispatch_aggregate_id: string;
          dispatch_idempotency_key: string;
          dispatch_occurred_at: Date;
        }[]
      >`
        SELECT action.company_id::text AS company_id,
               action.status AS action_status,
               action.execution_lease_id::text AS action_lease_id,
               action.execution_lease_expires_at AS lease_expires_at,
               action.execution_attempt_count AS attempt,
               action.approved_request_sha256,
               approval.status AS approval_status,
               approval.request_sha256 AS approval_request_sha256,
               intent.dispatch_started_at AS fence_at,
               intent.dispatch_action_id::text AS fence_action_id,
               intent.dispatch_lease_id::text AS fence_lease_id,
               intent.dispatch_request_sha256 AS fence_request_sha256,
               (SELECT count(*)::int FROM company_events event
                 WHERE event.application_id = ${applicationId}
                   AND event.aggregate_id = action.id
                   AND event.event_type = 'github_issue.dispatch_started') AS dispatch_events,
               (SELECT payload FROM company_events event
                 WHERE event.application_id = ${applicationId}
                   AND event.aggregate_id = action.id
                   AND event.event_type = 'github_issue.dispatch_started') AS dispatch_payload,
               (SELECT company_id::text FROM company_events event
                 WHERE event.application_id = ${applicationId}
                   AND event.aggregate_id = action.id
                   AND event.event_type = 'github_issue.dispatch_started') AS dispatch_event_company_id,
               (SELECT application_id::text FROM company_events event
                 WHERE event.application_id = ${applicationId}
                   AND event.aggregate_id = action.id
                   AND event.event_type = 'github_issue.dispatch_started') AS dispatch_event_application_id,
               (SELECT event_type FROM company_events event
                 WHERE event.application_id = ${applicationId}
                   AND event.aggregate_id = action.id
                   AND event.event_type = 'github_issue.dispatch_started') AS dispatch_event_type,
               (SELECT aggregate_type FROM company_events event
                 WHERE event.application_id = ${applicationId}
                   AND event.aggregate_id = action.id
                   AND event.event_type = 'github_issue.dispatch_started') AS dispatch_aggregate_type,
               (SELECT aggregate_id::text FROM company_events event
                 WHERE event.application_id = ${applicationId}
                   AND event.aggregate_id = action.id
                   AND event.event_type = 'github_issue.dispatch_started') AS dispatch_aggregate_id,
               (SELECT idempotency_key FROM company_events event
                 WHERE event.application_id = ${applicationId}
                   AND event.aggregate_id = action.id
                   AND event.event_type = 'github_issue.dispatch_started') AS dispatch_idempotency_key,
               (SELECT occurred_at FROM company_events event
                 WHERE event.application_id = ${applicationId}
                   AND event.aggregate_id = action.id
                   AND event.event_type = 'github_issue.dispatch_started') AS dispatch_occurred_at
          FROM external_actions action
          JOIN external_action_approvals approval
            ON approval.application_id = action.application_id
           AND approval.external_action_id = action.id
          JOIN github_issue_intents intent
            ON intent.application_id = action.application_id
           AND intent.active_action_id = action.id
         WHERE action.application_id = ${applicationId}
           AND action.id = ${action.id}
      `;
      expect(dispatchState).toMatchObject({
        company_id: companyId,
        action_status: "executing",
        action_lease_id: claimed.leaseId,
        attempt: claimed.attempt,
        approved_request_sha256: action.requestSha256,
        approval_status: "approved",
        approval_request_sha256: action.requestSha256,
        fence_action_id: action.id,
        fence_lease_id: claimed.leaseId,
        fence_request_sha256: action.requestSha256,
        dispatch_events: 1,
        dispatch_event_company_id: companyId,
        dispatch_event_application_id: applicationId,
        dispatch_event_type: "github_issue.dispatch_started",
        dispatch_aggregate_type: "external_action",
        dispatch_aggregate_id: action.id,
        dispatch_idempotency_key: `${action.id}:github-issue:dispatch-started`,
      });
      expect(dispatchState?.lease_expires_at.getTime()).toBeGreaterThan(
        Date.now(),
      );
      expect(dispatchState?.fence_at.toISOString()).toBe(
        dispatch.dispatchStartedAt,
      );
      expect(dispatchState?.dispatch_occurred_at.toISOString()).toBe(
        dispatch.dispatchStartedAt,
      );
      expect(dispatchState?.dispatch_payload).toEqual({
        actionId: action.id,
        requestSha256: action.requestSha256,
        dispatchLeaseId: claimed.leaseId,
        attempt: claimed.attempt,
        traceId: action.traceId,
        causationId: action.id,
        correlationId: action.correlationId,
        policyRevisionId: activePolicy!.id,
        evidenceIds: [evidenceId],
      });

      expect(dispatchSignal.aborted).toBe(false);
      await expect(
        intentStore.beginDispatch({
          applicationId,
          actionId: action.id,
          requestSha256: action.requestSha256,
          dispatchLeaseId: claimed.leaseId,
          attempt: claimed.attempt,
          preparedWriteSecretRef: "GITHUB_WRITE_TOKEN",
          beforeDispatch: dispatchSignal,
        }),
      ).rejects.toBeInstanceOf(GitHubIssueDispatchStateError);
      const [policyAfterFenceReplay] = await sql<
        { id: string; status: string; expires_at: Date }[]
      >`
        SELECT id::text, status, expires_at
          FROM capability_autonomy_policy_revisions
         WHERE application_id = ${applicationId}
           AND capability = ${githubIssueCreateCapability}
           AND action_type = ${githubIssueCreateActionKind}
           AND status = 'active'
      `;
      expect(policyAfterFenceReplay).toEqual(activePolicy);
      expect(dispatchSignal.aborted).toBe(false);

      const effect = {
        schemaVersion: "1.0.0" as const,
        applicationId,
        bindingId,
        roadmapItemId,
        repositoryIdentity: expectedRequest.repository.repositoryIdentity,
        requestSha256: action.requestSha256,
        contentSha256: expectedRequest.content.contentSha256,
        issueId: "990001",
        issueNumber: 990001,
      };
      const receiptStore = new PostgresGitHubIssueReceiptStore(sql);
      const receipt = await receiptStore.recordConfirmedEffect({
        applicationId,
        actionId: action.id,
        dispatchLeaseId: claimed.leaseId,
        effect,
      });
      expect(receipt).toMatchObject({
        applicationId,
        actionId: action.id,
        dispatchLeaseId: claimed.leaseId,
        requestSha256: action.requestSha256,
        effect,
      });
      expect(Date.parse(receipt.recordedAt)).toBeGreaterThan(0);
      expect(await receiptStore.get(applicationId, action.id)).toEqual(receipt);
      expect(
        await receiptStore.get(foreignApplicationId, action.id),
      ).toBeNull();

      const expectedEvidenceContent = {
        schemaVersion: "1.0.0",
        kind: "github_issue_confirmed_effect",
        actionId: action.id,
        dispatchLeaseId: claimed.leaseId,
        effect,
      };
      const [receiptRow] = await sql<
        {
          company_id: string;
          binding_id: string;
          roadmap_item_id: string;
          dispatch_lease_id: string;
          request_sha256: string;
          evidence_id: string;
          effect: unknown;
          recorded_at: Date;
        }[]
      >`
        SELECT company_id::text, binding_id::text, roadmap_item_id::text,
               dispatch_lease_id::text, request_sha256, evidence_id::text,
               effect, recorded_at
          FROM github_issue_receipts
         WHERE application_id = ${applicationId} AND action_id = ${action.id}
      `;
      expect(receiptRow).toEqual({
        company_id: companyId,
        binding_id: bindingId,
        roadmap_item_id: roadmapItemId,
        dispatch_lease_id: claimed.leaseId,
        request_sha256: action.requestSha256,
        evidence_id: receipt.evidenceId,
        effect,
        recorded_at: new Date(receipt.recordedAt),
      });
      const [receiptEvidence] = await sql<
        {
          company_id: string;
          source: string;
          content: unknown;
          content_sha256: string;
          confidence: number;
          sensitivity: string;
          artifact_id: string | null;
          expires_at: Date | null;
          provenance: unknown;
          trace_id: string;
          causation_id: string;
          correlation_id: string | null;
          created_by_kind: string;
          created_by_id: string;
          created_at: Date;
          observed_at: Date;
        }[]
      >`
        SELECT company_id::text, source, content, content_sha256, confidence,
               sensitivity, artifact_id::text, expires_at, provenance,
               trace_id::text, causation_id::text, correlation_id,
               created_by_kind, created_by_id, created_at, observed_at
          FROM evidence_records
         WHERE application_id = ${applicationId} AND id = ${receipt.evidenceId}
      `;
      expect(receiptEvidence).toMatchObject({
        company_id: companyId,
        source: "github:issue_confirmed_effect",
        content: expectedEvidenceContent,
        content_sha256: canonicalSha256(expectedEvidenceContent),
        confidence: 1,
        sensitivity: "internal",
        artifact_id: null,
        expires_at: null,
        provenance: [
          {
            kind: "tool",
            source: "github",
            observedAt: receipt.recordedAt,
            contentSha256: action.requestSha256,
            revision: "github-issue-create.v1",
          },
        ],
        trace_id: action.traceId,
        causation_id: action.id,
        correlation_id: action.correlationId,
        created_by_kind: "service",
        created_by_id: "github-issue-receipt-store",
        created_at: new Date(receipt.recordedAt),
        observed_at: new Date(receipt.recordedAt),
      });

      const [receiptEvent] = await sql<
        {
          company_id: string;
          application_id: string;
          run_id: string | null;
          event_type: string;
          aggregate_type: string;
          aggregate_id: string;
          idempotency_key: string;
          payload: unknown;
          occurred_at: Date;
        }[]
      >`
        SELECT company_id::text, application_id::text, run_id::text,
               event_type, aggregate_type, aggregate_id::text, idempotency_key,
               payload, occurred_at
          FROM company_events
         WHERE application_id = ${applicationId}
           AND aggregate_id = ${action.id}
           AND event_type = 'github_issue.confirmed_effect_recorded'
      `;
      expect(receiptEvent).toEqual({
        company_id: companyId,
        application_id: applicationId,
        run_id: null,
        event_type: "github_issue.confirmed_effect_recorded",
        aggregate_type: "external_action",
        aggregate_id: action.id,
        idempotency_key: action.id,
        payload: {
          actionId: action.id,
          dispatchLeaseId: claimed.leaseId,
          requestSha256: action.requestSha256,
          effectSha256: canonicalSha256(effect),
          evidenceId: receipt.evidenceId,
        },
        occurred_at: new Date(receipt.recordedAt),
      });

      const receiptCounts = async () => {
        const [rows] = await sql<
          {
            actions: number;
            receipts: number;
            receipt_evidence: number;
            dispatch_events: number;
            receipt_events: number;
            foreign_receipts: number;
            foreign_receipt_evidence: number;
            foreign_dispatch_events: number;
            foreign_receipt_events: number;
          }[]
        >`
          SELECT
            (SELECT count(*)::int FROM external_actions WHERE application_id = ${applicationId}) AS actions,
            (SELECT count(*)::int FROM github_issue_receipts WHERE application_id = ${applicationId}) AS receipts,
            (SELECT count(*)::int FROM evidence_records WHERE application_id = ${applicationId} AND source = 'github:issue_confirmed_effect') AS receipt_evidence,
            (SELECT count(*)::int FROM company_events WHERE application_id = ${applicationId} AND event_type = 'github_issue.dispatch_started') AS dispatch_events,
            (SELECT count(*)::int FROM company_events WHERE application_id = ${applicationId} AND event_type = 'github_issue.confirmed_effect_recorded') AS receipt_events,
            (SELECT count(*)::int FROM github_issue_receipts WHERE application_id = ${foreignApplicationId}) AS foreign_receipts,
            (SELECT count(*)::int FROM evidence_records WHERE application_id = ${foreignApplicationId} AND source = 'github:issue_confirmed_effect') AS foreign_receipt_evidence,
            (SELECT count(*)::int FROM company_events WHERE application_id = ${foreignApplicationId} AND event_type = 'github_issue.dispatch_started') AS foreign_dispatch_events,
            (SELECT count(*)::int FROM company_events WHERE application_id = ${foreignApplicationId} AND event_type = 'github_issue.confirmed_effect_recorded') AS foreign_receipt_events
        `;
        return rows;
      };
      const expectedReceiptCounts = {
        actions: 1,
        receipts: 1,
        receipt_evidence: 1,
        dispatch_events: 1,
        receipt_events: 1,
        foreign_receipts: 0,
        foreign_receipt_evidence: 0,
        foreign_dispatch_events: 0,
        foreign_receipt_events: 0,
      };
      expect(await receiptCounts()).toEqual(expectedReceiptCounts);
      await expect(
        receiptStore.recordConfirmedEffect({
          applicationId,
          actionId: action.id,
          dispatchLeaseId: claimed.leaseId,
          effect: { ...effect, issueId: "990002" },
        }),
      ).rejects.toBeInstanceOf(GitHubIssueReceiptConflictError);
      expect(await receiptStore.get(applicationId, action.id)).toEqual(receipt);
      const [evidenceAfterConflict] = await sql<
        {
          id: string;
          content: unknown;
          content_sha256: string;
          provenance: unknown;
        }[]
      >`
        SELECT id::text, content, content_sha256, provenance
          FROM evidence_records
         WHERE application_id = ${applicationId} AND id = ${receipt.evidenceId}
      `;
      expect(evidenceAfterConflict).toEqual({
        id: receipt.evidenceId,
        content: expectedEvidenceContent,
        content_sha256: canonicalSha256(expectedEvidenceContent),
        provenance: receiptEvidence?.provenance,
      });
      expect(await receiptCounts()).toEqual(expectedReceiptCounts);
      expect(
        await receiptStore.recordConfirmedEffect({
          applicationId,
          actionId: action.id,
          dispatchLeaseId: claimed.leaseId,
          effect,
        }),
      ).toEqual(receipt);
      expect(await receiptCounts()).toEqual(expectedReceiptCounts);

      const [actionAfterReceipt] = await sql<
        {
          status: string;
          request: unknown;
          approval_id: string;
          execution_lease_id: string;
          execution_attempt_count: number;
          request_sha256: string;
          approved_request_sha256: string;
          approval_status: string;
          approval_request_sha256: string;
        }[]
      >`
        SELECT action.status, action.request, action.approval_id::text,
               action.execution_lease_id::text,
               action.execution_attempt_count, action.request_sha256,
               action.approved_request_sha256, approval.status AS approval_status,
               approval.request_sha256 AS approval_request_sha256
          FROM external_actions action
          JOIN external_action_approvals approval
            ON approval.application_id = action.application_id
           AND approval.external_action_id = action.id
         WHERE action.application_id = ${applicationId} AND action.id = ${action.id}
      `;
      expect(actionAfterReceipt).toEqual({
        status: "executing",
        request: expectedRequest,
        approval_id: action.approvalId,
        execution_lease_id: claimed.leaseId,
        execution_attempt_count: claimed.attempt,
        request_sha256: action.requestSha256,
        approved_request_sha256: action.requestSha256,
        approval_status: "approved",
        approval_request_sha256: action.requestSha256,
      });

      await sql`
        UPDATE application_controls SET external_actions_enabled = false
         WHERE application_id = ${applicationId}
      `;
      const replay = await relay(applicationId.toUpperCase(), proposal);
      expect(replay.status).toBe(200);
      expect(replay.body.result.id).toBe(action.id);
      expect(replay.body.result.requestSha256).toBe(action.requestSha256);
      expect(replay.body.result.status).toBe("executing");
      expect(await counts()).toEqual({
        actions: 1,
        approvals: 1,
        intents: 1,
        admitted: 1,
        audits: 2,
      });
      const changed = await relay(applicationId, {
        ...proposal,
        title: "Changed under the same request key",
      });
      expect(changed.status).toBe(409);
      expect(changed.body.error).toBe("ExternalActionConflictError");
      expect(JSON.stringify(changed.body)).not.toContain("Changed under");

      const revoked = await relay(
        applicationId,
        input(roadmapItemId, "github-proposal-revoked-key"),
      );
      expect(revoked.status).toBe(409);
      expect(revoked.body).toEqual({
        error: "GitHubIssueIntentAdmissionRefused",
      });
      expect(await counts()).toEqual({
        actions: 1,
        approvals: 1,
        intents: 1,
        admitted: 1,
        audits: 2,
      });
      const revokedLogs = logLines.map(
        (line) => JSON.parse(line) as Record<string, unknown>,
      );
      expect(
        revokedLogs.map(({ eventType, level }) => ({ eventType, level })),
      ).toContainEqual({
        eventType: "http.request.policy_rejected",
        level: "warn",
      });
    });

    it("requires Payload service authentication and leaves foreign scope untouched", async () => {
      const before = [await counts(), await counts(foreignApplicationId)];
      const unauthenticated = await request(application)
        .post("/internal/payload/commands")
        .send({
          actor: { id: "payload-operator:72" },
          command: {
            type: "github_issue_create.propose",
            applicationId,
            input: input(roadmapItemId, "github-proposal-unauthenticated"),
          },
        });
      expect(unauthenticated.status).toBe(401);
      const wrongAuthentication = await request(application)
        .post("/internal/payload/commands")
        .set("Authorization", "Bearer invalid-fixture-secret")
        .set("x-lantern-service-id", serviceId)
        .send({
          actor: { id: "payload-operator:72" },
          command: {
            type: "github_issue_create.propose",
            applicationId,
            input: input(roadmapItemId, "github-proposal-wrong-auth"),
          },
        });
      expect(wrongAuthentication.status).toBe(401);

      const actorInjection = await request(application)
        .post("/internal/payload/commands")
        .set("Authorization", `Bearer ${serviceSecret}`)
        .set("x-lantern-service-id", serviceId)
        .send({
          actor: { id: "payload-operator:72" },
          command: {
            type: "github_issue_create.propose",
            applicationId,
            input: input(roadmapItemId, "github-proposal-actor-injection"),
            actorId: "attacker-controlled",
          },
        });
      expect(actorInjection.status).toBe(400);
      const foreign = await relay(
        foreignApplicationId,
        input(roadmapItemId, "github-proposal-foreign"),
      );
      expect(foreign.status).toBe(404);
      expect(foreign.body).toEqual({
        error: "RoadmapItemNotFoundError",
        message: "Roadmap item was not found",
      });
      expect(JSON.stringify(foreign.body)).not.toContain("activation");
      expect([await counts(), await counts(foreignApplicationId)]).toEqual(
        before,
      );
      const logged = logLines.map(
        (line) => JSON.parse(line) as Record<string, unknown>,
      );
      expect(
        logged.some(
          (entry) =>
            entry.eventType === "http.request.invalid" &&
            entry.level === "warn",
        ),
      ).toBe(true);
    });

    it("uses the resolver guard for approval, refuses stale policy atomically, and still allows rejection", async () => {
      await sql`
        UPDATE application_controls SET external_actions_enabled = true
         WHERE application_id = ${applicationId}
      `;
      const second = await relay(
        applicationId,
        input(secondRoadmapItemId, "github-proposal-request-002"),
      );
      expect(second.status).toBe(200);
      const action = second.body.result as ExternalAction;
      const before = await counts();

      await expect(
        externalActions.resolve(
          applicationId,
          action.id,
          "approved",
          operator.user.id,
          null,
        ),
      ).rejects.toBeInstanceOf(ExternalActionApprovalStateError);
      expect(await counts()).toEqual(before);

      const racedStore = {
        list: async (scopedApplicationId: string) =>
          (await externalActions.list(scopedApplicationId)).map((candidate) =>
            candidate.id === action.id
              ? { ...candidate, capability: "generic.action" }
              : candidate,
          ),
        resolve: externalActions.resolve.bind(externalActions),
      } as unknown as ExternalActionCommandStore;
      const race = new ApprovalCommandService(
        new PostgresApplicationStore(sql),
        new PostgresAssetApprovalStore(sql),
        racedStore,
        async () => undefined,
      );
      await expect(
        race.resolveExternalAction(
          applicationId,
          action.id,
          { status: "approved" },
          operator.user.id,
        ),
      ).rejects.toBeInstanceOf(ExternalActionApprovalStateError);
      expect(await counts()).toEqual(before);

      await sql`
        UPDATE application_controls SET external_actions_enabled = false
         WHERE application_id = ${applicationId}
      `;
      const staleApproval = await request(application)
        .post(
          `/api/applications/${applicationId}/external-actions/${action.id}/resolve`,
        )
        .set("Origin", "https://trusted.example")
        .send({ status: "approved" });
      expect(staleApproval.status).toBe(409);
      expect(await counts()).toEqual(before);

      await sql`
        UPDATE external_actions
           SET request = jsonb_set(request, '{content,title}', '"corrupt request"'::jsonb)
         WHERE application_id = ${applicationId} AND id = ${action.id}
      `;
      const rejected = await request(application)
        .post(
          `/api/applications/${applicationId}/external-actions/${action.id}/resolve`,
        )
        .set("Origin", "https://trusted.example")
        .send({ status: "rejected", reason: "stale configuration" });
      expect(rejected.status).toBe(200);
      expect(rejected.body.status).toBe("rejected");
      const [state] = await sql<
        { action_status: string; approval_status: string; admitted: number }[]
      >`
        SELECT action.status AS action_status, approval.status AS approval_status,
          (SELECT count(*)::int FROM company_events
            WHERE application_id = ${applicationId}
              AND event_type = 'external_action.rejected') AS admitted
          FROM external_actions action
          JOIN external_action_approvals approval ON approval.id = action.approval_id
         WHERE action.application_id = ${applicationId} AND action.id = ${action.id}
      `;
      expect(state).toEqual({
        action_status: "rejected",
        approval_status: "rejected",
        admitted: 1,
      });
    });

    it("keeps unexpected database failures on the 500 path with no proposal writes", async () => {
      await sql`
        UPDATE application_controls SET external_actions_enabled = true
         WHERE application_id = ${applicationId}
      `;
      const before = await counts();
      await sql.unsafe(`
        CREATE FUNCTION fail_github_server_action_insert() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.action_type = '${githubIssueCreateCapability}' THEN
            RAISE EXCEPTION 'fixture database write failure';
          END IF;
          RETURN NEW;
        END;
        $$;
        CREATE TRIGGER fail_github_server_action_insert
        BEFORE INSERT ON external_actions
        FOR EACH ROW EXECUTE FUNCTION fail_github_server_action_insert();
      `);
      try {
        const response = await relay(
          applicationId,
          input(databaseFaultRoadmapItemId, "github-proposal-database-fault"),
        );
        expect(response.status).toBe(500);
        expect(response.body).toEqual({ error: "internal_error" });
        expect(JSON.stringify(response.body)).not.toContain(
          "fixture database write failure",
        );
        expect(await counts()).toEqual(before);
        const logged = logLines.map(
          (line) => JSON.parse(line) as Record<string, unknown>,
        );
        expect(
          logged.some(
            (entry) =>
              entry.eventType === "http.request.unhandled_error" &&
              entry.level === "error",
          ),
        ).toBe(true);
      } finally {
        await sql.unsafe(
          "DROP TRIGGER IF EXISTS fail_github_server_action_insert ON external_actions; DROP FUNCTION IF EXISTS fail_github_server_action_insert();",
        );
      }
    });
  });
}
