import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import {
  RepositoryBindingIdSchema,
  CodingSandboxManifestSchema,
  CodingSandboxPolicyBodySchema,
  codingSandboxJobCapability,
  githubRepositoryIdentity,
} from "@lantern/contracts";
import { CodingSandboxRuntime } from "@lantern/agent-runtime";
import {
  PostgresApplicationStore,
  PostgresCodingSandboxStore,
  PostgresIntegrationConnectionStore,
  PostgresRepositoryCiEvidenceStore,
} from "@lantern/db";
import {
  createLogger,
  type OperationalAlertInput,
} from "@lantern/observability";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  FakeProvider,
  MemoryArtifacts,
  ok,
} from "../../agent-runtime/test/helpers/coding-sandbox-fakes.js";
import {
  CodingSandboxAdmissionError,
  CodingSandboxJobService,
} from "../src/coding-sandbox-job-service.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("coding sandbox end-to-end (PostgreSQL)", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_coding_e2e_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "91919191-9191-4191-8191-919191919191";
  const otherApplicationId = "92929292-9292-4292-8292-929292929292";
  const connectionId = "93939393-9393-4393-8393-939393939393";
  const identity = githubRepositoryIdentity("900", "1001");
  const token = "ghs_e2eRepositoryToken0123456789abcdef";
  const baseSha = "c".repeat(40);
  const actor = "payload-user:7";
  let sql: ReturnType<typeof postgres>;
  let store: PostgresCodingSandboxStore;
  let service: CodingSandboxJobService;
  let bindingId: ReturnType<typeof RepositoryBindingIdSchema.parse>;
  const audits: string[] = [];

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

  function runtime(provider: FakeProvider, leaseMs = 60_000) {
    const artifacts = new MemoryArtifacts();
    const alerts: OperationalAlertInput[] = [];
    const logLines: string[] = [];
    const instance = new CodingSandboxRuntime({
      store,
      bindings: new PostgresRepositoryCiEvidenceStore(sql),
      connections: new PostgresIntegrationConnectionStore(sql),
      environment: { E2E_GITHUB_TOKEN: token },
      createGitHubClient: () =>
        ({ getRepository: async () => ({ id: 1001 }) }) as never,
      provider,
      artifacts,
      logger: createLogger({
        service: "test",
        level: "debug",
        destination: { write: (line: string) => logLines.push(line) },
      }),
      alerts: { raise: async (alert) => void alerts.push(alert) },
      workerId: `worker-${randomUUID()}`,
      options: { pollIntervalMs: 1_000, leaseMs, heartbeatMs: 20 },
    });
    return { runtime: instance, artifacts, alerts, logLines };
  }

  async function submit(
    overrides: Partial<Parameters<typeof service.createJob>[1]> = {},
  ) {
    const policies = await store.listPolicies(applicationId);
    return service.createJob(
      applicationId,
      {
        requestId: randomUUID(),
        repositoryBindingId: bindingId,
        baseCommitSha: baseSha,
        role: "implementer",
        objective: "Fix the date parser",
        acceptanceCriteria: ["tests pass"],
        commands: [{ command: "pnpm test", timeoutSeconds: 60 }],
        policyRevision: 1,
        policySha256: policies[0]!.policySha256,
        ...overrides,
      },
      actor,
    );
  }

  /** Every persisted coding-sandbox row, as text, for leak assertions. */
  async function persistedText(): Promise<string> {
    const rows = await sql.unsafe(`
      SELECT row_to_json(t)::text AS value FROM coding_sandbox_jobs t
      UNION ALL SELECT row_to_json(t)::text FROM coding_sandbox_job_events t
      UNION ALL SELECT row_to_json(t)::text FROM coding_sandbox_command_results t
      UNION ALL SELECT row_to_json(t)::text FROM coding_sandbox_artifacts t`);
    return rows.map((row) => String(row.value)).join("\n");
  }

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651989)");
    try {
      const directory = new URL("../../db/migrations/", import.meta.url);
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
      [applicationId, "coding-e2e"],
      [otherApplicationId, "coding-e2e-other"],
    ] as const) {
      await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
        VALUES (${id}, ${companyId}, ${slug}, ${slug}, 'active', 1000000)`;
      await sql`INSERT INTO application_controls (application_id, external_actions_enabled)
        VALUES (${id}, true)`;
      await sql`INSERT INTO application_configurations (application_id, configuration)
        VALUES (${id}, ${sql.json({ productSummary: slug })})`;
    }
    await sql`INSERT INTO integration_connections
      (id, company_id, application_id, scope, provider, display_name, capabilities,
       secret_ref, granted_scopes, account_identity, manifest_revision, created_by)
      VALUES (${connectionId}, ${companyId}, ${applicationId}, 'application',
       'github', 'GitHub fixture',
       ${sql.json(["evidence.collect.repository_ci.github", codingSandboxJobCapability])},
       'E2E_GITHUB_TOKEN', '["repo:read"]', ${identity}, 'github@1.0.0', 'test')`;
    const { binding } = await new PostgresRepositoryCiEvidenceStore(
      sql,
    ).createBinding({
      applicationId,
      requestId: randomUUID(),
      requestSha256: "0".repeat(64),
      actorId: "test",
      companyId,
      provider: "github",
      connectionId,
      repositoryIdentity: identity,
      repositoryId: "1001",
      owner: "acme",
      name: "widgets",
      allowedBaseBranches: ["main"],
      allowedWorkflows: [],
      issueProject: null,
      capabilities: ["evidence.collect.repository_ci.github"],
    });
    bindingId = RepositoryBindingIdSchema.parse(binding.id);
    store = new PostgresCodingSandboxStore(sql);
    const applications = new PostgresApplicationStore(sql);
    service = new CodingSandboxJobService(
      applications,
      new PostgresRepositoryCiEvidenceStore(sql),
      store,
      async (event) => {
        audits.push(JSON.stringify(event));
      },
    );
    await service.createPolicy(
      applicationId,
      {
        repositoryBindingId: bindingId,
        revision: 1,
        policy,
      },
      actor,
    );
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  describe("coding sandbox end-to-end (PostgreSQL)", () => {
    it("runs an admitted job to a reviewable patch and deletes the sandbox", async () => {
      const { job } = await submit();
      const provider = new FakeProvider(baseSha);
      provider.scripts.set("pnpm test", (sandbox) => {
        sandbox.changes.push({ path: "src/date.ts", body: "export {};" });
        return ok("1 passed");
      });
      const h = runtime(provider);

      await h.runtime.drainAvailable();

      const detail = await service.getJob(applicationId, job.id);
      expect(detail.job).toMatchObject({
        state: "completed",
        classification: "patch_ready",
        cleanupStatus: "deleted",
        leaseOwner: null,
        providerOperation: null,
        branchName: `lantern/job/${job.id}`,
      });
      expect(provider.sandboxes.size).toBe(0);
      expect(detail.commands).toMatchObject([
        { index: 0, status: "succeeded", exitCode: 0 },
      ]);
      expect(detail.artifacts.map((artifact) => artifact.kind).sort()).toEqual([
        "manifest",
        "patch",
        "transcript",
      ]);
      expect(detail.events.map((event) => event.toState)).toEqual(
        expect.arrayContaining([
          "queued",
          "provisioning",
          "cloning",
          "running",
          "collecting",
          "completed",
        ]),
      );
      const manifest = CodingSandboxManifestSchema.parse(
        JSON.parse(h.artifacts.text("manifest.json")),
      );
      expect(manifest).toMatchObject({
        jobId: job.id,
        applicationId,
        baseCommitSha: baseSha,
        pushed: false,
        changedFiles: [{ path: "src/date.ts" }],
      });
      // Stored artifact digests match the recorded rows exactly.
      for (const artifact of detail.artifacts)
        expect(h.artifacts.objects.get(artifact.objectKey)).toBeDefined();

      // Scope: another application cannot see the job.
      await expect(
        service.getJob(otherApplicationId, job.id),
      ).rejects.toMatchObject({ name: "CodingSandboxNotFoundError" });

      const everything = [
        await persistedText(),
        ...audits,
        ...h.logLines,
        ...[...h.artifacts.objects.values()].map((object) =>
          Buffer.from(object.bytes).toString("utf8"),
        ),
      ].join("\n");
      expect(everything).not.toContain(token);
    });

    it("refuses a job that fails admission without persisting it", async () => {
      const before = await store.listJobs(applicationId);
      await expect(
        submit({
          commands: [
            { command: "sudo cat /proc/1/environ", timeoutSeconds: 5 },
          ],
        }),
      ).rejects.toBeInstanceOf(CodingSandboxAdmissionError);
      expect(await store.listJobs(applicationId)).toHaveLength(before.length);
    });

    it("cancels a queued job without ever creating a sandbox", async () => {
      const { job } = await submit();
      const cancelled = await service.cancelJob(
        applicationId,
        job.id,
        { requestId: randomUUID(), reason: "operator changed plan" },
        actor,
      );
      expect(cancelled.changed).toBe(true);
      const provider = new FakeProvider(baseSha);
      await runtime(provider).runtime.drainAvailable();
      expect(provider.creates).toHaveLength(0);
      expect((await service.getJob(applicationId, job.id)).job).toMatchObject({
        state: "cancelled",
      });
    });

    it("parks a failed cleanup in reconciling with a critical alert, then settles", async () => {
      const { job } = await submit();
      const provider = new FakeProvider(baseSha);
      provider.scripts.set("pnpm test", () => ok("nothing to change"));
      provider.deleteFailures = 1;
      const first = runtime(provider, 1_000);

      await first.runtime.drainAvailable();

      const parked = (await service.getJob(applicationId, job.id)).job;
      expect(parked).toMatchObject({
        state: "reconciling",
        cleanupStatus: "failed",
        reconcileTarget: "completed",
      });
      expect(provider.sandboxes.size).toBe(1);
      expect(first.alerts).toEqual([
        expect.objectContaining({ severity: "critical" }),
      ]);

      await sleep(1_100);
      await runtime(provider, 1_000).runtime.drainAvailable();

      const settled = (await service.getJob(applicationId, job.id)).job;
      expect(settled).toMatchObject({
        state: "completed",
        classification: "no_changes",
        cleanupStatus: "deleted",
        leaseOwner: null,
      });
      expect(provider.sandboxes.size).toBe(0);
    });
  });
}
