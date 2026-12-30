import type { JsonValue } from "@lantern/company-model";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Run } from "@lantern/company-model";
import type {
  DatabaseClient,
  OpenSoulTaskCommand,
  OpenSoulTaskRecord,
  OpenSoulTaskStore,
} from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { createApp } from "../src/app.js";
import { signOpenSoulRequest } from "../src/opensoul-signature.js";
import { OpenSoulTaskService } from "../src/opensoul-task-service.js";

const secret = "opensoul-signing-secret-at-least-32-characters";
const serviceId = "opensoul";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "a1111111-1111-4111-8111-111111111111";
const runId = "b1111111-1111-4111-8111-111111111111";
const logger = createLogger({ service: "test", level: "silent" });

function command(): OpenSoulTaskCommand {
  return {
    companyId,
    applicationId,
    openSoulCompanyId: "opensoul-company-1",
    openSoulProjectId: "opensoul-project-spore",
    openSoulAgentId: "opensoul-agent-strategist",
    openSoulTaskId: "opensoul-task-1",
    role: "strategist",
    capability: "marketing.strategy",
    input: { objective: "Improve onboarding" },
    recipient: "marketing-strategist",
    idempotencyKey: "opensoul:task:opensoul-task-1",
    deadline: null,
  };
}

function run(status: Run["status"] = "queued"): Run {
  return {
    id: runId,
    type: "run",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-03T08:00:00.000Z",
    createdBy: { kind: "service", id: "opensoul:agent" },
    traceId: "c1111111-1111-4111-8111-111111111111",
    causationId: null,
    correlationId: null,
    provenance: [],
    role: "strategist",
    capability: "marketing.strategy",
    status,
    input: command().input as JsonValue,
    output: status === "completed" ? { summary: "Done" } : null,
    error: null,
    parentRunId: null,
    startedAt: null,
    completedAt: status === "completed" ? "2026-09-03T08:01:00.000Z" : null,
  };
}

class MemoryOpenSoulStore implements OpenSoulTaskStore {
  readonly nonces = new Set<string>();
  task: OpenSoulTaskRecord | null = null;
  existingRunId: string | null = null;

  async claimNonce(
    service: string,
    nonce: string,
    requestSha256: string,
    expiresAt: Date,
  ): Promise<boolean> {
    if (requestSha256.length !== 64 || expiresAt <= new Date()) return false;
    const key = `${service}:${nonce}`;
    if (this.nonces.has(key)) return false;
    this.nonces.add(key);
    return true;
  }

  async prepareTask(
    input: OpenSoulTaskCommand,
    requestSha256: string,
  ): Promise<OpenSoulTaskRecord> {
    this.task ??= taskRecord(input, requestSha256);
    return this.task;
  }

  async attachRun(
    _companyId: string,
    _openSoulTaskId: string,
    attachedRunId: string,
  ): Promise<OpenSoulTaskRecord> {
    if (!this.task) throw new Error("missing task");
    this.existingRunId = attachedRunId;
    this.task = { ...this.task, runId: attachedRunId };
    return this.task;
  }

  async getTask(): Promise<OpenSoulTaskRecord | null> {
    return this.task;
  }

  async listPending(): Promise<readonly OpenSoulTaskRecord[]> {
    return this.task?.runId ? [] : this.task ? [this.task] : [];
  }

  async findRunId(): Promise<string | null> {
    return this.existingRunId;
  }

  async listProgress() {
    return [
      {
        kind: "progress" as const,
        sequence: 1,
        payload: { stage: "research" },
        createdAt: "2026-09-03T08:00:30.000Z",
      },
    ];
  }

  async listEvidence() {
    return [
      {
        id: "d1111111-1111-4111-8111-111111111111",
        source: "pagespeed",
        contentSha256: "a".repeat(64),
        observedAt: "2026-09-03T08:00:45.000Z",
      },
    ];
  }

  async getAccounting() {
    return { estimatedCostMicros: "250", actualCostMicros: "200" };
  }
}

function taskRecord(
  input: OpenSoulTaskCommand,
  requestSha256 = "a".repeat(64),
): OpenSoulTaskRecord {
  return {
    companyId: input.companyId,
    applicationId: input.applicationId,
    openSoulTaskId: input.openSoulTaskId,
    openSoulAgentId: input.openSoulAgentId,
    runId: null,
    requestSha256,
    command: input,
    createdAt: "2026-09-03T08:00:00.000Z",
    updatedAt: "2026-09-03T08:00:00.000Z",
  };
}

function database(): DatabaseClient {
  const sql = (async () => []) as unknown as DatabaseClient["sql"];
  return { sql, pool: {} as never, db: {} as never, close: async () => {} };
}

function signedHeaders(
  method: string,
  path: string,
  body: unknown,
  nonce = randomUUID(),
) {
  const issuedAt = new Date();
  const headers = signOpenSoulRequest({
    secret,
    method,
    path,
    body,
    headers: {
      serviceId,
      issuedAt: issuedAt.toISOString(),
      expiresAt: new Date(issuedAt.getTime() + 60_000).toISOString(),
      nonce,
    },
  });
  return {
    "x-lantern-service-id": headers.serviceId,
    "x-lantern-issued-at": headers.issuedAt,
    "x-lantern-expires-at": headers.expiresAt,
    "x-lantern-nonce": headers.nonce,
    "x-lantern-signature": headers.signature,
  };
}

function fixture() {
  const store = new MemoryOpenSoulStore();
  let currentRun = run();
  const create = vi
    .fn<(input: Record<string, unknown>) => Promise<typeof currentRun>>()
    .mockResolvedValue(currentRun);
  const get = vi.fn(async () => currentRun);
  const cancel = vi.fn(async () => (currentRun = run("cancelled")));
  const app = createApp({
    database: database(),
    sessionResolver: async () => null,
    trustedOrigins: [],
    runControl: { create, get, cancel },
    openSoulTaskStore: store,
    openSoulSigningSecrets: [secret],
    openSoulServiceId: serviceId,
    logger,
  });
  return { app, store, create, get, cancel };
}

describe("OpenSoul task bridge", () => {
  it("authenticates and queues one durable run with reconciled state", async () => {
    const state = fixture();
    const body = command();
    const path = "/internal/opensoul/tasks";

    const response = await request(state.app)
      .post(path)
      .set(signedHeaders("POST", path, body))
      .send(body);

    expect(response.status).toBe(202);
    expect(state.create).toHaveBeenCalledTimes(1);
    expect(response.body).toMatchObject({
      run: { id: runId, status: "queued" },
      progress: [{ sequence: 1, payload: { stage: "research" } }],
      evidence: [{ source: "pagespeed" }],
      accounting: { estimatedCostMicros: "250", actualCostMicros: "200" },
      approvalAuthority: "payload",
    });
    expect(state.create.mock.calls[0]?.[0]).toMatchObject({
      requestedBy: {
        kind: "service",
        id: "opensoul:opensoul-agent-strategist",
      },
      capability: "marketing.strategy",
    });
  });

  it("rejects nonce replay and a body changed after signing", async () => {
    const state = fixture();
    const body = command();
    const path = "/internal/opensoul/tasks";
    const nonce = randomUUID();
    const headers = signedHeaders("POST", path, body, nonce);

    expect(
      (await request(state.app).post(path).set(headers).send(body)).status,
    ).toBe(202);
    expect(
      (await request(state.app).post(path).set(headers).send(body)).status,
    ).toBe(409);
    expect(
      (
        await request(state.app)
          .post(path)
          .set(signedHeaders("POST", path, body))
          .send({ ...body, role: "creative" })
      ).status,
    ).toBe(401);
    expect(state.create).toHaveBeenCalledTimes(1);
  });

  it("accepts a fresh nonce for idempotent task reconciliation", async () => {
    const state = fixture();
    const body = command();
    const path = "/internal/opensoul/tasks";

    await request(state.app)
      .post(path)
      .set(signedHeaders("POST", path, body))
      .send(body);
    const repeated = await request(state.app)
      .post(path)
      .set(signedHeaders("POST", path, body))
      .send(body);

    expect(repeated.status).toBe(202);
    expect(state.create).toHaveBeenCalledTimes(1);
  });

  it("authenticates task cancellation and projects the cancelled state", async () => {
    const state = fixture();
    const body = command();
    const submitPath = "/internal/opensoul/tasks";
    await request(state.app)
      .post(submitPath)
      .set(signedHeaders("POST", submitPath, body))
      .send(body);
    const cancelBody = { companyId };
    const cancelPath = `/internal/opensoul/tasks/${body.openSoulTaskId}/cancel`;

    const response = await request(state.app)
      .post(cancelPath)
      .set(signedHeaders("POST", cancelPath, cancelBody))
      .send(cancelBody);

    expect(response.status).toBe(200);
    expect(response.body.run.status).toBe("cancelled");
    expect(state.cancel).toHaveBeenCalledWith(
      applicationId,
      runId,
      "opensoul:opensoul",
    );
  });

  it("recovers a committed pending intent after process restart", async () => {
    const store = new MemoryOpenSoulStore();
    store.task = taskRecord(command());
    const create = vi.fn(async () => run());
    const service = new OpenSoulTaskService(
      store,
      { create, get: async () => run(), cancel: async () => run("cancelled") },
      logger,
    );

    await expect(service.recoverPending()).resolves.toBe(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(store.task.runId).toBe(runId);
    await expect(service.recoverPending()).resolves.toBe(0);
  });
});
