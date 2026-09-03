import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import {
  ApplicationConfigurationSchema,
  ApplicationIdSchema,
  MoneyMicrosSchema,
  type OperatorApplication,
} from "@lantern/contracts";
import type {
  ApplicationStore,
  AssetApprovalStore,
  DatabaseClient,
} from "@lantern/db";
import type { AuditStore } from "@lantern/observability";
import { createApp } from "../src/app.js";
import type { ExternalActionCommandStore } from "../src/operator-command-service.js";

const commandSecret = "payload-command-secret-at-least-32-characters";
const previousCommandSecret = "previous-command-secret-at-least-32-characters";
const serviceId = "payload-cms";
const applicationId = ApplicationIdSchema.parse(
  "a1111111-1111-4111-8111-111111111111",
);
const approvalId = "b1111111-1111-4111-8111-111111111111";
const actionId = "c1111111-1111-4111-8111-111111111111";
const configuration = ApplicationConfigurationSchema.parse({
  productSummary: "A configurable application.",
});

function operatorApplication(): OperatorApplication {
  return {
    id: applicationId,
    slug: "spore",
    name: "Spore",
    status: "draft",
    defaultMonthlyBudgetMicros: "1000000",
    timezone: "UTC",
    createdAt: "2026-09-02T00:00:00.000Z",
    updatedAt: "2026-09-02T00:00:00.000Z",
    controls: {
      modelActionsEnabled: false,
      externalActionsEnabled: false,
      publishingEnabled: false,
    },
    configuration,
  };
}

function database(): DatabaseClient {
  const sql = (async () => []) as unknown as DatabaseClient["sql"];
  return { sql, db: {} as never, close: async () => {} };
}

function stores() {
  const create = vi.fn(async () => operatorApplication());
  const updateControls = vi.fn(async () => ({
    modelActionsEnabled: true,
    externalActionsEnabled: false,
    publishingEnabled: false,
  }));
  const updateBudgetLimit = vi.fn(async () =>
    MoneyMicrosSchema.parse("2000000"),
  );
  const updateConfiguration = vi.fn(async () => configuration);
  const applications: ApplicationStore = {
    list: async () => [],
    create,
    updateConfiguration,
    updateControls,
    updateBudgetLimit,
    transitionLifecycle: vi.fn(async () => operatorApplication()),
  };
  const resolveAssetApproval = vi.fn(
    async (
      _applicationId: string,
      _approvalId: string,
      status: "approved" | "rejected",
      actorId: string,
      reason: string | null,
    ) => ({
      id: approvalId,
      applicationId,
      assetId: "d1111111-1111-4111-8111-111111111111",
      status,
      requestedAt: "2026-09-02T00:00:00.000Z",
      resolvedAt: "2026-09-02T00:01:00.000Z",
      resolvedBy: actorId,
      reason,
    }),
  );
  const assetApprovals: AssetApprovalStore = {
    list: async () => [],
    resolve: resolveAssetApproval,
  };
  const externalActions: ExternalActionCommandStore = {
    list: async () => [],
    pendingApprovals: async () => [],
    resolve: vi.fn(
      async () =>
        ({
          id: actionId,
          applicationId,
          requestSha256: "a".repeat(64),
          status: "approved",
        }) as never,
    ),
  };
  return {
    applications,
    assetApprovals,
    externalActions,
    create,
    updateControls,
    updateBudgetLimit,
    updateConfiguration,
    resolveAssetApproval,
  };
}

function application(options: {
  stores: ReturnType<typeof stores>;
  record?: ReturnType<typeof vi.fn>;
}) {
  const record = options.record ?? vi.fn(async () => undefined);
  const audit: AuditStore = {
    record,
    search: async () => ({ events: [], nextCursor: null }),
    purgeOlderThan: async () => 0,
  };
  return {
    app: createApp({
      database: database(),
      applicationStore: options.stores.applications,
      assetApprovalStore: options.stores.assetApprovals,
      externalActionStore: options.stores.externalActions,
      sessionResolver: async () => null,
      trustedOrigins: ["https://trusted.example"],
      audit,
      payloadCommandSecrets: [commandSecret, previousCommandSecret],
      payloadServiceId: serviceId,
    }),
    record,
  };
}

describe("Payload command boundary", () => {
  it("rejects absent and incorrect service credentials before mutation", async () => {
    const state = stores();
    const { app } = application({ stores: state });
    const command = {
      actor: { id: "payload-user:7" },
      command: {
        type: "application.controls.update",
        applicationId,
        input: { modelActionsEnabled: true },
      },
    };

    const absent = await request(app)
      .post("/internal/payload/commands")
      .send(command);
    const incorrect = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", "Bearer incorrect")
      .set("X-Lantern-Service-Id", serviceId)
      .send(command);
    const incorrectIdentity = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", "unknown-service")
      .send(command);

    expect(absent.status).toBe(401);
    expect(incorrect.status).toBe(401);
    expect(incorrectIdentity.status).toBe(401);
    expect(state.updateControls).not.toHaveBeenCalled();
  });

  it("creates applications and persists the asserted Payload actor in audit", async () => {
    const state = stores();
    const record = vi.fn(async () => undefined);
    const { app } = application({ stores: state, record });
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "application.create",
          input: {
            slug: "spore",
            name: "Spore",
            monthlyLimitMicros: "1000000",
            timezone: "UTC",
            configuration,
          },
        },
      });

    expect(response.status).toBe(200);
    expect(response.body.result).toMatchObject({
      id: applicationId,
      slug: "spore",
    });
    expect(state.create).toHaveBeenCalledWith(
      expect.objectContaining({ monthlyLimitMicros: "1000000" }),
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "application.created",
        actor: { kind: "human", id: "payload-user:7" },
      }),
    );
  });

  it("updates the generic application profile through the typed command", async () => {
    const state = stores();
    const { app } = application({ stores: state });
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "application.configuration.update",
          applicationId,
          input: { configuration },
        },
      });

    expect(response.status).toBe(200);
    expect(state.updateConfiguration).toHaveBeenCalledWith(
      applicationId,
      configuration,
    );
  });

  it("forwards approval decisions with the exact actor and reason", async () => {
    const state = stores();
    const { app } = application({ stores: state });
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${previousCommandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:9" },
        command: {
          type: "approval.resolve",
          applicationId,
          approvalId,
          input: { status: "rejected", reason: "Unsupported claim" },
        },
      });

    expect(response.status).toBe(200);
    expect(state.resolveAssetApproval).toHaveBeenCalledWith(
      applicationId,
      approvalId,
      "rejected",
      "payload-user:9",
      "Unsupported claim",
    );
  });

  it("rejects malformed commands without invoking a store", async () => {
    const state = stores();
    const { app } = application({ stores: state });
    const response = await request(app)
      .post("/internal/payload/commands")
      .set("Authorization", `Bearer ${commandSecret}`)
      .set("X-Lantern-Service-Id", serviceId)
      .send({
        actor: { id: "payload-user:7" },
        command: {
          type: "application.budget_limit.update",
          applicationId,
          input: { monthlyLimitMicros: "-1" },
        },
      });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("invalid_request");
    expect(state.updateBudgetLimit).not.toHaveBeenCalled();
  });
});
