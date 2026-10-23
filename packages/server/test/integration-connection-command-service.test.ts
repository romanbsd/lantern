import { describe, expect, it, vi } from "vitest";
import { IntegrationConnectionStateError } from "@lantern/db";
import { IntegrationConnectionCommandService } from "../src/integration-connection-command-service.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const connectionId = "22222222-2222-4222-8222-222222222222";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function harness(enabled: boolean) {
  const connection = {
    id: connectionId,
    applicationId,
    companyId,
    enabled,
    provider: "app-market-mcp",
    scope: "application",
    secretRef: null,
  };
  const get = vi.fn(async () => connection);
  const createConnection = vi.fn(async () => connection);
  const createRun = vi.fn(async () => ({
    id: "33333333-3333-4333-8333-333333333333",
  }));
  const audit = vi.fn(async () => {});
  const service = new IntegrationConnectionCommandService(
    audit,
    {
      get,
      create: createConnection,
    } as never,
    { create: createRun } as never,
  );
  return { service, get, createRun, createConnection, audit };
}

describe("integration connection command admission", () => {
  it("refuses disabled health checks before any run or queued audit", async () => {
    const h = harness(false);
    await expect(
      h.service.checkIntegrationConnection(
        applicationId,
        connectionId,
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(IntegrationConnectionStateError);
    expect(h.get).toHaveBeenCalledWith(applicationId, connectionId);
    expect(h.createRun).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("queues exactly one scoped enabled health check through run admission", async () => {
    const h = harness(true);
    const run = await h.service.checkIntegrationConnection(
      applicationId,
      connectionId,
      "operator-1",
    );
    expect(run.id).toBe("33333333-3333-4333-8333-333333333333");
    expect(h.get).toHaveBeenCalledWith(applicationId, connectionId);
    expect(h.createRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        companyId,
        applicationId,
        capability: "integration.health.check",
        recipient: "worker",
        input: { connectionId },
        requestedBy: { kind: "human", id: "operator-1" },
      }),
    );
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "integration.health.queued",
        applicationId,
        companyId,
      }),
    );
  });

  it("records inert creation without a health run and includes enabled state in the audit", async () => {
    const h = harness(false);
    const input = {
      scope: "application" as const,
      provider: "app-market-mcp",
      displayName: "Market",
      capabilities: ["market.research"],
      secretRef: null,
      grantedScopes: [],
      accountIdentity: "apple-public-market",
      manifestRevision: "v1",
      enabled: false,
    };
    await h.service.createIntegrationConnection(
      applicationId,
      input,
      "operator-1",
    );
    expect(h.createConnection).toHaveBeenCalledWith(
      applicationId,
      input,
      "operator-1",
    );
    expect(h.createRun).not.toHaveBeenCalled();
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "integration.connection.created",
        applicationId,
        companyId,
        metadata: expect.objectContaining({ connectionId, enabled: false }),
      }),
    );
  });
});
