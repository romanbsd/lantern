import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import {
  buildGitHubIssueContent,
  buildGitHubIssueCreateActionRequest,
  canonicalSha256,
  gitHubIssueCreateRequestSha256,
} from "@lantern/core";
import type { ExternalAction } from "@lantern/company-model";
import {
  githubIssueCreateCapability,
  type GitHubIssueCreateActionRequest,
} from "@lantern/contracts";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ExternalActionApprovalStateError,
  PostgresExternalActionStore,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("external action approval guard PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_action_guard_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = randomUUID();
  const applicationId = randomUUID();
  const otherCompanyId = randomUUID();
  let sql: ReturnType<typeof postgres>;
  let writer: ReturnType<typeof postgres>;
  let observer: ReturnType<typeof postgres>;
  let store: PostgresExternalActionStore;
  let secondStore: PostgresExternalActionStore;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    writer = postgres(databaseUrl, { max: 1, prepare: false });
    observer = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await writer.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await observer.unsafe(`SET search_path TO ${quote(schema)}, public`);
    secondStore = new PostgresExternalActionStore(writer);
    await sql.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      const directory = new URL("../migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    await sql`INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, 'approval-guard', 'Approval Guard', 'active'),
             (${otherCompanyId}, 'approval-guard-other', 'Other Company', 'active')`;
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, 'approval-guard', 'Approval Guard', 'active', 1000000)`;
    store = new PostgresExternalActionStore(sql);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await Promise.all([
      sql.end({ timeout: 5 }),
      writer.end({ timeout: 5 }),
      observer.end({ timeout: 5 }),
    ]);
  });

  function githubRequest(forApplicationId = applicationId) {
    const bindingId = randomUUID();
    const roadmapItemId = randomUUID();
    const content = buildGitHubIssueContent({
      applicationId: forApplicationId,
      bindingId,
      roadmapItemId,
      title: "Approval guard integration fixture",
      body: "A valid issue request for the PostgreSQL approval guard.",
    });
    const built = buildGitHubIssueCreateActionRequest({
      schemaVersion: "1.0.0",
      kind: "github_issue_create",
      provider: "github",
      adapterRevision: "github-issue-create.v1",
      applicationId: forApplicationId,
      content,
      repository: {
        bindingId,
        version: 1,
        readConnectionId: randomUUID(),
        repositoryIdentity: "github://installations/1/repositories/2",
        owner: "lantern-test",
        name: "approval-guard",
        baseBranch: "main",
      },
      decision: {
        id: randomUUID(),
        requestSha256: "a".repeat(64),
        citedEvidenceId: randomUUID(),
        policyVersion: "test-policy.v1",
      },
      writeConnection: {
        id: randomUUID(),
        version: 1,
        manifestRevision: "github-issue-write.v1",
        accountIdentity: "github://installations/1/repositories/2",
      },
    });
    return {
      ...built,
      previewDiff: JSON.parse(
        JSON.stringify(built.previewDiff),
      ) as ExternalAction["request"],
    };
  }

  function actionFor(
    capability = "repository.issue.create.github",
    request: ExternalAction["request"] = githubRequest(),
  ) {
    const approvalId = randomUUID();
    const action: ExternalAction = {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: new Date().toISOString(),
      createdBy: { kind: "human", id: "operator-1" },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [],
      runId: null,
      capability,
      riskClass: capability === githubIssueCreateCapability ? 3 : 2,
      status: "pending_approval",
      request,
      requestSha256:
        capability === "repository.issue.create.github"
          ? gitHubIssueCreateRequestSha256(request)
          : canonicalSha256(request),
      idempotencyKey: randomUUID(),
      approvalId,
      providerReference: null,
    };
    return action;
  }

  async function propose(
    capability = "repository.issue.create.github",
    request: ExternalAction["request"] = githubRequest(),
  ) {
    const action = actionFor(capability, request);
    await store.propose(
      action,
      null,
      capability === githubIssueCreateCapability
        ? async () => undefined
        : undefined,
    );
    return action;
  }

  async function state(action: ExternalAction) {
    const actions = await sql<
      Array<{ status: string; request: unknown; request_sha256: string }>
    >`
      SELECT status, request, request_sha256 FROM external_actions
       WHERE application_id = ${applicationId} AND id = ${action.id}`;
    const approvals = await sql<
      Array<{ status: string; request_sha256: string }>
    >`
      SELECT status, request_sha256 FROM external_action_approvals
       WHERE application_id = ${applicationId} AND external_action_id = ${action.id}`;
    const events = await sql<Array<{ event_type: string }>>`
      SELECT event_type FROM company_events
       WHERE application_id = ${applicationId} AND aggregate_id = ${action.id}
       ORDER BY event_type`;
    return {
      action: actions[0],
      approval: approvals[0],
      events: events.map((row) => row.event_type),
    };
  }

  it("preserves generic approval and post-update callback behavior", async () => {
    const action = await propose("social.publish", {
      channel: "social",
      text: "fixture",
    });
    const order: string[] = [];
    const posthook = vi.fn(async (_transaction, resolved) => {
      expect(resolved.status).toBe("approved");
      order.push("after");
    });
    const guard = vi.fn(async (_transaction, preloaded, status) => {
      expect(preloaded.status).toBe("pending_approval");
      expect(status).toBe("approved");
      order.push("before");
    });
    await expect(
      store.resolve(
        applicationId,
        action.id,
        "approved",
        "operator-1",
        null,
        posthook,
        guard,
      ),
    ).resolves.toMatchObject({ status: "approved" });
    expect(guard).toHaveBeenCalledOnce();
    expect(posthook).toHaveBeenCalledOnce();
    expect(order).toEqual(["before", "after"]);
    await expect(state(action)).resolves.toMatchObject({
      action: { status: "approved" },
      approval: { status: "approved" },
      events: ["external_action.approved", "external_action.proposed"],
    });

    const rejected = await propose("social.publish", {
      channel: "social",
      text: "reject",
    });
    const rejectionPosthook = vi.fn();
    await store.resolve(
      applicationId,
      rejected.id,
      "rejected",
      "operator-1",
      "stale",
      rejectionPosthook,
    );
    expect(rejectionPosthook).toHaveBeenCalledOnce();
    await expect(state(rejected)).resolves.toMatchObject({
      action: { status: "rejected" },
      approval: { status: "rejected" },
      events: ["external_action.proposed", "external_action.rejected"],
    });
  });

  it("requires and runs the GitHub guard before approval while retaining the sixth posthook", async () => {
    const action = await propose();
    const posthook = vi.fn();
    await expect(
      store.resolve(
        applicationId,
        action.id,
        "approved",
        "operator-1",
        null,
        posthook,
      ),
    ).rejects.toBeInstanceOf(ExternalActionApprovalStateError);
    await expect(state(action)).resolves.toMatchObject({
      action: { status: "pending_approval" },
      approval: { status: "pending" },
      events: ["external_action.proposed"],
    });
    expect(posthook).not.toHaveBeenCalled();

    const guard = vi.fn(async (_transaction, preloaded, status) => {
      expect(preloaded.id).toBe(action.id);
      expect(status).toBe("approved");
    });
    await expect(
      store.resolve(
        applicationId,
        action.id,
        "approved",
        "operator-1",
        null,
        posthook,
        guard,
      ),
    ).resolves.toMatchObject({ status: "approved" });
    expect(guard).toHaveBeenCalledOnce();
    expect(posthook).toHaveBeenCalledOnce();
  });

  it("rejects generic unguarded and autoapproved GitHub proposals", async () => {
    const unguarded = actionFor();
    await expect(store.propose(unguarded)).rejects.toBeInstanceOf(
      ExternalActionApprovalStateError,
    );

    const autoApproved = {
      ...actionFor(),
      status: "approved" as const,
      approvalId: null,
    };
    await expect(
      store.propose(autoApproved, null, async () => undefined),
    ).rejects.toBeInstanceOf(ExternalActionApprovalStateError);
    const rows = await sql<
      Array<{
        action_count: number;
        approval_count: number;
        event_count: number;
      }>
    >`
      SELECT
        (SELECT count(*)::int FROM external_actions
          WHERE application_id = ${applicationId}
            AND id = ANY(${[unguarded.id, autoApproved.id]}::uuid[])) AS action_count,
        (SELECT count(*)::int FROM external_action_approvals
          WHERE application_id = ${applicationId}
            AND external_action_id = ANY(${[unguarded.id, autoApproved.id]}::uuid[])) AS approval_count,
        (SELECT count(*)::int FROM company_events
          WHERE application_id = ${applicationId}
            AND aggregate_id = ANY(${[unguarded.id, autoApproved.id]}::uuid[])) AS event_count
    `;
    expect(rows[0]).toEqual({
      action_count: 0,
      approval_count: 0,
      event_count: 0,
    });
  });

  it("refuses approval when a generic action becomes GitHub while resolution waits on its row lock", async () => {
    const request = githubRequest();
    const action = await propose("social.publish", request);
    const githubDigest = gitHubIssueCreateRequestSha256(request);
    let signalRowLocked!: () => void;
    let allowWriterCommit!: () => void;
    const rowLocked = new Promise<void>((resolve) => {
      signalRowLocked = resolve;
    });
    const writerMayCommit = new Promise<void>((resolve) => {
      allowWriterCommit = resolve;
    });
    const rewrite = writer.begin(async (tx) => {
      await tx`UPDATE external_action_approvals
        SET request_sha256 = ${githubDigest}
        WHERE application_id = ${applicationId} AND external_action_id = ${action.id}`;
      await tx`UPDATE external_actions
        SET action_type = ${githubIssueCreateCapability}, request_sha256 = ${githubDigest}
        WHERE application_id = ${applicationId} AND id = ${action.id}`;
      signalRowLocked();
      await writerMayCommit;
    });
    await rowLocked;

    const resolution = store.resolve(
      applicationId,
      action.id,
      "approved",
      "operator-1",
      null,
    );
    let observedBlockedReader = false;
    try {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const waiters = await observer<Array<{ pid: number }>>`
          SELECT pid FROM pg_stat_activity
           WHERE datname = current_database()
             AND pid <> pg_backend_pid()
             AND wait_event_type = 'Lock'
             AND query ILIKE '%FROM external_actions%'
             AND query ILIKE '%FOR UPDATE%'
        `;
        if (waiters.length > 0) {
          observedBlockedReader = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    } finally {
      allowWriterCommit();
    }
    await rewrite;
    if (!observedBlockedReader) {
      await resolution.catch(() => undefined);
      throw new Error("Resolution did not wait on the locked external action");
    }
    await expect(resolution).rejects.toBeInstanceOf(
      ExternalActionApprovalStateError,
    );
    await expect(state(action)).resolves.toMatchObject({
      action: {
        status: "pending_approval",
        request,
        request_sha256: githubDigest,
      },
      approval: { status: "pending", request_sha256: githubDigest },
      events: ["external_action.proposed"],
    });
    const capability = await sql<Array<{ action_type: string }>>`
      SELECT action_type FROM external_actions
       WHERE application_id = ${applicationId} AND id = ${action.id}
    `;
    expect(capability[0]?.action_type).toBe(githubIssueCreateCapability);
  });

  it("rolls back the action, approval, event and posthook when the pre-resolution callback throws", async () => {
    const action = await propose();
    const posthook = vi.fn();
    await expect(
      store.resolve(
        applicationId,
        action.id,
        "approved",
        "operator-1",
        null,
        posthook,
        async () => {
          throw new Error("guard refused");
        },
      ),
    ).rejects.toThrow("guard refused");
    expect(posthook).not.toHaveBeenCalled();
    await expect(state(action)).resolves.toMatchObject({
      action: { status: "pending_approval" },
      approval: { status: "pending" },
      events: ["external_action.proposed"],
    });
  });

  it("reaches a transaction advisory lock before waiting for the action row lock", async () => {
    const action = await propose();
    const blocker = postgres(databaseUrl, { max: 1, prepare: false });
    let resolution: Promise<ExternalAction> | undefined;
    try {
      await blocker.unsafe(`SET search_path TO ${quote(schema)}, public`);
      await blocker.begin(async (tx) => {
        await tx`SELECT id FROM external_actions
          WHERE application_id = ${applicationId} AND id = ${action.id} FOR UPDATE`;
        await tx`SELECT pg_advisory_lock(${741234567})`;
        const reachedGuardLock = new Promise<void>((resolve) => {
          resolution = store.resolve(
            applicationId,
            action.id,
            "approved",
            "operator-1",
            null,
            undefined,
            async (transaction) => {
              await transaction`SELECT pg_advisory_xact_lock(${741234568})`;
              resolve();
            },
          );
        });
        try {
          await Promise.race([
            reachedGuardLock,
            new Promise<never>((_, reject) =>
              setTimeout(
                () => reject(new Error("guard did not reach its lock")),
                2000,
              ),
            ),
          ]);
        } finally {
          await tx`SELECT pg_advisory_unlock(${741234567})`;
        }
      });
      await resolution;
      await expect(state(action)).resolves.toMatchObject({
        action: { status: "approved" },
        approval: { status: "approved" },
      });
    } finally {
      await blocker.end({ timeout: 5 });
    }
  });

  it("rejects a changed request after the guard without undoing the independent race writer", async () => {
    const action = await propose();
    const changed = githubRequest();
    const changedDigest = gitHubIssueCreateRequestSha256(changed);
    await expect(
      store.resolve(
        applicationId,
        action.id,
        "approved",
        "operator-1",
        null,
        undefined,
        async () => {
          await writer`UPDATE external_actions SET request = ${writer.json(changed)},
            request_sha256 = ${changedDigest}
            WHERE application_id = ${applicationId} AND id = ${action.id}`;
        },
      ),
    ).rejects.toBeInstanceOf(ExternalActionApprovalStateError);
    await expect(state(action)).resolves.toMatchObject({
      action: {
        status: "pending_approval",
        request: changed,
        request_sha256: changedDigest,
      },
      approval: { status: "pending" },
      events: ["external_action.proposed"],
    });
  });

  it("rejects risk-class and approval-reference substitutions after the guard", async () => {
    const changedRisk = await propose("social.publish", {
      channel: "social",
      text: "risk-class race",
    });
    await expect(
      store.resolve(
        applicationId,
        changedRisk.id,
        "approved",
        "operator-1",
        null,
        undefined,
        async () => {
          await writer`UPDATE external_actions SET risk_class = 1
            WHERE application_id = ${applicationId} AND id = ${changedRisk.id}`;
        },
      ),
    ).rejects.toThrow("External action changed during approval resolution");
    await expect(state(changedRisk)).resolves.toMatchObject({
      action: { status: "pending_approval" },
      approval: { status: "pending" },
      events: ["external_action.proposed"],
    });
    const changedRiskRow = await sql<Array<{ risk_class: number }>>`
      SELECT risk_class FROM external_actions
       WHERE application_id = ${applicationId} AND id = ${changedRisk.id}
    `;
    expect(changedRiskRow[0]?.risk_class).toBe(1);

    const changedApproval = await propose("social.publish", {
      channel: "social",
      text: "approval reference race",
    });
    const replacementApproval = await propose("social.publish", {
      channel: "social",
      text: "replacement approval reference",
    });
    const replacementApprovalId = replacementApproval.approvalId;
    if (!replacementApprovalId)
      throw new Error("Replacement action did not receive an approval");
    await expect(
      store.resolve(
        applicationId,
        changedApproval.id,
        "approved",
        "operator-1",
        null,
        undefined,
        async () => {
          await writer`UPDATE external_actions SET approval_id = ${replacementApprovalId}
            WHERE application_id = ${applicationId} AND id = ${changedApproval.id}`;
        },
      ),
    ).rejects.toThrow("External action changed during approval resolution");
    await expect(state(changedApproval)).resolves.toMatchObject({
      action: { status: "pending_approval" },
      approval: { status: "pending" },
      events: ["external_action.proposed"],
    });
    const changedApprovalRow = await sql<Array<{ approval_id: string }>>`
      SELECT approval_id FROM external_actions
       WHERE application_id = ${applicationId} AND id = ${changedApproval.id}
    `;
    expect(changedApprovalRow[0]?.approval_id).toBe(replacementApprovalId);
  });

  it("refuses callback mutation while preserving an independent concurrent writer", async () => {
    const action = await propose();
    const changedRequest = githubRequest();
    const changedDigest = gitHubIssueCreateRequestSha256(changedRequest);
    await expect(
      store.resolve(
        applicationId,
        action.id,
        "approved",
        "operator-1",
        null,
        undefined,
        async (_transaction, preloaded) => {
          await writer`UPDATE external_action_approvals
            SET request_sha256 = ${changedDigest}
            WHERE application_id = ${applicationId} AND external_action_id = ${action.id}`;
          await writer`UPDATE external_actions
            SET request = ${writer.json(changedRequest)}, request_sha256 = ${changedDigest}
            WHERE application_id = ${applicationId} AND id = ${action.id}`;
          (preloaded as ExternalAction).request = changedRequest;
        },
      ),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(state(action)).resolves.toMatchObject({
      action: {
        status: "pending_approval",
        request: changedRequest,
        request_sha256: changedDigest,
      },
      approval: { status: "pending", request_sha256: changedDigest },
      events: ["external_action.proposed"],
    });
  });

  it("deeply freezes the action passed to the pre-resolution guard", async () => {
    const riskAction = await propose("social.publish", {
      channel: "social",
      text: "runtime freeze risk fixture",
    });
    const riskGuard = vi.fn(async (_transaction, preloaded) => {
      (preloaded as ExternalAction).riskClass = 0;
    });
    await expect(
      store.resolve(
        applicationId,
        riskAction.id,
        "approved",
        "operator-1",
        null,
        undefined,
        riskGuard,
      ),
    ).rejects.toBeInstanceOf(TypeError);
    expect(riskGuard).toHaveBeenCalledOnce();
    await expect(state(riskAction)).resolves.toMatchObject({
      action: { status: "pending_approval" },
      approval: { status: "pending" },
      events: ["external_action.proposed"],
    });
    const riskRow = await sql<Array<{ risk_class: number }>>`
      SELECT risk_class FROM external_actions
       WHERE application_id = ${applicationId} AND id = ${riskAction.id}
    `;
    expect(riskRow[0]?.risk_class).toBe(2);

    const requestAction = await propose();
    const requestGuard = vi.fn(async (_transaction, preloaded) => {
      const mutable = preloaded as ExternalAction;
      const request = mutable.request as GitHubIssueCreateActionRequest;
      request.content.title = "Mutated only in guard memory";
    });
    await expect(
      store.resolve(
        applicationId,
        requestAction.id,
        "approved",
        "operator-1",
        null,
        undefined,
        requestGuard,
      ),
    ).rejects.toBeInstanceOf(TypeError);
    expect(requestGuard).toHaveBeenCalledOnce();
    await expect(state(requestAction)).resolves.toMatchObject({
      action: {
        status: "pending_approval",
        request: requestAction.request,
      },
      approval: { status: "pending" },
      events: ["external_action.proposed"],
    });

    const arrayAction = await propose();
    const arrayGuard = vi.fn(async (_transaction, preloaded) => {
      const request = (preloaded as ExternalAction)
        .request as GitHubIssueCreateActionRequest;
      const firstDiff = request.previewDiff[0];
      if (!firstDiff) throw new Error("GitHub request has no preview diff");
      request.previewDiff.push(firstDiff);
    });
    await expect(
      store.resolve(
        applicationId,
        arrayAction.id,
        "approved",
        "operator-1",
        null,
        undefined,
        arrayGuard,
      ),
    ).rejects.toBeInstanceOf(TypeError);
    expect(arrayGuard).toHaveBeenCalledOnce();
    await expect(state(arrayAction)).resolves.toMatchObject({
      action: {
        status: "pending_approval",
        request: arrayAction.request,
      },
      approval: { status: "pending" },
      events: ["external_action.proposed"],
    });
  });

  it("refuses pending approval digest mismatch and malformed GitHub semantic snapshots", async () => {
    const digestMismatch = await propose();
    await sql`UPDATE external_action_approvals SET request_sha256 = ${"b".repeat(64)}
       WHERE application_id = ${applicationId} AND external_action_id = ${digestMismatch.id}`;
    await expect(
      store.resolve(
        applicationId,
        digestMismatch.id,
        "approved",
        "operator-1",
        null,
        undefined,
        async () => undefined,
      ),
    ).rejects.toBeInstanceOf(ExternalActionApprovalStateError);
    await expect(state(digestMismatch)).resolves.toMatchObject({
      action: { status: "pending_approval" },
      approval: { status: "pending", request_sha256: "b".repeat(64) },
      events: ["external_action.proposed"],
    });

    const malformed = await propose();
    const invalidRequest = {
      ...(malformed.request as GitHubIssueCreateActionRequest),
      previewDiff: [],
    };
    await sql`UPDATE external_actions SET request = ${sql.json(invalidRequest)}
       WHERE application_id = ${applicationId} AND id = ${malformed.id}`;
    await expect(
      store.resolve(
        applicationId,
        malformed.id,
        "approved",
        "operator-1",
        null,
        undefined,
        async () => undefined,
      ),
    ).rejects.toMatchObject({
      name: "ExternalActionApprovalStateError",
      cause: expect.any(Error),
    });
    await expect(state(malformed)).resolves.toMatchObject({
      action: { status: "pending_approval" },
      approval: { status: "pending" },
      events: ["external_action.proposed"],
    });

    const staleDigest = await propose();
    const validReplacement = githubRequest();
    const returned = vi.fn(async () => undefined);
    await expect(
      store.resolve(
        applicationId,
        staleDigest.id,
        "approved",
        "operator-1",
        null,
        undefined,
        async () => {
          await writer`UPDATE external_actions SET request = ${writer.json(validReplacement)}
            WHERE application_id = ${applicationId} AND id = ${staleDigest.id}`;
          await returned();
        },
      ),
    ).rejects.toBeInstanceOf(ExternalActionApprovalStateError);
    expect(returned).toHaveBeenCalledOnce();
    await expect(state(staleDigest)).resolves.toMatchObject({
      action: {
        status: "pending_approval",
        request: validReplacement,
        request_sha256: staleDigest.requestSha256,
      },
      approval: { status: "pending" },
      events: ["external_action.proposed"],
    });
  });

  it("keeps guarded rejection available for a corrupt GitHub request", async () => {
    const action = await propose();
    const invalidRequest = {
      ...(action.request as GitHubIssueCreateActionRequest),
      previewDiff: [],
    };
    await sql`UPDATE external_actions SET request = ${sql.json(invalidRequest)}
       WHERE application_id = ${applicationId} AND id = ${action.id}`;
    const guard = vi.fn(async (_transaction, _preloaded, status) => {
      expect(status).toBe("rejected");
    });

    await expect(
      store.resolve(
        applicationId,
        action.id,
        "rejected",
        "operator-1",
        "request preview is corrupt",
        undefined,
        guard,
      ),
    ).resolves.toMatchObject({ status: "rejected" });
    expect(guard).toHaveBeenCalledOnce();
    await expect(state(action)).resolves.toMatchObject({
      action: { status: "rejected", request: invalidRequest },
      approval: { status: "rejected" },
      events: ["external_action.proposed", "external_action.rejected"],
    });
  });

  it("keeps GitHub rejection available without a guard and resolves concurrent approval once", async () => {
    const rejected = await propose();
    await expect(
      store.resolve(
        applicationId,
        rejected.id,
        "rejected",
        "operator-1",
        "config revoked",
      ),
    ).resolves.toMatchObject({ status: "rejected" });

    const concurrent = await propose();
    const guard = async () => undefined;
    const outcomes = await Promise.allSettled([
      store.resolve(
        applicationId,
        concurrent.id,
        "approved",
        "operator-1",
        null,
        undefined,
        guard,
      ),
      secondStore.resolve(
        applicationId,
        concurrent.id,
        "approved",
        "operator-2",
        null,
        undefined,
        guard,
      ),
    ]);
    expect(
      outcomes.filter((outcome) => outcome.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      outcomes.filter((outcome) => outcome.status === "rejected"),
    ).toHaveLength(1);
    const refusal = outcomes.find((outcome) => outcome.status === "rejected");
    expect(
      refusal?.status === "rejected" ? refusal.reason : null,
    ).toBeInstanceOf(ExternalActionApprovalStateError);
    await expect(state(concurrent)).resolves.toMatchObject({
      action: { status: "approved" },
      approval: { status: "approved" },
      events: ["external_action.approved", "external_action.proposed"],
    });
  });

  it("rejects changed company, capability and request application scope after guard return", async () => {
    const changedCompany = await propose();
    await expect(
      store.resolve(
        applicationId,
        changedCompany.id,
        "approved",
        "operator-1",
        null,
        undefined,
        async () => {
          await writer`UPDATE external_actions SET company_id = ${otherCompanyId}
        WHERE application_id = ${applicationId} AND id = ${changedCompany.id}`;
        },
      ),
    ).rejects.toBeInstanceOf(ExternalActionApprovalStateError);
    await expect(state(changedCompany)).resolves.toMatchObject({
      action: { status: "pending_approval" },
      approval: { status: "pending" },
      events: ["external_action.proposed"],
    });

    const changedCapability = await propose();
    await expect(
      store.resolve(
        applicationId,
        changedCapability.id,
        "approved",
        "operator-1",
        null,
        undefined,
        async () => {
          await writer`UPDATE external_actions SET action_type = 'social.publish'
        WHERE application_id = ${applicationId} AND id = ${changedCapability.id}`;
        },
      ),
    ).rejects.toBeInstanceOf(ExternalActionApprovalStateError);
    await expect(state(changedCapability)).resolves.toMatchObject({
      action: { status: "pending_approval" },
      approval: { status: "pending" },
      events: ["external_action.proposed"],
    });

    const changedScope = await propose();
    const foreignScopedRequest = githubRequest(randomUUID());
    const foreignDigest = gitHubIssueCreateRequestSha256(foreignScopedRequest);
    await expect(
      store.resolve(
        applicationId,
        changedScope.id,
        "approved",
        "operator-1",
        null,
        undefined,
        async () => {
          await writer`UPDATE external_actions SET request = ${writer.json(foreignScopedRequest)},
        request_sha256 = ${foreignDigest}
        WHERE application_id = ${applicationId} AND id = ${changedScope.id}`;
        },
      ),
    ).rejects.toBeInstanceOf(ExternalActionApprovalStateError);
    await expect(state(changedScope)).resolves.toMatchObject({
      action: { status: "pending_approval", request: foreignScopedRequest },
      approval: { status: "pending" },
      events: ["external_action.proposed"],
    });
  });
}
