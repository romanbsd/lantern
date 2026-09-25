import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import {
  CodingSandboxJobRequestSchema,
  CodingSandboxPolicyBodySchema,
} from "@lantern/contracts";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  canonicalSha256,
  CodingSandboxConflictError,
  CodingSandboxLeaseLostError,
  PostgresCodingSandboxStore,
  PostgresRepositoryCiEvidenceStore,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("coding sandbox PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_coding_sandbox_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "71717171-7171-4171-8171-717171717171";
  const otherApplicationId = "72727272-7272-4272-8272-727272727272";
  const connectionId = "73737373-7373-4373-8373-737373737373";
  const identity = "github://installations/1/repositories/2001";
  let sql: ReturnType<typeof postgres>;
  let store: PostgresCodingSandboxStore;
  let bindingId: string;
  let policyId: string;
  let policySha256: string;

  const policy = CodingSandboxPolicyBodySchema.parse({
    schemaVersion: "1.0.0",
    baseBranch: "main",
    maxJobDurationSeconds: 600,
    ttlMinutes: 30,
    resources: { cpu: 1, memoryGiB: 1, diskGiB: 3 },
    maxCommands: 3,
    commandTimeoutSeconds: 120,
    maxOutputBytes: 4096,
    maxChangedFiles: 5,
    maxPatchBytes: 8192,
    maxFileBytes: 4096,
    allowedPathPatterns: ["src/**"],
    forbiddenPathPatterns: [],
    network: { mode: "blocked" },
    dependencyInstallation: false,
    mutationRoles: ["implementer"],
  });

  function request(requestId = randomUUID()) {
    return CodingSandboxJobRequestSchema.parse({
      requestId,
      repositoryBindingId: bindingId,
      baseCommitSha: "b".repeat(40),
      role: "implementer",
      objective: "Fix it",
      acceptanceCriteria: ["tests pass"],
      commands: [{ command: "pnpm test", timeoutSeconds: 60 }],
      policyRevision: 1,
      policySha256,
    });
  }

  async function createJob(requestId = randomUUID(), appId = applicationId) {
    const req = request(requestId);
    return store.createJob({
      id: randomUUID(),
      companyId,
      applicationId: appId,
      requestSha256: canonicalSha256(req),
      repositoryIdentity: identity,
      policyId,
      baseBranch: "main",
      request: req,
      executionNetwork: { mode: "blocked" },
      provider: "daytona",
      actorId: "operator:test",
    });
  }

  /** Drains every queued job so each test claims only its own. */
  async function claimOwn(jobId: string, workerId: string, leaseMs = 60_000) {
    for (;;) {
      const claimed = await store.claimQueued(workerId, leaseMs);
      if (!claimed) throw new Error("job not claimable");
      if (claimed.id === jobId) return claimed;
      await store.transition({
        applicationId: claimed.applicationId,
        jobId: claimed.id,
        workerId,
        from: "provisioning",
        to: "failed",
        patch: {
          classification: "provider_failed",
          cleanupStatus: "not_required",
        },
      });
    }
  }

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651989)");
    try {
      const directory = new URL("../migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651989)");
    }
    for (const [id, slug] of [
      [applicationId, "coding-app"],
      [otherApplicationId, "other-coding-app"],
    ] as const) {
      await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
        VALUES (${id}, ${companyId}, ${slug}, ${slug}, 'active', 1000000)`;
      await sql`INSERT INTO application_controls (application_id, external_actions_enabled)
        VALUES (${id}, true)`;
    }
    await sql`INSERT INTO integration_connections
      (id, company_id, application_id, scope, provider, display_name, capabilities,
       granted_scopes, account_identity, manifest_revision, created_by)
      VALUES (${connectionId}, ${companyId}, ${applicationId}, 'application',
       'github', 'GitHub fixture', '["evidence.collect.repository_ci.github"]',
       '["repo:read"]', ${identity}, 'github@1.0.0', 'test')`;
    const bindings = new PostgresRepositoryCiEvidenceStore(sql);
    const { binding } = await bindings.createBinding({
      applicationId,
      requestId: randomUUID(),
      requestSha256: "0".repeat(64),
      actorId: "test",
      companyId,
      provider: "github",
      connectionId,
      repositoryIdentity: identity,
      repositoryId: "2001",
      owner: "acme",
      name: "widgets",
      allowedBaseBranches: ["main"],
      allowedWorkflows: [],
      issueProject: null,
      capabilities: ["evidence.collect.repository_ci.github"],
    });
    bindingId = binding.id;
    store = new PostgresCodingSandboxStore(sql);
    policySha256 = "c".repeat(64);
    const created = await store.createPolicy({
      companyId,
      applicationId,
      repositoryBindingId: bindingId,
      revision: 1,
      policy,
      policySha256,
      actorId: "operator:test",
    });
    policyId = created.policy.id;
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  describe("coding sandbox store", () => {
    it("keeps policies immutable: same digest replays, different digest conflicts", async () => {
      const replay = await store.createPolicy({
        companyId,
        applicationId,
        repositoryBindingId: bindingId,
        revision: 1,
        policy,
        policySha256,
        actorId: "operator:other",
      });
      expect(replay).toMatchObject({
        replayed: true,
        policy: { id: policyId },
      });
      await expect(
        store.createPolicy({
          companyId,
          applicationId,
          repositoryBindingId: bindingId,
          revision: 1,
          policy: { ...policy, maxCommands: 2 },
          policySha256: "d".repeat(64),
          actorId: "operator:test",
        }),
      ).rejects.toBeInstanceOf(CodingSandboxConflictError);
      await expect(
        sql`UPDATE coding_sandbox_policies SET revision = 9 WHERE id = ${policyId}`,
      ).rejects.toThrow(/append-only/);
      // A binding in another application cannot anchor this application's policy.
      await expect(
        store.createPolicy({
          companyId,
          applicationId: otherApplicationId,
          repositoryBindingId: bindingId,
          revision: 1,
          policy,
          policySha256,
          actorId: "operator:test",
        }),
      ).rejects.toThrow(/foreign key/);
    });

    it("replays identical job requests and refuses reused ids with new content", async () => {
      const requestId = randomUUID();
      const first = await createJob(requestId);
      const again = await createJob(requestId);
      expect(again).toMatchObject({
        replayed: true,
        job: { id: first.job.id },
      });
      expect(first.job).toMatchObject({
        state: "queued",
        branchName: `lantern/job/${first.job.id}`,
        cleanupStatus: "pending",
      });
      const other = request(requestId);
      await expect(
        store.createJob({
          id: randomUUID(),
          companyId,
          applicationId,
          requestSha256: canonicalSha256({ ...other, objective: "different" }),
          repositoryIdentity: identity,
          policyId,
          baseBranch: "main",
          request: other,
          executionNetwork: { mode: "blocked" },
          provider: "daytona",
          actorId: "operator:test",
        }),
      ).rejects.toBeInstanceOf(CodingSandboxConflictError);
      expect(await store.getJob(otherApplicationId, first.job.id)).toBeNull();
      expect(
        await store.getJobDetail(otherApplicationId, first.job.id),
      ).toBeNull();
    });

    it("cancels queued jobs immediately and never lets a terminal job run again", async () => {
      const { job } = await createJob();
      const { job: cancelled, changed } = await store.requestCancel({
        applicationId,
        jobId: job.id,
        actorId: "operator:test",
        reason: "not needed",
      });
      expect(changed).toBe(true);
      expect(cancelled).toMatchObject({
        state: "cancelled",
        classification: "cancelled",
        cleanupStatus: "not_required",
        cancelRequestedBy: "operator:test",
      });
      expect(
        (
          await store.requestCancel({
            applicationId,
            jobId: job.id,
            actorId: "operator:again",
            reason: "again",
          })
        ).changed,
      ).toBe(false);
      await expect(
        sql`UPDATE coding_sandbox_jobs SET state = 'queued' WHERE id = ${job.id}`,
      ).rejects.toThrow(/terminal/);
    });

    it("claims once, guards transitions by lease, and settles commands once", async () => {
      const { job } = await createJob();
      const claimed = await claimOwn(job.id, "worker-a");
      expect(claimed).toMatchObject({ state: "provisioning", attemptCount: 1 });

      await expect(
        store.transition({
          applicationId,
          jobId: job.id,
          workerId: "worker-b",
          from: "provisioning",
          to: "cloning",
        }),
      ).rejects.toBeInstanceOf(CodingSandboxLeaseLostError);
      await expect(
        sql`UPDATE coding_sandbox_jobs SET state = 'completed' WHERE id = ${job.id}`,
      ).rejects.toThrow(/cannot move|violates check/);

      await store.transition({
        applicationId,
        jobId: job.id,
        workerId: "worker-a",
        from: "provisioning",
        to: "cloning",
        patch: { providerSandboxId: "sandbox-1", providerOperation: "clone" },
      });
      await store.transition({
        applicationId,
        jobId: job.id,
        workerId: "worker-a",
        from: "cloning",
        to: "running",
        patch: { providerOperation: null },
      });
      await store.startCommand({
        applicationId,
        jobId: job.id,
        workerId: "worker-a",
        index: 0,
        commandSha256: "e".repeat(64),
        timeoutSeconds: 60,
      });
      await store.finishCommand({
        applicationId,
        jobId: job.id,
        index: 0,
        status: "succeeded",
        exitCode: 0,
        outputBytes: 12,
        outputTruncated: false,
      });
      await expect(
        store.finishCommand({
          applicationId,
          jobId: job.id,
          index: 0,
          status: "failed",
          exitCode: 1,
          outputBytes: 0,
          outputTruncated: false,
        }),
      ).rejects.toBeInstanceOf(CodingSandboxConflictError);
      await expect(
        sql`UPDATE coding_sandbox_jobs SET provider_sandbox_id = 'sandbox-2' WHERE id = ${job.id}`,
      ).rejects.toThrow(/immutable/);

      // Terminal without confirmed cleanup is refused by the database.
      await expect(
        store.transition({
          applicationId,
          jobId: job.id,
          workerId: "worker-a",
          from: "running",
          to: "failed",
          patch: { classification: "command_failed" },
        }),
      ).rejects.toThrow(/terminal_shape/);
      const failed = await store.transition({
        applicationId,
        jobId: job.id,
        workerId: "worker-a",
        from: "running",
        to: "failed",
        patch: { classification: "command_failed", cleanupStatus: "deleted" },
      });
      expect(failed).toMatchObject({
        state: "failed",
        leaseOwner: null,
        providerOperation: null,
      });
      const detail = await store.getJobDetail(applicationId, job.id);
      expect(detail?.commands).toEqual([
        expect.objectContaining({ index: 0, status: "succeeded", exitCode: 0 }),
      ]);
      expect(detail?.events.map((event) => event.eventType)).toEqual([
        "job.created",
        "job.claimed",
        "job.cloning",
        "job.running",
        "job.failed",
      ]);
    });

    it("sends expired leases to reconciliation and marks running commands ambiguous", async () => {
      const { job } = await createJob();
      await claimOwn(job.id, "worker-c", 60_000);
      await store.transition({
        applicationId,
        jobId: job.id,
        workerId: "worker-c",
        from: "provisioning",
        to: "cloning",
        patch: { providerSandboxId: "sandbox-exp" },
      });
      await store.transition({
        applicationId,
        jobId: job.id,
        workerId: "worker-c",
        from: "cloning",
        to: "running",
      });
      await store.startCommand({
        applicationId,
        jobId: job.id,
        workerId: "worker-c",
        index: 0,
        commandSha256: "f".repeat(64),
        timeoutSeconds: 60,
      });
      await sql`UPDATE coding_sandbox_jobs SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = ${job.id}`;
      await expect(
        store.heartbeat(applicationId, job.id, "worker-c", 60_000),
      ).rejects.toBeInstanceOf(CodingSandboxLeaseLostError);
      expect(
        await store.recoverExpiredLeases("worker-recovery"),
      ).toBeGreaterThanOrEqual(1);
      const recovered = await store.getJob(applicationId, job.id);
      expect(recovered).toMatchObject({
        state: "reconciling",
        classification: "interrupted",
        reconcileTarget: "failed",
        errorCode: "lease_expired",
        attemptCount: 1,
      });
      expect(await store.listCommandResults(applicationId, job.id)).toEqual([
        expect.objectContaining({ status: "ambiguous", exitCode: null }),
      ]);
      // Never re-executed: reconciling is not claimable as queued work.
      expect(await store.claimQueued("worker-d", 60_000)).toBeNull();
      const reconciling = await store.claimReconciling("worker-d", 60_000);
      expect(reconciling).toMatchObject({
        id: job.id,
        reconcileAttemptCount: 1,
      });
      const settled = await store.transition({
        applicationId,
        jobId: job.id,
        workerId: "worker-d",
        from: "reconciling",
        to: "failed",
        patch: { cleanupStatus: "deleted" },
      });
      expect(settled.state).toBe("failed");
    });

    it("backs off reconcile retries but never abandons a reconciling job", async () => {
      const { job } = await createJob();
      await claimOwn(job.id, "worker-r");
      await store.transition({
        applicationId,
        jobId: job.id,
        workerId: "worker-r",
        from: "provisioning",
        to: "reconciling",
        patch: {
          classification: "provider_failed",
          reconcileTarget: "failed",
          cleanupStatus: "failed",
        },
      });
      // After 30 attempts the backoff is capped at one hour, not given up.
      await sql`UPDATE coding_sandbox_jobs
        SET reconcile_attempt_count = 30,
            lease_expires_at = clock_timestamp() - interval '59 minutes'
        WHERE id = ${job.id}`;
      expect(await store.claimReconciling("worker-s", 60_000)).toBeNull();
      await sql`UPDATE coding_sandbox_jobs
        SET lease_expires_at = clock_timestamp() - interval '61 minutes'
        WHERE id = ${job.id}`;
      expect(await store.claimReconciling("worker-s", 60_000)).toMatchObject({
        id: job.id,
        reconcileAttemptCount: 31,
      });
    });

    it("refuses a job whose policy fields do not name one policy row", async () => {
      const req = { ...request(), policySha256: "e".repeat(64) };
      await expect(
        store.createJob({
          id: randomUUID(),
          companyId,
          applicationId,
          requestSha256: canonicalSha256(req),
          repositoryIdentity: identity,
          policyId,
          baseBranch: "main",
          request: req,
          executionNetwork: { mode: "blocked" },
          provider: "daytona",
          actorId: "operator:test",
        }),
      ).rejects.toMatchObject({
        constraint_name: "coding_sandbox_jobs_policy_fk",
      });
      const { job } = await createJob();
      await expect(
        sql`UPDATE coding_sandbox_jobs SET branch_name = 'lantern/job/x' WHERE id = ${job.id}`,
      ).rejects.toThrow(/admission facts are immutable/);
    });

    it("lets exactly one of many concurrent workers claim a job", async () => {
      const { job } = await createJob();
      const pool = postgres(databaseUrl, {
        max: 5,
        prepare: false,
        connection: { search_path: `${schema},public` },
      });
      try {
        const concurrent = new PostgresCodingSandboxStore(pool);
        const claims = await Promise.all(
          Array.from({ length: 5 }, (_, index) =>
            concurrent.claimQueued(`worker-${String(index)}`, 60_000),
          ),
        );
        const won = claims.filter((claim) => claim?.id === job.id);
        expect(won).toHaveLength(1);
        for (const claim of claims)
          if (claim)
            await concurrent.transition({
              applicationId: claim.applicationId,
              jobId: claim.id,
              workerId: claim.leaseOwner!,
              from: "provisioning",
              to: "failed",
              patch: {
                classification: "provider_failed",
                cleanupStatus: "not_required",
              },
            });
      } finally {
        await pool.end({ timeout: 5 });
      }
    });

    it("reports a cancel or kill switch at heartbeat and blocks new commands after cancel", async () => {
      const { job } = await createJob();
      await claimOwn(job.id, "worker-e");
      await store.transition({
        applicationId,
        jobId: job.id,
        workerId: "worker-e",
        from: "provisioning",
        to: "cloning",
        patch: { providerSandboxId: "sandbox-e" },
      });
      await store.transition({
        applicationId,
        jobId: job.id,
        workerId: "worker-e",
        from: "cloning",
        to: "running",
      });
      expect(
        await store.heartbeat(applicationId, job.id, "worker-e", 60_000),
      ).toEqual({ stopReason: null });
      await sql`UPDATE application_controls SET external_actions_enabled = false WHERE application_id = ${applicationId}`;
      expect(
        await store.heartbeat(applicationId, job.id, "worker-e", 60_000),
      ).toEqual({ stopReason: "kill_switch" });
      await sql`UPDATE application_controls SET external_actions_enabled = true WHERE application_id = ${applicationId}`;
      await store.requestCancel({
        applicationId,
        jobId: job.id,
        actorId: "operator:test",
        reason: "stop",
      });
      expect(
        await store.heartbeat(applicationId, job.id, "worker-e", 60_000),
      ).toEqual({ stopReason: "cancel_requested" });
      await expect(
        store.startCommand({
          applicationId,
          jobId: job.id,
          workerId: "worker-e",
          index: 0,
          commandSha256: "1".repeat(64),
          timeoutSeconds: 60,
        }),
      ).rejects.toBeInstanceOf(CodingSandboxLeaseLostError);
    });

    it("refuses queued claims while the kill switch is off", async () => {
      await sql`UPDATE application_controls SET external_actions_enabled = false WHERE application_id = ${applicationId}`;
      try {
        const { job } = await createJob();
        expect(await store.claimQueued("worker-f", 60_000)).toBeNull();
        expect((await store.getJob(applicationId, job.id))?.state).toBe(
          "queued",
        );
        await store.requestCancel({
          applicationId,
          jobId: job.id,
          actorId: "operator:test",
          reason: "cleanup",
        });
      } finally {
        await sql`UPDATE application_controls SET external_actions_enabled = true WHERE application_id = ${applicationId}`;
      }
    });

    it("scopes artifact keys to the job's application and records them immutably", async () => {
      const { job } = await createJob();
      const key = `applications/${applicationId}/coding-jobs/${job.id}/transcript.jsonl`;
      const record = {
        applicationId,
        jobId: job.id,
        kind: "transcript" as const,
        objectKey: key,
        sha256: "a".repeat(64),
        byteSize: 10,
        mediaType: "application/x-ndjson",
        sensitivity: "confidential" as const,
      };
      await store.recordArtifact(record);
      await store.recordArtifact(record);
      await expect(
        store.recordArtifact({ ...record, sha256: "b".repeat(64) }),
      ).rejects.toBeInstanceOf(CodingSandboxConflictError);
      await expect(
        store.recordArtifact({
          ...record,
          kind: "patch",
          objectKey: `applications/${otherApplicationId}/coding-jobs/${job.id}/changes.patch`,
        }),
      ).rejects.toThrow(/key_scope/);
      await expect(
        sql`DELETE FROM coding_sandbox_artifacts WHERE job_id = ${job.id}`,
      ).rejects.toThrow(/append-only/);
      await store.requestCancel({
        applicationId,
        jobId: job.id,
        actorId: "operator:test",
        reason: "cleanup",
      });
    });
  });
}
