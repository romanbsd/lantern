import type { JsonValue } from "@lantern/company-model";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import {
  parseCompanyDefinition,
  type Evidence,
  type ExternalAction,
} from "@lantern/company-model";
import {
  CapabilityAutonomyPolicyBodySchema,
  RoadmapItemSchema,
  githubIssueCreateCapability,
  githubIssueCreateActionKind,
  productFeedbackProvider,
  productFeedbackStream,
  repositoryCiEvidenceCollectionCapability,
  type CapabilityAutonomyPolicyBody,
} from "@lantern/contracts";
import {
  buildGitHubIssueContent,
  canonicalSha256,
  parseGitHubIssueCreateActionRequest,
} from "@lantern/core";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import postgres, { type TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ExternalActionApprovalStateError,
  ExternalActionConflictError,
  GitHubIssueIntentAdmissionError,
  PostgresCapabilityAutonomyStore,
  PostgresExternalActionStore,
  PostgresGitHubIssueIntentStore,
  PostgresCustomerVoiceStore,
  PostgresProductGoalCommitmentStore,
  PostgresProductRoadmapDecisionStore,
  PostgresPlatformEmergencyStopStore,
  lockExternalActionProposalKey,
  lockKill,
  type GitHubIssueIntentBuildContext,
  guardApprovalInTransaction,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("GitHub issue intent PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_github_issue_intent_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = randomUUID();
  const applicationId = randomUUID();
  const foreignApplicationId = randomUUID();
  const bindingId = randomUUID();
  const foreignBindingId = randomUUID();
  const readConnectionId = randomUUID();
  const writeConnectionId = randomUUID();
  const foreignReadConnectionId = randomUUID();
  const foreignWriteConnectionId = randomUUID();
  const foreignRepositoryIdentity =
    "github://installations/71/repositories/1802";
  const evidenceId = randomUUID();
  const foreignEvidenceId = randomUUID();
  const roadmapItemId = randomUUID();
  const foreignRoadmapItemId = randomUUID();
  const approvalRoadmapItemId = randomUUID();
  const concurrentRoadmapItemId = randomUUID();
  const builderMutationRoadmapItemId = randomUUID();
  const repositoryIdentity = "github://installations/71/repositories/1801";
  let setup: ReturnType<typeof postgres> | undefined;
  let sql: ReturnType<typeof postgres>;
  let blocker: ReturnType<typeof postgres>;
  let store: PostgresGitHubIssueIntentStore;
  let actions: PostgresExternalActionStore;
  let roadmap: PostgresProductRoadmapDecisionStore;
  let autonomy: PostgresCapabilityAutonomyStore;
  let platformStop: PostgresPlatformEmergencyStopStore;

  const policy = (): CapabilityAutonomyPolicyBody =>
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
      expiresAt: "2030-01-01T00:00:00.000Z",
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
    await setupClient.unsafe(`
      CREATE TABLE github_issue_intent_test_gate (
        application_id uuid PRIMARY KEY,
        enabled boolean NOT NULL DEFAULT false
      );
      CREATE FUNCTION delay_github_issue_test_insert() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action_type = 'repository.issue.create.github'
           AND EXISTS (
             SELECT 1 FROM github_issue_intent_test_gate
              WHERE application_id = NEW.application_id AND enabled
           ) THEN
          PERFORM pg_advisory_xact_lock(171171171);
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER github_issue_intent_test_delay
      BEFORE INSERT ON external_actions
      FOR EACH ROW EXECUTE FUNCTION delay_github_issue_test_insert();
    `);
    await setupClient`
      INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, 'github-intent', 'GitHub Intent', 'active')
    `;
    await setupClient`
      INSERT INTO applications
        (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
        (${applicationId}, ${companyId}, 'github-intent', 'GitHub Intent', 'active', 1000000)
    `;
    await setupClient`
      INSERT INTO applications
        (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
        (${foreignApplicationId}, ${companyId}, 'github-intent-foreign', 'Foreign GitHub Intent', 'active', 1000000)
    `;
    await setupClient`
      INSERT INTO application_controls
        (application_id, external_actions_enabled, publishing_enabled)
      VALUES (${applicationId}, true, true), (${foreignApplicationId}, true, true)
    `;
    const evidence = { kind: "product_metric", metric: "activation", value: 1 };
    await setupClient`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content,
        content_sha256, confidence, sensitivity, trace_id,
        created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${evidenceId}, ${companyId}, 'metric',
        clock_timestamp(), ${setupClient.json(evidence)}, ${canonicalSha256(evidence)},
        0.9, 'public', ${randomUUID()}, 'service', 'github-intent-fixture'
      )
    `;
    await setupClient`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content,
        content_sha256, confidence, sensitivity, trace_id,
        created_by_kind, created_by_id
      ) VALUES (
        ${foreignApplicationId}, ${foreignEvidenceId}, ${companyId}, 'metric',
        clock_timestamp(), ${setupClient.json(evidence)}, ${canonicalSha256(evidence)},
        0.9, 'public', ${randomUUID()}, 'service', 'github-intent-fixture'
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
         'github-issue-write.v1', true, 'fixture'),
        (${foreignReadConnectionId}, ${companyId}, ${foreignApplicationId}, 'application',
         'github', 'Foreign GitHub read', ${setupClient.json([repositoryCiEvidenceCollectionCapability])},
         'GITHUB_READ_TOKEN', ${setupClient.json(["repo:read"])}, ${foreignRepositoryIdentity},
         'github@1.0.0', true, 'fixture'),
        (${foreignWriteConnectionId}, ${companyId}, ${foreignApplicationId}, 'application',
         'github_issue_write', 'Foreign GitHub issue write', ${setupClient.json([githubIssueCreateCapability])},
         'GITHUB_WRITE_TOKEN', ${setupClient.json(["issues:write"])}, ${foreignRepositoryIdentity},
         'github-issue-write.v1', true, 'fixture')
    `;
    await setupClient`
      INSERT INTO repository_bindings (
        id, company_id, application_id, provider, connection_id,
        repository_id, owner, name, allowed_base_branches, allowed_workflows,
        issue_project, capabilities, enabled, repository_identity,
        created_by, updated_by
      ) VALUES (
        ${bindingId}, ${companyId}, ${applicationId}, 'github', ${readConnectionId},
        '1801', 'lantern-test', 'issue-intent', ${setupClient.json(["main"])},
        ${setupClient.json([])}, NULL, ${setupClient.json([repositoryCiEvidenceCollectionCapability])},
        true, ${repositoryIdentity}, 'fixture', 'fixture'
      )
    `;
    await setupClient`
      INSERT INTO repository_bindings (
        id, company_id, application_id, provider, connection_id,
        repository_id, owner, name, allowed_base_branches, allowed_workflows,
        issue_project, capabilities, enabled, repository_identity,
        created_by, updated_by
      ) VALUES (
        ${foreignBindingId}, ${companyId}, ${foreignApplicationId}, 'github', ${foreignReadConnectionId},
        '1802', 'lantern-test', 'foreign-issue-intent', ${setupClient.json(["main"])},
        ${setupClient.json([])}, NULL, ${setupClient.json([repositoryCiEvidenceCollectionCapability])},
        true, ${foreignRepositoryIdentity}, 'fixture', 'fixture'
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
    store = new PostgresGitHubIssueIntentStore(sql);
    actions = new PostgresExternalActionStore(sql);
    roadmap = new PostgresProductRoadmapDecisionStore(sql);
    autonomy = new PostgresCapabilityAutonomyStore(sql);
    platformStop = new PostgresPlatformEmergencyStopStore(sql);
    await createCurrentRoadmapItem();
    await createCurrentRoadmapItem(
      foreignRoadmapItemId,
      foreignApplicationId,
      foreignEvidenceId,
    );
    await activatePolicy();
  });

  afterAll(async () => {
    await endPostgresIfStarted(blocker);
    await endPostgresIfStarted(sql);
    try {
      await setup?.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    } finally {
      await setup?.end();
    }
  });

  async function endPostgresIfStarted(
    client: ReturnType<typeof postgres> | undefined,
  ) {
    await client?.end();
  }

  async function createCurrentRoadmapItem(
    itemId = roadmapItemId,
    targetApplicationId = applicationId,
    targetEvidenceId = evidenceId,
  ) {
    const item = RoadmapItemSchema.parse({
      id: itemId,
      applicationId: targetApplicationId,
      requestId: randomUUID(),
      requestSha256: "a".repeat(64),
      title: "Improve activation",
      problem: "Activation is below the expected target",
      originEvidenceId: targetEvidenceId,
      originOpportunityId: null,
      createdBy: "fixture",
      createdAt: new Date().toISOString(),
    });
    await roadmap.createItem(item);
    const proposed = await roadmap.createDecision({
      id: randomUUID(),
      applicationId: targetApplicationId,
      roadmapItemId: itemId,
      requestId: randomUUID(),
      requestSha256: "b".repeat(64),
      action: "propose",
      citedEvidenceId: targetEvidenceId,
      supersedesDecisionId: null,
      rationale: "The current evidence supports a product improvement",
      createdBy: "fixture",
      createdAt: new Date().toISOString(),
    });
    const committed = await roadmap.createDecision({
      id: randomUUID(),
      applicationId: targetApplicationId,
      roadmapItemId: itemId,
      requestId: randomUUID(),
      requestSha256: "c".repeat(64),
      action: "commit",
      citedEvidenceId: targetEvidenceId,
      supersedesDecisionId: proposed.decision.id,
      rationale: "Commit to the evidenced product improvement",
      createdBy: "fixture",
      createdAt: new Date().toISOString(),
    });
    return committed.decision;
  }

  async function insertTestEvidence(
    id: string,
    sensitivity: "public" | "internal" = "public",
    observedAt = new Date(),
    expiresAt: Date | null = null,
  ) {
    const content = { kind: "product_metric", metric: "activation", value: 1 };
    await sql`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content,
        content_sha256, confidence, sensitivity, expires_at, trace_id,
        created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${id}, ${companyId}, 'metric', ${observedAt},
        ${sql.json(content)}, ${canonicalSha256(content)}, 0.9,
        ${sensitivity}, ${expiresAt}, ${randomUUID()}, 'service', 'github-intent-fixture'
      )
    `;
  }

  async function activatePolicy() {
    const body = policy();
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
      expectedActiveRevisionId: null,
      requestId: randomUUID(),
      requestSha256: canonicalSha256({
        revisionId: created.result.revision.id,
      }),
      actor,
      reason,
      now: new Date().toISOString(),
    });
  }

  function proposalInput(
    overrides: Partial<{
      requestId: string;
      title: string;
      body: string;
    }> = {},
  ) {
    return {
      requestId: overrides.requestId ?? randomUUID(),
      bindingId,
      roadmapItemId,
      writeConnectionId,
      baseBranch: "main",
      title: overrides.title ?? "Activation improvement",
      body: overrides.body ?? "Describe the validated improvement.",
    };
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
    };
  }

  async function expectRefusalWithoutPersistence(
    input: ReturnType<typeof proposalInput>,
    builderRuns = false,
    expectedError?: RegExp,
  ) {
    const key = `github-issue:${canonicalSha256({ requestId: input.requestId })}`;
    const marker = buildGitHubIssueContent({
      applicationId,
      bindingId: input.bindingId,
      roadmapItemId: input.roadmapItemId,
      title: input.title,
      body: input.body,
    }).marker;
    const readState = async () => {
      const [row] = await sql<
        {
          action_count: number;
          approval_count: number;
          event_count: number;
          intent_count: number;
        }[]
      >`
        SELECT
          (SELECT count(*)::int FROM external_actions
            WHERE application_id = ${applicationId} AND idempotency_key = ${key}) AS action_count,
          (SELECT count(*)::int FROM external_action_approvals
            WHERE application_id = ${applicationId}
              AND external_action_id IN (SELECT id FROM external_actions WHERE idempotency_key = ${key})) AS approval_count,
          (SELECT count(*)::int FROM company_events
            WHERE application_id = ${applicationId}
              AND idempotency_key IN (${key}, ${`${key}:admitted`})) AS event_count,
          (SELECT count(*)::int FROM github_issue_intents
            WHERE application_id = ${applicationId} AND marker = ${marker}) AS intent_count
      `;
      return row;
    };
    const before = await readState();
    const builder = vi.fn(buildAction);
    const proposal = expect(
      store.propose(applicationId, input, builder),
    ).rejects;
    if (expectedError) await proposal.toThrow(expectedError);
    else await proposal.toThrow();
    const after = await readState();
    expect(after).toEqual(before);
    if (builderRuns) expect(builder).toHaveBeenCalledOnce();
    else expect(builder).not.toHaveBeenCalled();
  }

  async function expectBuilderMutationRefusal(
    input: ReturnType<typeof proposalInput>,
    mutate: (context: GitHubIssueIntentBuildContext) => void,
  ) {
    const key = `github-issue:${canonicalSha256({ requestId: input.requestId })}`;
    const marker = buildGitHubIssueContent({
      applicationId,
      bindingId: input.bindingId,
      roadmapItemId: input.roadmapItemId,
      title: input.title,
      body: input.body,
    }).marker;
    const builder = vi.fn((context: GitHubIssueIntentBuildContext) => {
      mutate(context);
      return buildAction(context);
    });
    await expect(
      store.propose(applicationId, input, builder),
    ).rejects.toBeInstanceOf(GitHubIssueIntentAdmissionError);
    expect(builder).toHaveBeenCalledOnce();
    const state = await sql<
      {
        action_count: number;
        event_count: number;
        intent_count: number;
      }[]
    >`
      SELECT
        (SELECT count(*)::int FROM external_actions
          WHERE application_id = ${applicationId} AND idempotency_key = ${key}) AS action_count,
        (SELECT count(*)::int FROM company_events
          WHERE application_id = ${applicationId}
            AND idempotency_key IN (${key}, ${`${key}:admitted`})) AS event_count,
        (SELECT count(*)::int FROM github_issue_intents
          WHERE application_id = ${applicationId} AND marker = ${marker}) AS intent_count
    `;
    expect(state[0]).toEqual({
      action_count: 0,
      event_count: 0,
      intent_count: 0,
    });
  }

  async function waitUntilBlockedBy(blockerPid: number) {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const [blocked] = await sql<{ blocked: boolean }[]>`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity activity
           WHERE ${blockerPid} = ANY(pg_blocking_pids(activity.pid))
        ) AS blocked
      `;
      if (blocked?.blocked) return true;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return false;
  }

  async function advisoryWaiters(lockKey: string) {
    const rows = await sql<{ pid: number; blockers: number[] }[]>`
      SELECT waiting.pid, pg_blocking_pids(waiting.pid) AS blockers
        FROM pg_locks waiting
       WHERE waiting.locktype = 'advisory'
         AND waiting.mode = 'ExclusiveLock'
         AND NOT waiting.granted
         AND waiting.classid =
             ((hashtextextended(${lockKey}, 0) >> 32) & 4294967295)::oid
         AND waiting.objid =
             (hashtextextended(${lockKey}, 0) & 4294967295)::oid
         AND waiting.objsubid = 1
       ORDER BY waiting.waitstart, waiting.pid
    `;
    return rows;
  }

  async function waitForAdvisoryWaiters(lockKey: string, minimum: number) {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const waiters = await advisoryWaiters(lockKey);
      if (waiters.length >= minimum) return waiters;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return advisoryWaiters(lockKey);
  }

  async function refuseAfterConcurrentWriter(
    input: ReturnType<typeof proposalInput>,
    lock: (transaction: TransactionSql) => Promise<unknown>,
    mutate: (transaction: TransactionSql) => Promise<unknown>,
  ) {
    let releaseWriter!: () => void;
    const release = new Promise<void>((resolve) => {
      releaseWriter = resolve;
    });
    let markWriterReady!: (pid: number) => void;
    const writerReady = new Promise<number>((resolve) => {
      markWriterReady = resolve;
    });
    const writer = blocker.begin(async (transaction) => {
      const [pid] = await transaction<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid
      `;
      if (!pid) throw new Error("Concurrent writer PostgreSQL PID unavailable");
      await lock(transaction);
      await mutate(transaction);
      markWriterReady(pid.pid);
      await release;
    });
    const blockerPid = await writerReady;
    const builder = vi.fn(buildAction);
    const proposal = store.propose(applicationId, input, builder);
    let queued: boolean;
    try {
      queued = await waitUntilBlockedBy(blockerPid);
    } finally {
      releaseWriter();
    }
    await writer;
    expect(queued).toBe(true);
    await expect(proposal).rejects.toBeInstanceOf(
      GitHubIssueIntentAdmissionError,
    );
    expect(builder).not.toHaveBeenCalled();
  }

  it("admits one pending action and replays it before revoked current eligibility", async () => {
    const input = proposalInput();
    const builder = vi.fn(buildAction);
    const first = await store.propose(applicationId, input, builder);
    expect(first).toMatchObject({
      status: "pending_approval",
      riskClass: 3,
      approvalId: expect.any(String),
    });
    expect(first.idempotencyKey).toBe(
      `github-issue:${canonicalSha256({ requestId: input.requestId })}`,
    );
    expect(builder).toHaveBeenCalledOnce();
    const freshFence = await sql<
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
       WHERE application_id = ${applicationId}
         AND binding_id = ${input.bindingId}
         AND roadmap_item_id = ${input.roadmapItemId}
    `;
    expect(freshFence[0]).toEqual({
      dispatch_started_at: null,
      dispatch_action_id: null,
      dispatch_lease_id: null,
      dispatch_request_sha256: null,
    });

    const state = await sql<
      {
        action_count: number;
        approval_count: number;
        intent_action_id: string;
        event_types: string[];
      }[]
    >`
      SELECT
        (SELECT count(*)::int FROM external_actions
          WHERE application_id = ${applicationId}
            AND action_type = ${githubIssueCreateCapability}) AS action_count,
        (SELECT count(*)::int FROM external_action_approvals
          WHERE application_id = ${applicationId}
            AND external_action_id = ${first.id}) AS approval_count,
        (SELECT active_action_id::text FROM github_issue_intents
          WHERE application_id = ${applicationId} AND binding_id = ${bindingId}
            AND roadmap_item_id = ${roadmapItemId}) AS intent_action_id,
        (SELECT array_agg(event_type ORDER BY event_type) FROM company_events
          WHERE application_id = ${applicationId} AND aggregate_id = ${first.id}) AS event_types
    `;
    expect(state[0]).toMatchObject({
      action_count: 1,
      approval_count: 1,
      intent_action_id: first.id,
      event_types: [
        "external_action.proposed",
        "github_issue.proposal_admitted",
      ],
    });
    expect(state[0]?.event_types).not.toContain(
      "github_issue.approval_admitted",
    );

    await sql`UPDATE application_controls SET external_actions_enabled = false,
      publishing_enabled = false WHERE application_id = ${applicationId}`;
    const replayBuilder = vi.fn(buildAction);
    await expect(
      store.propose(applicationId, input, replayBuilder),
    ).resolves.toEqual(first);
    expect(replayBuilder).not.toHaveBeenCalled();

    const conflictingInput = { ...input, title: "Different title" };
    await expect(
      store.propose(applicationId, conflictingInput, replayBuilder),
    ).rejects.toBeInstanceOf(ExternalActionConflictError);
    expect(replayBuilder).not.toHaveBeenCalled();
  });

  it("keeps the dispatch fence immutable at the database boundary", async () => {
    await sql`UPDATE application_controls SET external_actions_enabled = true,
      publishing_enabled = true WHERE application_id = ${applicationId}`;
    const prior = await sql<Array<{ id: string; status: string }>>`
      SELECT id::text, status FROM external_actions
       WHERE application_id = ${applicationId}
         AND action_type = ${githubIssueCreateCapability}
       ORDER BY created_at LIMIT 1
    `;
    if (prior[0]?.status === "pending_approval")
      await actions.resolve(
        applicationId,
        prior[0].id,
        "rejected",
        "fixture-operator",
        "fixture replacement setup",
      );
    const action = await store.propose(
      applicationId,
      proposalInput(),
      buildAction,
    );
    expect(prior[0]?.status).toBe("pending_approval");
    const replacementState = await sql<
      {
        status: string;
        active_action_id: string;
      }[]
    >`
      SELECT action.status, intent.active_action_id::text
        FROM external_actions action
        JOIN github_issue_intents intent
          ON intent.application_id = action.application_id
         AND intent.active_action_id = action.id
       WHERE action.application_id = ${applicationId} AND action.id = ${action.id}
    `;
    expect(replacementState[0]).toEqual({
      status: "pending_approval",
      active_action_id: action.id,
    });

    await expectRefusalWithoutPersistence(proposalInput(), true);

    for (const status of [
      "proposed",
      "approved",
      "executing",
      "succeeded",
      "failed",
      "reconciling",
      "cancelled",
    ] as const) {
      if (status === "approved")
        await sql`UPDATE external_actions SET status = ${status},
          approved_request_sha256 = request_sha256
          WHERE application_id = ${applicationId} AND id = ${action.id}`;
      else if (status === "executing")
        await sql`UPDATE external_actions SET status = ${status},
          execution_lease_id = ${randomUUID()},
          execution_lease_expires_at = clock_timestamp() + interval '1 minute'
          WHERE application_id = ${applicationId} AND id = ${action.id}`;
      else
        await sql`UPDATE external_actions SET status = ${status}
          WHERE application_id = ${applicationId} AND id = ${action.id}`;
      try {
        await expectRefusalWithoutPersistence(proposalInput(), true);
        await expect(sql`
          DELETE FROM github_issue_intents
           WHERE application_id = ${applicationId}
             AND binding_id = ${bindingId}
             AND roadmap_item_id = ${roadmapItemId}
        `).rejects.toThrow(
          /only a rejected GitHub issue action can be deleted/,
        );
      } finally {
        await sql`UPDATE external_actions SET status = 'pending_approval',
          approved_request_sha256 = NULL, execution_lease_id = NULL,
          execution_lease_expires_at = NULL
          WHERE application_id = ${applicationId} AND id = ${action.id}`;
      }
    }

    await expect(sql`
      UPDATE github_issue_intents SET dispatch_started_at = clock_timestamp()
       WHERE application_id = ${applicationId} AND binding_id = ${bindingId}
         AND roadmap_item_id = ${roadmapItemId}
    `).rejects.toThrow(/github_issue_intents_dispatch_shape_check/);
    await expect(sql`
      UPDATE github_issue_intents SET dispatch_started_at = clock_timestamp(),
             dispatch_action_id = ${action.id}, dispatch_lease_id = ${randomUUID()},
             dispatch_request_sha256 = 'not-a-digest'
       WHERE application_id = ${applicationId} AND binding_id = ${bindingId}
         AND roadmap_item_id = ${roadmapItemId}
    `).rejects.toThrow(/github_issue_intents_dispatch_digest_check/);
    await expect(sql`
      UPDATE github_issue_intents SET dispatch_started_at = clock_timestamp(),
             dispatch_action_id = ${prior[0]!.id},
             dispatch_lease_id = ${randomUUID()},
             dispatch_request_sha256 = ${action.requestSha256}
       WHERE application_id = ${applicationId} AND binding_id = ${bindingId}
         AND roadmap_item_id = ${roadmapItemId}
    `).rejects.toThrow(/github_issue_intents_dispatch_active_action_check/);
    await expect(sql`
      UPDATE github_issue_intents SET marker = 'changed-marker'
       WHERE application_id = ${applicationId} AND binding_id = ${bindingId}
         AND roadmap_item_id = ${roadmapItemId}
    `).rejects.toThrow(/scope and marker are immutable/);
    await expect(sql`
      UPDATE github_issue_intents SET application_id = ${foreignApplicationId}
       WHERE application_id = ${applicationId} AND binding_id = ${bindingId}
         AND roadmap_item_id = ${roadmapItemId}
    `).rejects.toThrow(/scope and marker are immutable/);
    await expect(sql`
      UPDATE github_issue_intents SET binding_id = ${foreignBindingId}
       WHERE application_id = ${applicationId} AND binding_id = ${bindingId}
         AND roadmap_item_id = ${roadmapItemId}
    `).rejects.toThrow(/scope and marker are immutable/);
    await expect(sql`
      UPDATE github_issue_intents SET roadmap_item_id = ${foreignRoadmapItemId}
       WHERE application_id = ${applicationId} AND binding_id = ${bindingId}
         AND roadmap_item_id = ${roadmapItemId}
    `).rejects.toThrow(/scope and marker are immutable/);

    const foreignScopeMarker = `<!-- lantern:github-issue:v1:${applicationId}:${foreignBindingId}:${roadmapItemId} -->`;
    await expect(sql`
      INSERT INTO github_issue_intents (
        application_id, binding_id, roadmap_item_id, marker, active_action_id
      ) VALUES (
        ${applicationId}, ${foreignBindingId}, ${roadmapItemId},
        ${foreignScopeMarker}, ${action.id}
      )
    `).rejects.toThrow(/github_issue_intents_binding_fk/);
    const foreignItemMarker = `<!-- lantern:github-issue:v1:${applicationId}:${bindingId}:${foreignRoadmapItemId} -->`;
    await expect(sql`
      INSERT INTO github_issue_intents (
        application_id, binding_id, roadmap_item_id, marker, active_action_id
      ) VALUES (
        ${applicationId}, ${bindingId}, ${foreignRoadmapItemId},
        ${foreignItemMarker}, ${action.id}
      )
    `).rejects.toThrow(/github_issue_intents_roadmap_item_fk/);
    const foreignActionMarker = `<!-- lantern:github-issue:v1:${foreignApplicationId}:${foreignBindingId}:${foreignRoadmapItemId} -->`;
    await expect(
      sql.begin(async (transaction) => {
        await transaction`
          INSERT INTO github_issue_intents (
            application_id, binding_id, roadmap_item_id, marker, active_action_id
          ) VALUES (
            ${foreignApplicationId}, ${foreignBindingId}, ${foreignRoadmapItemId},
            ${foreignActionMarker}, ${action.id}
          )
        `;
      }),
    ).rejects.toThrow(/github_issue_intents_active_action_fk/);

    const deferredItemId = randomUUID();
    await createCurrentRoadmapItem(deferredItemId);
    const deferredMarker = buildGitHubIssueContent({
      applicationId,
      bindingId,
      roadmapItemId: deferredItemId,
      title: "Deferred FK fixture",
      body: "Fixture only",
    }).marker;
    await expect(
      sql.begin(async (transaction) => {
        await transaction`
          INSERT INTO github_issue_intents (
            application_id, binding_id, roadmap_item_id, marker, active_action_id
          ) VALUES (
            ${applicationId}, ${bindingId}, ${deferredItemId},
            ${deferredMarker}, ${randomUUID()}
          )
        `;
      }),
    ).rejects.toThrow(/github_issue_intents_active_action_fk/);

    await sql`
      UPDATE github_issue_intents
         SET dispatch_started_at = clock_timestamp(),
             dispatch_action_id = active_action_id,
             dispatch_lease_id = ${randomUUID()},
             dispatch_request_sha256 = ${action.requestSha256}
       WHERE application_id = ${applicationId} AND binding_id = ${bindingId}
         AND roadmap_item_id = ${roadmapItemId}
    `;
    await expect(
      actions.resolve(
        applicationId,
        action.id,
        "approved",
        "fixture-operator",
        "fenced intent must refuse approval",
        undefined,
        guardApprovalInTransaction,
      ),
    ).rejects.toBeInstanceOf(ExternalActionApprovalStateError);
    const fencedApprovalState = await sql<
      {
        action_status: string;
        approval_status: string;
        approval_events: number;
      }[]
    >`
      SELECT action.status AS action_status,
             approval.status AS approval_status,
             (SELECT count(*)::int FROM company_events
               WHERE application_id = ${applicationId}
                 AND aggregate_id = action.id
                 AND event_type = 'github_issue.approval_admitted') AS approval_events
        FROM external_actions action
        JOIN external_action_approvals approval
          ON approval.application_id = action.application_id
         AND approval.external_action_id = action.id
       WHERE action.application_id = ${applicationId} AND action.id = ${action.id}
    `;
    expect(fencedApprovalState[0]).toEqual({
      action_status: "pending_approval",
      approval_status: "pending",
      approval_events: 0,
    });
    await expect(sql`
      UPDATE github_issue_intents SET active_action_id = ${randomUUID()}
       WHERE application_id = ${applicationId} AND binding_id = ${bindingId}
         AND roadmap_item_id = ${roadmapItemId}
    `).rejects.toThrow(/fenced GitHub issue intent is immutable/);
    await expect(sql`
      UPDATE github_issue_intents SET dispatch_started_at = NULL,
             dispatch_action_id = NULL, dispatch_lease_id = NULL,
             dispatch_request_sha256 = NULL
       WHERE application_id = ${applicationId} AND binding_id = ${bindingId}
         AND roadmap_item_id = ${roadmapItemId}
    `).rejects.toThrow(/fenced GitHub issue intent is immutable/);
    await expect(sql`
      DELETE FROM github_issue_intents
       WHERE application_id = ${applicationId} AND binding_id = ${bindingId}
         AND roadmap_item_id = ${roadmapItemId}
    `).rejects.toThrow(/fenced GitHub issue intent cannot be deleted/);
    await expectRefusalWithoutPersistence(proposalInput(), true);
  });

  it("allows deleting an unfenced intent only after its action is rejected", async () => {
    const itemId = randomUUID();
    await createCurrentRoadmapItem(itemId);
    const action = await store.propose(
      applicationId,
      { ...proposalInput(), roadmapItemId: itemId },
      buildAction,
    );
    await expect(sql`
      DELETE FROM github_issue_intents
       WHERE application_id = ${applicationId}
         AND binding_id = ${bindingId}
         AND roadmap_item_id = ${itemId}
    `).rejects.toThrow(/only a rejected GitHub issue action can be deleted/);
    await actions.resolve(
      applicationId,
      action.id,
      "rejected",
      "fixture-operator",
      "rejected intent deletion setup",
    );
    await sql`
      DELETE FROM github_issue_intents
       WHERE application_id = ${applicationId}
         AND binding_id = ${bindingId}
         AND roadmap_item_id = ${itemId}
    `;
    const remaining = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM github_issue_intents
       WHERE application_id = ${applicationId}
         AND binding_id = ${bindingId}
         AND roadmap_item_id = ${itemId}
    `;
    expect(remaining[0]?.count).toBe(0);
  });

  it("approves only through the current intent and policy guard", async () => {
    await sql`UPDATE application_controls SET external_actions_enabled = true,
      publishing_enabled = true WHERE application_id = ${applicationId}`;
    await createCurrentRoadmapItem(approvalRoadmapItemId);
    const action = await store.propose(
      applicationId,
      { ...proposalInput(), roadmapItemId: approvalRoadmapItemId },
      buildAction,
    );
    const approved = await actions.resolve(
      applicationId,
      action.id,
      "approved",
      "fixture-operator",
      "current intent and policy verified",
      undefined,
      guardApprovalInTransaction,
    );
    expect(approved.status).toBe("approved");
    const events = await sql<{ event_type: string }[]>`
      SELECT event_type FROM company_events
       WHERE application_id = ${applicationId} AND aggregate_id = ${action.id}
       ORDER BY event_type
    `;
    expect(events.map(({ event_type }) => event_type)).toContain(
      "github_issue.approval_admitted",
    );
  });

  it("rolls back approval when current controls revoke admission", async () => {
    const itemId = randomUUID();
    await createCurrentRoadmapItem(itemId);
    const action = await store.propose(
      applicationId,
      { ...proposalInput(), roadmapItemId: itemId },
      buildAction,
    );
    await sql`UPDATE application_controls SET publishing_enabled = false
      WHERE application_id = ${applicationId}`;
    try {
      await expect(
        actions.resolve(
          applicationId,
          action.id,
          "approved",
          "fixture-operator",
          "must be refused after controls change",
          undefined,
          guardApprovalInTransaction,
        ),
      ).rejects.toThrow();
    } finally {
      await sql`UPDATE application_controls SET publishing_enabled = true
        WHERE application_id = ${applicationId}`;
    }
    const state = await sql<
      {
        action_status: string;
        approval_status: string;
        approval_event_count: number;
      }[]
    >`
      SELECT
        action.status AS action_status,
        approval.status AS approval_status,
        (SELECT count(*)::int FROM company_events
          WHERE application_id = ${applicationId} AND aggregate_id = ${action.id}
            AND event_type = 'github_issue.approval_admitted') AS approval_event_count
      FROM external_actions action
      JOIN external_action_approvals approval
        ON approval.application_id = action.application_id
       AND approval.external_action_id = action.id
      WHERE action.application_id = ${applicationId} AND action.id = ${action.id}
    `;
    expect(state[0]).toEqual({
      action_status: "pending_approval",
      approval_status: "pending",
      approval_event_count: 0,
    });
  });

  it("rolls back approval when the committed roadmap source changes", async () => {
    const itemId = randomUUID();
    const currentDecision = await createCurrentRoadmapItem(itemId);
    const action = await store.propose(
      applicationId,
      { ...proposalInput(), roadmapItemId: itemId },
      buildAction,
    );
    await roadmap.createDecision({
      id: randomUUID(),
      applicationId,
      roadmapItemId: itemId,
      requestId: randomUUID(),
      requestSha256: canonicalSha256({ itemId, action: "reject" }),
      action: "reject",
      citedEvidenceId: evidenceId,
      supersedesDecisionId: currentDecision.id,
      rationale: "The current source no longer supports this issue",
      createdBy: "fixture",
      createdAt: new Date().toISOString(),
    });
    await expect(
      actions.resolve(
        applicationId,
        action.id,
        "approved",
        "fixture-operator",
        "source decision changed after proposal",
        undefined,
        guardApprovalInTransaction,
      ),
    ).rejects.toBeInstanceOf(ExternalActionApprovalStateError);
    const state = await sql<
      {
        action_status: string;
        approval_status: string;
        approval_events: number;
      }[]
    >`
      SELECT action.status AS action_status,
             approval.status AS approval_status,
             (SELECT count(*)::int FROM company_events
               WHERE application_id = ${applicationId}
                 AND aggregate_id = action.id
                 AND event_type = 'github_issue.approval_admitted') AS approval_events
        FROM external_actions action
        JOIN external_action_approvals approval
          ON approval.application_id = action.application_id
         AND approval.external_action_id = action.id
       WHERE action.application_id = ${applicationId} AND action.id = ${action.id}
    `;
    expect(state[0]).toEqual({
      action_status: "pending_approval",
      approval_status: "pending",
      approval_events: 0,
    });
  });

  it("refuses approval when the live intent points to another valid pending action", async () => {
    const firstItemId = randomUUID();
    const secondItemId = randomUUID();
    await createCurrentRoadmapItem(firstItemId);
    await createCurrentRoadmapItem(secondItemId);
    const first = await store.propose(
      applicationId,
      { ...proposalInput(), roadmapItemId: firstItemId },
      buildAction,
    );
    const second = await store.propose(
      applicationId,
      { ...proposalInput(), roadmapItemId: secondItemId },
      buildAction,
    );
    const firstMarker = parseGitHubIssueCreateActionRequest(first.request)
      .content.marker;
    await sql`UPDATE external_actions SET status = 'rejected'
      WHERE application_id = ${applicationId} AND id = ${first.id}`;
    await sql`UPDATE github_issue_intents SET active_action_id = ${second.id}
      WHERE application_id = ${applicationId} AND marker = ${firstMarker}`;
    await sql`UPDATE external_actions SET status = 'pending_approval'
      WHERE application_id = ${applicationId} AND id = ${first.id}`;

    try {
      await expect(
        actions.resolve(
          applicationId,
          first.id,
          "approved",
          "fixture-operator",
          "intent no longer owns this action",
          undefined,
          guardApprovalInTransaction,
        ),
      ).rejects.toBeInstanceOf(ExternalActionApprovalStateError);
      const state = await sql<
        {
          action_status: string;
          approval_status: string;
          active_action_id: string;
          approval_events: number;
        }[]
      >`
        SELECT action.status AS action_status,
               approval.status AS approval_status,
               intent.active_action_id::text,
               (SELECT count(*)::int FROM company_events
                 WHERE application_id = ${applicationId}
                   AND aggregate_id = action.id
                   AND event_type = 'github_issue.approval_admitted') AS approval_events
          FROM external_actions action
          JOIN external_action_approvals approval
            ON approval.application_id = action.application_id
           AND approval.external_action_id = action.id
          JOIN github_issue_intents intent
            ON intent.application_id = action.application_id
           AND intent.marker = ${firstMarker}
         WHERE action.application_id = ${applicationId} AND action.id = ${first.id}
      `;
      expect(state[0]).toEqual({
        action_status: "pending_approval",
        approval_status: "pending",
        active_action_id: second.id,
        approval_events: 0,
      });
    } finally {
      await sql`UPDATE external_actions SET status = 'rejected'
        WHERE application_id = ${applicationId} AND id = ${second.id}`;
      await sql`UPDATE github_issue_intents SET active_action_id = ${first.id}
        WHERE application_id = ${applicationId} AND marker = ${firstMarker}`;
      await sql`UPDATE external_actions SET status = 'pending_approval'
        WHERE application_id = ${applicationId} AND id = ${second.id}`;
    }
  });

  it("refuses an item whose latest roadmap decision is not an accepted commit", async () => {
    const itemId = randomUUID();
    const prior = await createCurrentRoadmapItem(itemId);
    const rejected = await roadmap.createDecision({
      id: randomUUID(),
      applicationId,
      roadmapItemId: itemId,
      requestId: randomUUID(),
      requestSha256: "d".repeat(64),
      action: "reject",
      citedEvidenceId: evidenceId,
      supersedesDecisionId: prior.id,
      rationale: "The latest decision withdraws the earlier commitment",
      createdBy: "fixture",
      createdAt: new Date().toISOString(),
    });
    expect(rejected.decision.verdict).toBe("accepted");
    await expectRefusalWithoutPersistence({
      ...proposalInput(),
      roadmapItemId: itemId,
    });
  });

  it.each([
    ["internal evidence", "internal" as const, new Date(), null],
    [
      "expired evidence",
      "public" as const,
      new Date(Date.now() - 2 * 24 * 60 * 60 * 1_000),
      new Date(Date.now() - 1_000),
    ],
  ])(
    "refuses %s through current evidence admission",
    async (_, sensitivity, observedAt, expiresAt) => {
      const evidence = randomUUID();
      const itemId = randomUUID();
      await insertTestEvidence(evidence, sensitivity, observedAt, expiresAt);
      await createCurrentRoadmapItem(itemId, applicationId, evidence);
      await expectRefusalWithoutPersistence({
        ...proposalInput(),
        roadmapItemId: itemId,
      });
    },
  );

  it("refuses future-dated public evidence despite an accepted current commit", async () => {
    const evidence = randomUUID();
    const itemId = randomUUID();
    await insertTestEvidence(
      evidence,
      "public",
      new Date(Date.now() + 24 * 60 * 60 * 1_000),
    );
    const decision = await createCurrentRoadmapItem(
      itemId,
      applicationId,
      evidence,
    );
    expect(decision).toMatchObject({
      action: "commit",
      verdict: "accepted",
      citedEvidenceId: evidence,
    });
    await expectRefusalWithoutPersistence(
      { ...proposalInput(), roadmapItemId: itemId },
      false,
      /proposal was denied:.*evidence_reference_unavailable/,
    );
  });

  it("keeps old public evidence pending human approval with the stale reason persisted", async () => {
    const evidence = randomUUID();
    const itemId = randomUUID();
    await insertTestEvidence(
      evidence,
      "public",
      new Date("2000-01-01T00:00:00.000Z"),
    );
    await createCurrentRoadmapItem(itemId, applicationId, evidence);
    const input = { ...proposalInput(), roadmapItemId: itemId };
    const action = await store.propose(applicationId, input, buildAction);
    expect(action.status).toBe("pending_approval");
    const [event] = await sql<
      { payload: { reasons: string[]; evidenceIds: string[] } }[]
    >`
      SELECT payload FROM company_events
       WHERE application_id = ${applicationId}
         AND aggregate_id = ${action.id}
         AND event_type = 'github_issue.proposal_admitted'
    `;
    expect(event?.payload.reasons).toContain("evidence_stale");
    expect(event?.payload.evidenceIds).toContain(evidence);
  });

  it("refuses synthetic public feedback evidence after its immutable correction advances the current pointer", async () => {
    const configuration = {
      productSummary: "Synthetic deidentified issue-intent fixture",
      goals: [
        {
          slug: "activation",
          title: "Improve activation",
          description: "Increase the share of users who activate",
          targetMetric: "activation",
        },
      ],
    };
    await sql`
      INSERT INTO application_configurations (application_id, configuration)
      VALUES (${applicationId}, ${sql.json(configuration)})
    `;
    const seriesId = randomUUID();
    const definitionSha256 = "e".repeat(64);
    await sql`
      INSERT INTO metric_series (
        application_id, id, company_id, provider, stream, metric, unit,
        dimensions, definition_sha256, trace_id, created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${seriesId}, ${companyId}, 'fixture', 'metrics',
        'activation', 'ratio', ${sql.json({})}, ${definitionSha256},
        ${randomUUID()}, 'service', 'github-issue-intent-fixture'
      )
    `;

    const externalKeySha256 = canonicalSha256({ feedback: randomUUID() });
    const stream = productFeedbackStream;
    const firstObservedAt = new Date(Date.now() - 60_000).toISOString();
    const feedbackId = randomUUID();
    const sourceText = "Synthetic deidentified activation feedback";
    const evidenceFor = (
      id: string,
      observedAt: string,
      text: string,
    ): Evidence => {
      const content = {
        kind: "customer_voice",
        schemaVersion: "1.0.0",
        sourceKind: "feedback",
        provider: productFeedbackProvider,
        externalKeySha256,
        lifecycle: "active",
        rating: null,
        locale: "en",
        text,
        redactions: {},
        untrusted: true,
      };
      return parseCompanyDefinition<Evidence>("Evidence", {
        id,
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId,
        applicationId,
        createdAt: new Date().toISOString(),
        createdBy: { kind: "service", id: "synthetic-feedback-fixture" },
        traceId: randomUUID(),
        causationId: null,
        correlationId: null,
        provenance: [],
        source: `customer_voice:${productFeedbackProvider}:feedback`,
        observedAt,
        content,
        contentSha256: canonicalSha256(content),
        confidence: 1,
        sensitivity: "public",
        artifactId: null,
        expiresAt: null,
      });
    };
    const firstEvidence = evidenceFor(
      randomUUID(),
      firstObservedAt,
      sourceText,
    );
    const customerVoice = new PostgresCustomerVoiceStore(sql);
    await expect(
      customerVoice.recordItem({
        companyId,
        applicationId,
        provider: productFeedbackProvider,
        stream,
        connectionId: null,
        externalKeySha256,
        evidence: firstEvidence,
        lifecycle: "active",
        sourceUpdatedAt: firstObservedAt,
        seenAt: new Date().toISOString(),
      }),
    ).resolves.toBe("created");
    await sql`
      INSERT INTO product_feedback_submissions (
        application_id, id, request_id, request_sha256, external_key_sha256,
        category, platform, locale, app_version, submitted_by, occurred_at
      ) VALUES (
        ${applicationId}, ${feedbackId}, ${randomUUID()}, ${canonicalSha256({ feedbackId })},
        ${externalKeySha256}, 'usability', NULL, 'en', NULL,
        'synthetic-fixture', ${firstObservedAt}
      )
    `;

    const goal = (
      await new PostgresProductGoalCommitmentStore(sql).createCommitment({
        id: randomUUID(),
        applicationId,
        requestId: randomUUID(),
        requestSha256: canonicalSha256({ seriesId, feedbackId }),
        goalSlug: "activation",
        seriesId,
        targetDirection: "increase",
        targetValue: "0.5",
        evaluationWindowDays: 30,
        baselineObservationId: null,
        citedEvidenceId: firstEvidence.id,
        supersedesCommitmentId: null,
        createdBy: "synthetic-fixture",
        createdAt: new Date().toISOString(),
      })
    ).commitment;
    const itemId = randomUUID();
    const item = RoadmapItemSchema.parse({
      id: itemId,
      applicationId,
      requestId: randomUUID(),
      requestSha256: canonicalSha256({ feedbackId, goalId: goal.id }),
      title: "Clarify activation workflow",
      problem: "Synthetic deidentified feedback indicates a workflow issue",
      originEvidenceId: firstEvidence.id,
      originOpportunityId: null,
      createdBy: "synthetic-fixture",
      createdAt: new Date().toISOString(),
      feedbackProposal: {
        schemaVersion: "1.0.0",
        feedbackId,
        feedbackVersion: 1,
        goalCommitmentId: goal.id,
        priority: "high",
        prediction: "Clarifying the workflow improves activation",
        alternatives: ["Keep the existing workflow"],
        uncertainty: "This synthetic record is not prevalence evidence",
      },
    });
    const createdItem = (await roadmap.createItem(item)).item;
    const proposedDecision = (
      await roadmap.listDecisions(applicationId, itemId)
    )[0];
    if (!proposedDecision)
      throw new Error("Feedback roadmap proposal decision missing");
    const committedDecision = await roadmap.createDecision({
      id: randomUUID(),
      applicationId,
      roadmapItemId: itemId,
      requestId: randomUUID(),
      requestSha256: canonicalSha256({ itemId, action: "commit" }),
      action: "commit",
      citedEvidenceId: firstEvidence.id,
      supersedesDecisionId: proposedDecision.id,
      rationale: "Commit to the synthetic, currently evidenced proposal",
      createdBy: "synthetic-fixture",
      createdAt: new Date().toISOString(),
    });
    expect(committedDecision.decision.action).toBe("commit");
    expect(createdItem.feedbackProposal?.feedbackId).toBe(feedbackId);

    const action = await store.propose(
      applicationId,
      { ...proposalInput(), roadmapItemId: itemId },
      buildAction,
    );
    expect(action.status).toBe("pending_approval");
    const correctionObservedAt = new Date().toISOString();
    const correction = evidenceFor(
      randomUUID(),
      correctionObservedAt,
      "Synthetic corrected activation feedback",
    );
    await expect(
      customerVoice.recordItem({
        companyId,
        applicationId,
        provider: productFeedbackProvider,
        stream,
        connectionId: null,
        externalKeySha256,
        evidence: correction,
        lifecycle: "active",
        sourceUpdatedAt: correctionObservedAt,
        seenAt: correctionObservedAt,
      }),
    ).resolves.toBe("updated");

    await expectRefusalWithoutPersistence({
      ...proposalInput(),
      roadmapItemId: itemId,
    });
    await expect(
      actions.resolve(
        applicationId,
        action.id,
        "approved",
        "fixture-operator",
        "feedback evidence was corrected after proposal",
        undefined,
        guardApprovalInTransaction,
      ),
    ).rejects.toBeInstanceOf(ExternalActionApprovalStateError);
    const afterCorrection = await sql<
      {
        action_status: string;
        approval_status: string;
        active_evidence_id: string;
        event_types: string[];
      }[]
    >`
      SELECT action.status AS action_status,
             approval.status AS approval_status,
             voice.current_evidence_id::text AS active_evidence_id,
             ARRAY(SELECT event_type FROM company_events
                    WHERE application_id = ${applicationId}
                      AND aggregate_id = action.id
                    ORDER BY event_type) AS event_types
        FROM external_actions action
        JOIN external_action_approvals approval
          ON approval.application_id = action.application_id
         AND approval.external_action_id = action.id
        JOIN customer_voice_items voice
          ON voice.application_id = ${applicationId}
         AND voice.provider = ${productFeedbackProvider}
         AND voice.stream = ${stream}
         AND voice.external_key_sha256 = ${externalKeySha256}
       WHERE action.application_id = ${applicationId} AND action.id = ${action.id}
    `;
    expect(afterCorrection[0]).toEqual({
      action_status: "pending_approval",
      approval_status: "pending",
      active_evidence_id: correction.id,
      event_types: [
        "external_action.proposed",
        "github_issue.proposal_admitted",
      ],
    });
  });

  it("refuses a currently active observe-only policy and restores proposal authority", async () => {
    const actor = { kind: "human" as const, id: "fixture-operator" };
    const reason = "fixture policy denial for issue admission";
    const revisions = await autonomy.listRevisions(
      applicationId,
      githubIssueCreateCapability,
      githubIssueCreateActionKind,
      100,
    );
    const active = revisions.find((revision) => revision.status === "active");
    if (!active) throw new Error("Active fixture autonomy policy missing");

    const setPolicy = async (
      autonomyLevel: CapabilityAutonomyPolicyBody["autonomyLevel"],
      expectedActiveRevisionId: string,
    ) => {
      const body = CapabilityAutonomyPolicyBodySchema.parse({
        ...policy(),
        autonomyLevel,
      });
      const revision = await autonomy.createDraft({
        applicationId,
        id: randomUUID(),
        requestId: randomUUID(),
        requestSha256: canonicalSha256({ body, reason }),
        policy: body,
        policySha256: canonicalSha256(body),
        actor,
        reason,
        now: new Date().toISOString(),
      });
      await autonomy.activate({
        applicationId,
        revisionId: revision.result.revision.id,
        expectedActiveRevisionId,
        requestId: randomUUID(),
        requestSha256: canonicalSha256({
          revisionId: revision.result.revision.id,
          expectedActiveRevisionId,
        }),
        actor,
        reason,
        now: new Date().toISOString(),
      });
      return revision.result.revision.id;
    };

    const deniedRevisionId = await setPolicy("observe", active.id);
    try {
      await expectRefusalWithoutPersistence(proposalInput());
    } finally {
      await setPolicy("propose", deniedRevisionId);
    }
  });

  it.each([
    [
      "binding",
      async (transaction: TransactionSql) =>
        transaction`SELECT id FROM repository_bindings WHERE id = ${bindingId} FOR UPDATE`,
      async (transaction: TransactionSql) =>
        transaction`UPDATE repository_bindings SET enabled = false WHERE id = ${bindingId}`,
      () =>
        sql`UPDATE repository_bindings SET enabled = true WHERE id = ${bindingId}`,
    ],
    [
      "write connection",
      async (transaction: TransactionSql) =>
        transaction`SELECT id FROM integration_connections WHERE id = ${writeConnectionId} FOR UPDATE`,
      async (transaction: TransactionSql) =>
        transaction`UPDATE integration_connections SET enabled = false WHERE id = ${writeConnectionId}`,
      () =>
        sql`UPDATE integration_connections SET enabled = true WHERE id = ${writeConnectionId}`,
    ],
    [
      "application controls",
      async (transaction: TransactionSql) =>
        transaction`SELECT application_id FROM application_controls WHERE application_id = ${applicationId} FOR UPDATE`,
      async (transaction: TransactionSql) =>
        transaction`UPDATE application_controls SET external_actions_enabled = false WHERE application_id = ${applicationId}`,
      () =>
        sql`UPDATE application_controls SET external_actions_enabled = true WHERE application_id = ${applicationId}`,
    ],
  ])(
    "observes a committed concurrent %s revocation without lock inversion",
    async (_label, lock, mutate, restore) => {
      const itemId = randomUUID();
      await createCurrentRoadmapItem(itemId);
      try {
        await refuseAfterConcurrentWriter(
          { ...proposalInput(), roadmapItemId: itemId },
          lock,
          mutate,
        );
      } finally {
        await restore();
      }
    },
  );

  it("serializes concurrent same-key proposals before eligibility and building", async () => {
    await createCurrentRoadmapItem(concurrentRoadmapItemId);
    const input = {
      ...proposalInput(),
      roadmapItemId: concurrentRoadmapItemId,
    };
    const builderA = vi.fn(buildAction);
    const builderB = vi.fn(buildAction);
    const [first, second] = await Promise.all([
      store.propose(applicationId, input, builderA),
      store.propose(applicationId, input, builderB),
    ]);
    expect(second).toEqual(first);
    expect(builderA.mock.calls.length + builderB.mock.calls.length).toBe(1);
    const persisted = await sql<
      { action_count: number; admission_count: number }[]
    >`
      SELECT
        (SELECT count(*)::int FROM external_actions
          WHERE application_id = ${applicationId}
            AND action_type = ${githubIssueCreateCapability}
            AND idempotency_key = ${first.idempotencyKey}) AS action_count,
        (SELECT count(*)::int FROM company_events
          WHERE application_id = ${applicationId}
            AND aggregate_id = ${first.id}
            AND event_type = 'github_issue.proposal_admitted') AS admission_count
    `;
    expect(persisted[0]).toEqual({ action_count: 1, admission_count: 1 });
  });

  it("replays an in-flight winner after queued configuration revocation", async () => {
    await sql`UPDATE application_controls SET external_actions_enabled = true,
      publishing_enabled = true WHERE application_id = ${applicationId}`;
    const itemId = randomUUID();
    await createCurrentRoadmapItem(itemId);
    const input = { ...proposalInput(), roadmapItemId: itemId };
    await blocker`SELECT pg_advisory_lock(171171171)`;
    await sql`INSERT INTO github_issue_intent_test_gate (application_id, enabled)
      VALUES (${applicationId}, true)
      ON CONFLICT (application_id) DO UPDATE SET enabled = true`;
    let markBuilderEntered!: () => void;
    const builderEntered = new Promise<void>((resolve) => {
      markBuilderEntered = resolve;
    });
    const winnerBuilder = vi.fn((context: GitHubIssueIntentBuildContext) => {
      markBuilderEntered();
      return buildAction(context);
    });
    const winnerPromise = store.propose(applicationId, input, winnerBuilder);
    await builderEntered;

    let revokerPid = 0;
    let markRevokerPidCaptured!: () => void;
    const revokerPidCaptured = new Promise<void>((resolve) => {
      markRevokerPidCaptured = resolve;
    });
    const revokerPromise = sql.begin(async (transaction) => {
      const [pidRow] = await transaction<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid
      `;
      if (!pidRow) throw new Error("Revoker PostgreSQL PID was unavailable");
      revokerPid = pidRow.pid;
      markRevokerPidCaptured();
      await lockExternalActionProposalKey(
        transaction,
        applicationId,
        githubIssueCreateCapability,
        `github-issue:${canonicalSha256({ requestId: input.requestId })}`,
      );
      await transaction`UPDATE application_controls
        SET external_actions_enabled = false, publishing_enabled = false
        WHERE application_id = ${applicationId}`;
    });
    await revokerPidCaptured;
    const proposalLockKey = `external-action:${applicationId}:${githubIssueCreateCapability}:github-issue:${canonicalSha256({ requestId: input.requestId })}`;
    const revokerWaiters = await waitForAdvisoryWaiters(proposalLockKey, 1);
    const revokerQueued = revokerWaiters.some(
      (waiter) => waiter.pid === revokerPid,
    );

    const replayBuilder = vi.fn(buildAction);
    const replayPromise = store.propose(applicationId, input, replayBuilder);
    const replayWaiters = await waitForAdvisoryWaiters(proposalLockKey, 2);
    const replayWaiter = replayWaiters.find(
      (waiter) =>
        waiter.pid !== revokerPid && waiter.blockers.includes(revokerPid),
    );
    await blocker`SELECT pg_advisory_unlock(171171171)`;
    const winner = await winnerPromise;
    await revokerPromise;
    const replay = await replayPromise;
    expect(revokerQueued).toBe(true);
    expect(replayWaiter).toBeDefined();
    expect(replayWaiter?.pid).not.toBe(revokerPid);
    expect(replay).toEqual(winner);
    expect(replayBuilder).not.toHaveBeenCalled();
    const control = await sql<{ external_actions_enabled: boolean }[]>`
      SELECT external_actions_enabled FROM application_controls
       WHERE application_id = ${applicationId}
    `;
    expect(control[0]?.external_actions_enabled).toBe(false);
    await sql`UPDATE github_issue_intent_test_gate SET enabled = false
      WHERE application_id = ${applicationId}`;
    await sql`UPDATE application_controls SET external_actions_enabled = true,
      publishing_enabled = true WHERE application_id = ${applicationId}`;
  });

  it("observes a policy kill queued before proposal admission on the shared kill lock", async () => {
    const itemId = randomUUID();
    await createCurrentRoadmapItem(itemId);
    const input = { ...proposalInput(), roadmapItemId: itemId };
    const killRequestId = randomUUID();
    const actor = { kind: "human" as const, id: "fixture-operator" };
    let releaseWriter!: () => void;
    const release = new Promise<void>((resolve) => {
      releaseWriter = resolve;
    });
    let markReady!: (pid: number) => void;
    const ready = new Promise<number>((resolve) => {
      markReady = resolve;
    });
    const writer = blocker.begin(async (transaction) => {
      const [backend] = await transaction<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid
      `;
      if (!backend) throw new Error("Policy writer PostgreSQL PID unavailable");
      await lockKill(transaction, applicationId, githubIssueCreateCapability);
      markReady(backend.pid);
      await release;
    });
    const writerPid = await ready;
    const kill = autonomy.setKill({
      applicationId,
      capability: githubIssueCreateCapability,
      killed: true,
      requestId: killRequestId,
      requestSha256: canonicalSha256({ killRequestId, killed: true }),
      actor,
      reason: "queued fixture kill",
      now: new Date().toISOString(),
    });
    const killLockKey = `${applicationId}:capability-autonomy-kill:${githubIssueCreateCapability}`;
    const queuedKill = await waitForAdvisoryWaiters(killLockKey, 1);
    const builder = vi.fn(buildAction);
    const proposal = store.propose(applicationId, input, builder);
    const queuedProposal = await waitForAdvisoryWaiters(killLockKey, 2);
    releaseWriter();
    await writer;
    await kill;
    try {
      await expect(proposal).rejects.toBeInstanceOf(
        GitHubIssueIntentAdmissionError,
      );
    } finally {
      await autonomy.setKill({
        applicationId,
        capability: githubIssueCreateCapability,
        killed: false,
        expectedKillRequestId: killRequestId,
        requestId: randomUUID(),
        requestSha256: canonicalSha256({ killRequestId, killed: false }),
        actor,
        reason: "restore fixture kill",
        now: new Date().toISOString(),
      });
    }
    expect(queuedKill).toHaveLength(1);
    expect(queuedProposal).toHaveLength(2);
    expect(queuedProposal[1]?.pid).not.toBe(queuedProposal[0]?.pid);
    expect(queuedProposal[0]?.blockers).toContain(writerPid);
    expect(queuedProposal[1]?.blockers).toContain(queuedProposal[0]?.pid);
    expect(builder).not.toHaveBeenCalled();
  });

  it("observes a committed roadmap decision queued before issue admission", async () => {
    const itemId = randomUUID();
    const currentDecision = await createCurrentRoadmapItem(itemId);
    const input = { ...proposalInput(), roadmapItemId: itemId };
    const lockKey = `${applicationId}:roadmap-decision:${itemId}`;
    let releaseWriter!: () => void;
    const release = new Promise<void>((resolve) => {
      releaseWriter = resolve;
    });
    let markReady!: (pid: number) => void;
    const ready = new Promise<number>((resolve) => {
      markReady = resolve;
    });
    const writer = blocker.begin(async (transaction) => {
      const [backend] = await transaction<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid
      `;
      if (!backend)
        throw new Error("Decision writer PostgreSQL PID unavailable");
      await transaction`
        SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))
      `;
      markReady(backend.pid);
      await release;
    });
    const writerPid = await ready;
    const rejectDecision = roadmap.createDecision({
      id: randomUUID(),
      applicationId,
      roadmapItemId: itemId,
      requestId: randomUUID(),
      requestSha256: canonicalSha256({ action: "reject", itemId }),
      action: "reject",
      citedEvidenceId: evidenceId,
      supersedesDecisionId: currentDecision.id,
      rationale: "The concurrently reviewed item is no longer committed",
      createdBy: "fixture",
      createdAt: new Date().toISOString(),
    });
    const decisionWaitKey = `${applicationId}:roadmap-decision:${itemId}`;
    const queuedDecision = await waitForAdvisoryWaiters(decisionWaitKey, 1);
    const builder = vi.fn(buildAction);
    const proposal = store.propose(applicationId, input, builder);
    const queuedProposal = await waitForAdvisoryWaiters(decisionWaitKey, 2);
    releaseWriter();
    await writer;
    const committed = await rejectDecision;
    try {
      await expect(proposal).rejects.toBeInstanceOf(
        GitHubIssueIntentAdmissionError,
      );
    } finally {
      expect(committed.decision.action).toBe("reject");
    }
    expect(queuedDecision).toHaveLength(1);
    expect(queuedProposal).toHaveLength(2);
    expect(queuedProposal[1]?.pid).not.toBe(queuedProposal[0]?.pid);
    expect(queuedProposal[0]?.blockers).toContain(writerPid);
    expect(queuedProposal[1]?.blockers).toContain(queuedProposal[0]?.pid);
    expect(builder).not.toHaveBeenCalled();
    await expectRefusalWithoutPersistence(input);
  });

  it("rejects a builder that mutates its cloned request before persistence", async () => {
    await createCurrentRoadmapItem(builderMutationRoadmapItemId);
    const input = {
      ...proposalInput(),
      roadmapItemId: builderMutationRoadmapItemId,
    };
    const invalidBuilder = (context: GitHubIssueIntentBuildContext) => {
      context.request.content.title = "builder changed trusted content";
      return buildAction(context);
    };
    await expect(
      store.propose(applicationId, input, invalidBuilder),
    ).rejects.toBeInstanceOf(GitHubIssueIntentAdmissionError);
    const persisted = await sql<
      { action_count: number; intent_count: number }[]
    >`
      SELECT
        (SELECT count(*)::int FROM external_actions
          WHERE application_id = ${applicationId}
            AND idempotency_key = ${`github-issue:${canonicalSha256({ requestId: input.requestId })}`}) AS action_count,
        (SELECT count(*)::int FROM github_issue_intents
          WHERE application_id = ${applicationId}
            AND binding_id = ${bindingId}
            AND roadmap_item_id = ${builderMutationRoadmapItemId}) AS intent_count
    `;
    expect(persisted[0]).toEqual({ action_count: 0, intent_count: 0 });
  });

  it("keeps trusted builder scalars and request outside callback mutation", async () => {
    const mutations: ((context: GitHubIssueIntentBuildContext) => void)[] = [
      (context) => {
        (context as unknown as { companyId: string }).companyId = randomUUID();
      },
      (context) => {
        (context as unknown as { idempotencyKey: string }).idempotencyKey =
          "github-issue:wrong-key";
      },
      (context) => {
        (context as unknown as { createdAt: string }).createdAt =
          "2026-01-01T00:00:00.000Z";
      },
      (context) => {
        (context as unknown as { requestSha256: string }).requestSha256 =
          "f".repeat(64);
      },
      (context) => {
        const request = context.request as unknown as {
          content: { title: string };
        };
        request.content.title = "mutated request";
      },
    ];
    for (const [index, mutate] of mutations.entries()) {
      const itemId = randomUUID();
      await createCurrentRoadmapItem(itemId);
      await expectBuilderMutationRefusal(
        { ...proposalInput(), roadmapItemId: itemId },
        mutate,
      );
      expect(index).toBeLessThan(mutations.length);
    }
  });

  it("refuses invalid branch, channel, and connection grants without side effects", async () => {
    await expectRefusalWithoutPersistence({
      ...proposalInput(),
      baseBranch: "release",
    });
    await expectRefusalWithoutPersistence({
      ...proposalInput(),
      writeConnectionId: randomUUID(),
    });
    await expectRefusalWithoutPersistence({
      ...proposalInput(),
      writeConnectionId: foreignWriteConnectionId,
    });
    await expectRefusalWithoutPersistence({
      ...proposalInput(),
      bindingId: foreignBindingId,
    });
    await expectRefusalWithoutPersistence({
      ...proposalInput(),
      roadmapItemId: foreignRoadmapItemId,
    });
    const foreignApplicationInput = proposalInput();
    const foreignApplicationBuilder = vi.fn(buildAction);
    await expect(
      store.propose(
        foreignApplicationId,
        foreignApplicationInput,
        foreignApplicationBuilder,
      ),
    ).rejects.toThrow();
    expect(foreignApplicationBuilder).not.toHaveBeenCalled();
    const foreignApplicationState = await sql<
      { action_count: number; event_count: number; intent_count: number }[]
    >`
      SELECT
        (SELECT count(*)::int FROM external_actions
          WHERE application_id = ${foreignApplicationId}
            AND idempotency_key = ${`github-issue:${canonicalSha256({ requestId: foreignApplicationInput.requestId })}`}) AS action_count,
        (SELECT count(*)::int FROM company_events
          WHERE application_id = ${foreignApplicationId}) AS event_count,
        (SELECT count(*)::int FROM github_issue_intents
          WHERE application_id = ${foreignApplicationId}) AS intent_count
    `;
    expect(foreignApplicationState[0]).toEqual({
      action_count: 0,
      event_count: 0,
      intent_count: 0,
    });

    const writeCases = [
      {
        update: () =>
          sql`UPDATE integration_connections SET enabled = false WHERE id = ${writeConnectionId}`,
        restore: () =>
          sql`UPDATE integration_connections SET enabled = true WHERE id = ${writeConnectionId}`,
      },
      {
        update: () =>
          sql`UPDATE integration_connections SET provider = 'unsupported_write_provider' WHERE id = ${writeConnectionId}`,
        restore: () =>
          sql`UPDATE integration_connections SET provider = 'github_issue_write' WHERE id = ${writeConnectionId}`,
      },
      {
        update: () =>
          sql`UPDATE integration_connections SET manifest_revision = 'github-issue-write.v0' WHERE id = ${writeConnectionId}`,
        restore: () =>
          sql`UPDATE integration_connections SET manifest_revision = 'github-issue-write.v1' WHERE id = ${writeConnectionId}`,
      },
      {
        update: () =>
          sql`UPDATE integration_connections SET capabilities = ${sql.json(["repository.issue.read.github"])} WHERE id = ${writeConnectionId}`,
        restore: () =>
          sql`UPDATE integration_connections SET capabilities = ${sql.json([githubIssueCreateCapability])} WHERE id = ${writeConnectionId}`,
      },
      {
        update: () =>
          sql`UPDATE integration_connections SET granted_scopes = ${sql.json([])} WHERE id = ${writeConnectionId}`,
        restore: () =>
          sql`UPDATE integration_connections SET granted_scopes = ${sql.json(["issues:write"])} WHERE id = ${writeConnectionId}`,
      },
      {
        update: () =>
          sql`UPDATE integration_connections SET secret_ref = NULL WHERE id = ${writeConnectionId}`,
        restore: () =>
          sql`UPDATE integration_connections SET secret_ref = 'GITHUB_WRITE_TOKEN' WHERE id = ${writeConnectionId}`,
      },
      {
        update: () =>
          sql`UPDATE integration_connections SET account_identity = 'github://installations/71/repositories/other' WHERE id = ${writeConnectionId}`,
        restore: () =>
          sql`UPDATE integration_connections SET account_identity = ${repositoryIdentity} WHERE id = ${writeConnectionId}`,
      },
    ];
    for (const [index, testCase] of writeCases.entries()) {
      await testCase.update();
      try {
        await expectRefusalWithoutPersistence(proposalInput());
      } finally {
        await testCase.restore();
      }
      expect(index).toBeLessThan(writeCases.length);
    }

    await sql`UPDATE integration_connections SET enabled = false WHERE id = ${readConnectionId}`;
    try {
      await expectRefusalWithoutPersistence(proposalInput());
    } finally {
      await sql`UPDATE integration_connections SET enabled = true WHERE id = ${readConnectionId}`;
    }

    for (const flag of [
      "external_actions_enabled",
      "publishing_enabled",
    ] as const) {
      await sql`UPDATE application_controls SET ${sql(flag)} = false
        WHERE application_id = ${applicationId}`;
      try {
        await expectRefusalWithoutPersistence(proposalInput());
      } finally {
        await sql`UPDATE application_controls SET ${sql(flag)} = true
          WHERE application_id = ${applicationId}`;
      }
    }

    const stopActor = { kind: "human" as const, id: "fixture-operator" };
    await platformStop.set(
      {
        requestId: randomUUID(),
        stopped: true,
        reason: "fixture stop for refusal test",
      },
      stopActor,
    );
    try {
      await expectRefusalWithoutPersistence(proposalInput());
    } finally {
      await platformStop.set(
        {
          requestId: randomUUID(),
          stopped: false,
          reason: "restore fixture stop",
        },
        stopActor,
      );
    }

    const killRequestId = randomUUID();
    const killActor = { kind: "human" as const, id: "fixture-operator" };
    await autonomy.setKill({
      applicationId,
      capability: githubIssueCreateCapability,
      killed: true,
      requestId: killRequestId,
      requestSha256: canonicalSha256({ killRequestId, killed: true }),
      actor: killActor,
      reason: "fixture policy pause",
      now: new Date().toISOString(),
    });
    try {
      await expectRefusalWithoutPersistence(proposalInput());
    } finally {
      await autonomy.setKill({
        applicationId,
        capability: githubIssueCreateCapability,
        killed: false,
        expectedKillRequestId: killRequestId,
        requestId: randomUUID(),
        requestSha256: canonicalSha256({ killRequestId, killed: false }),
        actor: killActor,
        reason: "restore fixture policy pause",
        now: new Date().toISOString(),
      });
    }

    await sql`UPDATE applications SET status = 'paused' WHERE id = ${applicationId}`;
    try {
      await expectRefusalWithoutPersistence(proposalInput());
    } finally {
      await sql`UPDATE applications SET status = 'active' WHERE id = ${applicationId}`;
    }

    await sql`UPDATE integration_connections
      SET account_identity = 'github://installations/71/repositories/other'
      WHERE id = ${readConnectionId}`;
    try {
      await expectRefusalWithoutPersistence(proposalInput());
    } finally {
      await sql`UPDATE integration_connections SET account_identity = ${repositoryIdentity}
        WHERE id = ${readConnectionId}`;
    }

    await sql`UPDATE repository_bindings SET enabled = false WHERE id = ${bindingId}`;
    try {
      await expectRefusalWithoutPersistence(proposalInput());
    } finally {
      await sql`UPDATE repository_bindings SET enabled = true WHERE id = ${bindingId}`;
    }
  });
}
