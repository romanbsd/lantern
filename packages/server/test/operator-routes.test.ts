import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import {
  ApplicationConfigurationSchema,
  MoneyMicrosSchema,
  ApplicationIdSchema,
  OperatorApplicationSchema,
} from "@lantern/contracts";
import { evaluateApplicationReadiness } from "@lantern/core";
import {
  ApplicationConflictError,
  ApplicationReadinessError,
  ApplicationNotFoundError,
  ReservationStateError,
  type DatabaseClient,
  type ApplicationStore,
  type AssetReviewStore,
} from "@lantern/db";
import { createApp } from "../src/app.js";
import type { BudgetReservationStore } from "../src/routes/budgets.js";

const trustedOrigin = "https://trusted.example";
const applicationId = ApplicationIdSchema.parse(
  "a1111111-1111-4111-8111-111111111111",
);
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

function applicationStore(
  overrides: Partial<ApplicationStore> = {},
): ApplicationStore {
  return {
    list: async () => [],
    companyId: async () => null,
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
    transitionLifecycle: async () => null,
    ...overrides,
  };
}

function reservation(status: "reserved" | "settled" | "released") {
  return {
    applicationId,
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
    application_id: applicationId,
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
    passingReviewers?: number;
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
      if (statement.includes("from approvals ap")) {
        return [
          {
            asset_id: assetId,
            content_sha256: "a".repeat(64),
            author_id: "author-1",
            risk: "low",
            configuration,
          },
        ];
      }
      if (statement.includes("as passing_reviewers")) {
        return [{ passing_reviewers: String(options.passingReviewers ?? 1) }];
      }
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
    applications?: ApplicationStore;
    budgets?: BudgetReservationStore;
    assetReviews?: AssetReviewStore;
  } = {},
) {
  const budgets: BudgetReservationStore = options.budgets ?? {
    reserve: async () => reservation("reserved"),
    settle: async () => reservation("settled"),
    release: async () => reservation("released"),
  };
  return createApp({
    database: options.database ?? database(),
    applicationStore: options.applications ?? applicationStore(),
    budgetStore: budgets,
    assetReviewStore: options.assetReviews,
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

  it("updates application configuration and reports missing applications", async () => {
    const updateConfiguration = vi
      .fn<ApplicationStore["updateConfiguration"]>()
      .mockResolvedValueOnce(configuration)
      .mockResolvedValueOnce(null);
    const application = app({
      applications: applicationStore({ updateConfiguration }),
    });
    const body = { configuration };

    const updated = await request(application)
      .patch(`/api/applications/${applicationId}/configuration`)
      .set("Origin", trustedOrigin)
      .send(body);
    const missing = await request(application)
      .patch(`/api/applications/${applicationId}/configuration`)
      .set("Origin", trustedOrigin)
      .send(body);

    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({ configuration });
    expect(missing.status).toBe(404);
    expect(updateConfiguration).toHaveBeenCalledWith(
      applicationId,
      configuration,
    );
  });

  it("maps application conflicts and missing updates to stable HTTP errors", async () => {
    const applications = applicationStore({
      create: async () => {
        throw new ApplicationConflictError("slug already exists");
      },
      updateControls: async () => null,
      updateBudgetLimit: async () => null,
    });
    const application = app({ applications });

    const conflict = await request(application)
      .post("/api/applications")
      .set("Origin", trustedOrigin)
      .send({
        slug: "third-app",
        name: "Third App",
        monthlyLimitMicros: "1000000",
        configuration: { productSummary: "Third application." },
      });
    const controls = await request(application)
      .patch(`/api/applications/${applicationId}/controls`)
      .set("Origin", trustedOrigin)
      .send({ publishingEnabled: true });
    const budget = await request(application)
      .patch(`/api/applications/${applicationId}/budget-limit`)
      .set("Origin", trustedOrigin)
      .send({ monthlyLimitMicros: "2000000" });

    expect(conflict.status).toBe(409);
    expect(conflict.body.error).toBe("ApplicationConflictError");
    expect(controls.status).toBe(404);
    expect(budget.status).toBe(404);
  });

  it("transitions application lifecycle and exposes exact readiness failures", async () => {
    const transitioned = OperatorApplicationSchema.parse({
      id: applicationId,
      slug: "third-app",
      name: "Third App",
      status: "paused",
      defaultMonthlyBudgetMicros: "1000000",
      timezone: "UTC",
      createdAt: "2026-09-03T00:00:00.000Z",
      updatedAt: "2026-09-03T00:01:00.000Z",
      controls: {
        modelActionsEnabled: false,
        externalActionsEnabled: false,
        publishingEnabled: false,
      },
      configuration,
    });
    const transitionLifecycle = vi
      .fn<ApplicationStore["transitionLifecycle"]>()
      .mockResolvedValueOnce(transitioned)
      .mockRejectedValueOnce(
        new ApplicationReadinessError(
          evaluateApplicationReadiness(configuration, "activation"),
        ),
      );
    const application = app({
      applications: applicationStore({ transitionLifecycle }),
    });

    const paused = await request(application)
      .post(`/api/applications/${applicationId}/lifecycle-transitions`)
      .set("Origin", trustedOrigin)
      .send({ action: "pause" });
    const rejected = await request(application)
      .post(`/api/applications/${applicationId}/lifecycle-transitions`)
      .set("Origin", trustedOrigin)
      .send({ action: "activate" });

    expect(paused.status).toBe(200);
    expect(paused.body.application.status).toBe("paused");
    expect(rejected.status).toBe(409);
    expect(rejected.body).toMatchObject({
      error: "ApplicationReadinessError",
      readiness: { ready: false },
    });
    expect(rejected.body.readiness.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "activation.platform.missing" }),
      ]),
    );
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
      .post(`/api/applications/${applicationId}/budget-reservations`)
      .set("Origin", trustedOrigin)
      .set("Idempotency-Key", "budget-request-00000001")
      .send({
        applicationId: "e1111111-1111-4111-8111-111111111111",
        agentRunId: "f1111111-1111-4111-8111-111111111111",
        agentId: "analyst",
        toolId: "openai",
        estimatedCostMicros: "1000",
        occurredAt: "2026-08-31T00:00:00.000Z",
      });
    const settled = await request(application)
      .post(
        `/api/applications/${applicationId}/budget-reservations/${reservationId}/settle`,
      )
      .set("Origin", trustedOrigin)
      .send({ actualCostMicros: "750" });
    const released = await request(application)
      .post(
        `/api/applications/${applicationId}/budget-reservations/${reservationId}/release`,
      )
      .set("Origin", trustedOrigin)
      .send({});

    expect(created.status).toBe(201);
    expect(settled.body.status).toBe("settled");
    expect(released.body.status).toBe("released");
    expect(reserve.mock.calls[0]?.[0].applicationId).toBe(applicationId);
    expect(settle).toHaveBeenCalledWith(applicationId, reservationId, "750");
    expect(release).toHaveBeenCalledWith(applicationId, reservationId);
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
      .post(`/api/applications/${applicationId}/budget-reservations`)
      .set("Origin", trustedOrigin)
      .set("Idempotency-Key", "short")
      .send({});
    const conflict = await request(application)
      .post(`/api/applications/${applicationId}/budget-reservations`)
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

  it("maps an unknown application to 404 on reservation", async () => {
    const application = app({
      budgets: {
        reserve: async () => {
          throw new ApplicationNotFoundError("Active application not found");
        },
        settle: async () => reservation("settled"),
        release: async () => reservation("released"),
      },
    });
    const response = await request(application)
      .post(`/api/applications/${applicationId}/budget-reservations`)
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
      error: "ApplicationNotFoundError",
      message: "Active application not found",
    });
  });

  it("lists approvals with canonical DTO fields and asset context", async () => {
    const response = await request(
      app({
        database: database({ listedApprovals: [approvalRow("pending")] }),
      }),
    ).get(`/api/applications/${applicationId}/approvals`);

    expect(response.status).toBe(200);
    expect(response.body.approvals[0]).toMatchObject({
      id: approvalId,
      applicationId,
      assetId,
      status: "pending",
      resolvedAt: null,
      assetTitle: "The approved asset",
      assetChannel: "learn",
      assetFormat: "article",
      assetRisk: "low",
    });
  });

  it("reviews an asset with application-scoped evidence and the operator identity", async () => {
    const requestId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const record = vi.fn<AssetReviewStore["record"]>().mockResolvedValue({
      id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      applicationId,
      assetId,
      requestId,
      contentSha256: "a".repeat(64),
      policyRevision: "b".repeat(64),
      locale: "en",
      assetRisk: "low",
      verdict: "passed",
      issues: [],
      reviewerId: operator.user.id,
      previousReviewId: null,
      requiredReviewers: 1,
      passingReviewers: 1,
      approvalReady: true,
      createdAt: "2026-09-05T00:00:00.000Z",
    });
    const knownEvidenceIds = vi
      .fn<AssetReviewStore["knownEvidenceIds"]>()
      .mockResolvedValue(new Set());
    const assetReviews: AssetReviewStore = {
      loadContext: async (requestedApplicationId, requestedAssetId) => ({
        asset: {
          id: requestedAssetId,
          applicationId: requestedApplicationId,
          experimentId: "abababab-abab-4bab-8bab-abababababab",
          status: "pending_approval",
          channel: "learn",
          format: "article",
          title: "Evidence-led guide",
          content: "A bounded product explanation.",
          callToAction: "Learn more",
          risk: "low",
          contentSha256: "a".repeat(64),
          createdAt: "2026-09-05T00:00:00.000Z",
          updatedAt: "2026-09-05T00:00:00.000Z",
        },
        authorId: "author-1",
        configuration,
      }),
      knownEvidenceIds,
      record,
    };

    const response = await request(app({ assetReviews }))
      .post(`/api/applications/${applicationId}/assets/${assetId}/reviews`)
      .set("Origin", trustedOrigin)
      .send({ requestId, locale: "en" });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      applicationId,
      assetId,
      reviewerId: operator.user.id,
      verdict: "passed",
      approvalReady: true,
    });
    expect(knownEvidenceIds).toHaveBeenCalledWith(applicationId, []);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        assetId,
        reviewerId: operator.user.id,
        verdict: "passed",
      }),
    );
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
      .post(
        `/api/applications/${applicationId}/approvals/${approvalId}/resolve`,
      )
      .set("Origin", trustedOrigin)
      .send({ status: "approved" });
    const stale = await request(
      app({ database: database({ resolvedApproval: null }) }),
    )
      .post(
        `/api/applications/${applicationId}/approvals/${approvalId}/resolve`,
      )
      .set("Origin", trustedOrigin)
      .send({ status: "rejected", reason: "Too late" });

    expect(resolved.status).toBe(200);
    expect(resolved.body.status).toBe("approved");
    expect(assetStatus).toBe("approved");
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({
      error: "AssetApprovalStateError",
      message: "Asset approval is no longer pending or does not exist",
    });
  });

  it("reports the exact review threshold when approval fails closed", async () => {
    const response = await request(
      app({
        database: database({
          resolvedApproval: approvalRow("approved"),
          passingReviewers: 0,
        }),
      }),
    )
      .post(
        `/api/applications/${applicationId}/approvals/${approvalId}/resolve`,
      )
      .set("Origin", trustedOrigin)
      .send({ status: "approved" });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      error: "AssetApprovalPolicyError",
      requiredReviewers: 1,
      passingReviewers: 0,
    });
    expect(response.body.policyRevision).toMatch(/^[a-f0-9]{64}$/);
  });
});
