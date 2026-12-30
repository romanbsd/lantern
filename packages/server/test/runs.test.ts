import { sqlFixtureDatabase } from "../../../test-support/sql-fixture-database.js";
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Run } from "@lantern/company-model";
import type { DatabaseClient } from "@lantern/db";
import { createApp } from "../src/app.js";
import type { RunControl } from "../src/routes/runs.js";

const trustedOrigin = "https://trusted.example";
const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const runId = "22222222-2222-4222-8222-222222222222";
const operator = {
  session: { id: "session-1", userId: "operator-1" },
  user: { id: "operator-1", email: "operator@example.com", name: "Operator" },
};

describe("agent run routes", () => {
  it("creates a durable application-scoped run with server-pinned schema", async () => {
    const create = vi.fn<RunControl["create"]>().mockResolvedValue(sampleRun());
    const response = await request(
      app({
        create,
        get: async () => null,
        cancel: async () => sampleRun("cancelled"),
      }),
    )
      .post(`/api/applications/${applicationId}/runs`)
      .set("Origin", trustedOrigin)
      .send({
        role: "marketing-director",
        capability: "marketing.strategy",
        input: { objective: "Prepare launch" },
        recipient: "marketing-director",
        idempotencyKey: "marketing-strategy:spore:0001",
      });

    expect(response.status).toBe(202);
    expect(response.body.run).toMatchObject({ id: runId, status: "queued" });
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      companyId,
      applicationId,
      requestedBy: { kind: "human", id: "operator-1" },
      schemaRef: "https://lantern.local/schemas/company/1.0.0",
    });
    expect(create.mock.calls[0]?.[0].schemaHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("retrieves and cancels only runs in the requested application", async () => {
    const get = vi.fn<RunControl["get"]>().mockResolvedValue(sampleRun());
    const cancel = vi
      .fn<RunControl["cancel"]>()
      .mockResolvedValue(sampleRun("cancelled"));
    const application = app({ create: async () => sampleRun(), get, cancel });

    const retrieved = await request(application).get(
      `/api/applications/${applicationId}/runs/${runId}`,
    );
    const cancelled = await request(application)
      .post(`/api/applications/${applicationId}/runs/${runId}/cancel`)
      .set("Origin", trustedOrigin);

    expect(retrieved.status).toBe(200);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.run.status).toBe("cancelled");
    expect(get).toHaveBeenCalledWith(applicationId, runId);
    expect(cancel).toHaveBeenCalledWith(applicationId, runId, "operator-1");
  });

  it("refuses work for inactive or missing applications", async () => {
    const create = vi.fn(async () => sampleRun());
    const control: RunControl = {
      create,
      get: async () => null,
      cancel: async () => sampleRun("cancelled"),
    };
    const inactive = await request(app(control, "paused"))
      .post(`/api/applications/${applicationId}/runs`)
      .set("Origin", trustedOrigin)
      .send(validBody());
    const missing = await request(app(control, null))
      .post(`/api/applications/${applicationId}/runs`)
      .set("Origin", trustedOrigin)
      .send(validBody());

    expect(inactive.status).toBe(409);
    expect(inactive.body.error).toBe("ApplicationNotActive");
    expect(missing.status).toBe(404);
    expect(create).not.toHaveBeenCalled();
  });
});

function app(
  runControl: RunControl,
  applicationStatus: "active" | "paused" | null = "active",
) {
  const sql = (async (strings: TemplateStringsArray) => {
    const statement = strings.join("?").toLowerCase();
    if (statement.includes("select 1")) return [{ ok: 1 }];
    if (statement.includes("select company_id")) {
      return applicationStatus
        ? [{ company_id: companyId, status: applicationStatus }]
        : [];
    }
    return [];
  }) as unknown as DatabaseClient["sql"];
  return createApp({
    database: sqlFixtureDatabase(sql),
    sessionResolver: async () => operator,
    trustedOrigins: [trustedOrigin],
    runControl,
  });
}

function validBody() {
  return {
    role: "marketing-director",
    capability: "marketing.strategy",
    input: {},
    recipient: "marketing-director",
    idempotencyKey: "marketing-strategy:spore:0001",
  };
}

function sampleRun(status: Run["status"] = "queued"): Run {
  const terminal = ["completed", "failed", "cancelled", "dead_letter"].includes(
    status,
  );
  return {
    id: runId,
    type: "run",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-02T10:00:00Z",
    createdBy: { kind: "human", id: "operator-1" },
    traceId: "44444444-4444-4444-8444-444444444444",
    causationId: null,
    correlationId: runId,
    provenance: [],
    role: "marketing-director",
    capability: "marketing.strategy",
    status,
    input: {},
    output: null,
    error: null,
    parentRunId: null,
    startedAt: status === "queued" ? null : "2026-09-02T10:00:01Z",
    completedAt: terminal ? "2026-09-02T10:00:02Z" : null,
  };
}
