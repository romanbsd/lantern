import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import {
  CodingSandboxPolicyBodySchema,
  type CodingSandboxPolicy,
} from "@lantern/contracts";
import { codingSandboxPolicyDigest } from "@lantern/core";
import {
  ApplicationNotFoundError,
  CodingSandboxConflictError,
  CodingSandboxNotFoundError,
  RepositoryBindingNotFoundError,
  type CodingSandboxJob,
  type CodingSandboxJobCreate,
  type RepositoryBinding,
} from "@lantern/db";
import {
  CodingSandboxAdmissionError,
  CodingSandboxJobService,
} from "../src/coding-sandbox-job-service.js";
import { classifyHttpError } from "../src/http-errors.js";
import { OperatorCommandService } from "../src/operator-command-service.js";
import { testOperatorServices } from "./helpers/command-services.js";

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "81818181-8181-4181-8181-818181818181";
const otherApplicationId = "82828282-8282-4282-8282-828282828282";
const bindingId = "83838383-8383-4383-8383-838383838383";
const repositoryIdentity = "github://installations/7/repositories/1001";

const policyBody = CodingSandboxPolicyBodySchema.parse({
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
const policySha256 = codingSandboxPolicyDigest({
  repositoryBindingId: bindingId,
  revision: 1,
  policy: policyBody,
});

const binding = {
  id: bindingId,
  companyId,
  applicationId,
  provider: "github",
  connectionId: "84848484-8484-4484-8484-848484848484",
  repositoryIdentity,
  repositoryId: "1001",
  owner: "spore",
  name: "app",
  allowedBaseBranches: ["main"],
  allowedWorkflows: [],
  issueProject: null,
  capabilities: [],
  enabled: true,
  version: 1,
  createdBy: "payload-user:1",
  updatedBy: "payload-user:1",
  createdAt: "2026-09-20T00:00:00.000Z",
  updatedAt: "2026-09-20T00:00:00.000Z",
} as unknown as RepositoryBinding;

function jobRequest(overrides: Record<string, unknown> = {}) {
  return {
    requestId: randomUUID(),
    repositoryBindingId: bindingId,
    baseCommitSha: "b".repeat(40),
    role: "implementer",
    objective: "Fix the flaky parser test",
    acceptanceCriteria: ["tests pass"],
    commands: [{ command: "pnpm test", timeoutSeconds: 60 }],
    policyRevision: 1,
    policySha256,
    ...overrides,
  };
}

function harness(
  options: { status?: string; externalActionsEnabled?: boolean } = {},
) {
  const policies: CodingSandboxPolicy[] = [];
  const jobs: Array<CodingSandboxJob & { input: CodingSandboxJobCreate }> = [];
  const audit = vi.fn(async () => {});
  const store = {
    createPolicy: vi.fn(async (input: Record<string, unknown>) => {
      const existing = policies.find(
        (policy) =>
          policy.applicationId === input.applicationId &&
          policy.revision === input.revision,
      );
      if (existing) {
        if (existing.policySha256 !== input.policySha256)
          throw new CodingSandboxConflictError("different content");
        return { policy: existing, replayed: true };
      }
      const policy = {
        id: randomUUID(),
        ...input,
        createdBy: input.actorId,
        createdAt: "2026-09-24T00:00:00.000Z",
      } as unknown as CodingSandboxPolicy;
      policies.push(policy);
      return { policy, replayed: false };
    }),
    getPolicy: vi.fn(
      async (appId: string, repositoryBindingId: string, revision: number) =>
        policies.find(
          (policy) =>
            policy.applicationId === appId &&
            policy.repositoryBindingId === repositoryBindingId &&
            policy.revision === revision,
        ) ?? null,
    ),
    listPolicies: vi.fn(async () => policies),
    findJobByRequest: vi.fn(
      async (appId: string, requestId: string) =>
        jobs.find(
          (job) => job.applicationId === appId && job.requestId === requestId,
        ) ?? null,
    ),
    createJob: vi.fn(async (input: CodingSandboxJobCreate) => {
      const prior = jobs.find(
        (job) =>
          job.applicationId === input.applicationId &&
          job.requestId === input.request.requestId,
      );
      if (prior) {
        if (prior.requestSha256 !== input.requestSha256)
          throw new CodingSandboxConflictError("different request");
        return { job: prior, replayed: true };
      }
      const job = {
        id: input.id,
        applicationId: input.applicationId,
        requestId: input.request.requestId,
        requestSha256: input.requestSha256,
        state: "queued",
        branchName: `lantern/job/${input.id}`,
        input,
      } as unknown as CodingSandboxJob & { input: CodingSandboxJobCreate };
      jobs.push(job);
      return { job, replayed: false };
    }),
    listJobs: vi.fn(async () => jobs),
    getJobDetail: vi.fn(async (appId: string, jobId: string) => {
      const job = jobs.find(
        (candidate) =>
          candidate.applicationId === appId && candidate.id === jobId,
      );
      return job ? { job, events: [], commands: [], artifacts: [] } : null;
    }),
    requestCancel: vi.fn(
      async (input: { applicationId: string; jobId: string }) => {
        const job = jobs.find(
          (candidate) =>
            candidate.applicationId === input.applicationId &&
            candidate.id === input.jobId,
        );
        if (!job) throw new CodingSandboxNotFoundError("Coding job not found");
        return { job, changed: true };
      },
    ),
  };
  const applications = {
    list: vi.fn(async () => [
      {
        id: applicationId,
        status: options.status ?? "active",
        controls: {
          externalActionsEnabled: options.externalActionsEnabled ?? true,
        },
      },
    ]),
    companyId: vi.fn(async (id: string) =>
      id === applicationId ? companyId : null,
    ),
  };
  const bindings = {
    getBinding: vi.fn(async (appId: string, id: string) =>
      appId === applicationId && id === bindingId ? binding : null,
    ),
  };
  const service = new CodingSandboxJobService(
    applications as never,
    bindings as never,
    store as never,
    audit,
  );
  return { service, store, audit, jobs, policies };
}

async function withPolicy(h: ReturnType<typeof harness>) {
  await h.service.createPolicy(
    applicationId,
    { repositoryBindingId: bindingId, revision: 1, policy: policyBody },
    "payload-user:1",
  );
}

describe("CodingSandboxJobService", () => {
  it("records immutable policy revisions under a server-computed digest", async () => {
    const h = harness();
    const created = await h.service.createPolicy(
      applicationId,
      { repositoryBindingId: bindingId, revision: 1, policy: policyBody },
      "payload-user:1",
    );
    expect(created.replayed).toBe(false);
    expect(created.policy.policySha256).toBe(policySha256);
    const replayed = await h.service.createPolicy(
      applicationId,
      { repositoryBindingId: bindingId, revision: 1, policy: policyBody },
      "payload-user:1",
    );
    expect(replayed.replayed).toBe(true);
    await expect(
      h.service.createPolicy(
        applicationId,
        {
          repositoryBindingId: bindingId,
          revision: 1,
          policy: { ...policyBody, maxCommands: 2 },
        },
        "payload-user:1",
      ),
    ).rejects.toBeInstanceOf(CodingSandboxConflictError);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "coding_sandbox.policy.created",
        metadata: expect.objectContaining({ policySha256, replayed: true }),
      }),
    );
  });

  it("refuses policies for another application's binding or an unknown app", async () => {
    const h = harness();
    await expect(
      h.service.createPolicy(
        applicationId,
        {
          repositoryBindingId: randomUUID(),
          revision: 1,
          policy: policyBody,
        },
        "payload-user:1",
      ),
    ).rejects.toBeInstanceOf(RepositoryBindingNotFoundError);
    await expect(
      h.service.createPolicy(
        otherApplicationId,
        { repositoryBindingId: bindingId, revision: 1, policy: policyBody },
        "payload-user:1",
      ),
    ).rejects.toBeInstanceOf(ApplicationNotFoundError);
    expect(h.policies).toHaveLength(0);
  });

  it("queues an admitted job with a server-derived network, branch and provider", async () => {
    const h = harness();
    await withPolicy(h);
    const request = jobRequest();
    const { job, replayed } = await h.service.createJob(
      applicationId,
      request as never,
      "payload-user:1",
    );
    expect(replayed).toBe(false);
    expect(job.branchName).toBe(`lantern/job/${job.id}`);
    const input = h.jobs[0]!.input;
    expect(input).toMatchObject({
      companyId,
      repositoryIdentity,
      policyId: h.policies[0]!.id,
      baseBranch: "main",
      executionNetwork: { mode: "blocked" },
      provider: "daytona",
    });
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "coding_sandbox.job.created",
        metadata: expect.objectContaining({
          jobId: job.id,
          networkMode: "blocked",
        }),
      }),
    );
    // Objective and command text never reach the audit trail.
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain("pnpm test");
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain("flaky parser");
  });

  it("rejects caller-supplied provider config, env, URLs and host paths", async () => {
    const h = harness();
    await withPolicy(h);
    for (const extra of [
      { env: { DAYTONA_API_KEY: "x" } },
      { providerUrl: "https://evil.example" },
      { volumes: [{ hostPath: "/" }] },
      { network: { mode: "open" } },
      { branchName: "main" },
    ]) {
      await expect(
        h.service.createJob(
          applicationId,
          jobRequest(extra) as never,
          "payload-user:1",
        ),
      ).rejects.toBeInstanceOf(ZodError);
    }
    expect(h.jobs).toHaveLength(0);
  });

  it("refuses jobs that fail admission, with findings and a warn audit", async () => {
    const h = harness();
    await withPolicy(h);
    const cases = [
      jobRequest({
        commands: [{ command: "docker run -v /:/host x", timeoutSeconds: 60 }],
      }),
      jobRequest({
        commands: [{ command: "git push origin HEAD", timeoutSeconds: 60 }],
      }),
      jobRequest({ policySha256: "0".repeat(64) }),
      jobRequest({ policyRevision: 2 }),
      jobRequest({ repositoryBindingId: randomUUID() }),
      jobRequest({ networkDomains: ["registry.npmjs.org"] }),
    ];
    for (const request of cases) {
      const error = await h.service
        .createJob(applicationId, request as never, "payload-user:1")
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(CodingSandboxAdmissionError);
      expect(
        (error as CodingSandboxAdmissionError).findings.some(
          (finding) => finding.severity === "block",
        ),
      ).toBe(true);
    }
    expect(h.jobs).toHaveLength(0);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "coding_sandbox.job.rejected",
        level: "warn",
      }),
    );
  });

  it.each([[{ status: "paused" }], [{ externalActionsEnabled: false }]])(
    "refuses jobs while the application kill switch is engaged (%o)",
    async (options) => {
      const h = harness(options);
      await withPolicy(h);
      const error = await h.service
        .createJob(applicationId, jobRequest() as never, "payload-user:1")
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(CodingSandboxAdmissionError);
      expect(
        (error as CodingSandboxAdmissionError).findings.map(
          (finding) => finding.code,
        ),
      ).toContain("application_inactive");
      expect(h.jobs).toHaveLength(0);
    },
  );

  it("replays a retried request and refuses a reused id with new content", async () => {
    const h = harness();
    await withPolicy(h);
    const request = jobRequest();
    const first = await h.service.createJob(
      applicationId,
      request as never,
      "payload-user:1",
    );
    // Policy lookup is skipped on replay: the job already exists.
    h.store.getPolicy.mockClear();
    const retry = await h.service.createJob(
      applicationId,
      request as never,
      "payload-user:1",
    );
    expect(retry).toEqual({ job: first.job, replayed: true });
    expect(h.store.getPolicy).not.toHaveBeenCalled();
    await expect(
      h.service.createJob(
        applicationId,
        { ...request, objective: "Something else" } as never,
        "payload-user:1",
      ),
    ).rejects.toBeInstanceOf(CodingSandboxConflictError);
    expect(h.jobs).toHaveLength(1);
  });

  it("requests cancellation within the application scope only", async () => {
    const h = harness();
    await withPolicy(h);
    const { job } = await h.service.createJob(
      applicationId,
      jobRequest() as never,
      "payload-user:1",
    );
    const cancel = { requestId: randomUUID(), reason: "operator stop" };
    await expect(
      h.service.cancelJob(applicationId, job.id, cancel, "payload-user:1"),
    ).resolves.toMatchObject({ changed: true });
    expect(h.store.requestCancel).toHaveBeenCalledWith({
      applicationId,
      jobId: job.id,
      actorId: "payload-user:1",
      reason: "operator stop",
    });
    await expect(
      h.service.cancelJob(applicationId, randomUUID(), cancel, "u"),
    ).rejects.toBeInstanceOf(CodingSandboxNotFoundError);
    await expect(
      h.service.getJob(applicationId, randomUUID()),
    ).rejects.toBeInstanceOf(CodingSandboxNotFoundError);
  });

  it("is reachable only through the operator command bus", async () => {
    const h = harness();
    const operator = new OperatorCommandService(
      testOperatorServices({ codingSandboxJobs: h.service }),
    );
    await operator.execute(
      {
        type: "coding_sandbox.policy.create",
        applicationId,
        input: {
          repositoryBindingId: bindingId,
          revision: 1,
          policy: policyBody,
        },
      } as never,
      "payload-user:1",
    );
    const created = (await operator.execute(
      {
        type: "coding_sandbox.job.create",
        applicationId,
        input: jobRequest(),
      } as never,
      "payload-user:1",
    )) as { job: CodingSandboxJob };
    await operator.execute(
      {
        type: "coding_sandbox.job.cancel",
        applicationId,
        jobId: created.job.id,
        input: { requestId: randomUUID(), reason: "stop" },
      } as never,
      "payload-user:1",
    );
    expect(h.store.requestCancel).toHaveBeenCalledTimes(1);

    const unwired = new OperatorCommandService(testOperatorServices());
    await expect(
      unwired.execute(
        {
          type: "coding_sandbox.job.create",
          applicationId,
          input: jobRequest(),
        } as never,
        "payload-user:1",
      ),
    ).rejects.toThrow(/unavailable/);
  });

  it("maps admission refusals to a policy rejection with findings", () => {
    const classified = classifyHttpError(
      new CodingSandboxAdmissionError([
        { code: "command_container_runtime", severity: "block", message: "no" },
      ]),
    );
    expect(classified).toMatchObject({
      status: 409,
      eventType: "http.request.policy_rejected",
      body: { findings: [{ code: "command_container_runtime" }] },
    });
    expect(classifyHttpError(new CodingSandboxNotFoundError("x"))?.status).toBe(
      404,
    );
    expect(classifyHttpError(new CodingSandboxConflictError("x"))?.status).toBe(
      409,
    );
  });
});
