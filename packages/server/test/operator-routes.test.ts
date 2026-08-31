import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import {
  ApplicationConfigurationSchema,
  MoneyMicrosSchema,
  ProjectIdSchema,
} from "@lantern/contracts";
import {
  ProjectConflictError,
  ProjectNotFoundError,
  ReservationStateError,
  type DatabaseClient,
  type ProjectStore,
} from "@lantern/db";
import { createApp } from "../src/app.js";
import type { BudgetReservationStore } from "../src/routes/budgets.js";

const trustedOrigin = "https://trusted.example";
const projectId = ProjectIdSchema.parse("a1111111-1111-4111-8111-111111111111");
const reservationId = "b1111111-1111-4111-8111-111111111111";
const approvalId = "c1111111-1111-4111-8111-111111111111";
const assetId = "d1111111-1111-4111-8111-111111111111";
const operator = {
  session: { id: "session-1", userId: "operator-1" },
  user: {
    id: "operator-1",
    email: "operator@example.com",
    name: "Operator",
  },
};

const configuration = ApplicationConfigurationSchema.parse({
  productSummary: "A configurable application.",
});

function projectStore(overrides: Partial<ProjectStore> = {}): ProjectStore {
  return {
    list: async () => [],
    create: async () => {
      throw new Error("not implemented in this test");
    },
    updateConfiguration: async () => configuration,
    updateControls: async () => ({
      externalActionsEnabled: false,
      modelActionsEnabled: false,
      publishingEnabled: false,
    }),
    updateBudgetLimit: async () => MoneyMicrosSchema.parse("1000000"),
    ...overrides,
  };
}

function reservation(status: "reserved" | "settled" | "released") {
  return {
    projectId,
    reservationId,
    idempotencyKey: "budget-request-00000001",
    billingMonth: "2026-08",
    estimatedCostMicros: "1000",
    actualCostMicros: status === "settled" ? "750" : null,
    occurredAt: "2026-08-31T00:00:00.000Z",
    status,
    createdAt: "2026-08-31T00:00:00.000Z",
    settledAt: status === "reserved" ? null : "2026-08-31T00:01:00.000Z",
  } as const;
}

function approvalRow(status: "pending" | "approved" | "rejected") {
  return {
    id: approvalId,
    project_id: projectId,
    asset_id: assetId,
    status,
    requested_at: new Date("2026-08-31T00:00:00.000Z"),
    resolved_at:
      status === "pending" ? null : new Date("2026-08-31T00:01:00.000Z"),
    resolved_by: status === "pending" ? null : "operator-1",
    reason: status === "rejected" ? "Needs revision" : null,
    asset_title: "The approved asset",
    asset_channel: "learn",
    asset_format: "article",
    asset_risk: "low",
  };
}

function database(
  options: {
    listedApprovals?: ReturnType<typeof approvalRow>[];
    resolvedApproval?: ReturnType<typeof approvalRow> | null;
    onAssetStatus?: (status: string) => void;
  } = {},
): DatabaseClient {
  const sql = (async (strings: TemplateStringsArray) => {
    const statement = strings.join("?").toLowerCase();
    if (statement.includes("select 1")) return [{ ok: 1 }];
    if (statement.includes("from approvals")) {
      return options.listedApprovals ?? [];
    }
    return [];
  }) as unknown as DatabaseClient["sql"];
  sql.begin = async (callback) => {
    const transaction = (async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      const statement = strings.join("?").toLowerCase();
      if (statement.includes("update approvals")) {
        return options.resolvedApproval ? [options.resolvedApproval] : [];
      }
      if (statement.includes("update assets")) {
        options.onAssetStatus?.(String(values[0]));
      }
      return [];
    }) as typeof sql;
    // postgres.js exposes a highly generic callback result at this fake boundary.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return callback(transaction);
  };
  return { sql, db: {} as never, close: async () => {} };
}

function app(
  options: {
    database?: DatabaseClient;
    projects?: ProjectStore;
    budgets?: BudgetReservationStore;
  } = {},
) {
  const budgets: BudgetReservationStore = options.budgets ?? {
    reserve: async () => reservation("reserved"),
    settle: async () => reservation("settled"),
    release: async () => reservation("released"),
  };
  return createApp({
    database: options.database ?? database(),
    projectStore: options.projects ?? projectStore(),
    budgetStore: budgets,
    sessionResolver: async () => operator,
    trustedOrigins: [trustedOrigin],
  });
}

describe("operator routes", () => {
  it("returns the authenticated operator session", async () => {
    const response = await request(app()).get("/api/session");
    expect(response.status).toBe(200);
    expect(response.body.user).toEqual(operator.user);
  });

  it("updates application configuration and reports missing projects", async () => {
    const updateConfiguration = vi
      .fn<ProjectStore["updateConfiguration"]>()
      .mockResolvedValueOnce(configuration)
      .mockResolvedValueOnce(null);
    const application = app({
      projects: projectStore({ updateConfiguration }),
    });
    const body = { configuration };

    const updated = await request(application)
      .patch(`/api/projects/${projectId}/configuration`)
      .set("Origin", trustedOrigin)
      .send(body);
    const missing = await request(application)
      .patch(`/api/projects/${projectId}/configuration`)
      .set("Origin", trustedOrigin)
      .send(body);

    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({ configuration });
    expect(missing.status).toBe(404);
    expect(updateConfiguration).toHaveBeenCalledWith(projectId, configuration);
  });

  it("maps project conflicts and missing updates to stable HTTP errors", async () => {
    const projects = projectStore({
      create: async () => {
        throw new ProjectConflictError("slug already exists");
      },
      updateControls: async () => null,
      updateBudgetLimit: async () => null,
    });
    const application = app({ projects });

    const conflict = await request(application)
      .post("/api/projects")
      .set("Origin", trustedOrigin)
      .send({
        slug: "third-app",
        name: "Third App",
        monthlyLimitMicros: "1000000",
        configuration: { productSummary: "Third application." },
      });
    const controls = await request(application)
      .patch(`/api/projects/${projectId}/controls`)
      .set("Origin", trustedOrigin)
      .send({ publishingEnabled: true });
    const budget = await request(application)
      .patch(`/api/projects/${projectId}/budget-limit`)
      .set("Origin", trustedOrigin)
      .send({ monthlyLimitMicros: "2000000" });

    expect(conflict.status).toBe(409);
    expect(conflict.body.error).toBe("ProjectConflictError");
    expect(controls.status).toBe(404);
    expect(budget.status).toBe(404);
  });

  it("reserves, settles, and releases budget through validated routes", async () => {
    const reserve = vi
      .fn<BudgetReservationStore["reserve"]>()
      .mockResolvedValue(reservation("reserved"));
    const settle = vi
      .fn<BudgetReservationStore["settle"]>()
      .mockResolvedValue(reservation("settled"));
    const release = vi
      .fn<BudgetReservationStore["release"]>()
      .mockResolvedValue(reservation("released"));
    const application = app({ budgets: { reserve, settle, release } });

    const created = await request(application)
      .post(`/api/projects/${projectId}/budget-reservations`)
      .set("Origin", trustedOrigin)
      .set("Idempotency-Key", "budget-request-00000001")
      .send({
        projectId: "e1111111-1111-4111-8111-111111111111",
        agentRunId: "f1111111-1111-4111-8111-111111111111",
        agentId: "analyst",
        toolId: "openai",
        estimatedCostMicros: "1000",
        occurredAt: "2026-08-31T00:00:00.000Z",
      });
    const settled = await request(application)
      .post(
        `/api/projects/${projectId}/budget-reservations/${reservationId}/settle`,
      )
      .set("Origin", trustedOrigin)
      .send({ actualCostMicros: "750" });
    const released = await request(application)
      .post(
        `/api/projects/${projectId}/budget-reservations/${reservationId}/release`,
      )
      .set("Origin", trustedOrigin)
      .send({});

    expect(created.status).toBe(201);
    expect(settled.body.status).toBe("settled");
    expect(released.body.status).toBe("released");
    expect(reserve.mock.calls[0]?.[0].projectId).toBe(projectId);
    expect(settle).toHaveBeenCalledWith(projectId, reservationId, "750");
    expect(release).toHaveBeenCalledWith(projectId, reservationId);
  });

  it("rejects malformed budget requests and maps state conflicts", async () => {
    const budgets: BudgetReservationStore = {
      reserve: async () => {
        throw new ReservationStateError("already settled");
      },
      settle: async () => reservation("settled"),
      release: async () => reservation("released"),
    };
    const application = app({ budgets });
    const malformed = await request(application)
      .post(`/api/projects/${projectId}/budget-reservations`)
      .set("Origin", trustedOrigin)
      .set("Idempotency-Key", "short")
      .send({});
    const conflict = await request(application)
      .post(`/api/projects/${projectId}/budget-reservations`)
      .set("Origin", trustedOrigin)
      .set("Idempotency-Key", "budget-request-00000001")
      .send({
        agentRunId: "f1111111-1111-4111-8111-111111111111",
        agentId: "analyst",
        toolId: "openai",
        estimatedCostMicros: "1000",
        occurredAt: "2026-08-31T00:00:00.000Z",
      });

    expect(malformed.status).toBe(400);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error).toBe("ReservationStateError");
  });

  it("maps an unknown project to 404 on reservation", async () => {
    const application = app({
      budgets: {
        reserve: async () => {
          throw new ProjectNotFoundError("Active project not found");
        },
        settle: async () => reservation("settled"),
        release: async () => reservation("released"),
      },
    });
    const response = await request(application)
      .post(`/api/projects/${projectId}/budget-reservations`)
      .set("Origin", trustedOrigin)
      .set("Idempotency-Key", "budget-request-00000001")
      .send({
        agentRunId: "f1111111-1111-4111-8111-111111111111",
        agentId: "analyst",
        toolId: "openai",
        estimatedCostMicros: "1000",
        occurredAt: "2026-08-31T00:00:00.000Z",
      });

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: "ProjectNotFoundError",
      message: "Active project not found",
    });
  });

  it("lists approvals with canonical DTO fields and asset context", async () => {
    const response = await request(
      app({
        database: database({ listedApprovals: [approvalRow("pending")] }),
      }),
    ).get(`/api/projects/${projectId}/approvals`);

    expect(response.status).toBe(200);
    expect(response.body.approvals[0]).toMatchObject({
      id: approvalId,
      projectId,
      assetId,
      status: "pending",
      resolvedAt: null,
      assetTitle: "The approved asset",
      assetChannel: "learn",
      assetFormat: "article",
      assetRisk: "low",
    });
  });

  it("resolves approvals atomically and rejects stale resolutions", async () => {
    let assetStatus = "";
    const approved = app({
      database: database({
        resolvedApproval: approvalRow("approved"),
        onAssetStatus: (status) => {
          assetStatus = status;
        },
      }),
    });
    const resolved = await request(approved)
      .post(`/api/projects/${projectId}/approvals/${approvalId}/resolve`)
      .set("Origin", trustedOrigin)
      .send({ status: "approved" });
    const stale = await request(
      app({ database: database({ resolvedApproval: null }) }),
    )
      .post(`/api/projects/${projectId}/approvals/${approvalId}/resolve`)
      .set("Origin", trustedOrigin)
      .send({ status: "rejected", reason: "Too late" });

    expect(resolved.status).toBe(200);
    expect(resolved.body.status).toBe("approved");
    expect(assetStatus).toBe("approved");
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ error: "approval_not_pending" });
  });
});
