import type { JsonValue } from "@lantern/company-model";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { ExternalAction } from "@lantern/company-model";
import {
  CapabilityAutonomyPolicyBodySchema,
  RoadmapItemSchema,
  githubIssueCreateActionKind,
  githubIssueCreateCapability,
  repositoryCiEvidenceCollectionCapability,
  type CapabilityAutonomyPolicyBody,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  GitHubIssueDispatchStateError,
  GitHubIssueIntentAdmissionError,
  PostgresCapabilityAutonomyStore,
  PostgresExternalActionStore,
  PostgresGitHubIssueIntentStore,
  PostgresPlatformEmergencyStopStore,
  PostgresProductRoadmapDecisionStore,
  guardApprovalInTransaction,
  type GitHubIssueIntentBuildContext,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("GitHub issue dispatch-start PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_github_dispatch_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = randomUUID();
  const applicationId = randomUUID();
  const bindingId = randomUUID();
  const readConnectionId = randomUUID();
  const writeConnectionId = randomUUID();
  const evidenceId = randomUUID();
  const repositoryIdentity = "github://installations/71/repositories/1801";
  let setup: ReturnType<typeof postgres> | undefined;
  let sql: ReturnType<typeof postgres>;
  let blocker: ReturnType<typeof postgres>;
  let intentStore: PostgresGitHubIssueIntentStore;
  let actions: PostgresExternalActionStore;
  let roadmap: PostgresProductRoadmapDecisionStore;
  let autonomy: PostgresCapabilityAutonomyStore;
  let platformStop: PostgresPlatformEmergencyStopStore;
  let activePolicyRevisionId: string | null = null;

  const policy = (
    expiresAt = "2030-01-01T00:00:00.000Z",
  ): CapabilityAutonomyPolicyBody =>
    CapabilityAutonomyPolicyBodySchema.parse({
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
      expiresAt,
    });

  beforeAll(async () => {
    const setupClient = postgres(databaseUrl, { max: 1, prepare: false });
    setup = setupClient;
    await setupClient.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setupClient.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await setupClient.unsafe("SELECT pg_advisory_lock(724651990)");
    try {
      const directory = new URL("../migrations/", import.meta.url);
      const migrations = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await setupClient.unsafe(migrations);
    } finally {
      await setupClient.unsafe("SELECT pg_advisory_unlock(724651990)");
    }
    await setupClient`
      INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, 'github-dispatch-test', 'GitHub Dispatch Test', 'active')
    `;
    await setupClient`
      INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, 'github-dispatch-test', 'GitHub Dispatch Test', 'active', 1000000)
    `;
    await setupClient`
      INSERT INTO application_controls (application_id, external_actions_enabled, publishing_enabled)
      VALUES (${applicationId}, true, true)
    `;
    const evidence = { kind: "product_metric", metric: "activation", value: 1 };
    await setupClient`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content,
        content_sha256, confidence, sensitivity, trace_id, created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${evidenceId}, ${companyId}, 'metric', clock_timestamp(),
        ${setupClient.json(evidence)}, ${canonicalSha256(evidence)}, 0.9, 'public',
        ${randomUUID()}, 'service', 'github-dispatch-fixture'
      )
    `;
    await setupClient`
      INSERT INTO integration_connections (
        id, company_id, application_id, scope, provider, display_name,
        capabilities, secret_ref, granted_scopes, account_identity,
        manifest_revision, enabled, created_by
      ) VALUES
        (${readConnectionId}, ${companyId}, ${applicationId}, 'application',
         'github', 'GitHub read', ${setupClient.json([repositoryCiEvidenceCollectionCapability])},
         'GITHUB_READ_TOKEN', ${setupClient.json(["repo:read"])}, ${repositoryIdentity},
         'github@1.0.0', true, 'fixture'),
        (${writeConnectionId}, ${companyId}, ${applicationId}, 'application',
         'github_issue_write', 'GitHub issue write', ${setupClient.json([githubIssueCreateCapability])},
         'GITHUB_WRITE_TOKEN', ${setupClient.json(["issues:write"])}, ${repositoryIdentity},
         'github-issue-write.v1', true, 'fixture')
    `;
    await setupClient`
      INSERT INTO repository_bindings (
        id, company_id, application_id, provider, connection_id,
        repository_id, owner, name, allowed_base_branches, allowed_workflows,
        issue_project, capabilities, enabled, repository_identity, created_by, updated_by
      ) VALUES (
        ${bindingId}, ${companyId}, ${applicationId}, 'github', ${readConnectionId},
        '1801', 'lantern-test', 'dispatch-start', ${setupClient.json(["main"])},
        ${setupClient.json([])}, NULL, ${setupClient.json([repositoryCiEvidenceCollectionCapability])},
        true, ${repositoryIdentity}, 'fixture', 'fixture'
      )
    `;

    sql = postgres(databaseUrl, {
      max: 8,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    blocker = postgres(databaseUrl, {
      max: 1,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    intentStore = new PostgresGitHubIssueIntentStore(sql);
    actions = new PostgresExternalActionStore(sql);
    roadmap = new PostgresProductRoadmapDecisionStore(sql);
    autonomy = new PostgresCapabilityAutonomyStore(sql);
    platformStop = new PostgresPlatformEmergencyStopStore(sql);
    await createRoadmapItem();
    await activatePolicy();
  });

  afterAll(async () => {
    await blocker.end();
    await sql.end();
    try {
      await setup?.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    } finally {
      await setup?.end();
    }
  });

  async function createRoadmapItem() {
    const roadmapItemId = randomUUID();
    const item = RoadmapItemSchema.parse({
      id: roadmapItemId,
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
      roadmapItemId,
      requestId: randomUUID(),
      requestSha256: "b".repeat(64),
      action: "propose",
      citedEvidenceId: evidenceId,
      supersedesDecisionId: null,
      rationale: "The current evidence supports a product improvement",
      createdBy: "fixture",
      createdAt: new Date().toISOString(),
    });
    await roadmap.createDecision({
      id: randomUUID(),
      applicationId,
      roadmapItemId,
      requestId: randomUUID(),
      requestSha256: "c".repeat(64),
      action: "commit",
      citedEvidenceId: evidenceId,
      supersedesDecisionId: proposed.decision.id,
      rationale: "Commit to the evidenced product improvement",
      createdBy: "fixture",
      createdAt: new Date().toISOString(),
    });
    return roadmapItemId;
  }

  async function activatePolicy(expiresAt = "2030-01-01T00:00:00.000Z") {
    const body = policy(expiresAt);
    const actor = { kind: "human" as const, id: "fixture-operator" };
    const reason = "fixture policy for human-approved proposal";
    const created = await autonomy.createDraft({
      applicationId,
      id: randomUUID(),
      requestId: randomUUID(),
      requestSha256: canonicalSha256({ body, actor, reason }),
      policy: body,
      policySha256: canonicalSha256(body),
      actor,
      reason,
      now: new Date().toISOString(),
    });
    await autonomy.activate({
      applicationId,
      revisionId: created.result.revision.id,
      expectedActiveRevisionId: activePolicyRevisionId,
      requestId: randomUUID(),
      requestSha256: canonicalSha256({
        revisionId: created.result.revision.id,
      }),
      actor,
      reason,
      now: new Date().toISOString(),
    });
    activePolicyRevisionId = created.result.revision.id;
  }

  function buildAction(context: GitHubIssueIntentBuildContext): ExternalAction {
    return {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId: context.companyId,
      applicationId,
      createdAt: context.createdAt,
      createdBy: { kind: "human", id: "fixture-operator" },
      traceId: randomUUID(),
      causationId: null,
      correlationId: randomUUID(),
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
    };
  }

  async function prepareClaim() {
    const roadmapItemId = await createRoadmapItem();
    const rawInput = {
      requestId: randomUUID(),
      bindingId,
      roadmapItemId,
      writeConnectionId,
      baseBranch: "main",
      title: "Activation improvement",
      body: "Describe the validated improvement.",
    };
    const action = await intentStore.propose(
      applicationId,
      rawInput,
      buildAction,
    );
    await actions.resolve(
      applicationId,
      action.id,
      "approved",
      "fixture-operator",
      "approve dispatch-start integration fixture",
      undefined,
      guardApprovalInTransaction,
    );
    const claim = await actions.claimNextApproved(
      [githubIssueCreateCapability],
      5_000,
    );
    if (claim?.action.id !== action.id)
      throw new Error("GitHub dispatch fixture action was not claimed");
    const request = claim.action.request as { content: { marker: string } };
    return {
      action: claim.action,
      claim,
      marker: request.content.marker,
    };
  }

  function dispatchInput(
    claim: Awaited<ReturnType<typeof prepareClaim>>["claim"],
    overrides: Partial<{
      requestSha256: string;
      dispatchLeaseId: string;
      attempt: number;
      preparedWriteSecretRef: string;
      beforeDispatch: AbortSignal;
    }> = {},
  ) {
    return {
      applicationId,
      actionId: claim.action.id,
      requestSha256: overrides.requestSha256 ?? claim.action.requestSha256,
      dispatchLeaseId: overrides.dispatchLeaseId ?? claim.leaseId,
      attempt: overrides.attempt ?? claim.attempt,
      preparedWriteSecretRef:
        overrides.preparedWriteSecretRef ?? "GITHUB_WRITE_TOKEN",
      beforeDispatch: overrides.beforeDispatch ?? new AbortController().signal,
    };
  }

  async function stateFor(actionId: string, marker: string) {
    const [state] = await sql<
      {
        action_status: string;
        action_lease_id: string | null;
        attempt: number;
        approval_status: string;
        approval_digest: string;
        approved_digest: string | null;
        fence_at: Date | null;
        fence_action_id: string | null;
        fence_lease_id: string | null;
        fence_digest: string | null;
        dispatch_events: number;
        event_payload: unknown;
        event_company_id: string | null;
        event_application_id: string | null;
        event_run_id: string | null;
        event_type: string | null;
        event_aggregate_type: string | null;
        event_aggregate_id: string | null;
        event_idempotency_key: string | null;
        event_occurred_at: Date | null;
      }[]
    >`
      SELECT action.status AS action_status,
             action.execution_lease_id::text AS action_lease_id,
             action.execution_attempt_count AS attempt,
             approval.status AS approval_status,
             approval.request_sha256 AS approval_digest,
             action.approved_request_sha256 AS approved_digest,
             intent.dispatch_started_at AS fence_at,
             intent.dispatch_action_id::text AS fence_action_id,
             intent.dispatch_lease_id::text AS fence_lease_id,
             intent.dispatch_request_sha256 AS fence_digest,
             (SELECT count(*)::int FROM company_events event
               WHERE event.application_id = ${applicationId}
                 AND event.aggregate_id = action.id
                 AND event.event_type = 'github_issue.dispatch_started') AS dispatch_events,
             (SELECT payload FROM company_events event
               WHERE event.application_id = ${applicationId}
                 AND event.aggregate_id = action.id
                 AND event.event_type = 'github_issue.dispatch_started') AS event_payload,
             (SELECT company_id::text FROM company_events event
               WHERE event.application_id = ${applicationId}
                 AND event.aggregate_id = action.id
                 AND event.event_type = 'github_issue.dispatch_started') AS event_company_id,
             (SELECT application_id::text FROM company_events event
               WHERE event.application_id = ${applicationId}
                 AND event.aggregate_id = action.id
                 AND event.event_type = 'github_issue.dispatch_started') AS event_application_id,
             (SELECT run_id::text FROM company_events event
               WHERE event.application_id = ${applicationId}
                 AND event.aggregate_id = action.id
                 AND event.event_type = 'github_issue.dispatch_started') AS event_run_id,
             (SELECT event_type FROM company_events event
               WHERE event.application_id = ${applicationId}
                 AND event.aggregate_id = action.id
                 AND event.event_type = 'github_issue.dispatch_started') AS event_type,
             (SELECT aggregate_type FROM company_events event
               WHERE event.application_id = ${applicationId}
                 AND event.aggregate_id = action.id
                 AND event.event_type = 'github_issue.dispatch_started') AS event_aggregate_type,
             (SELECT aggregate_id::text FROM company_events event
               WHERE event.application_id = ${applicationId}
                 AND event.aggregate_id = action.id
                 AND event.event_type = 'github_issue.dispatch_started') AS event_aggregate_id,
             (SELECT idempotency_key FROM company_events event
               WHERE event.application_id = ${applicationId}
                 AND event.aggregate_id = action.id
                 AND event.event_type = 'github_issue.dispatch_started') AS event_idempotency_key,
             (SELECT occurred_at FROM company_events event
               WHERE event.application_id = ${applicationId}
                 AND event.aggregate_id = action.id
                 AND event.event_type = 'github_issue.dispatch_started') AS event_occurred_at
        FROM external_actions action
        JOIN external_action_approvals approval
          ON approval.application_id = action.application_id
         AND approval.external_action_id = action.id
        JOIN github_issue_intents intent
          ON intent.application_id = action.application_id
         AND intent.active_action_id = action.id
       WHERE action.application_id = ${applicationId}
         AND action.id = ${actionId}
         AND intent.marker = ${marker}
    `;
    return state;
  }

  async function waitUntilBlockedBy(blockerPid: number) {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const [result] = await sql<{ blocked: boolean }[]>`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity activity
           WHERE ${blockerPid} = ANY(pg_blocking_pids(activity.pid))
        ) AS blocked
      `;
      if (result?.blocked) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("dispatch did not wait on the held action row");
  }

  it("commits one exact fence and metadata event while preserving the claimed action", async () => {
    const { action, claim, marker } = await prepareClaim();
    const rawInput = dispatchInput(claim);
    const result = await intentStore.beginDispatch({
      ...rawInput,
      applicationId: rawInput.applicationId.toUpperCase(),
      actionId: rawInput.actionId.toUpperCase(),
      dispatchLeaseId: rawInput.dispatchLeaseId.toUpperCase(),
    });
    expect(result).toMatchObject({
      applicationId,
      actionId: action.id,
      requestSha256: action.requestSha256,
      dispatchLeaseId: claim.leaseId,
      attempt: claim.attempt,
    });
    expect(Date.parse(result.dispatchStartedAt)).toBeGreaterThan(0);
    const state = await stateFor(action.id, marker);
    expect(state).toMatchObject({
      action_status: "executing",
      action_lease_id: claim.leaseId,
      attempt: claim.attempt,
      approval_status: "approved",
      approved_digest: action.requestSha256,
      fence_action_id: action.id,
      fence_lease_id: claim.leaseId,
      fence_digest: action.requestSha256,
      dispatch_events: 1,
    });
    expect(state?.fence_at?.toISOString()).toBe(result.dispatchStartedAt);
    expect(state?.event_occurred_at?.toISOString()).toBe(
      result.dispatchStartedAt,
    );
    expect(state).toMatchObject({
      event_company_id: companyId,
      event_application_id: applicationId,
      event_run_id: null,
      event_type: "github_issue.dispatch_started",
      event_aggregate_type: "external_action",
      event_aggregate_id: action.id,
      event_idempotency_key: `${action.id}:github-issue:dispatch-started`,
    });
    expect(state?.event_payload).toEqual({
      actionId: action.id,
      requestSha256: action.requestSha256,
      dispatchLeaseId: claim.leaseId,
      attempt: claim.attempt,
      traceId: action.traceId,
      causationId: action.id,
      correlationId: action.correlationId,
      policyRevisionId: activePolicyRevisionId,
      evidenceIds: [evidenceId],
    });
  });

  it("allows explicitly approved dispatch with old but unexpired evidence", async () => {
    const { action, claim, marker } = await prepareClaim();
    const [original] = await sql<{ observed_at: Date }[]>`
      SELECT observed_at FROM evidence_records
       WHERE application_id = ${applicationId} AND id = ${evidenceId}
    `;
    if (!original) throw new Error("Fixture evidence row was not found");
    await sql`
      UPDATE evidence_records
         SET observed_at = clock_timestamp() - interval '2 years'
       WHERE application_id = ${applicationId} AND id = ${evidenceId}
    `;
    try {
      const result = await intentStore.beginDispatch(dispatchInput(claim));
      expect(result).toMatchObject({
        applicationId,
        actionId: action.id,
        requestSha256: action.requestSha256,
        dispatchLeaseId: claim.leaseId,
        attempt: claim.attempt,
      });
      expect(await stateFor(action.id, marker)).toMatchObject({
        action_status: "executing",
        approval_status: "approved",
        fence_action_id: action.id,
        fence_lease_id: claim.leaseId,
        fence_digest: action.requestSha256,
        dispatch_events: 1,
      });
    } finally {
      await sql`
        UPDATE evidence_records
           SET observed_at = ${original.observed_at}
         WHERE application_id = ${applicationId} AND id = ${evidenceId}
      `;
    }
  });

  it("serializes competing starts and refuses an identical retry without another grant", async () => {
    const { action, claim, marker } = await prepareClaim();
    const inputs = dispatchInput(claim);
    const outcomes = await Promise.allSettled([
      intentStore.beginDispatch(inputs),
      intentStore.beginDispatch(inputs),
    ]);
    expect(
      outcomes.filter((outcome) => outcome.status === "fulfilled"),
    ).toHaveLength(1);
    const refusal = outcomes.find((outcome) => outcome.status === "rejected");
    expect(refusal?.status).toBe("rejected");
    if (refusal?.status === "rejected")
      expect(refusal.reason).toBeInstanceOf(GitHubIssueDispatchStateError);
    await expect(intentStore.beginDispatch(inputs)).rejects.toBeInstanceOf(
      GitHubIssueDispatchStateError,
    );
    expect(await stateFor(action.id, marker)).toMatchObject({
      action_status: "executing",
      approval_status: "approved",
      dispatch_events: 1,
    });
  });

  it("refuses a mismatched prepared secret reference without writing a fence", async () => {
    const { action, claim, marker } = await prepareClaim();
    await expect(
      intentStore.beginDispatch(
        dispatchInput(claim, { preparedWriteSecretRef: "GITHUB_OTHER_TOKEN" }),
      ),
    ).rejects.toBeInstanceOf(GitHubIssueDispatchStateError);
    expect(await stateFor(action.id, marker)).toMatchObject({
      action_status: "executing",
      approval_status: "approved",
      fence_at: null,
      dispatch_events: 0,
    });
  });

  it("refuses a wrong lease or attempt while preserving the valid claim", async () => {
    const { action, claim, marker } = await prepareClaim();
    await expect(
      intentStore.beginDispatch(
        dispatchInput(claim, { dispatchLeaseId: randomUUID() }),
      ),
    ).rejects.toBeInstanceOf(GitHubIssueDispatchStateError);
    await expect(
      intentStore.beginDispatch(
        dispatchInput(claim, { attempt: claim.attempt + 1 }),
      ),
    ).rejects.toBeInstanceOf(GitHubIssueDispatchStateError);
    expect(await stateFor(action.id, marker)).toMatchObject({
      action_status: "executing",
      action_lease_id: claim.leaseId,
      attempt: claim.attempt,
      approval_status: "approved",
      approved_digest: action.requestSha256,
      approval_digest: action.requestSha256,
      fence_at: null,
      dispatch_events: 0,
    });
  });

  it("refuses a real foreign-company application scope without leaking state", async () => {
    const { action, claim, marker } = await prepareClaim();
    const foreignCompanyId = randomUUID();
    const foreignApplicationId = randomUUID();
    const suffix = randomUUID();
    await sql`
      INSERT INTO companies (id, slug, name, status)
      VALUES (${foreignCompanyId}, ${`foreign-${suffix}`}, 'Foreign Fixture', 'active')
    `;
    await sql`
      INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${foreignApplicationId}, ${foreignCompanyId}, ${`foreign-${suffix}`}, 'Foreign Fixture', 'active', 1000000)
    `;
    await sql`
      INSERT INTO application_controls (application_id, external_actions_enabled, publishing_enabled)
      VALUES (${foreignApplicationId}, true, true)
    `;
    await expect(
      intentStore.beginDispatch({
        ...dispatchInput(claim),
        applicationId: foreignApplicationId,
      }),
    ).rejects.toBeInstanceOf(GitHubIssueDispatchStateError);
    const [scopeCounts] = await sql<
      { actions: number; intents: number; events: number }[]
    >`
      SELECT
        (SELECT count(*)::int FROM external_actions WHERE application_id = ${foreignApplicationId}) AS actions,
        (SELECT count(*)::int FROM github_issue_intents WHERE application_id = ${foreignApplicationId}) AS intents,
        (SELECT count(*)::int FROM company_events WHERE application_id = ${foreignApplicationId}) AS events
    `;
    expect(scopeCounts).toEqual({ actions: 0, intents: 0, events: 0 });
    expect(await stateFor(action.id, marker)).toMatchObject({
      action_status: "executing",
      action_lease_id: claim.leaseId,
      approval_status: "approved",
      fence_at: null,
      dispatch_events: 0,
    });
  });

  it("refuses altered approved digests without changing either approval snapshot", async () => {
    const { action, claim, marker } = await prepareClaim();
    const [approved] = await sql<
      { action_digest: string | null; approval_digest: string }[]
    >`
      SELECT action.approved_request_sha256 AS action_digest,
             approval.request_sha256 AS approval_digest
        FROM external_actions action
        JOIN external_action_approvals approval
          ON approval.application_id = action.application_id
         AND approval.external_action_id = action.id
       WHERE action.application_id = ${applicationId} AND action.id = ${action.id}
    `;
    if (!approved?.action_digest)
      throw new Error("Approved digest fixture state was not found");
    const differentDigest = canonicalSha256({
      actionId: action.id,
      changed: true,
    });
    await expect(sql`
      UPDATE external_actions
         SET approved_request_sha256 = ${differentDigest}
       WHERE application_id = ${applicationId} AND id = ${action.id}
    `).rejects.toMatchObject({ code: "23514" });
    await sql`
      UPDATE external_action_approvals
         SET request_sha256 = ${differentDigest}
       WHERE application_id = ${applicationId} AND external_action_id = ${action.id}
    `;
    try {
      await expect(
        intentStore.beginDispatch(dispatchInput(claim)),
      ).rejects.toBeInstanceOf(GitHubIssueDispatchStateError);
    } finally {
      await sql`
        UPDATE external_action_approvals
           SET request_sha256 = ${approved.approval_digest}
         WHERE application_id = ${applicationId} AND external_action_id = ${action.id}
      `;
    }
    expect(await stateFor(action.id, marker)).toMatchObject({
      action_status: "executing",
      action_lease_id: claim.leaseId,
      approval_status: "approved",
      approved_digest: action.requestSha256,
      approval_digest: action.requestSha256,
      fence_at: null,
      dispatch_events: 0,
    });
  });

  it("refuses a mismatched request digest without writing a fence", async () => {
    const { action, claim, marker } = await prepareClaim();
    await expect(
      intentStore.beginDispatch(
        dispatchInput(claim, { requestSha256: "f".repeat(64) }),
      ),
    ).rejects.toBeInstanceOf(GitHubIssueDispatchStateError);
    expect(await stateFor(action.id, marker)).toMatchObject({
      action_status: "executing",
      approval_status: "approved",
      fence_at: null,
      dispatch_events: 0,
    });
  });

  it("refuses dispatch after current application, binding, connection, stop, and kill revocations", async () => {
    const actor = { kind: "human" as const, id: "fixture-operator" };
    const killRequestId = randomUUID();
    const scenarios: Array<{
      label: string;
      revoke: () => Promise<void>;
      restore: () => Promise<void>;
    }> = [
      {
        label: "external-action control",
        revoke: async () => {
          await sql`UPDATE application_controls SET external_actions_enabled = false WHERE application_id = ${applicationId}`;
        },
        restore: async () => {
          await sql`UPDATE application_controls SET external_actions_enabled = true WHERE application_id = ${applicationId}`;
        },
      },
      {
        label: "publishing control",
        revoke: async () => {
          await sql`UPDATE application_controls SET publishing_enabled = false WHERE application_id = ${applicationId}`;
        },
        restore: async () => {
          await sql`UPDATE application_controls SET publishing_enabled = true WHERE application_id = ${applicationId}`;
        },
      },
      {
        label: "application status",
        revoke: async () => {
          await sql`UPDATE applications SET status = 'paused' WHERE id = ${applicationId}`;
        },
        restore: async () => {
          await sql`UPDATE applications SET status = 'active' WHERE id = ${applicationId}`;
        },
      },
      {
        label: "repository binding",
        revoke: async () => {
          await sql`UPDATE repository_bindings SET enabled = false WHERE application_id = ${applicationId} AND id = ${bindingId}`;
        },
        restore: async () => {
          await sql`UPDATE repository_bindings SET enabled = true WHERE application_id = ${applicationId} AND id = ${bindingId}`;
        },
      },
      {
        label: "read connection",
        revoke: async () => {
          await sql`UPDATE integration_connections SET enabled = false WHERE application_id = ${applicationId} AND id = ${readConnectionId}`;
        },
        restore: async () => {
          await sql`UPDATE integration_connections SET enabled = true WHERE application_id = ${applicationId} AND id = ${readConnectionId}`;
        },
      },
      {
        label: "write connection",
        revoke: async () => {
          await sql`UPDATE integration_connections SET enabled = false WHERE application_id = ${applicationId} AND id = ${writeConnectionId}`;
        },
        restore: async () => {
          await sql`UPDATE integration_connections SET enabled = true WHERE application_id = ${applicationId} AND id = ${writeConnectionId}`;
        },
      },
      {
        label: "write connection credential revision",
        revoke: async () => {
          await sql`UPDATE integration_connections SET secret_ref = 'GITHUB_REPLACED_TOKEN', version = version + 1 WHERE application_id = ${applicationId} AND id = ${writeConnectionId}`;
        },
        restore: async () => {
          await sql`UPDATE integration_connections SET secret_ref = 'GITHUB_WRITE_TOKEN', version = version + 1 WHERE application_id = ${applicationId} AND id = ${writeConnectionId}`;
        },
      },
      {
        label: "platform stop",
        revoke: async () => {
          await platformStop.set(
            {
              requestId: randomUUID(),
              stopped: true,
              reason: "fixture dispatch refusal",
            },
            actor,
          );
        },
        restore: async () => {
          await platformStop.set(
            {
              requestId: randomUUID(),
              stopped: false,
              reason: "restore fixture state",
            },
            actor,
          );
        },
      },
      {
        label: "capability kill",
        revoke: async () => {
          await autonomy.setKill({
            applicationId,
            capability: githubIssueCreateCapability,
            killed: true,
            requestId: killRequestId,
            requestSha256: canonicalSha256({ killRequestId, killed: true }),
            actor,
            reason: "fixture dispatch refusal",
            now: new Date().toISOString(),
          });
        },
        restore: async () => {
          await autonomy.setKill({
            applicationId,
            capability: githubIssueCreateCapability,
            killed: false,
            expectedKillRequestId: killRequestId,
            requestId: randomUUID(),
            requestSha256: canonicalSha256({ killRequestId, killed: false }),
            actor,
            reason: "restore fixture state",
            now: new Date().toISOString(),
          });
        },
      },
    ];

    for (const scenario of scenarios) {
      const { action, claim, marker } = await prepareClaim();
      await scenario.revoke();
      try {
        const pending = intentStore.beginDispatch(dispatchInput(claim));
        if (scenario.label === "capability kill") {
          await expect(pending).rejects.toMatchObject({
            name: "GitHubIssueDispatchStateError",
            message: "GitHub issue dispatch is not currently authorized",
            cause: expect.any(GitHubIssueIntentAdmissionError),
          });
        } else {
          await expect(pending).rejects.toBeInstanceOf(
            GitHubIssueDispatchStateError,
          );
        }
      } finally {
        await scenario.restore();
      }
      expect(await stateFor(action.id, marker)).toMatchObject({
        action_status: "executing",
        action_lease_id: claim.leaseId,
        approval_status: "approved",
        fence_at: null,
        dispatch_events: 0,
      });
    }
  }, 30_000);

  it("refuses a revised roadmap decision against the approved request", async () => {
    const { action, claim, marker } = await prepareClaim();
    const request = action.request as {
      content: { roadmapItemId: string };
    };
    const [priorDecision] = await sql<{ id: string }[]>`
      SELECT id::text FROM product_roadmap_decisions
       WHERE application_id = ${applicationId}
         AND roadmap_item_id = ${request.content.roadmapItemId}
         AND action = 'commit' AND verdict = 'accepted'
       ORDER BY sequence DESC LIMIT 1
    `;
    if (!priorDecision)
      throw new Error("Current accepted roadmap decision is missing");
    await roadmap.createDecision({
      id: randomUUID(),
      applicationId,
      roadmapItemId: request.content.roadmapItemId,
      requestId: randomUUID(),
      requestSha256: canonicalSha256({ revised: priorDecision.id }),
      action: "commit",
      citedEvidenceId: evidenceId,
      supersedesDecisionId: priorDecision.id,
      rationale: "Revalidate the current issue decision before dispatch",
      createdBy: "fixture",
      createdAt: new Date().toISOString(),
    });
    await expect(
      intentStore.beginDispatch(dispatchInput(claim)),
    ).rejects.toBeInstanceOf(GitHubIssueDispatchStateError);
    expect(await stateFor(action.id, marker)).toMatchObject({
      action_status: "executing",
      action_lease_id: claim.leaseId,
      approval_status: "approved",
      fence_at: null,
      dispatch_events: 0,
    });
  });

  it("reevaluates policy expiry after waiting on the action-row lock", async () => {
    const { action, claim, marker } = await prepareClaim();
    await activatePolicy(new Date(Date.now() + 1_500).toISOString());
    let releaseBlocker!: () => void;
    const blockerReleased = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });
    let blockerPid = 0;
    const hold = blocker.begin(async (transaction) => {
      const [pid] = await transaction<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      blockerPid = pid?.pid ?? 0;
      await transaction`
        SELECT id FROM external_actions
         WHERE application_id = ${applicationId} AND id = ${action.id}
         FOR UPDATE
      `;
      await blockerReleased;
    });
    try {
      for (let attempt = 0; !blockerPid && attempt < 100; attempt += 1)
        await new Promise((resolve) => setTimeout(resolve, 5));
      const pending = intentStore.beginDispatch(dispatchInput(claim));
      await waitUntilBlockedBy(blockerPid);
      await new Promise((resolve) => setTimeout(resolve, 1_700));
      releaseBlocker();
      await hold;
      await expect(pending).rejects.toBeInstanceOf(
        GitHubIssueDispatchStateError,
      );
    } finally {
      releaseBlocker();
      await hold.catch(() => undefined);
      await activatePolicy();
    }
    expect(await stateFor(action.id, marker)).toMatchObject({
      action_status: "executing",
      action_lease_id: claim.leaseId,
      approval_status: "approved",
      fence_at: null,
      dispatch_events: 0,
    });
  }, 15_000);

  it("samples lease freshness after waiting on the action lock", async () => {
    const { action, claim, marker } = await prepareClaim();
    let releaseBlocker!: () => void;
    const blockerReleased = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });
    let blockerPid = 0;
    const hold = blocker.begin(async (transaction) => {
      const [pid] = await transaction<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      blockerPid = pid?.pid ?? 0;
      await transaction`
        SELECT id FROM external_actions
         WHERE application_id = ${applicationId} AND id = ${action.id}
         FOR UPDATE
      `;
      await blockerReleased;
    });
    try {
      for (let attempt = 0; !blockerPid && attempt < 100; attempt += 1)
        await new Promise((resolve) => setTimeout(resolve, 5));
      const pending = intentStore.beginDispatch(dispatchInput(claim));
      await waitUntilBlockedBy(blockerPid);
      await new Promise((resolve) => setTimeout(resolve, 5_100));
      releaseBlocker();
      await hold;
      await expect(pending).rejects.toBeInstanceOf(
        GitHubIssueDispatchStateError,
      );
    } finally {
      releaseBlocker();
      await hold.catch(() => undefined);
    }
    expect(await stateFor(action.id, marker)).toMatchObject({
      action_status: "executing",
      action_lease_id: claim.leaseId,
      approval_status: "approved",
      fence_at: null,
      dispatch_events: 0,
    });
  }, 15_000);

  it("refuses a changed action snapshot observed while resource admission waits", async () => {
    const { action, claim, marker } = await prepareClaim();
    const runId = randomUUID();
    let releaseBlocker!: () => void;
    const blockerReleased = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });
    let blockerPid = 0;
    const hold = blocker.begin(async (transaction) => {
      const [pid] = await transaction<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid
      `;
      blockerPid = pid?.pid ?? 0;
      await transaction`
        SELECT marker FROM github_issue_intents
         WHERE application_id = ${applicationId}
           AND active_action_id = ${action.id}
         FOR UPDATE
      `;
      await blockerReleased;
    });
    let pending: Promise<unknown> | undefined;
    try {
      for (let attempt = 0; !blockerPid && attempt < 100; attempt += 1)
        await new Promise((resolve) => setTimeout(resolve, 5));
      pending = intentStore.beginDispatch(dispatchInput(claim));
      await waitUntilBlockedBy(blockerPid);
      await sql`
        INSERT INTO agent_runs (
          id, company_id, application_id, role, capability, status, input,
          idempotency_key, trace_id, requested_by_kind, requested_by_id
        ) VALUES (
          ${runId}, ${companyId}, ${applicationId}, 'fixture', 'fixture',
          'queued', ${sql.json({})}, ${randomUUID()}, ${randomUUID()},
          'service', 'dispatch-start-test'
        )
      `;
      await sql`
        UPDATE external_actions
           SET run_id = ${runId}
         WHERE application_id = ${applicationId} AND id = ${action.id}
      `;
      releaseBlocker();
      await hold;
      await expect(pending).rejects.toBeInstanceOf(
        GitHubIssueDispatchStateError,
      );
    } finally {
      releaseBlocker();
      await hold.catch(() => undefined);
      await pending?.catch(() => undefined);
      await sql`
        UPDATE external_actions
           SET run_id = NULL
         WHERE application_id = ${applicationId} AND id = ${action.id}
      `;
      await sql`DELETE FROM agent_runs WHERE id = ${runId}`;
    }
    expect(await stateFor(action.id, marker)).toMatchObject({
      action_status: "executing",
      action_lease_id: claim.leaseId,
      approval_status: "approved",
      fence_at: null,
      dispatch_events: 0,
    });
  }, 15_000);

  it("rechecks and locks approval after waiting on the exact approval row", async () => {
    const { action, claim, marker } = await prepareClaim();
    let releaseBlocker!: () => void;
    const blockerReleased = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });
    let blockerPid = 0;
    const hold = blocker.begin(async (transaction) => {
      const [pid] = await transaction<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid
      `;
      blockerPid = pid?.pid ?? 0;
      await transaction`
        SELECT id FROM external_action_approvals
         WHERE application_id = ${applicationId}
           AND external_action_id = ${action.id}
         FOR UPDATE
      `;
      await blockerReleased;
      await transaction`
        UPDATE external_action_approvals
           SET status = 'rejected', resolved_at = clock_timestamp(),
               resolved_by = 'fixture-approval-race'
         WHERE application_id = ${applicationId}
           AND external_action_id = ${action.id}
      `;
    });
    try {
      for (let attempt = 0; !blockerPid && attempt < 100; attempt += 1)
        await new Promise((resolve) => setTimeout(resolve, 5));
      const pending = intentStore.beginDispatch(dispatchInput(claim));
      await waitUntilBlockedBy(blockerPid);
      releaseBlocker();
      await hold;
      await expect(pending).rejects.toBeInstanceOf(
        GitHubIssueDispatchStateError,
      );
    } finally {
      releaseBlocker();
      await hold.catch(() => undefined);
    }
    expect(await stateFor(action.id, marker)).toMatchObject({
      action_status: "executing",
      action_lease_id: claim.leaseId,
      attempt: claim.attempt,
      approval_status: "rejected",
      approval_digest: action.requestSha256,
      approved_digest: action.requestSha256,
      fence_at: null,
      dispatch_events: 0,
    });
  }, 15_000);

  it("reevaluates canonical evidence expiry after waiting on the action lock", async () => {
    const { action, claim, marker } = await prepareClaim();
    await sql`
      UPDATE evidence_records
         SET expires_at = clock_timestamp() + interval '1500 milliseconds'
       WHERE application_id = ${applicationId} AND id = ${evidenceId}
    `;
    let releaseBlocker!: () => void;
    const blockerReleased = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });
    let blockerPid = 0;
    const hold = blocker.begin(async (transaction) => {
      const [pid] = await transaction<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      blockerPid = pid?.pid ?? 0;
      await transaction`
        SELECT id FROM external_actions
         WHERE application_id = ${applicationId} AND id = ${action.id}
         FOR UPDATE
      `;
      await blockerReleased;
    });
    try {
      for (let attempt = 0; !blockerPid && attempt < 100; attempt += 1)
        await new Promise((resolve) => setTimeout(resolve, 5));
      const pending = intentStore.beginDispatch(dispatchInput(claim));
      await waitUntilBlockedBy(blockerPid);
      await new Promise((resolve) => setTimeout(resolve, 1_700));
      releaseBlocker();
      await hold;
      await expect(pending).rejects.toBeInstanceOf(
        GitHubIssueDispatchStateError,
      );
    } finally {
      releaseBlocker();
      await hold.catch(() => undefined);
      await sql`
        UPDATE evidence_records
           SET expires_at = NULL
         WHERE application_id = ${applicationId} AND id = ${evidenceId}
      `;
    }
    expect(await stateFor(action.id, marker)).toMatchObject({
      action_status: "executing",
      action_lease_id: claim.leaseId,
      approval_status: "approved",
      fence_at: null,
      dispatch_events: 0,
    });
  }, 15_000);

  it("honors abort while waiting for the action-row lock", async () => {
    const { action, claim, marker } = await prepareClaim();
    const controller = new AbortController();
    let releaseBlocker!: () => void;
    const blockerReleased = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });
    let blockerPid = 0;
    const hold = blocker.begin(async (transaction) => {
      const [pid] = await transaction<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      blockerPid = pid?.pid ?? 0;
      await transaction`
        SELECT id FROM external_actions
         WHERE application_id = ${applicationId} AND id = ${action.id}
         FOR UPDATE
      `;
      await blockerReleased;
    });
    try {
      for (let attempt = 0; !blockerPid && attempt < 100; attempt += 1)
        await new Promise((resolve) => setTimeout(resolve, 5));
      const pending = intentStore.beginDispatch(
        dispatchInput(claim, { beforeDispatch: controller.signal }),
      );
      await waitUntilBlockedBy(blockerPid);
      controller.abort();
      releaseBlocker();
      await hold;
      await expect(pending).rejects.toBeInstanceOf(
        GitHubIssueDispatchStateError,
      );
    } finally {
      releaseBlocker();
      await hold.catch(() => undefined);
    }
    expect(await stateFor(action.id, marker)).toMatchObject({
      action_status: "executing",
      action_lease_id: claim.leaseId,
      approval_status: "approved",
      fence_at: null,
      dispatch_events: 0,
    });
  }, 15_000);

  it("keeps validated dispatch identity private while waiting on the action lock", async () => {
    const { action, claim, marker } = await prepareClaim();
    const rawInput = dispatchInput(claim);
    const replacementController = new AbortController();
    replacementController.abort();
    let releaseBlocker!: () => void;
    const blockerReleased = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });
    let blockerPid = 0;
    const hold = blocker.begin(async (transaction) => {
      const [pid] = await transaction<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      blockerPid = pid?.pid ?? 0;
      await transaction`
        SELECT id FROM external_actions
         WHERE application_id = ${applicationId} AND id = ${action.id}
         FOR UPDATE
      `;
      await blockerReleased;
    });
    try {
      for (let attempt = 0; !blockerPid && attempt < 100; attempt += 1)
        await new Promise((resolve) => setTimeout(resolve, 5));
      const pending = intentStore.beginDispatch(rawInput);
      await waitUntilBlockedBy(blockerPid);
      rawInput.applicationId = "33333333-3333-4333-8333-333333333333";
      rawInput.actionId = randomUUID();
      rawInput.requestSha256 = "f".repeat(64);
      rawInput.dispatchLeaseId = randomUUID();
      rawInput.attempt = claim.attempt + 1;
      rawInput.preparedWriteSecretRef = "GITHUB_REPLACED_TOKEN";
      rawInput.beforeDispatch = replacementController.signal;
      releaseBlocker();
      await hold;
      const result = await pending;
      expect(result).toMatchObject({
        applicationId,
        actionId: action.id,
        requestSha256: action.requestSha256,
        dispatchLeaseId: claim.leaseId,
        attempt: claim.attempt,
      });
    } finally {
      releaseBlocker();
      await hold.catch(() => undefined);
    }
    expect(await stateFor(action.id, marker)).toMatchObject({
      action_status: "executing",
      action_lease_id: claim.leaseId,
      approval_status: "approved",
      fence_action_id: action.id,
      fence_lease_id: claim.leaseId,
      fence_digest: action.requestSha256,
      dispatch_events: 1,
    });
  }, 15_000);

  it("refuses an already-aborted caller without changing approved execution state", async () => {
    const { action, claim, marker } = await prepareClaim();
    const controller = new AbortController();
    controller.abort();
    await expect(
      intentStore.beginDispatch(
        dispatchInput(claim, { beforeDispatch: controller.signal }),
      ),
    ).rejects.toBeInstanceOf(GitHubIssueDispatchStateError);
    expect(await stateFor(action.id, marker)).toMatchObject({
      action_status: "executing",
      approval_status: "approved",
      fence_at: null,
      dispatch_events: 0,
    });
  });
}
